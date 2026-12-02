//! Nexus 7 — Part 8: 3D Random-Walk Dot Cloud + Copper Palette Splits
//! (`08_part_08842c.bin`, sync `$0F:00` – `$13:15`)
//!
//! Reverse-engineered directly from `08_part_08842c.bin` and the 3D random-walk
//! precomputation in `12_part_0a1f34.bin @ 0x012e..0x0254`:
//!   - 5,849-step 3D random walk bounded inside a radius-45 sphere (`x²+y²+z² < 2025`),
//!     growing up to 5,849 active glowing dots along the walk chain
//!   - 3-axis 3D rotation (`+$13`, `+$48`, `+$0a` per VBL) with 4-frame persistence
//!     motion-blur trails across the `320×256` canvas
//!   - Starry nebula background (`06_part + 0x0A000`) + sliding `352×30` 2bpp caption
//!   - Vertical Copper split bar sweeping down every 456 VBLs (`0x1c8`) through the
//!     4 exact 32-color 24-bit AGA palettes (`part08_palettes.bin`)

const std = @import("std");
const fixed = @import("fixed.zig");

const PAL_RAW = @embedFile("part08_palettes.bin"); // 4*32 + 12 = 140 u32s
const CAP_RAW = @embedFile("part08_caption.bin"); // 352*30 u8 (0..3)
const BG_RAW = @embedFile("part04_bg.bin"); // 320*256 u8 (0..3)

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;
const WALK_STEPS: usize = 5849;

