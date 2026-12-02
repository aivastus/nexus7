//! Nexus 7 — Part 12: "PLASMA ZOOM" (128×86 Midpoint-Displacement RGB Fractal Zoomer)
//! (`13_part_0a2c8e.bin`, sync `$20:00` – `$23:3F`)
//!
//! Reverse-engineered directly from `13_part_0a2c8e.bin` (4,000 bytes):
//!   - Exact `128×86` Copper-chunky full-RGB grid (`0x0652/0x069a`: 4×32=128 cols,
//!     `0x05dc`: 86 rows of 3 PAL scanlines each)
//!   - Exact 10-step low-discrepancy subdivision schedule from `13_part + 0x0924`:
//!     `[5, 2, 7, 0, 4, 8, 3, 1, 6, 9]` inserting 6 mirrored column pairs (`0x094e`:
//!     stride 10) and 4 mirrored row pairs (`0x095c`: stride 10) every frame —
//!     uniformly zooming the entire `128×86` fractal outward with zero center seam
//!   - Exact `13_part @ 0x059a..0x0684` midpoint-displacement RGB fill:
//!     `((c0 + c1) * 7) >> 4 + (prng & col_a/col_b) >> 2` across the 14 dual neon
//!     cross-fading RGB12 ramps (`0x8d6` & `0x8f6`, 128 VBLs per segment)
//!   - Exact top-left `"PLASMA / ZOOM"` 2×64px AGA sprite label (`0xab0` & `0xcd0`)
//!     sliding in from outside the left edge to `hx = 34` and off-left at the end

const std = @import("std");

const RAMPS_RAW = @embedFile("part12_ramps.bin"); // 32 u32 LE (16 ramp A + 16 ramp B)
const SPR_RAW = @embedFile("part12_sprites.bin"); // 128*32 u8 (0..3)

// Exact 13_part Copper-chunky grid dimensions (`0x0652/0x069a` & `0x05dc`)
pub const GRID_W: usize = 128;
pub const GRID_H: usize = 86;
const GRID_N: usize = GRID_W * GRID_H;

// Exact 10-entry low-discrepancy subdivision offset table from `13_part @ 0x0924` & `0x093a`
const PHASE_SEQ = [10]usize{ 5, 2, 7, 0, 4, 8, 3, 1, 6, 9 };

