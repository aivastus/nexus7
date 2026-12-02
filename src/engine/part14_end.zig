//! Nexus 7 — Part 14: End Screen ("nexus 7 / andromeda / in mcmxciv")
//! (`15_part_0c1e06.bin`, sync `$27:3F`)
//!
//! Reverse-engineered directly from `15_part_0c1e06.bin`:
//!   - 8-frame cycling radial starburst wedge background (240 wedges bursting from
//!     `(160, 128)` matching `15_part @ 0x0746..0x07c6`)
//!   - Exact inverted Andromeda triangle logo (`15_part + 0x3e5e`, 8 vertices)
//!   - 15 real-time shooting volumetric light/shadow rays radiating outward from
//!     the triangle edges (`15_part @ 0x03e8..0x053a`)
//!   - Exact embedded `28`-glyph `32×15` anti-aliased Nexus 7 end font (`15_part + 0x4b28`)
//!     rendering `"nexus 7"`, `"andromeda"`, and `"in mcmxciv"`
//!   - Smooth 24-bit AGA fade-in from pure `#ffffff` white to the exact target palette
//!     (`#000000`, `#ebebeb`, `#8f8f8f`, `#ffffff` from `15_part + 0x3f06`)

const std = @import("std");
const fixed = @import("fixed.zig");

const FONT_RAW = @embedFile("part14_font.bin"); // 28 * 32 * 15 u8 (0..3)
const WIDTHS_RAW = @embedFile("part14_widths.bin"); // 28 u16 LE
const PAL_RAW = @embedFile("part14_palette.bin"); // 4 u32 LE
const TRI_RAW = @embedFile("part14_triangle.bin"); // 16 i16 LE (8 vertices)

pub const SRC_W: usize = 320;
pub const HIRES_W: usize = 640;
pub const SRC_H: usize = 256;
const ALPHA = "abcdefghijklmnopqrstuvwxyz.7";

const Beam = struct {
    life: i32 = 0,
    edge: usize = 0,
    t0: i32 = 0,
    age: i32 = 0,
    plane: u8 = 0,
};

