//! Exact reverse-engineered Zig port of Nexus 7 Part 4 (`09_part_08a38c.bin` +
//! `06_part_07fea0.bin`, song positions `0x08:00` .. `0x09:3F`):
//!   - 320x256 4-color starry nebula background (`06_part + 0x0a000`), fading in
//!     from black over 50 VBLs (`0246`)
//!   - Bouncing 3D hollow 5-ring golden sphere (radius 100, exact latitude rings
//!     `[-85..-63]`, `[-48..-26]`, `[-11..+11]`, `[+26..+48]`, `[+63..+85]` from
//!     `$07d4..$07fc`) driven by the zero-multiply trig-identity rotation matrix
//!     (`0d82..0ea4`) using the ripped shared sine LUT (`sin_lut.bin`)
//!   - Front rings shaded by the ripped 208x200x4bpp Phong sphere lighting map
//!     (`06_part + 0x0f050`) + exact 16-color golden-bronze AGA palette; interior
//!     back rings visible through gaps in exact `#331b07`.

const std = @import("std");
const fixed = @import("fixed.zig");

const BG_PIXELS = @embedFile("part04_bg.bin");
const SPHERE_SHADE = @embedFile("part04_sphere_shade.bin");
const PALETTE_BYTES = @embedFile("part04_palette.bin");

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;
const SPH_W: usize = 208;
const SPH_H: usize = 200;
const SPH_CX: i32 = 100; // Exact circle center of `part04_sphere_shade.bin` (`x=[0..199]`, 8px right pad)
const SPH_CY: i32 = 100;
const SPH_R2: i32 = 10_000; // $2710 = 100^2

const FRONT_PAL: [16]u32 = blk: {
    var arr: [16]u32 = undefined;
    for (0..16) |i| {
        arr[i] = 0xFF00_0000 | std.mem.readInt(u32, PALETTE_BYTES[i * 4 ..][0..4], .little);
    }
    break :blk arr;
};

const BACK_RING_COL: u32 = 0xFF00_0000 | std.mem.readInt(u32, PALETTE_BYTES[16 * 4 ..][0..4], .little);

const BG_TARGET: [4]u32 = blk: {
    var arr: [4]u32 = undefined;
    for (0..4) |i| {
        arr[i] = std.mem.readInt(u32, PALETTE_BYTES[(17 + i) * 4 ..][0..4], .little);
    }
    break :blk arr;
};

