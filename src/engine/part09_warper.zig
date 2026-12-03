//! Nexus 7 — Part 9 (Stage 11/18): 16-Frame Motion-Blurred Bicubic Texture Warper
//! (`10a_part_08b166.bin`, sync `$13:16` – `$17:3F`)
//!
//! Reverse-engineered verbatim from `10a_part_08b166.bin`:
//!   - Embeds the exact `256×256` pre-shifted RGB12 texture (`10a_part + 0x0d08`)
//!     and the exact `128×32×2bpp` HIRES `"MOTION / BLUR"` sprite (`10a_part + 0x08bc`)
//!   - 50Hz VBL IRQ (`0x0070..0x01f8`):
//!     - Starts at `$13:16` (`70` VBLs before `$14:00` turns on the Copper display)
//!     - Advances 8 sinusoidal corner phases via the exact 8-segment velocity table (`0x0126`)
//!     - Runs the late shrink (`scale: 256 -> 176`), spin (`rot_angle += 8`), and bottom-up
//!       texture dissolve (`0x00003000` -> `#000033`) starting at `vbl >= 0x5B0`
//!     - Animates the `"MOTION / BLUR"` HIRES sprite quadratic slide-in/out (`0x01a6..0x01f8`)
//!   - Main loop (`0x0042..0x05b0`):
//!     - Renders the exact 12-point bicubic Hermite patch (`0x0242..0x058c`) over a `64×128`
//!       Copper chunky grid at stock A1200 cadence (1 frame per 4 VBLs = 12.5 Hz, so the
//!       70-VBL `$13:16..$14:00` pre-warm fills all 16 ring-buffer slots before display-on)
//!     - Applies the exact 16-frame rolling box filter and 12-bit AGA Copper quantization
//!     - Displays centered `256×256` (`DIWSTRT=$2ca1`, `DIWSTOP=$2ca1`, `BPLCON3=$e0a0`
//!       `BRDRBLNK`) with 32px pure-black borders on left (`0..31`) and right (`288..319`)

const std = @import("std");
const fixed = @import("fixed.zig");

const TEX_RAW = @embedFile("part09_texture.bin"); // 256*256 u32 LE
const SPRITE_DATA = @embedFile("part09_sprites.bin"); // 128*32 u8 indices (0..3)

pub const GRID_W: usize = 64;
pub const GRID_H: usize = 128;
const GRID_N: usize = GRID_W * GRID_H;
const RING_LEN: usize = 16;

const SPR_W: usize = 128;
const SPR_H: usize = 32;
const SPR_Y0: i32 = 214; // VSTART = $102 - $2c = 214

// Exact 3-color AGA sprite palette from `10a_part @ 0x0ce8..0x0d04`:
//   color 1: hi $eee, lo $bbb -> #EBEBEB
//   color 2: hi $888, lo $fff -> #8F8F8F
//   color 3: hi $000, lo $000 -> #000000
const SPR_PAL = [4]u32{
    0x0000_0000,
    0xFFEB_EBEB,
    0xFF8F_8F8F,
    0xFF00_0000,
};

// Exact 8-channel phase velocity schedule from `10a_part @ 0x0126..0x01a6`
const PHASE_VELS = [8][8]i16{
    .{ -5, -2, 4, -3, -2, 1, -3, 2 },
    .{ 8, 13, 8, 5, 5, 9, 4, 12 },
    .{ 8, 13, 8, 5, 5, 9, 4, 12 },
    .{ 6, 7, -2, 5, -10, 8, 4, -9 },
    .{ 10, 2, -4, 8, -2, 2, -5, -8 },
    .{ 4, -3, 2, 12, -9, 9, -12, 2 },
    .{ 4, -3, 2, 12, -9, 9, -12, 2 },
    .{ 0, 0, 0, 0, 0, 0, 0, 0 },
};

// Exact initial 12 control points from `10a_part @ 0x07be..0x07ed`
const INIT_CTRL = [12][2]i16{
    .{ 128, -128 },  // p[0]  top-left X tangent
    .{ -128, -128 }, // p[1]  top-left corner (animated)
    .{ -128, 128 },  // p[2]  top-left Y tangent
    .{ 128, 127 },   // p[3]  bottom-left X tangent
    .{ -128, 127 },  // p[4]  bottom-left corner (animated)
    .{ -128, 383 },  // p[5]  bottom-left Y tangent
    .{ 383, 127 },   // p[6]  bottom-right X tangent
    .{ 127, 127 },   // p[7]  bottom-right corner (animated)
    .{ 127, 383 },   // p[8]  bottom-right Y tangent
    .{ 383, -128 },  // p[9]  top-right X tangent
    .{ 127, -128 },  // p[10] top-right corner (animated)
    .{ 127, 128 },   // p[11] top-right Y tangent
};