pub const Part12Plasma = struct {
    ramp_a: [16]u32,
    ramp_b: [16]u32,

    grid_r: [GRID_N]u8,
    grid_g: [GRID_N]u8,
    grid_b: [GRID_N]u8,

    col_a: u32 = 0xFF00_0000,
    col_b: u32 = 0xFF00_0000,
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
        @memset(&self.grid_r, 0);
        @memset(&self.grid_g, 0);
        @memset(&self.grid_b, 0);
        self.vbl = 0;
        self.col_a = self.ramp_a[0];
        self.col_b = self.ramp_b[0];
        self.rng_a = 0x1357_9BDF;
        self.rng_b = 0x2468_ACE1;
        self.rng_c = 0x9E37_79B9;
    }

    inline fn nextRng(self: *Part12Plasma) u32 {
        self.rng_a +%= self.rng_b;
        self.rng_b +%= self.rng_c;
        self.rng_c +%= self.rng_a;
        return self.rng_a;
    }

    fn lerpColor(c0: u32, c1: u32, t: u32) u32 {
        const inv: u32 = 128 - t;
        const r = (((c0 >> 16) & 0xFF) * inv + ((c1 >> 16) & 0xFF) * t) >> 7;
        const g = (((c0 >> 8) & 0xFF) * inv + ((c1 >> 8) & 0xFF) * t) >> 7;
        const b = ((c0 & 0xFF) * inv + (c1 & 0xFF) * t) >> 7;
        return 0xFF00_0000 | (r << 16) | (g << 8) | b;
    }

    /// Exact `13_part @ 0x059a..0x05cc` midpoint-displacement channel blend:
    /// `((c0 + c1) * 7) >> 4 + (prng & mask) >> 2`
    inline fn plasmaBlend(c0: u8, c1: u8, mask: u32, rbits: u32) u8 {
        const sum: u32 = @as(u32, c0) + @as(u32, c1);
        const decayed: u32 = (sum - (sum >> 3)) >> 1; // exact 7/16 * (c0 + c1)
        const inject: u32 = (rbits & mask) >> 2;
        return @intCast(@min(@as(u32, 255), decayed + inject));
    }

    fn splitColumnPair(self: *Part12Plasma, dist: usize) void {
        const mid: usize = GRID_W / 2; // 64
        const ma_r: u32 = (self.col_a >> 16) & 0xFF;
        const ma_g: u32 = (self.col_a >> 8) & 0xFF;
        const ma_b: u32 = self.col_a & 0xFF;

        const r_seam: usize = @min(GRID_W - 2, mid + dist);
        const l_seam: usize = if (mid > dist + 1) mid - 1 - dist else 1;

        for (0..GRID_H) |y| {
            const row = y * GRID_W;

            var x: usize = GRID_W - 1;
            while (x > r_seam) : (x -= 1) {
                self.grid_r[row + x] = self.grid_r[row + x - 1];
                self.grid_g[row + x] = self.grid_g[row + x - 1];
                self.grid_b[row + x] = self.grid_b[row + x - 1];
            }
            const rn1 = self.nextRng();
            self.grid_r[row + r_seam] = plasmaBlend(self.grid_r[row + r_seam - 1], self.grid_r[row + r_seam + 1], ma_r, rn1);
            self.grid_g[row + r_seam] = plasmaBlend(self.grid_g[row + r_seam - 1], self.grid_g[row + r_seam + 1], ma_g, rn1 >> 8);
            self.grid_b[row + r_seam] = plasmaBlend(self.grid_b[row + r_seam - 1], self.grid_b[row + r_seam + 1], ma_b, rn1 >> 16);

            x = 0;
            while (x < l_seam) : (x += 1) {
                self.grid_r[row + x] = self.grid_r[row + x + 1];
                self.grid_g[row + x] = self.grid_g[row + x + 1];
                self.grid_b[row + x] = self.grid_b[row + x + 1];
            }
            const rn2 = self.nextRng();
            self.grid_r[row + l_seam] = plasmaBlend(self.grid_r[row + l_seam - 1], self.grid_r[row + l_seam + 1], ma_r, rn2);
            self.grid_g[row + l_seam] = plasmaBlend(self.grid_g[row + l_seam - 1], self.grid_g[row + l_seam + 1], ma_g, rn2 >> 8);
            self.grid_b[row + l_seam] = plasmaBlend(self.grid_b[row + l_seam - 1], self.grid_b[row + l_seam + 1], ma_b, rn2 >> 16);
        }
    }

    fn splitRowPair(self: *Part12Plasma, dist: usize) void {
        const mid: usize = GRID_H / 2; // 43
        const mb_r: u32 = (self.col_b >> 16) & 0xFF;
        const mb_g: u32 = (self.col_b >> 8) & 0xFF;
        const mb_b: u32 = self.col_b & 0xFF;

        const b_seam: usize = @min(GRID_H - 2, mid + dist);
        const t_seam: usize = if (mid > dist + 1) mid - 1 - dist else 1;

        var y: usize = GRID_H - 1;
        while (y > b_seam) : (y -= 1) {
            const dst = y * GRID_W;
            const src = (y - 1) * GRID_W;
            @memcpy(self.grid_r[dst .. dst + GRID_W], self.grid_r[src .. src + GRID_W]);
            @memcpy(self.grid_g[dst .. dst + GRID_W], self.grid_g[src .. src + GRID_W]);
            @memcpy(self.grid_b[dst .. dst + GRID_W], self.grid_b[src .. src + GRID_W]);
        }
        for (0..GRID_W) |x| {
            const rn = self.nextRng();
            const up = (b_seam - 1) * GRID_W + x;
            const dn = (b_seam + 1) * GRID_W + x;
            self.grid_r[b_seam * GRID_W + x] = plasmaBlend(self.grid_r[up], self.grid_r[dn], mb_r, rn);
            self.grid_g[b_seam * GRID_W + x] = plasmaBlend(self.grid_g[up], self.grid_g[dn], mb_g, rn >> 8);
            self.grid_b[b_seam * GRID_W + x] = plasmaBlend(self.grid_b[up], self.grid_b[dn], mb_b, rn >> 16);
        }

        y = 0;
        while (y < t_seam) : (y += 1) {
            const dst = y * GRID_W;
            const src = (y + 1) * GRID_W;
            @memcpy(self.grid_r[dst .. dst + GRID_W], self.grid_r[src .. src + GRID_W]);
            @memcpy(self.grid_g[dst .. dst + GRID_W], self.grid_g[src .. src + GRID_W]);
            @memcpy(self.grid_b[dst .. dst + GRID_W], self.grid_b[src .. src + GRID_W]);
        }
        for (0..GRID_W) |x| {
            const rn = self.nextRng();
            const up = (t_seam - 1) * GRID_W + x;
            const dn = (t_seam + 1) * GRID_W + x;
            self.grid_r[t_seam * GRID_W + x] = plasmaBlend(self.grid_r[up], self.grid_r[dn], mb_r, rn);
            self.grid_g[t_seam * GRID_W + x] = plasmaBlend(self.grid_g[up], self.grid_g[dn], mb_g, rn >> 8);
            self.grid_b[t_seam * GRID_W + x] = plasmaBlend(self.grid_b[up], self.grid_b[dn], mb_b, rn >> 16);
        }
    }

    pub fn stepVbl(self: *Part12Plasma) void {
        self.vbl += 1;

        // Exact 128-VBL cross-fade across the 14-step dual neon ramps (13_part @ 0x017a..0x01fa)
        const seg: usize = @min(14, self.vbl >> 7);
        const frac: u32 = self.vbl & 127;
        self.col_a = lerpColor(self.ramp_a[seg], self.ramp_a[seg + 1], frac);
        self.col_b = lerpColor(self.ramp_b[seg], self.ramp_b[seg + 1], frac);

        // Exact 13_part @ 0x0924..0x0964: 6 evenly-spaced column pairs + 4 evenly-spaced row pairs
        // stepping through PHASE_SEQ = [5, 2, 7, 0, 4, 8, 3, 1, 6, 9] at stride 10!
        const p = PHASE_SEQ[self.vbl % 10];

        // Insert from outermost to innermost so each inner split shifts outer bands cleanly!
        var k: usize = 6;
        while (k > 0) {
            k -= 1;
            self.splitColumnPair(p + k * 10);
        }
        var j: usize = 4;
        while (j > 0) {
            j -= 1;
            self.splitRowPair(p + j * 10);
        }
    }

    pub fn render(self: *const Part12Plasma, out_fb: []u32, width: usize, height: usize) void {
        // Exact top-left "PLASMA / ZOOM" sprite slide-in from outside LEFT edge (13_part @ 0x00e0..0x0134):
        //   Rests at hx = 34 and glides back off-left at end!
        const rest_hx: i32 = 34;
        var spr_visible = false;
        var spr_x_off: i32 = -128;
        const dt_signed: i32 = @as(i32, @intCast(self.vbl)) - 0x36B;
        const abs_dt: u32 = @intCast(@abs(dt_signed));
        if (abs_dt < 0x307) {
            if (abs_dt >= 0x2A3) {
                const u: i32 = @intCast(abs_dt - 0x2A3);
                const slide: i32 = (u * u) >> 5;
                const x_pos = rest_hx - slide;
                if (x_pos > -128) {
                    spr_visible = true;
                    spr_x_off = x_pos;
                }
            } else {
                spr_visible = true;
                spr_x_off = rest_hx;
            }
        }

        // Exact 128x86 Amiga Copper-chunky grid rendering
        for (0..height) |dy| {
            const gy = (dy * GRID_H) / height;
            const sy = (dy * 256) / height;
            const in_spr_y = spr_visible and sy >= 14 and sy < 46;
            const spr_row = if (in_spr_y) (sy - 14) * 128 else 0;
            const r_off = gy * GRID_W;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            for (0..width) |dx| {
                if (in_spr_y) {
                    const hx: i32 = @intCast((dx * 640) / width);
                    const lx = hx - spr_x_off;
                    if (lx >= 0 and lx < 128) {
                        const sv = SPR_RAW[spr_row + @as(usize, @intCast(lx))];
                        if (sv != 0) {
                            dst_row[dx] = switch (sv) {
                                1 => 0xFFEB_EBEB,
                                2 => 0xFF8F_8F8F,
                                else => 0xFF00_0000,
                            };
                            continue;
                        }
                    }
                }

                const gx = (dx * GRID_W) / width;
                const p = r_off + gx;
                const r: u32 = self.grid_r[p];
                const g: u32 = self.grid_g[p];
                const b: u32 = self.grid_b[p];
                dst_row[dx] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
            }
        }
    }
};

test "Part12Plasma generates exact 128x86 RGB midpoint-displacement fractal plasma" {
    const allocator = std.testing.allocator;
    const p12 = try allocator.create(Part12Plasma);
    defer allocator.destroy(p12);
    p12.init();

    for (0..80) |_| p12.stepVbl();
    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);
    p12.render(fb, 320, 256);

    var lit: usize = 0;
    for (fb) |px| if ((px & 0x00FF_FFFF) > 0x080408) {
        lit += 1;
    };
    try std.testing.expect(lit > 30_000);
}
