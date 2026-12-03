//! Nexus 7 — Part 14: End Screen ("nexus 7 / andromeda / in mcmxciv")
//! (`15_part_0c1e06.bin`, sync `$27:3F`)
//!
//! 100% verbatim reverse-engineering of `15_part_0c1e06.bin`:
//!   - Exact 32-color electric-blue beam/shadow AGA palette (`0x3e86..0x3f06`):
//!       * `pal[0..15]`  (triangle bitplane 3 = 0): `#000000`..`#4455ff` deep electric blue
//!       * `pal[16..31]` (triangle bitplane 3 = 1): `#000000`..`#222a7f` 50%-dimmed shadow
//!         silhouette of the inverted Andromeda triangle (never white!)
//!       * Note `pal[0] == pal[1] == #000000`: the 8-frame starburst is invisible over black
//!         and only modulates beam brightness (`+1` step) to create crisp radial light streaks.
//!   - Exact 4-word carry PRNG (`0x06ba..0x06dc`, seed `$fdf6, $feff, $e803, $fe23`).
//!   - Exact 8-frame cycling radial starburst (`0x0746..0x07ee` + Blitter XOR fill `0x3e10`):
//!     240 radial wedges per frame (`r0 = rand % 200`, `r1 = r0 * 256 / 136`, `dang = 18` LUT
//!     steps = `$24` byte offset) XOR-filled into bitplane 4 (`0x021c..0x0248`).
//!   - Exact 15 real-time shooting volumetric beams (`0x03e8..0x053a`):
//!       * Emitted from edges `0, 1, 3, 4, 5, 7` (`0x02b0`) of the inverted Andromeda triangle
//!         (`0x3e5e`, with `v3.x += 1`, `v4.x += 1` per `0x007e..0x0082`)
//!       * Exact 64-entry pulsing/strobing width table (`0x02e0..0x03df`), `t0 += 2`, `age += 1`
//!       * Projected outward from exact origin `(160, 123)` (`0x05da`) and XOR-filled into
//!         one of bitplanes `0..2` (`1 << plane`) so overlapping beams create layered blue
//!         interference bands.
//!   - Exact 8-sprite HIRES (`640×256`) text overlay (`0x3f16..0x40ec`, `VSTART = $64` -> `y=56`,
//!     24px line pitch, 16px spaces, 4px kerning): `"nexus 7"` (`y=80`), `"andromeda"` (`y=128`),
//!     `"in mcmxciv"` (`y=152`) with 4-color text palette (`0x3f06`: `#000000, #ebebeb, #8f8f8f, #ffffff`).
//!   - Exact 12-VBL fade-in from pure `#ffffff` white (`0x00ae..0x021a`, `0..10 / 10`).

const std = @import("std");
const fixed = @import("fixed.zig");

const FONT_RAW = @embedFile("part14_font.bin"); // 28 * 32 * 15 u8 (0..3)
const WIDTHS_RAW = @embedFile("part14_widths.bin"); // 28 u16 LE
const PAL_RAW = @embedFile("part14_palette.bin"); // 36 u32 LE (32 beam/shadow + 4 text)
const TRI_RAW = @embedFile("part14_triangle.bin"); // 16 i16 LE (8 vertices)

pub const SRC_W: usize = 320;
pub const HIRES_W: usize = 640;
pub const SRC_H: usize = 256;
const ALPHA = "abcdefghijklmnopqrstuvwxyz.7";

/// Exact edge selection table from `15_part @ 0x02b0..0x02df` (edges 2 and 6 omitted).
const EDGE_TABLE = [24]u8{
    0, 0, 0, 0, 1, 1, 1, 1, 3, 3, 3, 3,
    4, 4, 4, 4, 5, 5, 5, 5, 7, 7, 7, 7,
};

