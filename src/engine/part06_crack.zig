//! Exact reverse-engineered Zig port of Nexus 7 Part 6 (Stage 07/18: Jagged Crack Shutter,
//! `11_part_0a16c6.bin`, song positions `0x0C:22` .. `0x0C:3B`):
//!   - Tears the 320x256 starry nebula background open along the exact 8-segment
//!     jagged vertical crack (`0x042c`: `(160,0)..(158,256)`)
//!   - Two separating jagged doors slide apart over 171 frames (`progress = 0..510`
//!     step `+3`, opening half-width `progress >> 3` = `0..63` LoRes px per side)
//!   - 18 volumetric light beams (`0x0d54..0x1006`, 9 on left crack edge, 9 on right)
//!     projected from behind the crack at `(160, 128)` to the screen border and XOR-filled
//!     into 3 additive light bitplanes (`BPL5..7`, binary weights `+0x10, +0x20, +0x40`)
//!     using the exact 64-entry pulsing/strobing width LUT (`0x0450`) and 4-word PRNG (`0x1008`)
//!   - Exact 32-color 7-bitplane AGA palette (`0x1108`, `#dddddd` crack base with `#ffffff`
//!     beams and 8 brightness tiers across the nebula doors) fading smoothly to pure `#ffffff`
//!     white (`0x120a..0x12ea`) directly into Stage 08 (Volumetric Light Beams).

const std = @import("std");

const BG_PIXELS = @embedFile("part04_bg.bin");
const PALETTE_BYTES = @embedFile("part06_palette.bin");

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;
const BUF_W: usize = 336; // 21 words = 336 px (`$000..$14f`); visible 320px is x_buf = 16..335
const BUF_X_OFF: usize = 16;

/// Exact 9 jagged crack vertices from `11_part_0a16c6.bin` @ `0x042c`.
const CRACK_PTS = [9][2]i32{
    .{ 160, 0 },
    .{ 190, 32 },
    .{ 158, 64 },
    .{ 147, 96 },
    .{ 166, 128 },
    .{ 180, 160 },
    .{ 146, 192 },
    .{ 139, 224 },
    .{ 158, 256 },
};

/// Exact 64-entry pulsing/strobing beam half-width table from `11_part_0a16c6.bin` @ `0x0450`.
const BEAM_WIDTH_LUT = [64][2]i16{
    .{ 0, 0 },     .{ -2, 2 },   .{ -4, 4 },   .{ -6, 6 },   .{ -8, 8 },   .{ -10, 10 }, .{ -12, 12 }, .{ -14, 14 },
    .{ -15, 15 },  .{ -16, 16 }, .{ -16, 17 }, .{ -17, 18 }, .{ -17, 18 }, .{ -17, 18 }, .{ -16, 17 }, .{ -15, 16 },
    .{ -14, 15 },  .{ -12, 13 }, .{ -10, 12 }, .{ -8, 10 },  .{ 0, 0 },    .{ 0, 0 },    .{ 0, 0 },    .{ -10, 10 },
    .{ 0, 0 },     .{ 0, 0 },    .{ 0, 0 },    .{ -12, 12 }, .{ 0, 0 },    .{ 0, 0 },    .{ 0, 0 },    .{ -14, 14 },
    .{ 0, 0 },     .{ 0, 0 },    .{ 0, 0 },    .{ -16, 16 }, .{ -18, 18 }, .{ -23, 23 }, .{ -24, 24 }, .{ -25, 25 },
    .{ -25, 25 },  .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 },
    .{ -25, 25 },  .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 },
    .{ -25, 25 },  .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 }, .{ -25, 25 },
};

const TARGET_PAL: [32]u32 = blk: {
    var arr: [32]u32 = undefined;
    for (0..32) |i| {
        arr[i] = std.mem.readInt(u32, PALETTE_BYTES[i * 4 ..][0..4], .little);
    }
    break :blk arr;
};

const LightBeam = struct {
    life: i16 = 0,
    plane: u8 = 0, // 0, 1, or 2 (BPL5, BPL6, BPL7 -> additive weights 1, 2, 4)
    seg_idx: u8 = 0, // 0..7
    phase: i16 = 0, // 0..127 along segment
    age: u16 = 0, // index into BEAM_WIDTH_LUT
};

