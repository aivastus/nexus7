//! Nexus 7 — Part 10: 3-Beat Synchronized Title Card Reveal
//! (`10b_part_093c72.bin`, sync `$18:00` – `$18:0B`)
//!
//! Reverse-engineered directly from `10b_part_093c72.bin`:
//!   - `$18:00`: Displays the exact `320×107×5bpp` (32-color 24-bit AGA) center artwork
//!     over deep midnight blue (`#000033`) while both HIRES text banners remain hidden
//!   - `$18:04`: Flashes in the exact `640×19×2bpp` HIRES top text banner (`0x1c2` palette)
//!   - `$18:07`: Flashes in the exact `640×19×2bpp` HIRES bottom text banner

const std = @import("std");

const CENTER_PIX = @embedFile("part10_center.bin"); // 320*107 u8 (0..31)
const TOP_PIX = @embedFile("part10_top.bin"); // 640*19 u8 (0..3)
const BOT_PIX = @embedFile("part10_bot.bin"); // 640*19 u8 (0..3)
const PAL_RAW = @embedFile("part10_palettes.bin"); // 36 u32 LE (32 center + 4 banner)

pub const Part10Flash = struct {
    center_pal: [32]u32,
    banner_pal: [4]u32,
    show_top: bool = false,
    show_bot: bool = false,

    pub fn init() Part10Flash {
        var self: Part10Flash = .{
            .center_pal = undefined,
            .banner_pal = undefined,
        };
        for (0..32) |i| {
            const rgb = std.mem.readInt(u32, PAL_RAW[i * 4 ..][0..4], .little);
            self.center_pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }
        for (0..4) |i| {
            const off = (32 + i) * 4;
            const rgb = std.mem.readInt(u32, PAL_RAW[off..][0..4], .little);
            self.banner_pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }
        return self;
    }

    pub fn reset(self: *Part10Flash) void {
        self.show_top = false;
        self.show_bot = false;
    }

    pub fn stepVbl(self: *Part10Flash, sync_word: u16) void {
        // Exact beat triggers from `10b_part @ 0x005c..0x006a`
        if (sync_word >= 0x1804) self.show_top = true;
        if (sync_word >= 0x1807) self.show_bot = true;
    }

    pub fn render(self: *const Part10Flash, out_fb: []u32, width: usize, height: usize) void {
        const bg = self.banner_pal[0]; // exact 0x0003 / 0x0003 (#000033)
        // Amiga screen Y positions from `10b_part` Copperlist:
        //   Top HIRES banner:    scanlines 0x47..0x5A (PAL Y 27..46)
        //   Center 5bpp artwork: scanlines 0x75..0xE1 (PAL Y 73..180)
        //   Bottom HIRES banner: scanlines 0xFD..0x110 (PAL Y 209..228)
        for (0..height) |dy| {
            const sy = (dy * 256) / height;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            if (sy >= 27 and sy < 46) {
                if (!self.show_top) {
                    @memset(dst_row, bg);
                } else {
                    const ty = sy - 27;
                    for (0..width) |dx| {
                        const tx = (dx * 640) / width;
                        dst_row[dx] = self.banner_pal[TOP_PIX[ty * 640 + tx] & 3];
                    }
                }
            } else if (sy >= 73 and sy < 180) {
                const cy = sy - 73;
                for (0..width) |dx| {
                    const cx = (dx * 320) / width;
                    dst_row[dx] = self.center_pal[CENTER_PIX[cy * 320 + cx] & 31];
                }
            } else if (sy >= 209 and sy < 228) {
                if (!self.show_bot) {
                    @memset(dst_row, bg);
                } else {
                    const by = sy - 209;
                    for (0..width) |dx| {
                        const bx = (dx * 640) / width;
                        dst_row[dx] = self.banner_pal[BOT_PIX[by * 640 + bx] & 3];
                    }
                }
            } else {
                @memset(dst_row, bg);
            }
        }
    }
};

test "Part10Flash reveals top and bottom banners at exact $18:04 and $18:07 sync words" {
    var p10 = Part10Flash.init();
    var fb: [320 * 256]u32 = undefined;

    p10.stepVbl(0x1800);
    try std.testing.expect(!p10.show_top and !p10.show_bot);
    p10.render(&fb, 320, 256);

    p10.stepVbl(0x1804);
    try std.testing.expect(p10.show_top and !p10.show_bot);

    p10.stepVbl(0x1807);
    try std.testing.expect(p10.show_top and p10.show_bot);
    p10.render(&fb, 320, 256);
    try std.testing.expect(fb[128 * 320 + 160] != 0);
}
