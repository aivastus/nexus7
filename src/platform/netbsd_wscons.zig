//! NetBSD/earmv7hf `wscons` direct framebuffer backend (zero sysroot required).
//!
//! Opens `/dev/ttyE0`, queries geometry via `WSDISPLAYIO_GINFO` and scanline
//! stride via `WSDISPLAYIO_LINEBYTES`, switches to `WSDISPLAYIO_MODE_DUMBFB`,
//! `mmap()`s the linear 32-bit framebuffer, and restores `WSDISPLAYIO_MODE_EMUL`
//! cleanly on exit.
//!
//! Phase 3 hook: Replace `present()` memcpy with Apple DisplayPipe double-buffer
//! base-address flip synchronized to DisplayPipe VBL IRQ.

const std = @import("std");
const builtin = @import("builtin");

// NetBSD <sys/ioccom.h> ioctl encoding macros
const IOCPARM_MASK: u32 = 0x1fff;
const IOCPARM_SHIFT: u5 = 16;
const IOC_OUT: u32 = 0x4000_0000;
const IOC_IN: u32 = 0x8000_0000;

pub fn ioc(inout: u32, group: u8, num: u8, len: usize) u32 {
    return inout | ((@as(u32, @intCast(len)) & IOCPARM_MASK) << IOCPARM_SHIFT) | (@as(u32, group) << 8) | @as(u32, num);
}

pub fn ior(group: u8, num: u8, comptime T: type) u32 {
    return ioc(IOC_OUT, group, num, @sizeOf(T));
}

pub fn iow(group: u8, num: u8, comptime T: type) u32 {
    return ioc(IOC_IN, group, num, @sizeOf(T));
}

/// Matches NetBSD `<dev/wscons/wsconsio.h>` `struct wsdisplay_fbinfo`.
pub const WsdisplayFbinfo = extern struct {
    height: u32,
    width: u32,
    depth: u32,
    cmsize: u32,
};

pub const WSDISPLAYIO_GINFO: u32 = ior('W', 65, WsdisplayFbinfo);
pub const WSDISPLAYIO_GMODE: u32 = ior('W', 77, u32);
pub const WSDISPLAYIO_SMODE: u32 = iow('W', 78, u32);
pub const WSDISPLAYIO_LINEBYTES: u32 = ior('W', 95, u32);

pub const WSDISPLAYIO_MODE_EMUL: u32 = 0;
pub const WSDISPLAYIO_MODE_MAPPED: u32 = 1;
pub const WSDISPLAYIO_MODE_DUMBFB: u32 = 2;

extern "c" fn ioctl(fd: std.c.fd_t, request: c_ulong, ...) c_int;
extern "c" fn close(fd: std.c.fd_t) c_int;

var g_stop_requested: std.atomic.Value(bool) = .init(false);

fn handleSignal(_: std.c.SIG) callconv(.c) void {
    g_stop_requested.store(true, .release);
}

pub fn shouldStop() bool {
    return g_stop_requested.load(.acquire);
}

