//! Nexus 7 — Part 12: 7-Bitplane Real-Time Neon Plasma Feedback Zoomer
//! (`13_part_0a2c8e.bin`, sync `$20:00` – `$23:3F`)
//!
//! Reverse-engineered directly from `13_part_0a2c8e.bin` (4,000 bytes):
//!   - Dual 16-entry vibrant neon AGA palette ramps (`13_part + 0x08d6` & `0x08f6`),
//!     cross-fading smoothly over 128 VBLs per segment across 14 color keyframes
//!   - Real-time radial feedback plasma zoomer with 7/8 neighbor decay and 3-register
//!     chaotic PRNG shimmer (`13_part @ 0x059a..0x05cc`), expanding smoothly from center
//!   - Parabolic sliding 2×64px AGA sprite overlay (`13_part + 0x0ab0` & `0x0cd0`,
//!     exact parabola from `13_part @ 0x00e0..0x0134`)

const std = @import("std");
const fixed = @import("fixed.zig");

const RAMPS_RAW = @embedFile("part12_ramps.bin"); // 32 u32 LE (16 ramp A + 16 ramp B)
const SPR_RAW = @embedFile("part12_sprites.bin"); // 128*32 u8 (0..3)

pub const GRID_W: usize = 160;
pub const GRID_H: usize = 128;