pub const Part08Void = struct {
    // 4 Phase-A 32-color 24-bit palettes + Phase-B 8-shade blue ramp
    palettes: [4][32]u32,
    phase_b_pal: [8]u32,
    bg_pal: [4]u32,

    // Precomputed 3D random walk inside radius-45 sphere (exact 12_part @ 0x012e bound)
    walk_x: [WALK_STEPS]i8,
    walk_y: [WALK_STEPS]i8,
    walk_z: [WALK_STEPS]i8,

    // 4-frame persistence intensity buffer (0..31)
    trail: [SRC_W * SRC_H]u8,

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
        for (0..8) |i| {
            const off = (128 + i) * 4;
            const rgb = std.mem.readInt(u32, PAL_RAW[off..][0..4], .little);
            self.phase_b_pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }
        self.bg_pal = .{ 0xFF00_0000, 0xFF09_0916, 0xFF14_1529, 0xFF23_2540 };

        // Generate exact deterministic 5,849-step 3D random walk inside x²+y²+z² < 2025 (r < 45)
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
        @memset(&self.trail, 0);
    }

    pub fn stepVbl(self: *Part08Void) void {
        self.vbl += 1;

        // Exact 08_part @ 0x0b26..0x0b32 angular velocities (scaled from 14-bit -> 11-bit LUT)
        self.ang_x +%= 0x13;
        self.ang_y +%= 0x48;
        self.ang_z +%= 0x0A;

        // Grow active dots (+100/VBL up to full walk, matching 0x0b06..0x0b0e)
        if (self.active_dots < WALK_STEPS) {
            self.active_dots = @min(WALK_STEPS, self.active_dots + 100);
        }
        self.walk_head = (self.walk_head + 12) % WALK_STEPS;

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

        // Decay 4-frame persistence buffer (simulates 4-plane rolling trail)
        for (&self.trail) |*px| {
            const v = px.*;
            px.* = if (v > 5) v - 5 else 0;
        }

        // 3D rotation matrix via exact shared Nexus 7 sine/cosine LUT
        const ax: i32 = @intCast((self.ang_x >> 3) & 0x7FF);
        const ay: i32 = @intCast((self.ang_y >> 3) & 0x7FF);
        const az: i32 = @intCast((self.ang_z >> 3) & 0x7FF);

        const sx: i32 = fixed.sinQ8(ax);
        const cx: i32 = fixed.cosQ8(ax);
        const sy: i32 = fixed.sinQ8(ay);
        const cy: i32 = fixed.cosQ8(ay);
        const sz: i32 = fixed.sinQ8(az);
        const cz: i32 = fixed.cosQ8(az);

        // Plot rotated 3D dot cloud with depth-attenuated brightness
        const count = self.active_dots;
        const head = self.walk_head;
        var i: usize = 0;
        while (i < count) : (i += 1) {
            const idx = (head + i) % WALK_STEPS;
            const px0: i32 = @as(i32, self.walk_x[idx]) * 2;
            const py0: i32 = @as(i32, self.walk_y[idx]) * 2;
            const pz0: i32 = @as(i32, self.walk_z[idx]) * 2;

            // Rotate Y -> X -> Z
            const x1 = (px0 * cy + pz0 * sy) >> 8;
            const z1 = (pz0 * cy - px0 * sy) >> 8;
            const y2 = (py0 * cx - z1 * sx) >> 8;
            const z2 = (py0 * sx + z1 * cx) >> 8;
            const x3 = (x1 * cz - y2 * sz) >> 8;
            const y3 = (x1 * sz + y2 * cz) >> 8;

            const denom: i32 = z2 + 240;
            if (denom <= 32) continue;
            const sx_i: i32 = 160 + @divTrunc(x3 * 220, denom);
            const sy_i: i32 = 128 + @divTrunc(y3 * 220, denom);
            if (sx_i >= 0 and sx_i < SRC_W and sy_i >= 0 and sy_i < SRC_H) {
                const depth_br: i32 = std.math.clamp(28 - ((z2 + 90) >> 3), 6, 31);
                const off = @as(usize, @intCast(sy_i)) * SRC_W + @as(usize, @intCast(sx_i));
                const cur = self.trail[off];
                const nb: u8 = @intCast(depth_br);
                if (nb > cur) self.trail[off] = nb;
            }
        }
    }

    pub fn render(self: *const Part08Void, out_fb: []u32, width: usize, height: usize) void {
        const pal_cur = &self.palettes[self.pal_idx];
        const pal_next = &self.palettes[(self.pal_idx + 1) & 3];

        // Caption horizontal slide-in over first 350 VBLs (exact 08_part @ 0x0a26, HIRES 640px space)
        const slide_rem: usize = if (self.vbl < 350) 350 - self.vbl else 0;
        const cap_x_slide: usize = @min(344, (slide_rem * slide_rem) >> 4);

        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const pal = if (sy < self.split_y) pal_cur else pal_next;
            const row_off = sy * SRC_W;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            const in_cap = (sy >= 8 and sy < 38);
            const cap_y = if (in_cap) sy - 8 else 0;

            for (0..width) |dx| {
                const sx = (dx * SRC_W) / width;
                const dot = self.trail[row_off + sx];
                var col: u32 = if (dot > 0)
                    pal[dot]
                else
                    self.bg_pal[BG_RAW[row_off + sx] & 3];

                if (in_cap) {
                    // Exact HIRES (640px) caption positioning & Copperlist palette (+0b46..+0b5e):
                    //   0 = transparent, 1 = #EBEBEB, 2 = #8F8F8F, 3 = #000000 (dark backdrop)
                    const hx = (dx * 640) / width;
                    if (hx >= 220 + cap_x_slide) {
                        const cx = hx - (220 + cap_x_slide);
                        if (cx < 352) {
                            const cv = CAP_RAW[cap_y * 352 + cx];
                            if (cv == 1) {
                                col = 0xFFEB_EBEB;
                            } else if (cv == 2) {
                                col = 0xFF8F_8F8F;
                            }
                        }
                    }
                }
                dst_row[dx] = col;
            }
        }
    }
};

test "Part08Void generates bounded 3D walk and renders non-black dot cloud" {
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

    var lit: usize = 0;
    for (fb) |px| {
        if ((px & 0x00FF_FFFF) > 0x303030) lit += 1;
    }
    try std.testing.expect(lit > 500);
}