pub const Display = struct {
    fd: std.c.fd_t,
    width: usize,
    height: usize,
    depth: usize,
    linebytes: usize,
    map_len: usize,
    fb_mem: [*]align(std.heap.page_size_min) u8,
    backbuffer: []u32,
    allocator: std.mem.Allocator,
    prev_mode: u32,

    pub fn init(allocator: std.mem.Allocator, device_path: [*:0]const u8) !Display {
        if (builtin.os.tag != .netbsd) {
            return error.UnsupportedOs;
        }

        // Install SIGINT/SIGTERM handler so Ctrl-C always restores console mode
        var empty_mask: std.c.sigset_t = std.mem.zeroes(std.c.sigset_t);
        _ = std.c.sigemptyset(&empty_mask);
        var sa: std.c.Sigaction = .{
            .handler = .{ .handler = handleSignal },
            .mask = empty_mask,
            .flags = 0,
        };
        _ = std.c.sigaction(std.c.SIG.INT, &sa, null);
        _ = std.c.sigaction(std.c.SIG.TERM, &sa, null);

        const fd = std.c.open(device_path, .{ .ACCMODE = .RDWR });
        if (fd < 0) {
            std.log.err("Failed to open wscons framebuffer device {s}", .{device_path});
            return error.OpenFramebufferFailed;
        }
        errdefer _ = close(fd);

        var info: WsdisplayFbinfo = std.mem.zeroes(WsdisplayFbinfo);
        if (ioctl(fd, WSDISPLAYIO_GINFO, &info) < 0) {
            std.log.err("WSDISPLAYIO_GINFO failed on {s}", .{device_path});
            return error.QueryFbInfoFailed;
        }

        if (info.width == 0 or info.height == 0 or info.depth != 32) {
            std.log.err("Expected 32-bit linear framebuffer, got {d}x{d}@{d}bpp", .{
                info.width,
                info.height,
                info.depth,
            });
            return error.UnsupportedFramebufferFormat;
        }

        var linebytes: u32 = info.width * (info.depth / 8);
        var queried_lb: u32 = 0;
        if (ioctl(fd, WSDISPLAYIO_LINEBYTES, &queried_lb) == 0 and queried_lb >= linebytes) {
            linebytes = queried_lb;
        }

        var prev_mode: u32 = WSDISPLAYIO_MODE_EMUL;
        _ = ioctl(fd, WSDISPLAYIO_GMODE, &prev_mode);

        var dumbfb_mode: u32 = WSDISPLAYIO_MODE_DUMBFB;
        if (ioctl(fd, WSDISPLAYIO_SMODE, &dumbfb_mode) < 0) {
            std.log.warn("WSDISPLAYIO_SMODE(DUMBFB) failed, trying MAPPED mode", .{});
            var mapped_mode: u32 = WSDISPLAYIO_MODE_MAPPED;
            _ = ioctl(fd, WSDISPLAYIO_SMODE, &mapped_mode);
        }
        errdefer {
            var restore = prev_mode;
            _ = ioctl(fd, WSDISPLAYIO_SMODE, &restore);
        }

        const map_len: usize = @as(usize, linebytes) * @as(usize, info.height);
        const raw_ptr = std.c.mmap(
            null,
            map_len,
            .{ .READ = true, .WRITE = true },
            .{ .TYPE = .SHARED },
            fd,
            0,
        );
        if (raw_ptr == std.c.MAP_FAILED) {
            std.log.err("mmap() failed for {d} bytes on {s}", .{ map_len, device_path });
            return error.MmapFramebufferFailed;
        }
        errdefer _ = std.c.munmap(@alignCast(raw_ptr), map_len);

        const width: usize = @intCast(info.width);
        const height: usize = @intCast(info.height);
        const backbuffer = try allocator.alloc(u32, width * height);
        @memset(backbuffer, 0xFF00_0000);

        std.log.info("NetBSD wscons ready: {d}x{d}@{d}bpp (linebytes={d}, mapped={d} bytes)", .{
            width,
            height,
            info.depth,
            linebytes,
            map_len,
        });

        return .{
            .fd = fd,
            .width = width,
            .height = height,
            .depth = @intCast(info.depth),
            .linebytes = @intCast(linebytes),
            .map_len = map_len,
            .fb_mem = @ptrCast(@alignCast(raw_ptr)),
            .backbuffer = backbuffer,
            .allocator = allocator,
            .prev_mode = prev_mode,
        };
    }

    pub fn deinit(self: *Display) void {
        self.allocator.free(self.backbuffer);
        _ = std.c.munmap(self.fb_mem, self.map_len);
        var restore = self.prev_mode;
        _ = ioctl(self.fd, WSDISPLAYIO_SMODE, &restore);
        _ = close(self.fd);
    }

    /// Blits the linear 32-bit backbuffer into the `mmap()`ed DisplayPipe framebuffer.
    pub fn present(self: *Display) void {
        const row_bytes = self.width * @sizeOf(u32);
        if (self.linebytes == row_bytes) {
            const src_bytes = std.mem.sliceAsBytes(self.backbuffer);
            @memcpy(self.fb_mem[0..src_bytes.len], src_bytes);
            return;
        }

        // Respect hardware stride padding when linebytes > width * 4
        for (0..self.height) |y| {
            const src_row = std.mem.sliceAsBytes(self.backbuffer[y * self.width ..][0..self.width]);
            const dst_row = self.fb_mem[y * self.linebytes ..][0..row_bytes];
            @memcpy(dst_row, src_row);
        }
    }
};

test "NetBSD wscons ioctl constants match <dev/wscons/wsconsio.h>" {
    try std.testing.expectEqual(@as(usize, 16), @sizeOf(WsdisplayFbinfo));
    try std.testing.expectEqual(@as(u32, 0x4010_5741), WSDISPLAYIO_GINFO);
    try std.testing.expectEqual(@as(u32, 0x4004_574d), WSDISPLAYIO_GMODE);
    try std.testing.expectEqual(@as(u32, 0x8004_574e), WSDISPLAYIO_SMODE);
    try std.testing.expectEqual(@as(u32, 0x4004_575f), WSDISPLAYIO_LINEBYTES);
}
