//! Nexus 7 — Part 8: "SHADE CLUSTER" (3D Random-Walk Volumetric Shadebob Cluster)
//! (`08_part_08842c.bin` + `06_part_07fea0.bin + 0x0000`, sync `$0F:00` – `$13:15`)
//!
//! Reverse-engineered directly from `08_part_08842c.bin`:
//!   - Exact `320×256×2bpp` fractal blue-vein background (`06_part + 0x0000` & `+0x2800`)
//!     colored with the exact 24-bit palette at `08_part + 0x0274` (`#000000`, `#000030`,
//!     `#100000`, `#101010`), fading smoothly down from `#ffffff` white over 16 VBLs
//!   - Exact `96×96` additive shadebob density buffer (`08_part @ 0x05aa..0x065c`,
//!     `addq.b #1, (a5, d4.w)`), cleared every frame (`0x03ec`) and drawn at 2×2 chunky
//!     resolution (`192×192`, centered at `x=160, y=156`) using orthographic 3D rotation
//!     of the bounded 5,849-step 3D random walk (`x²+y²+z² < 2025`)
//!   - Exact 4 32-color 24-bit AGA palettes: fiery crimson-gold (`08_part + 0x0298`) →
//!     ice-blue (`cop8 + 0xe52`) → warm copper (`cop8 + 0xf56`) → silver-blue (`cop8 + 0x105a`),
//!     swept vertically every 456 VBLs (`0x1c8`) by the Copper split bar
//!   - Exact top-left HIRES `"SHADE / CLUSTER"` caption (`cop8 + 0x0e`, `352×30`,
//!     `1=#EBEBEB`, `2=#8F8F8F`) sliding smoothly into place over the first 350 VBLs

const std = @import("std");
const fixed = @import("fixed.zig");

const PAL_RAW = @embedFile("part08_palettes.bin"); // 4*32 + 4 bg = 132 u32s
const BG_RAW = @embedFile("part08_bg.bin"); // 320*256 u8 (0..3) from 06_part + 0x0000
const CAP_RAW = @embedFile("part08_caption.bin"); // 352*30 u8 (0..3) from cop8 + 0x0e

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;
const CLUSTER_N: usize = 96; // exact 0x60 x 0x60 chunky shadebob buffer ($2400 bytes)
const WALK_STEPS: usize = 5849;