const CubicFD = struct {
    f: i32,
    df: i32,
    d2f: i32,
    d3f: i32,

    inline fn step(self: *CubicFD) void {
        self.f +%= self.df;
        self.df +%= self.d2f;
        self.d2f +%= self.d3f;
    }
};

const Lerp16 = struct {
    val: i32,
    step_val: i32,

    inline fn step(self: *Lerp16) void {
        self.val +%= self.step_val;
    }
};

/// Exact `10a_part @ 0x02f4..0x033a` forward-difference cubic setup for 64 steps.
inline fn initCubic64(d0_in: i32, d1_in: i32, d2_in: i32, d4_in: i32) CubicFD {
    const d3 = d0_in;
    const sum = d0_in + d1_in + d2_in;
    const a = sum - 3 * d4_in;
    const b = -(d1_in + sum - 4 * d4_in);
    const c = d1_in - d3;

    const a_s = a << 6;
    const b_s = b << 12;
    const c_s = c << 18;
    const d3f = a_s * 6;
    return .{
        .f = d3 << 24,
        .df = c_s +% b_s +% a_s,
        .d2f = (b_s << 1) +% d3f,
        .d3f = d3f,
    };
}

/// Exact `10a_part @ 0x048a..0x04c8` / `0x0518..0x0552` forward-difference cubic setup for 128 steps.
inline fn initCubic128(d0_in: i32, d1_in: i32, d2_in: i32, d4_in: i32) CubicFD {
    const d3 = d0_in;
    const sum = d0_in + d1_in + d2_in;
    const a = sum - 3 * d4_in;
    const b = -(d1_in + sum - 4 * d4_in);
    const c = d1_in - d3;

    const a_s = a << 3;
    const b_s = b << 10;
    const c_s = c << 17;
    const d3f = a_s * 6;
    return .{
        .f = d3 << 24,
        .df = c_s +% b_s +% a_s,
        .d2f = (b_s << 1) +% d3f,
        .d3f = d3f,
    };
}

inline fn initTangentLerp64(t_start: i32, t_end: i32) Lerp16 {
    return .{
        .val = t_start << 16,
        .step_val = ((t_end - t_start) << 16) >> 6,
    };
}

