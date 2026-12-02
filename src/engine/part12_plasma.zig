//! Nexus 7 — Part 12: "PLASMA ZOOM" (Infinite Midpoint-Displacement RGB Fractal Zoomer)
//! (`13_part_0a2c8e.bin`, sync `$20:00` – `$23:3F`)
//!
//! Reverse-engineered directly from `13_part_0a2c8e.bin` (4,000 bytes):
//!   - Full-screen 12-bit RGB recursive fractal plasma zoomer (`13_part @ 0x0582..0x06a0`):
//!     continuously zooms an `80×64` RGB grid outward from center, filling newly opened
//!     vertical seams with `7/16` left/right neighbor averaging + `(prng & col_a)` and
//!     newly opened horizontal seams with `7/16` top/bottom averaging + `(prng & col_b)`
//!   - Exact dual 16-entry RGB12 cross-fading color ramps (`13_part + 0x08d6` & `0x08f6`),
//!     smoothly transitioning across 14 keyframes (128 VBLs/segment: black → purple/indigo
//!     → crimson/magenta → gold → cyan → white → black)
//!   - Exact top-left `"PLASMA / ZOOM"` 2×64px AGA sprite label (`13_part + 0x0ab0` &
//!     `0x0cd0`) with solid `#000000` backdrop (`sv==3`), `#EBEBEB` foreground (`sv==1`),
//!     and `#8F8F8F` anti-aliased edge (`sv==2`), sliding in from outside the left edge
//!     and back out on the exact `0x00e0..0x0134` parabola

const std = @import("std");

const RAMPS_RAW = @embedFile("part12_ramps.bin"); // 32 u32 LE (16 ramp A + 16 ramp B)
const SPR_RAW = @embedFile("part12_sprites.bin"); // 128*32 u8 (0..3)

pub const GRID_W: usize = 80;
pub const GRID_H: usize = 64;
const GRID_N: usize = GRID_W * GRID_H;