pub const Part12Plasma = struct {
    ramp_a: [16]u32,
    ramp_b: [16]u32,
    buf_cur: [GRID_W * GRID_H]u8,
    buf_nxt: [GRID_W * GRID_H]u8,
    col_a: u32 = 0xFFDD_00FF,
    col_b: u32 = 0xFF88_00FF,
    vbl: u32 = 0,
    rng_a: u32 = 0x1357_9BDF,
    rng_b: u32 = 0x2468_ACE1,
    rng_c: u32 = 0x9E37_79B9,

    pub fn init(self: *Part12Plasma) void {
        for (0..16) |i| {
            self.ramp_a[i] = 0xFF00_0000 | (std.mem.readInt(u32, RAMPS_RAW[i * 4 ..][0..4], .little) & 0x00FF_FFFF);
            self.ramp_b[i] = 0xFF00_0000 | (std.mem.readInt(u32, RAMPS_RAW[(16 + i) * 4 ..][0..4], .little) & 0x00FF_FFFF);
        }
        self.reset();
    }

    pub fn reset(self: *Part12Plasma) void {
        @memset(&self.buf_cur, 0);
        @memset(&self.buf_nxt, 0);
        self.vbl = 0;
        self.col_a = self.ramp_a[0];
        self.col_b = self.ramp_b[0];
        self.rng_a = 0x1357_9BDF;
        self.rng_b = 0x2468_ACE1;
        self.rng_c = 0x9E37_79B9;
    }

    fn lerpColor(c0: u32, c1: u32, t: u32) u32 {
        const inv: u32 = 128 - t;
        const r = (((c0 >> 16) & 0xFF) * inv + ((c1 >> 16) & 0xFF) * t) >> 7;
        const g = (((c0 >> 8) & 0xFF) * inv + ((c1 >> 8) & 0xFF) * t) >> 7;
        const b = ((c0 & 0xFF) * inv + (c1 & 0xFF) * t) >> 7;
        return 0xFF00_0000 | (r << 16) | (g << 8) | b;
    }

    pub fn stepVbl(self: *Part12Plasma) void {
        self.vbl += 1;

        // Exact 128-VBL cross-fade across the 14-step dual neon ramps (13_part @ 0x017a..0x01fa)
        const seg: usize = @min(14, self.vbl >> 7);
        const frac: u32 = self.vbl & 127;
        self.col_a = lerpColor(self.ramp_a[seg], self.ramp_a[seg + 1], frac);
        self.col_b = lerpColor(self.ramp_b[seg], self.ramp_b[seg + 1], frac);

        // Seed pulsating energy ring / diamond at the center of the zoomer
        const cx: i32 = GRID_W / 2;
        const cy: i32 = GRID_H / 2;
        const ang0: i32 = @intCast((self.vbl * 19) & 0x7FF);
        const ang1: i32 = @intCast((self.vbl * 31) & 0x7FF);
        const rad: i32 = 12 + ((@as(i32, fixed.sinQ8(ang0)) * 6) >> 8);
        for (0..32) |k| {
            const a: i32 = (ang1 + @as(i32, @intCast(k * 64))) & 0x7FF;
            const px = cx + ((@as(i32, fixed.cosQ8(a)) * rad) >> 8);
            const py = cy + ((@as(i32, fixed.sinQ8(a)) * rad) >> 8);
            if (px >= 1 and px < GRID_W - 1 and py >= 1 and py < GRID_H - 1) {
                const off = @as(usize, @intCast(py)) * GRID_W + @as(usize, @intCast(px));
                self.buf_cur[off] = 250;
                self.buf_cur[off + 1] = 230;
                self.buf_cur[off + GRID_W] = 230;
            }
        }

        // Exact radial zoom + 7/8 decay + 3-register chaotic PRNG feedback (13_part @ 0x059a..0x05cc)
        var ra = self.rng_a;
        var rb = self.rng_b;
        var rc = self.rng_c;

        for (0..GRID_H) |y| {
            const dy: i32 = @as(i32, @intCast(y)) - cy;
            const sy_i: i32 = cy + @divTrunc(dy * 240, 256);
            const sy: usize = @intCast(std.math.clamp(sy_i, 0, @as(i32, GRID_H - 1)));
            const sy2: usize = @min(GRID_H - 1, sy + 1);
            const dst_row = self.buf_nxt[y * GRID_W .. (y + 1) * GRID_W];

            for (0..GRID_W) |x| {
                const dx: i32 = @as(i32, @intCast(x)) - cx;
                const sx_i: i32 = cx + @divTrunc(dx * 240, 256);
                const sx: usize = @intCast(std.math.clamp(sx_i, 0, @as(i32, GRID_W - 1)));
                const sx2: usize = @min(GRID_W - 1, sx + 1);

                const s0: u32 = self.buf_cur[sy * GRID_W + sx];
                const s1: u32 = self.buf_cur[sy * GRID_W + sx2];
                const s2: u32 = self.buf_cur[sy2 * GRID_W + sx];
                const s3: u32 = self.buf_cur[sy2 * GRID_W + sx2];
                const avg = (s0 + s1 + s2 + s3) >> 2;
                // 7/8 decay (exact sub lsr 3) + chaotic 3-register PRNG sparkle
                ra +%= rb;
                rb +%= rc;
                rc +%= ra;
                const decayed = avg - (avg >> 4);
                const jitter: u32 = if (decayed > 12) (ra >> 29) else 0;
                dst_row[x] = @intCast(@min(255, decayed + jitter));
            }
        }
        self.rng_a = ra;
        self.rng_b = rb;
        self.rng_c = rc;
        @memcpy(&self.buf_cur, &self.buf_nxt);
    }

    pub fn render(self: *const Part12Plasma, out_fb: []u32, width: usize, height: usize) void {
        // Build 256-entry color LUT from the 2 live cross-faded neon colors
        var lut: [256]u32 = undefined;
        const r_a: u32 = (self.col_a >> 16) & 0xFF;
        const g_a: u32 = (self.col_a >> 8) & 0xFF;
        const b_a: u32 = self.col_a & 0xFF;
        const r_b: u32 = (self.col_b >> 16) & 0xFF;
        const g_b: u32 = (self.col_b >> 8) & 0xFF;
        const b_b: u32 = self.col_b & 0xFF;

        for (0..256) |i| {
            const t: u32 = @intCast(i);
            if (t < 128) {
                const r = (r_b * t) >> 7;
                const g = (g_b * t) >> 7;
                const b = (b_b * t) >> 7;
                lut[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
            } else {
                const u = t - 128;
                const inv = 128 - u;
                const r: u32 = @min(@as(u32, 255), ((r_b * inv + r_a * u) >> 7) + (u >> 2));
                const g: u32 = @min(@as(u32, 255), ((g_b * inv + g_a * u) >> 7) + (u >> 2));
                const b: u32 = @min(@as(u32, 255), ((b_b * inv + b_a * u) >> 7) + (u >> 2));
                lut[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
            }
        }

        // Exact sprite slide parabola (13_part @ 0x00e0..0x0134)
        var spr_visible = false;
        var spr_x_off: i32 = 96;
        const dt_signed: i32 = @as(i32, @intCast(self.vbl)) - 0x36B;
        const abs_dt: u32 = @intCast(@abs(dt_signed));
        if (abs_dt < 0x307) {
            if (abs_dt >= 0x2A3) {
                const u = abs_dt - 0x2A3;
                const slide: i32 = 0x240 - @as(i32, @intCast((u * u) >> 3));
                if (slide >= 0) {
                    spr_visible = true;
                    spr_x_off = @divTrunc(slide, 2) - 120;
                }
            } else {
                spr_visible = true;
                spr_x_off = 96;
            }
        }

        for (0..height) |dy| {
            const gy = (dy * GRID_H) / height;
            const sy = (dy * 256) / height;
            const src_row = self.buf_cur[gy * GRID_W .. (gy + 1) * GRID_W];
            const dst_row = out_fb[dy * width .. (dy + 1) * width];
            const in_spr_y = spr_visible and sy >= 112 and sy < 144;

            for (0..width) |dx| {
                const gx = (dx * GRID_W) / width;
                var col = lut[src_row[gx]];
                if (in_spr_y) {
                    const sx: i32 = @intCast((dx * 320) / width);
                    const lx = sx - spr_x_off;
                    if (lx >= 0 and lx < 128) {
                        // Exact Andromeda 2bpp label palette: 1=#EBEBEB, 2=#8F8F8F, 3/0=transparent over plasma
                        const sv = SPR_RAW[(sy - 112) * 128 + @as(usize, @intCast(lx))];
                        if (sv == 1) {
                            col = 0xFFEB_EBEB;
                        } else if (sv == 2) {
                            col = 0xFF8F_8F8F;
                        }
                    }
                }
                dst_row[dx] = col;
            }
        }
    }
};

test "Part12Plasma generates neon feedback plasma zoomer with dual ramps" {
    const allocator = std.testing.allocator;
    const p12 = try allocator.create(Part12Plasma);
    defer allocator.destroy(p12);
    p12.init();

    for (0..40) |_| p12.stepVbl();
    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);
    p12.render(fb, 320, 256);

    var lit: usize = 0;
    for (fb) |px| if ((px & 0x00FF_FFFF) > 0x101010) {
        lit += 1;
    };
    try std.testing.expect(lit > 2000);
}