pub const Part09Warper = struct {
    // Working copy of 256x256 texture (dissolved bottom-up to dark blue at the end of Part 9)
    tex_r: [65536]u8,
    tex_g: [65536]u8,
    tex_b: [65536]u8,

    // Exact 16-frame rolling box-filter motion blur state
    ring_r: [RING_LEN][GRID_N]u8,
    ring_g: [RING_LEN][GRID_N]u8,
    ring_b: [RING_LEN][GRID_N]u8,
    sum_r: [GRID_N]u16,
    sum_g: [GRID_N]u16,
    sum_b: [GRID_N]u16,
    frame_rgb: [GRID_N]u32,

    ring_slot: usize = 0,
    vbl: u32 = 0,
    v_rem: i32 = 0x716, // `$7b8` countdown from 1814
    phases: [8]i16 = .{ -1024, -1024, -1024, 1024, 1024, 1024, 1024, -1024 },
    rot_angle: i32 = 0, // `$7ba`
    scale: i32 = 256, // `$7bc`
    dissolve_row: usize = 256,
    display_on: bool = false,
    spr_visible: bool = false,
    spr_hx: i32 = -512,

    pub fn init(self: *Part09Warper) void {
        self.reset();
    }

    pub fn reset(self: *Part09Warper) void {
        // Unpack exact 10a_part pre-shifted RGB12 words (`0x0d08`):
        // In 0x057a: `and.l #$0f0f00f0, d4; move.w d4, d5; swap d4; or.w d4, d5`
        // Each pixel contributes R=(w>>20)&0xF, B=(w>>12)&0xF, G=w&0xF so summing 16
        // frames yields 4-bit channels in `(sum >> 4) & 0xF`.
        for (0..65536) |i| {
            const w = std.mem.readInt(u32, TEX_RAW[i * 4 ..][0..4], .little);
            self.tex_r[i] = @truncate((w >> 20) & 0x0F);
            self.tex_b[i] = @truncate((w >> 12) & 0x0F);
            self.tex_g[i] = @truncate(w & 0x0F);
        }
        @memset(&self.ring_r, @splat(0));
        @memset(&self.ring_g, @splat(0));
        @memset(&self.ring_b, @splat(0));
        @memset(&self.sum_r, 0);
        @memset(&self.sum_g, 0);
        @memset(&self.sum_b, 0);
        @memset(&self.frame_rgb, 0xFF00_0000);

        self.ring_slot = 0;
        self.vbl = 0;
        self.v_rem = 0x716;
        self.phases = .{ -1024, -1024, -1024, 1024, 1024, 1024, 1024, -1024 };
        self.rot_angle = 0;
        self.scale = 256;
        self.dissolve_row = 256;
        self.display_on = false;
        self.spr_visible = false;
        self.spr_hx = -512;
    }

    /// Runs one exact `10a_part @ 0x0242..0x058c` bicubic Hermite frame into the 16-frame ring.
    fn renderWarperFrame(self: *Part09Warper) void {
        // 1. Update the 4 animated corner control points (`0x0242..0x02a2`, amp = 50 = 0x32)
        var ctrl = INIT_CTRL;
        const amp: i32 = 50;
        const corner_idx = [4]usize{ 1, 4, 7, 10 };
        const corner_base = [4][2]i32{
            .{ -128 + amp, -128 + amp }, // moveq #$80, d3; add #50
            .{ -128 + amp, 127 - amp },  // moveq #$80, d3; add #50; moveq #$7f, d4; sub #50
            .{ 127 - amp, 127 - amp },   // moveq #$7f, d3; sub #50; moveq #$7f, d4; sub #50
            .{ 127 - amp, -128 + amp },  // moveq #$7f, d3; sub #50; moveq #$80, d4; add #50
        };

        for (0..4) |ci| {
            const p0: i32 = @intCast((@as(usize, @intCast(@as(u16, @bitCast(self.phases[ci * 2])))) >> 1) & 0x7FF);
            const p1: i32 = @intCast((@as(usize, @intCast(@as(u16, @bitCast(self.phases[ci * 2 + 1])))) >> 1) & 0x7FF);
            const s0: i32 = fixed.sinQ8(p0);
            const s1: i32 = fixed.sinQ8(p1);
            ctrl[corner_idx[ci]][0] = @intCast(corner_base[ci][0] + ((s0 * amp) >> 8));
            ctrl[corner_idx[ci]][1] = @intCast(corner_base[ci][1] + ((s1 * amp) >> 8));
        }

        // 2. Rotate & scale all 12 control points (`0x02a4..0x02f2`)
        const ra: i32 = (self.rot_angle >> 1) & 0x7FF;
        const sin_r: i32 = fixed.sinQ8(ra);
        const cos_r: i32 = fixed.cosQ8(ra);
        const sc: i32 = self.scale;

        var q: [12][2]i32 = undefined;
        for (0..12) |i| {
            const px: i32 = ctrl[i][0];
            const py: i32 = ctrl[i][1];
            const rx = (px * cos_r - py * sin_r) >> 8;
            const ry = (px * sin_r + py * cos_r) >> 8;
            q[i][0] = ((rx * sc) >> 8) + 128; // +$80 on X only (`0x02e6`)
            q[i][1] = (ry * sc) >> 8; // Y stays signed; `0x0418` adds +$20000 (+128 rows)
        }

        // 3. Initialize the 8 horizontal channels (`0x033c..0x0412`)
        var v_top = initCubic64(q[1][0], q[0][0], q[9][0], q[10][0]);
        var v_top_tan = initTangentLerp64(q[2][0] - q[1][0], q[11][0] - q[10][0]);
        var v_bot_tan = initTangentLerp64(q[5][0] - q[4][0], q[8][0] - q[7][0]);
        var v_bot = initCubic64(q[4][0], q[3][0], q[6][0], q[7][0]);

        var u_top = initCubic64(q[1][1], q[0][1], q[9][1], q[10][1]);
        var u_top_tan = initTangentLerp64(q[2][1] - q[1][1], q[11][1] - q[10][1]);
        var u_bot_tan = initTangentLerp64(q[5][1] - q[4][1], q[8][1] - q[7][1]);
        var u_bot = initCubic64(q[4][1], q[3][1], q[6][1], q[7][1]);

        const slot = self.ring_slot;
        self.ring_slot = (self.ring_slot + 1) & 15;

        // 4. Evaluate 64 columns × 128 rows (`0x043a..0x058c`)
        for (0..GRID_W) |gx| {
            // V column cubic (unsigned endpoints `clr.l; move.b`)
            const vp0: i32 = @as(u8, @truncate(@as(u32, @bitCast(v_top.f)) >> 24));
            v_top.step();
            const vt0: i32 = @as(i16, @truncate(v_top_tan.val >> 16));
            v_top_tan.step();
            const vt1: i32 = @as(i16, @truncate(v_bot_tan.val >> 16));
            v_bot_tan.step();
            const vp3: i32 = @as(u8, @truncate(@as(u32, @bitCast(v_bot.f)) >> 24));
            v_bot.step();
            var v_col = initCubic128(vp0, vp0 + vt0, vt1 + vp3, vp3);

            // U column cubic (signed endpoints `move.b; extb.l`)
            const up0: i32 = @as(i8, @bitCast(@as(u8, @truncate(@as(u32, @bitCast(u_top.f)) >> 24))));
            u_top.step();
            const ut0: i32 = @as(i16, @truncate(u_top_tan.val >> 16));
            u_top_tan.step();
            const ut1: i32 = @as(i16, @truncate(u_bot_tan.val >> 16));
            u_bot_tan.step();
            const up3: i32 = @as(i8, @bitCast(@as(u8, @truncate(@as(u32, @bitCast(u_bot.f)) >> 24))));
            u_bot.step();
            var u_col = initCubic128(up0, up0 + ut0, ut1 + up3, up3);

            for (0..GRID_H) |gy| {
                // Exact `0x0556..0x0560`: signed 16-bit `(u_hi << 8) | v_hi` added to `tex + 0x20000`
                const u_row: u8 = @as(u8, @truncate(@as(u32, @bitCast(u_col.f)) >> 24)) ^ 0x80;
                const v_px: u8 = @truncate(@as(u32, @bitCast(v_col.f)) >> 24);
                const tidx: usize = (@as(usize, u_row) << 8) | @as(usize, v_px);

                u_col.step();
                v_col.step();

                const nr = self.tex_r[tidx];
                const ng = self.tex_g[tidx];
                const nb = self.tex_b[tidx];

                const p = gy * GRID_W + gx;
                self.sum_r[p] = self.sum_r[p] - self.ring_r[slot][p] + nr;
                self.sum_g[p] = self.sum_g[p] - self.ring_g[slot][p] + ng;
                self.sum_b[p] = self.sum_b[p] - self.ring_b[slot][p] + nb;
                self.ring_r[slot][p] = nr;
                self.ring_g[slot][p] = ng;
                self.ring_b[slot][p] = nb;

                // Exact 12-bit AGA Copper quantization (`0x057a..0x0582`)
                const r4: u32 = (self.sum_r[p] >> 4) & 0x0F;
                const g4: u32 = (self.sum_g[p] >> 4) & 0x0F;
                const b4: u32 = (self.sum_b[p] >> 4) & 0x0F;
                self.frame_rgb[p] = 0xFF00_0000 | ((r4 * 17) << 16) | ((g4 * 17) << 8) | (b4 * 17);
            }
        }
    }

    /// Exact `10a_part @ 0x01a6..0x01f8` `"MOTION / BLUR"` HIRES sprite animation.
    fn updateSprite(self: *Part09Warper) void {
        var d0: i32 = self.v_rem - 0x36B;
        if (d0 < 0) d0 = -d0;
        if (d0 >= 0x2A3) {
            return; // Keep existing sprite state (hidden before slide-in, offscreen after slide-out)
        }
        d0 -= 0x23F;
        if (d0 < 0) {
            // Resting position: `d1 = $02a8` (680 SHRES) -> `(680 >> 1) - 256 = 84` HIRES px
            self.spr_visible = true;
            self.spr_hx = 84;
            return;
        }
        const slide: i32 = (d0 * d0) >> 3; // SHRES units (half-HIRES)
        const d1: i32 = 0x2A8 - slide;
        if (d1 < 0) {
            self.spr_visible = false;
            return;
        }
        self.spr_visible = true;
        self.spr_hx = (d1 >> 1) - 256;
    }

    pub fn stepVbl(self: *Part09Warper, sync_word: u16) void {
        // Exact `10a_part @ 0x0070..0x0110` 50Hz VBL IRQ
        self.v_rem -= 1;
        if (sync_word >= 0x1400) {
            self.display_on = true;
        }
        self.updateSprite();

        self.vbl += 1;

        if (self.vbl >= 0x5B0) {
            if (self.scale > 0xB0) {
                self.scale -= 1;
            } else {
                self.rot_angle += 8;
                if (self.dissolve_row > 0) {
                    self.dissolve_row -= 1;
                    const base = self.dissolve_row * 256;
                    @memset(self.tex_r[base .. base + 256], 0);
                    @memset(self.tex_g[base .. base + 256], 0);
                    @memset(self.tex_b[base .. base + 256], 3); // exact 0x00003000 -> #000033
                }
            }
        }

        const seg: usize = @min(7, self.vbl >> 8);
        const vels = PHASE_VELS[seg];
        for (0..8) |i| {
            self.phases[i] +%= vels[i];
        }

        // Main loop (`0x0042..0x0064`) renders one 64×128 bicubic frame every 4 VBLs
        // (12.5 Hz on stock A1200 Chip RAM), so the 70-VBL pre-warm (`$13:16..$14:00`)
        // fills all 16 ring-buffer slots right before Copper display turns on at `$14:00`.
        if ((self.vbl & 3) == 1) {
            self.renderWarperFrame();
        }
    }

    pub fn render(self: *const Part09Warper, out_fb: []u32, width: usize, height: usize) void {
        if (!self.display_on) {
            @memset(out_fb, 0xFF00_0000);
            return;
        }

        // Exact centered `256×256` Copper viewport (`DIWSTRT=$2ca1`, `DIWSTOP=$2ca1`,
        // `BPLCON3=$e0a0` `BRDRBLNK` -> pure black `#000000` left/right 32px borders)
        for (0..height) |dy| {
            const sy: usize = (dy * 256) / height;
            const gy: usize = sy >> 1;
            const src_row = self.frame_rgb[gy * GRID_W .. (gy + 1) * GRID_W];
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            for (0..width) |dx| {
                const sx: usize = (dx * 320) / width;
                if (sx < 32 or sx >= 288) {
                    dst_row[dx] = 0xFF00_0000;
                } else {
                    const gx: usize = (sx - 32) >> 2;
                    dst_row[dx] = src_row[gx];
                }
            }
        }

        // Composite crisp native 640×256 HIRES `"MOTION / BLUR"` sprite (`128×32×2bpp`)
        if (self.spr_visible) {
            for (0..height) |dy| {
                const sy: i32 = @intCast((dy * 256) / height);
                if (sy < SPR_Y0 or sy >= SPR_Y0 + @as(i32, SPR_H)) continue;
                const spr_y: usize = @intCast(sy - SPR_Y0);
                const spr_row = SPRITE_DATA[spr_y * SPR_W .. (spr_y + 1) * SPR_W];
                const dst_row = out_fb[dy * width .. (dy + 1) * width];

                for (0..width) |dx| {
                    const hx: i32 = @intCast((dx * 640) / width);
                    const rx: i32 = hx - self.spr_hx;
                    if (rx >= 0 and rx < @as(i32, SPR_W)) {
                        const c = spr_row[@intCast(rx)];
                        if (c != 0) {
                            dst_row[dx] = SPR_PAL[c];
                        }
                    }
                }
            }
        }
    }
};

test "Part09Warper loads real 256x256 texture, bicubic patch, borders, and MOTION BLUR sprite" {
    const allocator = std.testing.allocator;
    const p9 = try allocator.create(Part09Warper);
    defer allocator.destroy(p9);
    p9.init();

    // Pre-warm 70 VBLs (`$13:16..$13:1f`), then step past `$14:00` until sprite slides in
    for (0..70) |_| p9.stepVbl(0x1316);
    for (0..300) |_| p9.stepVbl(0x1400);

    const fb = try allocator.alloc(u32, 640 * 256);
    defer allocator.free(fb);
    p9.render(fb, 640, 256);

    // Left and right 32-LoRes (64-HIRES) borders must be pure black
    try std.testing.expectEqual(@as(u32, 0xFF00_0000), fb[100 * 640 + 10]);
    try std.testing.expectEqual(@as(u32, 0xFF00_0000), fb[100 * 640 + 620]);

    var nonblack: usize = 0;
    for (fb) |px| {
        if ((px & 0x00FF_FFFF) != 0) nonblack += 1;
    }
    try std.testing.expect(nonblack > 80_000);
    try std.testing.expect(p9.spr_visible);
}
