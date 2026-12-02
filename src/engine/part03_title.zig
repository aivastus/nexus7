//! Exact reverse-engineered Zig port of Nexus 7 Part 3 (`05_part_076dd0.bin`,
//! song positions `0x07:0A` .. `0x07:3F`):
//!   - 320x256 256-color (8-bitplane AGA) "NEXUS 7" title artwork
//!   - Fades down from Part 2's pure white flash (`#ffffff`) over 64 VBLs (`016c`)
//!   - At `$07:33`, applies growing per-scanline horizontal `BPLCON1` jitter
//!     (`±0..±32` pixels via exact PRNG `0114..016a`) while fading to `#000000`
//!     over 64 VBLs (`0198`).

const std = @import("std");

const PIXELS = @embedFile("part03_title_pixels.bin");
const PALETTE_BYTES = @embedFile("part03_palette.bin");

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;

const TARGET_PAL: [256]u32 = blk: {
    var arr: [256]u32 = undefined;
    for (0..256) |i| {
        arr[i] = std.mem.readInt(u32, PALETTE_BYTES[i * 4 ..][0..4], .little);
    }
    break :blk arr;
};

pub const Part03Title = struct {
    /// Fade-in counter (`$10a(a5)`: 0..64 from #ffffff -> TARGET_PAL).
    fade_in: u16 = 0,
    /// Shatter/fade-out countdown (`$108(a5)`: 64 down to 0, triggered at `$07:33`).
    fade_out: i16 = 64,
    /// Per-scanline horizontal shift in LORES pixels ([-32..+32]).
    line_shift: [SRC_H]i16 = @splat(0),
    /// Exact 3x16-bit PRNG state from `05_part_076dd0.bin` @ `0x010c..0x0111`.
    prng: [3]u16 = .{ 0xFDEA, 0x0921, 0xD1A9 },
    /// Live 256-entry XRGB8888 AGA palette.
    live_pal: [256]u32 = @splat(0xFFFF_FFFF),
    /// Intermediate 320px RGB scanline buffer.
    line_rgb: [SRC_W]u32 = undefined,

    pub fn init() Part03Title {
        var self: Part03Title = .{};
        self.reset();
        return self;
    }

    pub fn reset(self: *Part03Title) void {
        self.fade_in = 0;
        self.fade_out = 64;
        @memset(&self.line_shift, 0);
        self.prng = .{ 0xFDEA, 0x0921, 0xD1A9 };
        self.applyFade(0xFF, 0);
    }

    /// Advances Part 3 by one 50Hz PAL VBL (`0098..00b8` in `05_part_076dd0.bin`).
    pub fn stepVbl(self: *Part03Title, sync_word: u16) void {
        if (self.fade_in <= 64) {
            self.applyFade(0xFF, self.fade_in);
            self.fade_in += 1;
        }

        if (sync_word >= 0x0733) {
            if (self.fade_out >= 0) {
                self.updateShatterLines();
                self.applyFade(0x00, @intCast(self.fade_out));
                self.fade_out -= 1;
            }
        }
    }

    /// Replicates `0114..016a`: per-scanline horizontal Copper BPLCON1 jitter
    /// growing linearly from 0 up to ±32 LORES pixels as `fade_out` drops 64 -> 0.
    fn updateShatterLines(self: *Part03Title) void {
        const amp: i32 = 64 - @as(i32, self.fade_out); // 0..64
        var d0: u32 = self.prng[0];
        var d1: u32 = self.prng[1];
        var d2: u32 = self.prng[2];

        for (0..SRC_H) |y| {
            const raw: i32 = @as(i32, @intCast(d0 & 0x3F)) - 32;
            const shifted: i32 = (raw * amp) >> 6;
            self.line_shift[y] = @intCast(shifted);

            // Exact `addx.w d0,d1; addx.w d1,d2; addx.w d2,d0`
            var sum = d1 + d0;
            d1 = sum & 0xFFFF;
            var x = sum >> 16;

            sum = d2 + d1 + x;
            d2 = sum & 0xFFFF;
            x = sum >> 16;

            sum = d0 + d2 + x;
            d0 = sum & 0xFFFF;
        }

        self.prng = .{ @truncate(d0), @truncate(d1), @truncate(d2) };
    }

    /// Replicates `01bc..0272`: interpolates all 256 24-bit colors from `base_channel`
    /// (`0xFF` = white fade-in, `0x00` = black fade-out) toward `TARGET_PAL` by `t / 64`.
    fn applyFade(self: *Part03Title, base_channel: i32, t_u16: u16) void {
        const t: i32 = @intCast(@min(t_u16, 64));
        for (0..256) |i| {
            const target = TARGET_PAL[i];
            const tr: i32 = @intCast((target >> 16) & 0xFF);
            const tg: i32 = @intCast((target >> 8) & 0xFF);
            const tb: i32 = @intCast(target & 0xFF);

            const r: u32 = @intCast(std.math.clamp((((tr - base_channel) * t) >> 6) + base_channel, 0, 255));
            const g: u32 = @intCast(std.math.clamp((((tg - base_channel) * t) >> 6) + base_channel, 0, 255));
            const b: u32 = @intCast(std.math.clamp((((tb - base_channel) * t) >> 6) + base_channel, 0, 255));
            self.live_pal[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
        }
    }

    /// Renders the 320x256 256-color title picture cleanly onto `out_fb`
    /// (exact 3x integer scale = 960x768 centered on 1024x768).
    pub fn render(self: *Part03Title, out_fb: []u32, width: usize, height: usize) void {
        const bg_col = self.live_pal[0];

        if (width == 1024 and height == 768) {
            const border_x: usize = 32; // (1024 - 960) / 2
            for (0..SRC_H) |sy| {
                const src_row = PIXELS[sy * SRC_W ..][0..SRC_W];
                const shift = self.line_shift[sy];
                const dy0 = sy * 3;
                const dst_row0 = out_fb[dy0 * width ..][0..width];

                @memset(dst_row0[0..border_x], bg_col);
                @memset(dst_row0[width - border_x .. width], bg_col);

                var dx: usize = border_x;
                for (0..SRC_W) |sx| {
                    const src_x = @as(i32, @intCast(sx)) - shift;
                    const px = if (src_x >= 0 and src_x < @as(i32, SRC_W))
                        self.live_pal[src_row[@intCast(src_x)]]
                    else
                        bg_col;
                    dst_row0[dx] = px;
                    dst_row0[dx + 1] = px;
                    dst_row0[dx + 2] = px;
                    dx += 3;
                }

                @memcpy(out_fb[(dy0 + 1) * width ..][0..width], dst_row0);
                @memcpy(out_fb[(dy0 + 2) * width ..][0..width], dst_row0);
            }
            return;
        }

        // Generic nearest scale fallback for arbitrary framebuffer dimensions
        const step_x: u32 = @intCast((SRC_W << 16) / @max(width, 1));
        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const src_row = PIXELS[sy * SRC_W ..][0..SRC_W];
            const shift = self.line_shift[sy];
            for (0..SRC_W) |sx| {
                const src_x = @as(i32, @intCast(sx)) - shift;
                self.line_rgb[sx] = if (src_x >= 0 and src_x < @as(i32, SRC_W))
                    self.live_pal[src_row[@intCast(src_x)]]
                else
                    bg_col;
            }
            const out_row = out_fb[dy * width ..][0..width];
            var sx_fp: u32 = 0;
            for (0..width) |dx| {
                out_row[dx] = self.line_rgb[sx_fp >> 16];
                sx_fp +%= step_x;
            }
        }
    }
};

test "Part03Title fades in from white and shatters cleanly to black" {
    const allocator = std.testing.allocator;
    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    var p3 = Part03Title.init();
    // Fade in fully (0..64 = 65 VBLs)
    for (0..65) |_| p3.stepVbl(0x0710);
    p3.render(fb, 320, 256);
    try std.testing.expectEqual(@as(u32, 0xFF00_0000), p3.live_pal[0]);

    // Shatter & fade out (65 VBLs at >= $0733)
    for (0..65) |_| p3.stepVbl(0x0733);
    p3.render(fb, 320, 256);
    try std.testing.expectEqual(@as(u32, 0xFF00_0000), p3.live_pal[255]);
}