/// Exact 64-entry beam half-width (lo, hi) table from `15_part @ 0x02e0..0x03df`.
const WidthPair = struct { lo: i16, hi: i16 };
const WIDTH_TABLE = [64]WidthPair{
    .{ .lo = 0, .hi = 0 },     .{ .lo = -2, .hi = 2 },   .{ .lo = -4, .hi = 4 },   .{ .lo = -6, .hi = 6 },
    .{ .lo = -8, .hi = 8 },    .{ .lo = -10, .hi = 10 }, .{ .lo = -12, .hi = 12 }, .{ .lo = -14, .hi = 14 },
    .{ .lo = -15, .hi = 15 },  .{ .lo = -16, .hi = 16 }, .{ .lo = -16, .hi = 17 }, .{ .lo = -17, .hi = 18 },
    .{ .lo = -17, .hi = 18 },  .{ .lo = -17, .hi = 18 }, .{ .lo = -16, .hi = 17 }, .{ .lo = -15, .hi = 16 },
    .{ .lo = -14, .hi = 15 },  .{ .lo = -12, .hi = 13 }, .{ .lo = -10, .hi = 12 }, .{ .lo = -8, .hi = 10 },
    .{ .lo = 0, .hi = 0 },     .{ .lo = 0, .hi = 0 },    .{ .lo = 0, .hi = 0 },    .{ .lo = -10, .hi = 10 },
    .{ .lo = 0, .hi = 0 },     .{ .lo = 0, .hi = 0 },    .{ .lo = 0, .hi = 0 },    .{ .lo = -12, .hi = 12 },
    .{ .lo = 0, .hi = 0 },     .{ .lo = 0, .hi = 0 },    .{ .lo = 0, .hi = 0 },    .{ .lo = -14, .hi = 14 },
    .{ .lo = 0, .hi = 0 },     .{ .lo = 0, .hi = 0 },    .{ .lo = 0, .hi = 0 },    .{ .lo = -16, .hi = 16 },
    .{ .lo = -18, .hi = 18 },  .{ .lo = -23, .hi = 23 }, .{ .lo = -24, .hi = 24 }, .{ .lo = -25, .hi = 25 },
    .{ .lo = -25, .hi = 25 },  .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 },
    .{ .lo = -25, .hi = 25 },  .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 },
    .{ .lo = -25, .hi = 25 },  .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 },
    .{ .lo = -25, .hi = 25 },  .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 },
    .{ .lo = -25, .hi = 25 },  .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 },
    .{ .lo = -25, .hi = 25 },  .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 }, .{ .lo = -25, .hi = 25 },
};

/// Exact fade-from-white ramp from `15_part @ 0x00ae..0x00c6` (`0..10` divided by `10`).
const FADE_STEPS = [12]i32{ 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 };

const Beam = struct {
    life: i16 = 0,
    plane_bit: u8 = 1,
    edge: u8 = 0,
    t0: i16 = 0,
    age: u16 = 0,
};