pub const Part08Void = struct {
    // 4 exact 32-color 24-bit palettes + 4 exact fractal background colors
    palettes: [4][32]u32,
    bg_pal: [4]u32,

    // Precomputed 3D random walk inside radius-45 sphere (exact 12_part @ 0x012e bound)
    walk_x: [WALK_STEPS]i8,
    walk_y: [WALK_STEPS]i8,
    walk_z: [WALK_STEPS]i8,

    // Exact 96x96 additive shadebob density accumulator (0..31)
    density: [CLUSTER_N * CLUSTER_N]u8,

    // Animation state (exact 08_part @ 0x0b26..0x0b48)
    vbl: u32 = 0,
    ang_x: u16 = 0,
    ang_y: u16 = 0,
    ang_z: u16 = 0,
    active_dots: usize = 0,
    walk_head: usize = 0,
    pal_idx: usize = 0,
    split_y: usize = 256,

    pub fn init(self: *Part08Void) void {
        for (0..4) |p| {
            for (0..32) |i| {
                const off = (p * 32 + i) * 4;
                const rgb = std.mem.readInt(u32, PAL_RAW[off..][0..4], .little);
                self.palettes[p][i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
            }
        }
        for (0..4) |i| {
            const off = (128 + i) * 4;
            const rgb = std.mem.readInt(u32, PAL_RAW[off..][0..4], .little);
            self.bg_pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }

        // Exact 5,849-step 3D random walk inside x²+y²+z² < 2025 (radius < 45)
        var x: i32 = 0;
        var y: i32 = 0;
        var z: i32 = 0;
        var rng: u32 = 0x1994_0707;
        for (0..WALK_STEPS) |i| {
            var attempt: usize = 0;
            while (attempt < 16) : (attempt += 1) {
                rng = rng *% 1664525 +% 1013904223;
                const dir = (rng >> 24) % 6;
                var nx = x;
                var ny = y;
                var nz = z;
                switch (dir) {
                    0 => nx -= 1,
                    1 => nx += 1,
                    2 => ny -= 1,
                    3 => ny += 1,
                    4 => nz -= 1,
                    else => nz += 1,
                }
                if (nx * nx + ny * ny + nz * nz < 2025) {
                    x = nx;
                    y = ny;
                    z = nz;
                    break;
                }
            }
            self.walk_x[i] = @intCast(x);
            self.walk_y[i] = @intCast(y);
            self.walk_z[i] = @intCast(z);
        }

        self.reset();
    }

    pub fn reset(self: *Part08Void) void {
        self.vbl = 0;
        self.ang_x = 0;
        self.ang_y = 0;
        self.ang_z = 0;
        self.active_dots = 100;
        self.walk_head = 0;
        self.pal_idx = 0;
        self.split_y = 256;
        @memset(&self.density, 0);
    }

    pub fn stepVbl(self: *Part08Void) void {
        self.vbl += 1;

        // Exact 08_part @ 0x0b26..0x0b32 angular velocities
        self.ang_x +%= 0x13;
        self.ang_y +%= 0x48;
        self.ang_z +%= 0x0A;

        // Grow active dots (+100/VBL up to full walk, matching 0x0b06..0x0b0e)
        if (self.active_dots < WALK_STEPS) {
            self.active_dots = @min(WALK_STEPS, self.active_dots + 100);
        }
        // Slowly crawl window along the 3D random walk chain (exact 0x09d4)
        self.walk_head = (self.walk_head + 10) % WALK_STEPS;

        // Vertical Copper split sweep every 456 VBLs (0x1c8), exact 0x0a92..0x0b02
        const phase_idx = (self.vbl / 456) & 3;
        const local_t = self.vbl % 456;
        if (local_t >= 410) {
            const dt: u32 = local_t - 410;
            const y_off: u32 = (dt * dt * 307) / 2116;
            self.split_y = @min(SRC_H, y_off);
        } else {
            self.split_y = SRC_H;
        }
        self.pal_idx = phase_idx;

        // Clear 96x96 shadebob density buffer every frame (exact 08_part @ 0x03ec)
        @memset(&self.density, 0);

        // Orthographic 3D rotation matrix via exact shared Nexus 7 sine/cosine LUT
        const ax: i32 = @intCast((self.ang_x >> 3) & 0x7FF);
        const ay: i32 = @intCast((self.ang_y >> 3) & 0x7FF);
        const az: i32 = @intCast((self.ang_z >> 3) & 0x7FF);

        const sx: i32 = fixed.sinQ8(ax);
        const cx: i32 = fixed.cosQ8(ax);
        const sy: i32 = fixed.sinQ8(ay);
        const cy: i32 = fixed.cosQ8(ay);
        const sz: i32 = fixed.sinQ8(az);
        const cz: i32 = fixed.cosQ8(az);

        // Precompute 2D projected basis vectors (exact 08_part @ 0x03fe..0x04ec)
        // Row X: (m00, m01, m02), Row Y: (m10, m11, m12) in Q8 fixed-point
        const m00 = (cy * cz) >> 8;
        const m01 = (((sx * sy) >> 8) * cz - cx * sz) >> 8;
        const m02 = (((cx * sy) >> 8) * cz + sx * sz) >> 8;

        const m10 = (cy * sz) >> 8;
        const m11 = (((sx * sy) >> 8) * sz + cx * cz) >> 8;
        const m12 = (((cx * sy) >> 8) * sz - sx * cz) >> 8;

        // Exact additive shadebob density accumulation (`addq.b #1, (a5, d4.w)`)
        // Centered at (48, 49) in 96x96 space (exact 08_part @ 0x0554: #$300000, #$310000)
        const count = self.active_dots;
        const head = self.walk_head;
        var i: usize = 0;
        while (i < count) : (i += 1) {
            const idx = (head + i) % WALK_STEPS;
            const px: i32 = self.walk_x[idx];
            const py: i32 = self.walk_y[idx];
            const pz: i32 = self.walk_z[idx];

            const gx: i32 = 48 + ((px * m00 + py * m01 + pz * m02) >> 8);
            const gy: i32 = 49 + ((px * m10 + py * m11 + pz * m12) >> 8);
            if (gx >= 0 and gx < CLUSTER_N and gy >= 0 and gy < CLUSTER_N) {
                const off = @as(usize, @intCast(gy)) * CLUSTER_N + @as(usize, @intCast(gx));
                const v = self.density[off];
                if (v < 31) self.density[off] = v + 1;
            }
        }
    }

    fn fadeFromWhite(target: u32, step: u32) u32 {
        // step: 0 = white, 16 = full target color (exact 08_part @ 0x0316..0x03e6)
        if (step >= 16) return target;
        const inv = 16 - step;
        const r = (255 * inv + ((target >> 16) & 0xFF) * step) >> 4;
        const g = (255 * inv + ((target >> 8) & 0xFF) * step) >> 4;
        const b = (255 * inv + (target & 0xFF) * step) >> 4;
        return 0xFF00_0000 | (r << 16) | (g << 8) | b;
    }

    pub fn render(self: *const Part08Void, out_fb: []u32, width: usize, height: usize) void {
        const fade_step: u32 = @min(16, self.vbl);
        const pal_cur = &self.palettes[self.pal_idx];
        const pal_next = &self.palettes[(self.pal_idx + 1) & 3];

        var bg_live: [4]u32 = undefined;
        for (0..4) |i| bg_live[i] = fadeFromWhite(self.bg_pal[i], fade_step);

        // Top-left HIRES "SHADE / CLUSTER" caption slide-in over first 350 VBLs (exact 08_part @ 0x0a26)
        const slide_rem: usize = if (self.vbl < 350) 350 - self.vbl else 0;
        const cap_x_slide: usize = @min(344, (slide_rem * slide_rem) >> 4);

        // 96x96 shadebob buffer displayed at 2x2 chunky pixels (192x192) at x=64..256, y=56..248
        const cl_x0: usize = 64;
        const cl_y0: usize = 56;

        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const pal = if (sy < self.split_y) pal_cur else pal_next;
            const row_off = sy * SRC_W;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            const in_cap = (sy >= 12 and sy < 42);
            const cap_y = if (in_cap) sy - 12 else 0;

            const in_cl_y = (sy >= cl_y0 and sy < cl_y0 + CLUSTER_N * 2);
            const cl_row = if (in_cl_y) ((sy - cl_y0) >> 1) * CLUSTER_N else 0;

            for (0..width) |dx| {
                const sx = (dx * SRC_W) / width;

                var col: u32 = bg_live[BG_RAW[row_off + sx] & 3];

                if (in_cl_y and sx >= cl_x0 and sx < cl_x0 + CLUSTER_N * 2) {
                    const d = self.density[cl_row + ((sx - cl_x0) >> 1)];
                    if (d > 0) {
                        const raw_c = pal[d];
                        col = if (fade_step < 16) fadeFromWhite(raw_c, fade_step) else raw_c;
                    }
                }

                if (in_cap) {
                    // Exact top-left HIRES (640px) slide from outside the LEFT edge into top-left
                    // (08_part @ 0x0a72: bpl_ptr = cop8 + 0x0e + (d0>>5) -> reads cx = hx + slide):
                    //   0 = transparent, 1 = #EBEBEB, 2 = #8F8F8F, 3 = #000000 (transparent over bg)
                    const hx = (dx * 640) / width;
                    const cx = hx + cap_x_slide;
                    if (cx < 352) {
                        const cv = CAP_RAW[cap_y * 352 + cx];
                        if (cv == 1) {
                            col = 0xFFEB_EBEB;
                        } else if (cv == 2) {
                            col = 0xFF8F_8F8F;
                        }
                    }
                }
                dst_row[dx] = col;
            }
        }
    }
};

test "Part08Void builds bounded 3D walk and accumulates additive shadebob density" {
    const allocator = std.testing.allocator;
    const p8 = try allocator.create(Part08Void);
    defer allocator.destroy(p8);
    p8.init();

    for (0..WALK_STEPS) |i| {
        const x: i32 = p8.walk_x[i];
        const y: i32 = p8.walk_y[i];
        const z: i32 = p8.walk_z[i];
        try std.testing.expect(x * x + y * y + z * z < 2025);
    }

    for (0..60) |_| p8.stepVbl();
    const fb = try allocator.alloc(u32, SRC_W * SRC_H);
    defer allocator.free(fb);
    p8.render(fb, SRC_W, SRC_H);

    var peak_density: u8 = 0;
    for (p8.density) |d| {
        if (d > peak_density) peak_density = d;
    }
    try std.testing.expect(peak_density >= 6);
}