pub const Part04Sphere = struct {
    /// Precomputed front-hemisphere depth `dz = sqrt(10000 - dx^2 - dy^2)` (`-1` outside circle).
    dz_lut: [SPH_W * SPH_H]i8,

    /// Internal 320x256 XRGB8888 chunky composition buffer.
    canvas: [SRC_W * SRC_H]u32,

    /// Live faded 4-color background palette (`0246`: 0..50 VBLs from black).
    bg_pal: [4]u32 = @splat(0xFF00_0000),
    fade_vbl: u16 = 0,

    /// Exact bounce & movement variables (`$104..$10c`, `$6e6..$6ee`).
    vbl_tick: i16 = 0,
    bounce_t: i16 = 0,
    bounce_amp: i16 = 256,
    vx: i16 = 3,
    bounce_period: i16 = 30,
    x_raw: i16 = 0x02E4, // 740 (`$06e6`)
    x_d1: i16 = 0x02E4, // `$06ea` (1-frame delayed `x_raw`)
    x_d2: i16 = 0x02E4, // `$06ec` (2-frame delayed `x_raw`, read by Copper @ `0x031e`)
    y_raw: i16 = 0x0164, // 356 (`$06e8`)
    disp_x: i16 = 0x02E4, // Active frame's displayed `x_d2` (snapshotted at `0x00c0` before `0x00dc`)
    disp_y: i16 = 0x0164, // Active frame's displayed `y_raw` (snapshotted at `0x00c0` before `0x00dc`)

    /// Exact 3D rotation angles in byte-offset units (`$6dc..$6e0`, masked `& 0xFFE`).
    ang_x: u16 = 0x0200,
    ang_y: u16 = 0x00F1,
    ang_z: u16 = 0x0190,

    /// Current displayed sphere pole axis `(ax, ay, az)` in Q8 (`[-256..+256]`)
    /// plus exact 4-buffer pipeline (`0x07a8`: 3-frame lag between CPU render and Copper display).
    axis_x: i32 = 0,
    axis_y: i32 = 0,
    axis_z: i32 = 256,
    axis_ring: [4][3]i32 = @splat(.{ 0, 0, 256 }),
    axis_wr: usize = 0,

    pub fn init(self: *Part04Sphere) void {
        // Precompute exact hemisphere Z table for radius-100 sphere inside 208x200 box
        for (0..SPH_H) |sy| {
            const dy: i32 = @as(i32, @intCast(sy)) - SPH_CY;
            for (0..SPH_W) |sx| {
                const dx: i32 = @as(i32, @intCast(sx)) - SPH_CX;
                const r2 = dx * dx + dy * dy;
                if (r2 <= SPH_R2) {
                    const dz = std.math.sqrt(@as(u32, @intCast(SPH_R2 - r2)));
                    self.dz_lut[sy * SPH_W + sx] = @intCast(dz);
                } else {
                    self.dz_lut[sy * SPH_W + sx] = -1;
                }
            }
        }
        self.reset();
    }

    pub fn reset(self: *Part04Sphere) void {
        self.fade_vbl = 0;
        self.vbl_tick = 0;
        self.bounce_t = 0;
        self.bounce_amp = 256;
        self.vx = 3;
        self.bounce_period = 30;
        self.x_raw = 0x02E4;
        self.x_d1 = 0x02E4;
        self.x_d2 = 0x02E4;
        self.y_raw = 0x0164;
        self.disp_x = 0x02E4;
        self.disp_y = 0x0164;
        self.ang_x = 0x0200;
        self.ang_y = 0x00F1;
        self.ang_z = 0x0190;
        @memset(&self.canvas, 0xFF00_0000);
        self.updateBgFade();
        const init_ax = self.computeRotationAxis();
        self.axis_ring = @splat(init_ax);
        self.axis_wr = 0;
        self.axis_x = init_ax[0];
        self.axis_y = init_ax[1];
        self.axis_z = init_ax[2];
    }

    /// Advances Part 4 by one 50Hz PAL VBL (`00a6..00ec` in `09_part_08a38c.bin`).
    pub fn stepVbl(self: *Part04Sphere) void {
        // 1. Background 50-VBL fade-in (`0246..0318`)
        if (self.fade_vbl <= 50) {
            self.updateBgFade();
            self.fade_vbl += 1;
        }

        // 2. Exact `0x00bc..0x00c0` Copper display snapshot:
        //    Displays 2-frame delayed `x_d2` (`$06ec`), current `y_raw` (`$06e8`),
        //    and 3-frame delayed 4-buffer sphere rotation axis (`0x07a8`)!
        self.disp_x = self.x_d2;
        self.disp_y = self.y_raw;
        const rd_idx = (self.axis_wr + 1) & 3;
        self.axis_x = self.axis_ring[rd_idx][0];
        self.axis_y = self.axis_ring[rd_idx][1];
        self.axis_z = self.axis_ring[rd_idx][2];

        // 3. Exact `0x072e..0x073e` x_raw shift register (`$06e6 -> $06ea -> $06ec`)
        self.x_d2 = self.x_d1;
        self.x_d1 = self.x_raw;

        // 4. Exact 3D rotation matrix 3rd row (`0d82..0ea4`) written to back ring buffer
        self.axis_ring[self.axis_wr] = self.computeRotationAxis();
        self.axis_wr = (self.axis_wr + 1) & 3;
        self.ang_x +%= 0x1E;
        self.ang_y +%= 0x0A;
        self.ang_z +%= 0x06;

        // 5. Exact parabolic vertical bounce + horizontal bounce (`010e..0192`)
        const t: i32 = self.bounce_t;
        const T: i32 = self.bounce_period;
        const amp: i32 = self.bounce_amp;
        const y_calc: i32 = (((t * t - T * T) * amp) >> 9) + 0x0104;
        self.y_raw = @intCast(y_calc);

        self.bounce_amp -= 1;
        if (self.bounce_amp < 0x64) self.bounce_amp = 0x64;

        if (self.vbl_tick < 0x352) {
            self.bounce_t += 1;
            if (self.bounce_t == self.bounce_period) {
                self.bounce_period = 0x1C; // 28
                self.bounce_t = -0x1C;
            }
        } else if (self.bounce_t < 0x28) {
            // Exact `09_part @ 0x00ea`: let sphere drop cleanly off the bottom until `bounce_t == 0x28`
            // (`top_y >= 319 > 256`), then stay off-screen until Part 5 starts at `$0A:00`.
            self.bounce_t += 1;
        }

        self.x_raw +%= self.vx;
        if (self.x_raw <= 0x02E4 or self.x_raw >= 0x0357) {
            self.vx = -self.vx;
        }

        self.vbl_tick +%= 1;
    }

    fn updateBgFade(self: *Part04Sphere) void {
        const t: i32 = @intCast(@min(self.fade_vbl, 50));
        for (0..4) |i| {
            const c = BG_TARGET[i];
            const r: u32 = @intCast(@divTrunc(@as(i32, @intCast((c >> 16) & 0xFF)) * t, 50));
            const g: u32 = @intCast(@divTrunc(@as(i32, @intCast((c >> 8) & 0xFF)) * t, 50));
            const b: u32 = @intCast(@divTrunc(@as(i32, @intCast(c & 0xFF)) * t, 50));
            self.bg_pal[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
        }
    }

    /// Replicates `0d82..0ea4` using the exact ripped `fixed.SIN_LUT` (2048 period, Q8 [-256..256]).
    fn computeRotationAxis(self: *const Part04Sphere) [3]i32 {
        // Original uses byte offsets masked by 0xFFE -> divide by 2 for 11-bit index (0..2047)
        const a: i32 = @intCast((self.ang_x & 0xFFE) >> 1);
        const b: i32 = @intCast((self.ang_y & 0xFFE) >> 1);
        const c: i32 = @intCast((self.ang_z & 0xFFE) >> 1);

        const a3 = a - b;
        const a4 = a + c;
        const a5 = a - c;
        const d0 = a + b;
        const d3 = a - b + c;
        const d4 = a + b + c;
        const d5 = a + b - c;
        const d6 = a - b - c;

        // Exact 3rd row (`$eb2`, `$eb4`, `$eb6`) from `0e58..0e9e`
        const sin_d4: i32 = fixed.sinQ8(d4);
        const sin_d5: i32 = fixed.sinQ8(d5);
        const sin_d3: i32 = fixed.sinQ8(d3);
        const sin_d6: i32 = fixed.sinQ8(d6);
        const cos_a5: i32 = fixed.cosQ8(a5);
        const cos_a4: i32 = fixed.cosQ8(a4);

        const cos_d4: i32 = fixed.cosQ8(d4);
        const cos_d5: i32 = fixed.cosQ8(d5);
        const cos_d3: i32 = fixed.cosQ8(d3);
        const cos_d6: i32 = fixed.cosQ8(d6);
        const sin_a4: i32 = fixed.sinQ8(a4);
        const sin_a5: i32 = fixed.sinQ8(a5);

        return .{
            (((sin_d4 + sin_d5 - sin_d3 - sin_d6) >> 1) + cos_a5 - cos_a4) >> 1,
            (((cos_d4 - cos_d5 - cos_d3 + cos_d6) >> 1) + sin_a4 + sin_a5) >> 1,
            (@as(i32, fixed.cosQ8(d0)) + @as(i32, fixed.cosQ8(a3))) >> 1,
        };
    }

    /// Exact ring/cap parity from `09_part_08a38c.bin @ 0x07d8..0x0802`:
    /// solid polar caps (`|h| >= 85`) + 4 latitude rings (`48..63` and `11..26`),
    /// with open gaps at equator (`-11..+11`), `26..48`, and `63..85`.
    inline fn inRingBand(h: i32) bool {
        const ah = @abs(h);
        return (ah >= 85) or (ah >= 48 and ah <= 63) or (ah >= 11 and ah <= 26);
    }

    /// Composes Layer A (background) + Layer B (Phong shade) + Layer C (5 hollow 3D rings),
    /// then scales crisp 320x256 -> `out_fb` (exact 3x = 960x768 centered on 1024x768).
    pub fn render(self: *Part04Sphere, out_fb: []u32, width: usize, height: usize) void {
        // 1. Fill 320x256 canvas with Layer A starry nebula background
        for (0..SRC_W * SRC_H) |i| {
            self.canvas[i] = self.bg_pal[BG_PIXELS[i]];
        }

        // 2. Composite the bouncing 208x200 hollow 5-ring golden sphere
        // `left_x = disp_x - 0x2e3` (1..118), `top_y = disp_y - 100` (exact `031e` + `0352`)
        const left_x: i32 = @as(i32, self.disp_x) - 0x02E3;
        const top_y: i32 = @as(i32, self.disp_y) - 100;

        const ax = self.axis_x;
        const ay = self.axis_y;
        const az = self.axis_z;

        const sy_start: usize = if (top_y < 0) @intCast(@min(@as(i32, SPH_H), -top_y)) else 0;
        const sy_end: usize = if (top_y + @as(i32, SPH_H) > @as(i32, SRC_H))
            @intCast(@max(@as(i32, 0), @as(i32, SRC_H) - top_y))
        else
            SPH_H;

        for (sy_start..sy_end) |sy| {
            const screen_y: usize = @intCast(top_y + @as(i32, @intCast(sy)));
            const dy: i32 = @as(i32, @intCast(sy)) - SPH_CY;
            const y_term = dy * ay;
            const dst_row = self.canvas[screen_y * SRC_W ..][0..SRC_W];
            const lut_row = self.dz_lut[sy * SPH_W ..][0..SPH_W];
            const shade_row = SPHERE_SHADE[sy * SPH_W ..][0..SPH_W];

            for (0..SPH_W) |sx| {
                const dz = lut_row[sx];
                if (dz < 0) continue;

                const screen_x = left_x + @as(i32, @intCast(sx));
                if (screen_x < 0 or screen_x >= @as(i32, SRC_W)) continue;

                const dx: i32 = @as(i32, @intCast(sx)) - SPH_CX;
                const xy_dot = dx * ax + y_term;
                const z_term = @as(i32, dz) * az;

                // Right-handed 3D (`+Z` into screen -> front hemisphere has `z = -dz`, back has `+dz`)
                const h_front = (xy_dot - z_term) >> 8;
                if (inRingBand(h_front)) {
                    const shade = shade_row[sx];
                    if (shade > 0) {
                        dst_row[@intCast(screen_x)] = FRONT_PAL[shade];
                    } else {
                        dst_row[@intCast(screen_x)] = BACK_RING_COL;
                    }
                } else {
                    const h_back = (xy_dot + z_term) >> 8;
                    if (inRingBand(h_back)) {
                        dst_row[@intCast(screen_x)] = BACK_RING_COL;
                    }
                }
            }
        }

        // 3. Present 320x256 edge-to-edge onto output framebuffer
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

test "Part04Sphere renders bouncing golden rings over nebula background" {
    const allocator = std.testing.allocator;
    const p4 = try allocator.create(Part04Sphere);
    defer allocator.destroy(p4);
    p4.init();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    // Advance 175 VBLs so amp has settled to 100 and sphere is bouncing cleanly in mid-screen
    for (0..175) |_| p4.stepVbl();

    // Verify 3D rotation axis is unit length (~256^2 = 65536)
    const norm2 = p4.axis_x * p4.axis_x + p4.axis_y * p4.axis_y + p4.axis_z * p4.axis_z;
    try std.testing.expect(norm2 > 60_000 and norm2 < 70_000);

    p4.render(fb, 320, 256);

    var gold_px: usize = 0;
    var back_px: usize = 0;
    for (fb) |px| {
        if (px == BACK_RING_COL) {
            back_px += 1;
        } else {
            for (FRONT_PAL[2..]) |fc| {
                if (px == fc) {
                    gold_px += 1;
                    break;
                }
            }
        }
    }
    try std.testing.expect(gold_px > 2000);
    try std.testing.expect(back_px > 500);
}