pub const Part14End = struct {
    beam_pal: [32]u32, // 0..15 outside triangle, 16..31 inside triangle shadow
    text_pal: [4]u32,
    widths: [28]u16,
    // 9 vertices (v[8] == v[0]) for beam emission after `0x007e..0x0082` (+1 on v3.x, v4.x)
    tri_x: [9]i32,
    tri_y: [9]i32,

    // 8 precomputed radial starburst bitplanes (bitplane 4), static triangle shadow (bitplane 3),
    // real-time 3-bitplane beam buffer (bitplanes 0..2), and HIRES 640×256 sprite text layer.
    starburst: [8][SRC_W * SRC_H]u8,
    tri_mask: [SRC_W * SRC_H]u8,
    beam_layer: [SRC_W * SRC_H]u8,
    text_layer: [HIRES_W * SRC_H]u8,

    beams: [15]Beam,
    // Exact 4-word 68020 carry PRNG state (`15_part @ 0x06d8`)
    prng: [4]u16,
    star_idx: usize,
    vbl: u32,

    /// Exact 68020 PRNG (`15_part @ 0x06ba..0x06dc`).
    fn nextRand16(state: *[4]u16) u16 {
        var d0: u32 = state[0];
        var d1: u32 = state[1];
        var d2: u32 = state[2];
        var d3: u32 = state[3];

        d1 += d0;
        const c1: u32 = d1 >> 16;
        d1 &= 0xFFFF;

        d2 += d1 + c1;
        const c2: u32 = d2 >> 16;
        d2 &= 0xFFFF;

        d3 += d2 + c2;
        const c3: u32 = d3 >> 16;
        d3 &= 0xFFFF;

        d0 += d3 + c3;
        d0 &= 0xFFFF;

        state[0] = @intCast(d0);
        state[1] = @intCast(d1);
        state[2] = @intCast(d2);
        state[3] = @intCast(d3);
        return @intCast(d0);
    }

    pub fn init(self: *Part14End) void {
        for (0..32) |i| {
            const rgb = std.mem.readInt(u32, PAL_RAW[i * 4 ..][0..4], .little);
            self.beam_pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }
        for (0..4) |i| {
            const rgb = std.mem.readInt(u32, PAL_RAW[(32 + i) * 4 ..][0..4], .little);
            self.text_pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }
        for (0..28) |i| {
            self.widths[i] = std.mem.readInt(u16, WIDTHS_RAW[i * 2 ..][0..2], .little);
        }
        for (0..8) |i| {
            self.tri_x[i] = std.mem.readInt(i16, TRI_RAW[i * 4 ..][0..2], .little);
            self.tri_y[i] = std.mem.readInt(i16, TRI_RAW[i * 4 + 2 ..][0..2], .little);
        }
        self.tri_x[8] = self.tri_x[0];
        self.tri_y[8] = self.tri_y[0];

        // 1. Precompute exact 8 radial starburst frames (`15_part @ 0x4136..0x4152`, `0x0746..0x07ee`)
        //    using exact PRNG seed (`0x06d8`) and Blitter XOR fill (`0x3e10`).
        var init_prng = [4]u16{ 0xFDF6, 0xFEFF, 0xE803, 0xFE23 };
        for (0..8) |fr| {
            @memset(&self.starburst[fr], 0);
            for (0..240) |_| {
                const ang0_byte: i32 = @intCast(nextRand16(&init_prng) & 0x0FFE);
                const ang0_idx: i32 = ang0_byte >> 1;
                const r0: i32 = @intCast(nextRand16(&init_prng) % 200);
                const s0: i32 = fixed.sinQ8(ang0_idx);
                const c0: i32 = fixed.cosQ8(ang0_idx);

                const x0 = 160 + ((s0 * r0) >> 8);
                const y0 = 128 + ((c0 * r0) >> 8);
                const x1 = 160 + @divTrunc(s0 * r0, 136);
                const y1 = 128 + @divTrunc(c0 * r0, 136);

                const ang1_idx: i32 = ((ang0_byte + 0x24) & 0x0FFE) >> 1;
                const s1: i32 = fixed.sinQ8(ang1_idx);
                const c1: i32 = fixed.cosQ8(ang1_idx);

                const x2 = 160 + ((s1 * r0) >> 8);
                const y2 = 128 + ((c1 * r0) >> 8);
                const x3 = 160 + @divTrunc(s1 * r0, 136);
                const y3 = 128 + @divTrunc(c1 * r0, 136);

                // Exact vertex loop from `0x3cf2..0x3d1e`: (p0->p1), (p1->p3), (p2->p3), (p0->p2)
                const px = [4]i32{ x0, x1, x3, x2 };
                const py = [4]i32{ y0, y1, y3, y2 };
                fillPolyXor(&self.starburst[fr], &px, &py, 1);
            }
        }

        // 2. Rasterize static inverted Andromeda triangle into bitplane 3 (`0x024a..0x02ae`)
        //    BEFORE the `+1` nudge on vertices 3 and 4 (`0x007e..0x0082`).
        @memset(&self.tri_mask, 0);
        fillPolyXor(&self.tri_mask, self.tri_x[0..8], self.tri_y[0..8], 1);

        // Exact `0x007e: addq.w #1, $3e6a(a5)` and `0x0082: addq.w #1, $3e6e(a5)`
        self.tri_x[3] += 1;
        self.tri_x[4] += 1;

        // 3. Stamp exact HIRES 640×256 sprite text lines (`0x3f16..0x40ec`):
        //    VSTART = $64 (100 - 44 = y 56), 5 lines spaced by 24px:
        //      line 0: "   " (y=56), line 1: "nexus 7" (y=80), line 2: "   " (y=104),
        //      line 3: "andromeda" (y=128), line 4: "in mcmxciv" (y=152)
        @memset(&self.text_layer, 0);
        self.drawTextLine("nexus 7", 80);
        self.drawTextLine("andromeda", 128);
        self.drawTextLine("in mcmxciv", 152);

        self.prng = init_prng;
        self.reset();
    }

    pub fn reset(self: *Part14End) void {
        self.vbl = 0;
        self.star_idx = 0;
        self.beams = @splat(Beam{});
        @memset(&self.beam_layer, 0);
    }

    fn drawTextLine(self: *Part14End, line: []const u8, base_y: usize) void {
        // Exact centering & metrics from `0x3fa8..0x4040`:
        // space = 16 HIRES px (`$10`), inter-char gap = 4 HIRES px, centered in 640px
        var total_w: usize = 0;
        for (line) |ch| {
            if (ch == ' ') {
                total_w += 16;
            } else if (std.mem.indexOfScalar(u8, ALPHA, ch)) |ci| {
                total_w += self.widths[ci] + 4;
            }
        }
        if (total_w >= 4) total_w -= 4;
        var pen_x: usize = if (HIRES_W > total_w) (HIRES_W - total_w) / 2 else 0;

        for (line) |ch| {
            if (ch == ' ') {
                pen_x += 16;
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

    fn fillPolyXor(dst: *[SRC_W * SRC_H]u8, pts_x: []const i32, pts_y: []const i32, mask_bit: u8) void {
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
                        row[x] ^= mask_bit;
                    }
                }
            }
        }
    }

    pub fn stepVbl(self: *Part14End) void {
        self.vbl += 1;
        // Exact countdown 7..0 cycling of 8 starburst frames (`0x021c..0x0248`)
        self.star_idx = if (self.star_idx == 0) 7 else self.star_idx - 1;

        @memset(&self.beam_layer, 0);

        // Exact 15 shooting volumetric beams (`15_part @ 0x03e8..0x053a`)
        const ox: i32 = 160; // $05da
        const oy: i32 = 123; // $05dc
        for (&self.beams) |*b| {
            b.life -= 1;
            if (b.life < 0) {
                b.life = @intCast((nextRand16(&self.prng) & 0xFF) + 1);
                var p: u16 = 0;
                while (p == 0) {
                    p = nextRand16(&self.prng) & 3;
                }
                b.plane_bit = @as(u8, 1) << @as(u3, @intCast(p - 1));
                const e_slot = (nextRand16(&self.prng) % 48) >> 1;
                b.edge = EDGE_TABLE[e_slot];
                b.t0 = @intCast(nextRand16(&self.prng) & 0x7F);
                b.age = 0;
            }

            if (b.age >= WIDTH_TABLE.len) {
                b.life = 0;
                continue;
            }
            const wp = WIDTH_TABLE[b.age];
            const t_hi: i32 = @as(i32, wp.hi) + @as(i32, b.t0);
            const t_lo: i32 = @as(i32, wp.lo) + @as(i32, b.t0);
            // Unsigned `< 128` check (`cmpi.w #$80, d4; bcs.b`)
            if (t_hi < 0 or t_hi >= 128 or t_lo < 0 or t_lo >= 128) {
                b.life = 0;
                continue;
            }

            if (t_hi != t_lo) {
                const e = @as(usize, b.edge);
                const vx0 = self.tri_x[e];
                const vy0 = self.tri_y[e];
                const dx_e = self.tri_x[e + 1] - vx0;
                const dy_e = self.tri_y[e + 1] - vy0;

                const px_hi = vx0 + ((dx_e * t_hi) >> 7);
                const py_hi = vy0 + ((dy_e * t_hi) >> 7);
                const px_lo = vx0 + ((dx_e * t_lo) >> 7);
                const py_lo = vy0 + ((dy_e * t_lo) >> 7);

                // Project both rays outward from `(160, 123)` far past the `320×256` border;
                // scanline-clipping the convex ray quad to `[0..319]×[0..255]` is identical to
                // `0x05e0..0x0642` + right-edge closure `0x04ee..0x051c`.
                const fx_hi = ox + (px_hi - ox) * 32;
                const fy_hi = oy + (py_hi - oy) * 32;
                const fx_lo = ox + (px_lo - ox) * 32;
                const fy_lo = oy + (py_lo - oy) * 32;

                const qx = [4]i32{ px_lo, px_hi, fx_hi, fx_lo };
                const qy = [4]i32{ py_lo, py_hi, fy_hi, fy_lo };
                fillPolyXor(&self.beam_layer, &qx, &qy, b.plane_bit);
            }

            b.t0 += 2;
            b.age += 1;
        }
    }

    /// Exact fade from pure `#ffffff` white (`15_part @ 0x01ce..0x021a`):
    /// `out = ((target - 255) * step) / 10 + 255`.
    inline fn fadeFromWhite(target: u32, step: i32) u32 {
        if (step >= 10) return target;
        const tr: i32 = @intCast((target >> 16) & 0xFF);
        const tg: i32 = @intCast((target >> 8) & 0xFF);
        const tb: i32 = @intCast(target & 0xFF);
        const r: u32 = @intCast(@divTrunc((tr - 255) * step, 10) + 255);
        const g: u32 = @intCast(@divTrunc((tg - 255) * step, 10) + 255);
        const b: u32 = @intCast(@divTrunc((tb - 255) * step, 10) + 255);
        return 0xFF00_0000 | (r << 16) | (g << 8) | b;
    }

    pub fn render(self: *const Part14End, out_fb: []u32, width: usize, height: usize) void {
        const fade_step: i32 = if (self.vbl < FADE_STEPS.len) FADE_STEPS[self.vbl] else 10;

        var pal32: [32]u32 = undefined;
        for (0..32) |i| pal32[i] = fadeFromWhite(self.beam_pal[i], fade_step);
        var tpal4: [4]u32 = undefined;
        for (0..4) |i| tpal4[i] = fadeFromWhite(self.text_pal[i], fade_step);

        const bg_star = &self.starburst[self.star_idx];

        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const row_off = sy * SRC_W;
            const hrow_off = sy * HIRES_W;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            for (0..width) |dx| {
                const hx = (dx * HIRES_W) / width;
                const tv = self.text_layer[hrow_off + hx];
                if (tv != 0) {
                    dst_row[dx] = tpal4[tv & 3];
                    continue;
                }
                const sx = (dx * SRC_W) / width;
                const off = row_off + sx;
                // Exact Copper bitplane interleaving (`15_part @ 0x5984..0x5a00`):
                //   bit 4 = tri_mask (0=bright blue 0..15, 1=50% shadow 16..31)
                //   bits 3..1 = 3-bitplane beam_layer (0..7)
                //   bit 0 = 8-frame starburst bit (0..1)
                const col_idx: usize = (@as(usize, self.tri_mask[off]) << 4) |
                    (@as(usize, self.beam_layer[off] & 7) << 1) |
                    @as(usize, bg_star[off] & 1);
                dst_row[dx] = pal32[col_idx];
            }
        }
    }
};

test "Part14End fades from white into electric-blue beams with dark triangle shadow and HIRES text" {
    const allocator = std.testing.allocator;
    const p14 = try allocator.create(Part14End);
    defer allocator.destroy(p14);
    p14.init();

    const fb = try allocator.alloc(u32, SRC_W * SRC_H);
    defer allocator.free(fb);

    // Frame 0: pure white fade-in start (`FADE_STEPS[0] == 0`)
    p14.render(fb, SRC_W, SRC_H);
    try std.testing.expectEqual(@as(u32, 0xFFFF_FFFF), fb[0]);

    for (0..40) |_| p14.stepVbl();
    p14.render(fb, SRC_W, SRC_H);

    // Must have electric-blue beam pixels (blue channel >> red channel) and crisp white/grey text
    var blue_px: usize = 0;
    var text_px: usize = 0;
    for (fb) |px| {
        const r = (px >> 16) & 0xFF;
        const b = px & 0xFF;
        if (b > r + 16) blue_px += 1;
        if (r > 0x80 and b > 0x80) text_px += 1;
    }
    try std.testing.expect(blue_px > 2000);
    try std.testing.expect(text_px > 1000);
}