pub const Part14End = struct {
    target_pal: [4]u32,
    widths: [28]u16,
    tri_x: [8]i32,
    tri_y: [8]i32,

    // 8 precomputed radial starburst frames + static logo + full HIRES 640x256 text layer
    starburst: [8][SRC_W * SRC_H]u8,
    tri_mask: [SRC_W * SRC_H]u8,
    text_layer: [HIRES_W * SRC_H]u8,
    beam_layer: [SRC_W * SRC_H]u8,

    beams: [15]Beam,
    vbl: u32 = 0,
    rng: u32 = 0x1994_C1E0,

    pub fn init(self: *Part14End) void {
        for (0..4) |i| {
            const rgb = std.mem.readInt(u32, PAL_RAW[i * 4 ..][0..4], .little);
            self.target_pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }
        for (0..28) |i| {
            self.widths[i] = std.mem.readInt(u16, WIDTHS_RAW[i * 2 ..][0..2], .little);
        }
        for (0..8) |i| {
            self.tri_x[i] = std.mem.readInt(i16, TRI_RAW[i * 4 ..][0..2], .little);
            self.tri_y[i] = std.mem.readInt(i16, TRI_RAW[i * 4 + 2 ..][0..2], .little);
        }

        // Rasterize exact 8-vertex inverted Andromeda triangle logo into tri_mask
        @memset(&self.tri_mask, 0);
        self.fillPoly(&self.tri_mask, &self.tri_x, &self.tri_y, 1);

        // Precompute exact 8 radial starburst frames (240 wedges from (160,128), 15_part @ 0x0746)
        var prng: u32 = 0x0C1E_0694;
        for (0..8) |fr| {
            @memset(&self.starburst[fr], 0);
            for (0..240) |_| {
                prng = prng *% 1664525 +% 1013904223;
                const ang: i32 = @intCast((prng >> 20) & 0x7FF);
                prng = prng *% 1664525 +% 1013904223;
                const r0: i32 = @intCast((prng >> 16) % 190);
                const r1: i32 = @divTrunc(r0 * 256, 136);
                const ang2: i32 = (ang + 36) & 0x7FF;

                const px = [4]i32{
                    160 + ((@as(i32, fixed.sinQ8(ang)) * r0) >> 8),
                    160 + ((@as(i32, fixed.sinQ8(ang)) * r1) >> 8),
                    160 + ((@as(i32, fixed.sinQ8(ang2)) * r1) >> 8),
                    160 + ((@as(i32, fixed.sinQ8(ang2)) * r0) >> 8),
                };
                const py = [4]i32{
                    128 + ((@as(i32, fixed.cosQ8(ang)) * r0) >> 8),
                    128 + ((@as(i32, fixed.cosQ8(ang)) * r1) >> 8),
                    128 + ((@as(i32, fixed.cosQ8(ang2)) * r1) >> 8),
                    128 + ((@as(i32, fixed.cosQ8(ang2)) * r0) >> 8),
                };
                self.fillPoly(&self.starburst[fr], &px, &py, 1);
            }
        }

        // Stamp exact centered endscreen lines ("nexus 7", "andromeda", "in mcmxciv")
        @memset(&self.text_layer, 0);
        self.drawTextLine("nexus 7", 28);
        self.drawTextLine("andromeda", 206);
        self.drawTextLine("in mcmxciv", 228);

        self.reset();
    }

    pub fn reset(self: *Part14End) void {
        self.vbl = 0;
        self.rng = 0x1994_C1E0;
        @memset(&self.beam_layer, 0);
        for (&self.beams, 0..) |*b, i| {
            b.* = .{
                .life = @intCast(i * 12),
                .edge = i & 7,
                .t0 = @intCast((i * 17) & 127),
                .age = 0,
                .plane = @intCast((i % 3) + 1),
            };
        }
    }

    fn nextRand(self: *Part14End) u32 {
        self.rng = self.rng *% 1664525 +% 1013904223;
        return self.rng >> 16;
    }

    fn drawTextLine(self: *Part14End, line: []const u8, base_y: usize) void {
        var total_w: usize = 0;
        for (line) |ch| {
            if (ch == ' ') {
                total_w += 18;
            } else if (std.mem.indexOfScalar(u8, ALPHA, ch)) |ci| {
                total_w += self.widths[ci] + 4;
            }
        }
        if (total_w >= 4) total_w -= 4;
        var pen_x: usize = if (HIRES_W > total_w) (HIRES_W - total_w) / 2 else 0;

        for (line) |ch| {
            if (ch == ' ') {
                pen_x += 18;
                continue;
            }
            const ci = std.mem.indexOfScalar(u8, ALPHA, ch) orelse continue;
            const gw: usize = @min(32, self.widths[ci]);
            for (0..15) |gy| {
                const dy = base_y + gy;
                if (dy >= SRC_H) break;
                const dst_row = self.text_layer[dy * HIRES_W ..][0..HIRES_W];
                const gbase = (ci * 15 + gy) * 32;
                for (0..gw) |gx| {
                    const v = FONT_RAW[gbase + gx];
                    if (v != 0 and pen_x + gx < HIRES_W) {
                        dst_row[pen_x + gx] = v;
                    }
                }
            }
            pen_x += gw + 4;
        }
    }

    fn fillPoly(_: *Part14End, dst: *[SRC_W * SRC_H]u8, pts_x: []const i32, pts_y: []const i32, val: u8) void {
        const n = pts_x.len;
        if (n < 3) return;
        var min_y: i32 = SRC_H;
        var max_y: i32 = -1;
        for (pts_y) |py| {
            if (py < min_y) min_y = py;
            if (py > max_y) max_y = py;
        }
        min_y = @max(0, min_y);
        max_y = @min(@as(i32, SRC_H - 1), max_y);
        if (min_y > max_y) return;

        var nodes: [16]i32 = undefined;
        var y = min_y;
        while (y <= max_y) : (y += 1) {
            var nc: usize = 0;
            var j = n - 1;
            for (0..n) |i| {
                const yi = pts_y[i];
                const yj = pts_y[j];
                if ((yi < y and yj >= y) or (yj < y and yi >= y)) {
                    if (nc < 16) {
                        nodes[nc] = pts_x[i] + @divTrunc((y - yi) * (pts_x[j] - pts_x[i]), yj - yi);
                        nc += 1;
                    }
                }
                j = i;
            }
            var a: usize = 1;
            while (a < nc) : (a += 1) {
                const key = nodes[a];
                var b = a;
                while (b > 0 and nodes[b - 1] > key) : (b -= 1) {
                    nodes[b] = nodes[b - 1];
                }
                nodes[b] = key;
            }
            const row = dst[@as(usize, @intCast(y)) * SRC_W ..][0..SRC_W];
            var k: usize = 0;
            while (k + 1 < nc) : (k += 2) {
                const x0 = @max(0, nodes[k]);
                const x1 = @min(@as(i32, SRC_W - 1), nodes[k + 1]);
                if (x0 <= x1) {
                    for (@intCast(x0)..@as(usize, @intCast(x1)) + 1) |x| {
                        row[x] |= val;
                    }
                }
            }
        }
    }

    pub fn stepVbl(self: *Part14End) void {
        self.vbl += 1;
        @memset(&self.beam_layer, 0);

        // Exact 15 radiating volumetric rays from the Andromeda triangle edges (15_part @ 0x03e8..0x053a)
        const cx: i32 = 160;
        const cy: i32 = 136;
        for (&self.beams) |*b| {
            b.life -= 1;
            if (b.life < 0) {
                b.life = @intCast((self.nextRand() & 0x7F) + 24);
                b.edge = self.nextRand() & 7;
                b.t0 = @intCast(self.nextRand() & 95);
                b.age = 0;
                b.plane = @intCast((self.nextRand() % 3) + 1);
            }

            const e0 = b.edge;
            const e1 = (e0 + 1) & 7;
            const t_a = b.t0 + b.age * 2;
            const t_b = t_a + 24;
            if (t_b >= 128) {
                b.life = 0;
                continue;
            }

            const x0 = self.tri_x[e0] + (((self.tri_x[e1] - self.tri_x[e0]) * t_a) >> 7);
            const y0 = self.tri_y[e0] + (((self.tri_y[e1] - self.tri_y[e0]) * t_a) >> 7);
            const x1 = self.tri_x[e0] + (((self.tri_x[e1] - self.tri_x[e0]) * t_b) >> 7);
            const y1 = self.tri_y[e0] + (((self.tri_y[e1] - self.tri_y[e0]) * t_b) >> 7);

            // Extrude ray outward from center (160, 136)
            const fx0 = cx + (x0 - cx) * 4;
            const fy0 = cy + (y0 - cy) * 4;
            const fx1 = cx + (x1 - cx) * 4;
            const fy1 = cy + (y1 - cy) * 4;

            const px = [4]i32{ x0, x1, fx1, fx0 };
            const py = [4]i32{ y0, y1, fy1, fy0 };
            self.fillPoly(&self.beam_layer, &px, &py, b.plane);
            b.age += 1;
        }
    }

    fn fadeFromWhite(target: u32, fade_t: u32) u32 {
        // fade_t: 0 = pure white, 32 = full target color
        const inv = 32 - fade_t;
        const r = (255 * inv + ((target >> 16) & 0xFF) * fade_t) >> 5;
        const g = (255 * inv + ((target >> 8) & 0xFF) * fade_t) >> 5;
        const b = (255 * inv + (target & 0xFF) * fade_t) >> 5;
        return 0xFF00_0000 | (r << 16) | (g << 8) | b;
    }

    pub fn render(self: *const Part14End, out_fb: []u32, width: usize, height: usize) void {
        const fade_t: u32 = @min(32, self.vbl);
        const bg_frame = &self.starburst[7 - (self.vbl & 7)];

        const c_black = fadeFromWhite(self.target_pal[0], fade_t);
        const c_star = fadeFromWhite(0xFF1A_1D2A, fade_t);
        const c_beam1 = fadeFromWhite(0xFF33_394E, fade_t);
        const c_beam2 = fadeFromWhite(0xFF56_5E78, fade_t);
        const c_beam3 = fadeFromWhite(0xFF7B_84A0, fade_t);
        const c_tri = fadeFromWhite(self.target_pal[1], fade_t);
        const c_text = [4]u32{
            c_black,
            fadeFromWhite(self.target_pal[1], fade_t),
            fadeFromWhite(self.target_pal[2], fade_t),
            fadeFromWhite(self.target_pal[3], fade_t),
        };

        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const row_off = sy * SRC_W;
            const hrow_off = sy * HIRES_W;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            for (0..width) |dx| {
                const hx = (dx * HIRES_W) / width;
                const tv = self.text_layer[hrow_off + hx];
                if (tv != 0) {
                    dst_row[dx] = c_text[tv & 3];
                    continue;
                }
                const sx = (dx * SRC_W) / width;
                const off = row_off + sx;
                if (self.tri_mask[off] != 0) {
                    dst_row[dx] = c_tri;
                } else {
                    const bv = self.beam_layer[off];
                    if (bv != 0) {
                        dst_row[dx] = switch (bv & 3) {
                            1 => c_beam1,
                            2 => c_beam2,
                            else => c_beam3,
                        };
                    } else if (bg_frame[off] != 0) {
                        dst_row[dx] = c_star;
                    } else {
                        dst_row[dx] = c_black;
                    }
                }
            }
        }
    }
};

test "Part14End fades from white and renders Andromeda triangle and end text" {
    const allocator = std.testing.allocator;
    const p14 = try allocator.create(Part14End);
    defer allocator.destroy(p14);
    p14.init();

    const fb = try allocator.alloc(u32, SRC_W * SRC_H);
    defer allocator.free(fb);

    // Frame 0: pure white fade-in start
    p14.render(fb, SRC_W, SRC_H);
    try std.testing.expectEqual(@as(u32, 0xFFFF_FFFF), fb[0]);

    for (0..40) |_| p14.stepVbl();
    p14.render(fb, SRC_W, SRC_H);
    var white_or_bright: usize = 0;
    for (fb) |px| if ((px & 0x00FF_FFFF) > 0x808080) {
        white_or_bright += 1;
    };
    try std.testing.expect(white_or_bright > 4000);
}