pub const Part06Crack = struct {
    crack_x: [SRC_H]i32,
    edge_buf: [3][SRC_H * BUF_W]u8,
    beam_mask: [SRC_W * SRC_H]u8,
    canvas: [SRC_W * SRC_H]u32,
    beams: [18]LightBeam,

    progress: i32 = 0, // 0..510 step +3 (`$1ca`)
    prng: [4]u16 = .{ 0x20F6, 0xFEFF, 0x8903, 0xFE23 }, // exact seed @ `0x1028`
    live_pal: [32]u32 = undefined,

    pub fn init(self: *Part06Crack) void {
        for (0..8) |seg| {
            const x0 = CRACK_PTS[seg][0];
            const y0 = CRACK_PTS[seg][1];
            const x1 = CRACK_PTS[seg + 1][0];
            const y1 = CRACK_PTS[seg + 1][1];
            const dy = y1 - y0;
            for (0..@as(usize, @intCast(dy))) |k| {
                const y: usize = @intCast(y0 + @as(i32, @intCast(k)));
                if (y < SRC_H) {
                    self.crack_x[y] = x0 + @divTrunc((x1 - x0) * @as(i32, @intCast(k)), dy);
                }
            }
        }
        self.reset();
    }

    pub fn reset(self: *Part06Crack) void {
        self.progress = 0;
        self.prng = .{ 0x20F6, 0xFEFF, 0x8903, 0xFE23 };
        @memset(&self.beams, LightBeam{});
        @memset(&self.edge_buf, @splat(0));
        @memset(&self.beam_mask, 0);
        @memset(&self.canvas, 0xFF00_0000);
        self.updatePalette();
    }

    /// Exact 4-word add-with-carry PRNG from `11_part_0a16c6.bin` @ `0x1008..0x1026`.
    fn nextRand(self: *Part06Crack) u16 {
        var d0: u32 = self.prng[0];
        var d1: u32 = self.prng[1];
        var d2: u32 = self.prng[2];
        var d3: u32 = self.prng[3];
        var s = d1 + d0;
        d1 = s & 0xFFFF;
        var x = s >> 16;
        s = d2 + d1 + x;
        d2 = s & 0xFFFF;
        x = s >> 16;
        s = d3 + d2 + x;
        d3 = s & 0xFFFF;
        x = s >> 16;
        s = d0 + d3 + x;
        d0 = s & 0xFFFF;
        self.prng = .{ @truncate(d0), @truncate(d1), @truncate(d2), @truncate(d3) };
        return @truncate(d0);
    }

    /// Exact `11_part @ 0x0efe..0x0f60`: casts ray from `(160, 128)` through `(px, py)`
    /// to the `[0..335] × [0..255]` beam-buffer boundary.
    fn castRayToBorder(px: i32, py: i32) [2]i32 {
        const ox: i32 = 160;
        const oy: i32 = 128;
        const dx = px - ox;
        const dy = py - oy;

        var qx: i32 = undefined;
        var qy: i32 = undefined;

        if (dy == 0) {
            qy = oy;
            if (dx < 0) {
                qx = 0;
            } else if (dx > 0) {
                qx = 0x14F;
            } else {
                qx = ox;
            }
            return .{ qx, qy };
        } else if (dy < 0) {
            qx = ox + @divTrunc(dx * oy, -dy);
            qy = 0;
        } else {
            qx = ox + @divTrunc(dx * (255 - oy), dy);
            qy = 255;
        }

        if (qx < 0) {
            const dx2 = qx - ox;
            const dy2 = qy - oy;
            qy = oy + @divTrunc(dy2 * ox, -dx2);
            qx = 0;
        } else if (qx > 0x14F) {
            const dx2 = qx - ox;
            const dy2 = qy - oy;
            qy = oy + @divTrunc(dy2 * (0x14F - ox), dx2);
            qx = 0x14F;
        }
        return .{ std.math.clamp(qx, 0, 0x14F), std.math.clamp(qy, 0, 255) };
    }

    /// Exact `11_part @ 0x0f6c..0x0fd4` XOR-edge plotter (`y` in `[min_y, max_y)`).
    fn plotXorEdge(self: *Part06Crack, plane: usize, x0_in: i32, y0_in: i32, x1_in: i32, y1_in: i32) void {
        var x0 = std.math.clamp(x0_in, 0, @as(i32, BUF_W - 1));
        var y0 = std.math.clamp(y0_in, 0, @as(i32, SRC_H - 1));
        var x1 = std.math.clamp(x1_in, 0, @as(i32, BUF_W - 1));
        var y1 = std.math.clamp(y1_in, 0, @as(i32, SRC_H - 1));

        if (y0 > y1) {
            std.mem.swap(i32, &x0, &x1);
            std.mem.swap(i32, &y0, &y1);
        }
        const dy = y1 - y0;
        if (dy <= 0) return;

        const step_fp: i32 = @divTrunc((x1 - x0) << 16, dy);
        var x_fp: i32 = x0 << 16;
        var y = y0;
        while (y < y1) : (y += 1) {
            x_fp +%= step_fp;
            const xi = std.math.clamp(x_fp >> 16, 0, @as(i32, BUF_W - 1));
            self.edge_buf[plane][@as(usize, @intCast(y)) * BUF_W + @as(usize, @intCast(xi))] ^= 1;
        }
    }

    /// Exact `11_part @ 0x0fd6..0x1006` right-border vertical XOR closer at `x = 335`.
    fn plotRightBorderEdge(self: *Part06Crack, plane: usize, y0_in: i32, y1_in: i32) void {
        var y0 = std.math.clamp(y0_in, 0, @as(i32, SRC_H - 1));
        var y1 = std.math.clamp(y1_in, 0, @as(i32, SRC_H - 1));
        if (y0 > y1) std.mem.swap(i32, &y0, &y1);
        var y = y0;
        while (y < y1) : (y += 1) {
            self.edge_buf[plane][@as(usize, @intCast(y)) * BUF_W + (BUF_W - 1)] ^= 1;
        }
    }

    /// Advances all 18 volumetric light beams and XOR-fills the 3 light bitplanes (`0x0d54..0x10bc`).
    fn stepBeams(self: *Part06Crack) void {
        @memset(&self.edge_buf, @splat(0));

        const left_off: i32 = -(self.progress >> 3) + 15; // `0x0da6..0x0db2`
        const right_off: i32 = (self.progress >> 3) + 17; // `0x0dbe..0x0dc8`

        for (&self.beams, 0..) |*bm, idx| {
            const x_off = if (idx < 9) left_off else right_off;

            bm.life -= 1;
            if (bm.life < 0) {
                bm.life = @intCast((self.nextRand() & 0xFF) + 1);
                var p: u16 = 0;
                while (p == 0) {
                    p = self.nextRand() & 3;
                }
                bm.plane = @intCast(p - 1);
                bm.seg_idx = @intCast(self.nextRand() & 7);
                bm.phase = @intCast(self.nextRand() & 0x7F);
                bm.age = 0;
            }

            const p0 = CRACK_PTS[bm.seg_idx];
            const p1 = CRACK_PTS[bm.seg_idx + 1];
            const lut = BEAM_WIDTH_LUT[@min(bm.age, 63)];
            const t_hi: i32 = @as(i32, bm.phase) + @as(i32, lut[1]);
            const t_lo: i32 = @as(i32, bm.phase) + @as(i32, lut[0]);

            if (t_hi < 0 or t_hi >= 128 or t_lo < 0 or t_lo >= 128) {
                bm.life = 0;
                continue;
            }

            if (t_hi != t_lo) {
                const seg_dx = p1[0] - p0[0];
                const seg_dy = p1[1] - p0[1];
                const p_hi_x = p0[0] + ((seg_dx * t_hi) >> 7) + x_off;
                const p_hi_y = p0[1] + ((seg_dy * t_hi) >> 7);
                const p_lo_x = p0[0] + ((seg_dx * t_lo) >> 7) + x_off;
                const p_lo_y = p0[1] + ((seg_dy * t_lo) >> 7);

                const q_hi = castRayToBorder(p_hi_x, p_hi_y);
                const q_lo = castRayToBorder(p_lo_x, p_lo_y);

                const pl: usize = bm.plane;
                self.plotXorEdge(pl, p_lo_x, p_lo_y, p_hi_x, p_hi_y);
                self.plotXorEdge(pl, p_hi_x, p_hi_y, q_hi[0], q_hi[1]);
                self.plotXorEdge(pl, q_lo[0], q_lo[1], p_lo_x, p_lo_y);
                if (q_lo[0] == 0x14F or q_hi[0] == 0x14F) {
                    self.plotRightBorderEdge(pl, q_lo[1], q_hi[1]);
                }
            }

            bm.phase += 2;
            bm.age += 1;
        }

        // Exact Amiga Blitter descending exclusive XOR fill (`BLTCON1 = $0012`, `0x1090`)
        // across all 3 beam planes, extracting the visible 320px window (`x_buf = 16..335`).
        @memset(&self.beam_mask, 0);
        for (0..3) |pl| {
            const bit: u8 = @as(u8, 1) << @intCast(pl);
            for (0..SRC_H) |y| {
                const e_row = self.edge_buf[pl][y * BUF_W ..][0..BUF_W];
                const m_row = self.beam_mask[y * SRC_W ..][0..SRC_W];
                var fill: u8 = 0;
                var x: usize = BUF_W;
                while (x > 0) {
                    x -= 1;
                    const e = e_row[x];
                    const filled = fill;
                    fill ^= e;
                    if (filled != 0 and x >= BUF_X_OFF) {
                        m_row[x - BUF_X_OFF] |= bit;
                    }
                }
            }
        }
    }

    /// Advances Part 6 by one 50Hz PAL VBL (`0188..01ba` in `11_part_0a16c6.bin`).
    pub fn stepVbl(self: *Part06Crack) void {
        self.stepBeams();
        self.updatePalette();
        if (self.progress < 0x1FE) {
            self.progress = @min(0x1FE, self.progress + 3);
        }
    }

    /// Replicates `120a..12ea`: smoothly fades all 32 base AGA colors toward `#ffffff` white.
    fn updatePalette(self: *Part06Crack) void {
        var t: i32 = @divTrunc(self.progress * 0x9E, 0x1FE) - 0x1E;
        if (t < 0) t = 0;
        const d0: i32 = 128 - @min(128, t); // 128 = full color, 0 = pure #ffffff

        for (0..32) |i| {
            const c = TARGET_PAL[i];
            const cr: i32 = @intCast((c >> 16) & 0xFF);
            const cg: i32 = @intCast((c >> 8) & 0xFF);
            const cb: i32 = @intCast(c & 0xFF);
            const r: u32 = @intCast(std.math.clamp((((cr - 255) * d0) >> 7) + 255, 0, 255));
            const g: u32 = @intCast(std.math.clamp((((cg - 255) * d0) >> 7) + 255, 0, 255));
            const b: u32 = @intCast(std.math.clamp((((cb - 255) * d0) >> 7) + 255, 0, 255));
            self.live_pal[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
        }
    }

    pub fn render(self: *Part06Crack, out_fb: []u32, width: usize, height: usize) void {
        // Exact LoRes opening half-width (`11_part @ 0x0244..0x0268` / `0x0da6..0x0dc8`):
        // `progress >> 3` = `0..63` LoRes px per side.
        const sep: i32 = self.progress >> 3;

        for (0..SRC_H) |y| {
            const cx = self.crack_x[y];
            const left_edge = cx - sep;
            const right_edge = cx + sep;
            const bg_row = BG_PIXELS[y * SRC_W ..][0..SRC_W];
            const bm_row = self.beam_mask[y * SRC_W ..][0..SRC_W];
            const dst_row = self.canvas[y * SRC_W ..][0..SRC_W];

            for (0..SRC_W) |x_u| {
                const x: i32 = @intCast(x_u);
                const bm: usize = bm_row[x_u];
                const bank: usize = bm >> 1; // 0..3 (planes 1 & 2)
                const b0: usize = bm & 1; // 0..1 (plane 0)

                if (x < left_edge) {
                    const sx = x + sep;
                    const bg: usize = if (sx >= 0 and sx < @as(i32, SRC_W)) bg_row[@intCast(sx)] else 2;
                    const slot: usize = if (bg >= 1 and bg <= 3) bg - 1 else 1;
                    dst_row[x_u] = self.live_pal[bank * 8 + b0 * 3 + slot];
                } else if (x > right_edge) {
                    const sx = x - sep;
                    const bg: usize = if (sx >= 0 and sx < @as(i32, SRC_W)) bg_row[@intCast(sx)] else 2;
                    const slot: usize = if (bg >= 1 and bg <= 3) bg - 1 else 1;
                    dst_row[x_u] = self.live_pal[bank * 8 + b0 * 3 + slot];
                } else {
                    // Widening jagged crack (`#dddddd` base, `#ffffff` where lit by volumetric rays)
                    dst_row[x_u] = self.live_pal[bank * 8 + 6 + b0];
                }
            }
        }

        // Present 320x256 edge-to-edge onto output framebuffer
        const step_x: u32 = @intCast((SRC_W << 16) / @max(width, 1));
        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const src_row = self.canvas[sy * SRC_W ..][0..SRC_W];
            const out_row = out_fb[dy * width ..][0..width];
            var sx_fp: u32 = 0;
            for (0..width) |dx| {
                out_row[dx] = src_row[sx_fp >> 16];
                sx_fp +%= step_x;
            }
        }
    }
};

test "Part06Crack renders volumetric light beams through jagged crack to full white flash" {
    const allocator = std.testing.allocator;
    const p6 = try allocator.create(Part06Crack);
    defer allocator.destroy(p6);
    p6.init();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    for (0..25) |_| p6.stepVbl();
    p6.render(fb, 320, 256);

    // Volumetric rays must illuminate pixels across the nebula doors
    var beam_px: usize = 0;
    for (p6.beam_mask) |bm| {
        if (bm != 0) beam_px += 1;
    }
    try std.testing.expect(beam_px > 2_000);

    // At completion (171 VBLs), entire screen fades to pure white
    for (0..150) |_| p6.stepVbl();
    p6.render(fb, 320, 256);
    try std.testing.expectEqual(@as(u32, 0xFFFF_FFFF), fb[0]);
}