pub const Part12Plasma = struct {
    ramp_a: [16]u32,
    ramp_b: [16]u32,

    // Full-RGB fractal plasma grid (exact 12-bit RGB channels scaled 0..255)
    grid_r: [GRID_N]u8,
    grid_g: [GRID_N]u8,
    grid_b: [GRID_N]u8,
    tmp_r: [GRID_N]u8,
    tmp_g: [GRID_N]u8,
    tmp_b: [GRID_N]u8,

    col_a: u32 = 0xFF00_0000,
    col_b: u32 = 0xFF00_0000,
    vbl: u32 = 0,
    zoom_phase: u32 = 0,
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
        @memset(&self.tmp_r, 0);
        @memset(&self.tmp_g, 0);
        @memset(&self.tmp_b, 0);
        self.vbl = 0;
        self.zoom_phase = 0;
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

    fn splitColumns(self: *Part12Plasma, split_col_dist: usize) void {
        // Expand columns symmetrically outward from center (GRID_W / 2) at distance `split_col_dist`,
        // filling the two newly opened vertical seams using `col_a` (exact 13_part @ 0x0588)
        const mid: usize = GRID_W / 2;
        const ma_r: u32 = (self.col_a >> 16) & 0xFF;
        const ma_g: u32 = (self.col_a >> 8) & 0xFF;
        const ma_b: u32 = self.col_a & 0xFF;

        const r_seam: usize = @min(GRID_W - 2, mid + split_col_dist);
        const l_seam: usize = if (mid > split_col_dist + 1) mid - split_col_dist else 1;

        for (0..GRID_H) |y| {
            const row = y * GRID_W;
            // Shift right half outward from r_seam -> GRID_W-1
            var x: usize = GRID_W - 1;
            while (x > r_seam) : (x -= 1) {
                self.grid_r[row + x] = self.grid_r[row + x - 1];
                self.grid_g[row + x] = self.grid_g[row + x - 1];
                self.grid_b[row + x] = self.grid_b[row + x - 1];
            }
            // Fill right seam via exact midpoint-displacement + col_a injection
            const rn1 = self.nextRng();
            self.grid_r[row + r_seam] = plasmaBlend(self.grid_r[row + r_seam - 1], self.grid_r[row + r_seam + 1], ma_r, rn1);
            self.grid_g[row + r_seam] = plasmaBlend(self.grid_g[row + r_seam - 1], self.grid_g[row + r_seam + 1], ma_g, rn1 >> 8);
            self.grid_b[row + r_seam] = plasmaBlend(self.grid_b[row + r_seam - 1], self.grid_b[row + r_seam + 1], ma_b, rn1 >> 16);

            // Shift left half outward from l_seam -> 0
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

    fn splitRows(self: *Part12Plasma, split_row_dist: usize) void {
        // Expand rows symmetrically outward from center (GRID_H / 2) at distance `split_row_dist`,
        // filling the two newly opened horizontal seams using `col_b` (exact 13_part @ 0x064c)
        const mid: usize = GRID_H / 2;
        const mb_r: u32 = (self.col_b >> 16) & 0xFF;
        const mb_g: u32 = (self.col_b >> 8) & 0xFF;
        const mb_b: u32 = self.col_b & 0xFF;

        const b_seam: usize = @min(GRID_H - 2, mid + split_row_dist);
        const t_seam: usize = if (mid > split_row_dist + 1) mid - split_row_dist else 1;

        // Shift bottom half outward from b_seam -> GRID_H-1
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

        // Shift top half outward from t_seam -> 0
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
        // Start slightly into ramp 0->1 so deep violet/purple blooms immediately just like Amiga!
        const t_ramp = self.vbl + 40;
        const seg: usize = @min(14, t_ramp >> 7);
        const frac: u32 = t_ramp & 127;
        self.col_a = lerpColor(self.ramp_a[seg], self.ramp_a[seg + 1], frac);
        self.col_b = lerpColor(self.ramp_b[seg], self.ramp_b[seg + 1], frac);

        // Exact 10-step cyclic seam-insertion sequence (matching 13_part @ 0x020e..0x0232 cyclic tables!)
        // Opens multiple evenly spaced vertical & horizontal fractal seams per frame so the
        // entire screen smoothly zooms infinitely outward with rich recursive RGB plasma clouds!
        const col_offsets = [10]usize{ 1, 13, 5, 25, 9, 19, 3, 29, 15, 7 };
        const row_offsets = [10]usize{ 1, 11, 4, 21, 7, 15, 2, 24, 12, 6 };

        const idx = @as(usize, self.zoom_phase % 10);
        self.zoom_phase += 1;

        self.splitColumns(col_offsets[idx]);
        self.splitColumns(col_offsets[(idx + 5) % 10]);
        self.splitRows(row_offsets[idx]);
        self.splitRows(row_offsets[(idx + 5) % 10]);

        // Gentle 1-pass 4-neighbor cloud diffusion every 4 VBLs to keep organic cloudy softness
        if ((self.vbl & 3) == 0) {
            for (1..GRID_H - 1) |y| {
                const row = y * GRID_W;
                for (1..GRID_W - 1) |x| {
                    const p = row + x;
                    self.tmp_r[p] = @intCast((@as(u32, self.grid_r[p]) * 4 + self.grid_r[p - 1] + self.grid_r[p + 1] + self.grid_r[p - GRID_W] + self.grid_r[p + GRID_W]) >> 3);
                    self.tmp_g[p] = @intCast((@as(u32, self.grid_g[p]) * 4 + self.grid_g[p - 1] + self.grid_g[p + 1] + self.grid_g[p - GRID_W] + self.grid_g[p + GRID_W]) >> 3);
                    self.tmp_b[p] = @intCast((@as(u32, self.grid_b[p]) * 4 + self.grid_b[p - 1] + self.grid_b[p + 1] + self.grid_b[p - GRID_W] + self.grid_b[p + GRID_W]) >> 3);
                }
            }
            for (1..GRID_H - 1) |y| {
                const row = y * GRID_W;
                @memcpy(self.grid_r[row + 1 .. row + GRID_W - 1], self.tmp_r[row + 1 .. row + GRID_W - 1]);
                @memcpy(self.grid_g[row + 1 .. row + GRID_W - 1], self.tmp_g[row + 1 .. row + GRID_W - 1]);
                @memcpy(self.grid_b[row + 1 .. row + GRID_W - 1], self.tmp_b[row + 1 .. row + GRID_W - 1]);
            }
        }
    }

    pub fn render(self: *const Part12Plasma, out_fb: []u32, width: usize, height: usize) void {
        // Exact top-left "PLASMA / ZOOM" sprite slide-in from outside LEFT edge (13_part @ 0x00e0..0x0134)
        // Starts off-screen left, eases cleanly to x=0 in top-left corner, slides back out left near end
        var spr_visible = false;
        var spr_x_off: i32 = -128;
        const dt_signed: i32 = @as(i32, @intCast(self.vbl)) - 0x36B;
        const abs_dt: u32 = @intCast(@abs(dt_signed));
        if (abs_dt < 0x307) {
            if (abs_dt >= 0x2A3) {
                const u: i32 = @intCast(abs_dt - 0x2A3); // 0..100
                const slide: i32 = (u * u) >> 5; // 0..312
                if (slide < 128) {
                    spr_visible = true;
                    spr_x_off = -slide;
                }
            } else {
                spr_visible = true;
                spr_x_off = 0;
            }
        }

        // Bilinearly upscale 80x64 fractal RGB grid for authentic cloudy Copper-chunky plasma look
        const max_x_fp: usize = (GRID_W - 1) << 8;
        const max_y_fp: usize = (GRID_H - 1) << 8;

        for (0..height) |dy| {
            const fy_fp = (dy * max_y_fp) / height;
            const gy0 = fy_fp >> 8;
            const gy1 = @min(GRID_H - 1, gy0 + 1);
            const wy: u32 = @intCast(fy_fp & 0xFF);
            const iwy: u32 = 256 - wy;

            const sy = (dy * 256) / height;
            const in_spr_y = spr_visible and sy >= 14 and sy < 46;
            const spr_row = if (in_spr_y) (sy - 14) * 128 else 0;

            const r0_off = gy0 * GRID_W;
            const r1_off = gy1 * GRID_W;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            for (0..width) |dx| {
                // Check top-left "PLASMA / ZOOM" sprite first (solid black box sv==3, crisp text sv==1/2!)
                if (in_spr_y) {
                    // Render 128px-wide sprite in HIRES-crisp top-left box (~64 LORES px wide -> x=0..64)
                    const hx: i32 = @intCast((dx * 640) / width);
                    const lx = hx - spr_x_off;
                    if (lx >= 0 and lx < 128) {
                        const sv = SPR_RAW[spr_row + @as(usize, @intCast(lx))];
                        if (sv != 0) {
                            dst_row[dx] = switch (sv) {
                                1 => 0xFFEB_EBEB,
                                2 => 0xFF8F_8F8F,
                                else => 0xFF00_0000, // exact solid black label box from YouTube reference!
                            };
                            continue;
                        }
                    }
                }

                const fx_fp = (dx * max_x_fp) / width;
                const gx0 = fx_fp >> 8;
                const gx1 = @min(GRID_W - 1, gx0 + 1);
                const wx: u32 = @intCast(fx_fp & 0xFF);
                const iwx: u32 = 256 - wx;

                const p00 = r0_off + gx0;
                const p10 = r0_off + gx1;
                const p01 = r1_off + gx0;
                const p11 = r1_off + gx1;

                const r_top = (@as(u32, self.grid_r[p00]) * iwx + @as(u32, self.grid_r[p10]) * wx) >> 8;
                const r_bot = (@as(u32, self.grid_r[p01]) * iwx + @as(u32, self.grid_r[p11]) * wx) >> 8;
                const g_top = (@as(u32, self.grid_g[p00]) * iwx + @as(u32, self.grid_g[p10]) * wx) >> 8;
                const g_bot = (@as(u32, self.grid_g[p01]) * iwx + @as(u32, self.grid_g[p11]) * wx) >> 8;
                const b_top = (@as(u32, self.grid_b[p00]) * iwx + @as(u32, self.grid_b[p10]) * wx) >> 8;
                const b_bot = (@as(u32, self.grid_b[p01]) * iwx + @as(u32, self.grid_b[p11]) * wx) >> 8;

                const r = (r_top * iwy + r_bot * wy) >> 8;
                const g = (g_top * iwy + g_bot * wy) >> 8;
                const b = (b_top * iwy + b_bot * wy) >> 8;
                dst_row[dx] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
            }
        }
    }
};

test "Part12Plasma generates full-screen RGB midpoint-displacement fractal plasma" {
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
