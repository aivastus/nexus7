//! Exact reverse-engineered Zig port of Nexus 7 Part 7 (`12_part_0a1f34.bin`,
//! song positions `0x0C:3C` .. `0x0E:3F`):
//!   - 6-beam volumetric light-beam metallic sphere at `(100, 128)` (radius `81`)
//!   - 6 emitters `(±150, 0, 0)`, `(0, ±150, 0)`, `(0, 0, ±150)` rotated by the exact
//!     4-phase angular velocity schedule (`$ce2..$d00`) & zero-multiply 3x3 trig-identity
//!     rotation matrix (`0d34..0e9a`) using the ripped shared sine LUT (`sin_lut.bin`)
//!   - Translucent volumetric light cones extending to the 320x256 screen borders
//!     with additive multi-beam overlap in the exact 64-color AGA palette (`1202`)
//!   - Foreshortened glowing silver-blue (`#8888aa`) portal ellipses on front-facing
//!     emitters (`ez < 0`) + dynamic blinding white camera lens-flare flash whenever
//!     any beam sweeps directly into the viewer (`ez < -140`, `0356..0374`).

const std = @import("std");
const fixed = @import("fixed.zig");

const BG_PIXELS = @embedFile("part04_bg.bin");
const PALETTE_BYTES = @embedFile("part07_palette.bin");

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;

const INIT_CX: i32 = 100; // `$11fe` initial (`$0064`)
const INIT_CY: i32 = 128; // `$1200` initial (`$0080`)
const INIT_SCALE: i32 = 130; // `$0ac2` initial (`$0082`)

const TARGET_PAL64: [64]u32 = blk: {
    var arr: [64]u32 = undefined;
    for (0..64) |i| {
        arr[i] = std.mem.readInt(u32, PALETTE_BYTES[i * 4 ..][0..4], .little);
    }
    break :blk arr;
};

/// Exact 6 emitter basis vectors from `12_part_0a1f34.bin` @ `0x0ed6`.
const EMITTERS = [6][3]i32{
    .{ 0, 0, -150 },
    .{ 0, 0, 150 },
    .{ -150, 0, 0 },
    .{ 150, 0, 0 },
    .{ 0, -150, 0 },
    .{ 0, 150, 0 },
};

/// Exact 4-phase rotation velocity table from `12_part_0a1f34.bin` @ `0x0ce4` (changes every 225 VBLs).
const ROT_VELS = [4][3]i16{
    .{ 14, 4, 84 },
    .{ 69, 16, 32 },
    .{ 23, 32, 71 },
    .{ -15, -34, 23 },
};

const RotEmitter = struct {
    x: i32,
    y: i32,
    z: i32,
};

pub const Part07Beams = struct {
    /// Per-pixel 6-bitplane composition index (`0..63`):
    ///   bits 4..5 = background nebula (0..3)
    ///   bit  3    = inside sphere body (0/1)
    ///   bits 1..2 = overlapping beam intensity (0..3)
    ///   bit  0    = front-facing glowing portal ellipse (0/1)
    beam_count: [SRC_W * SRC_H]u8,
    portal_mask: [SRC_W * SRC_H]u8,
    canvas: [SRC_W * SRC_H]u32,

    /// Live 64-color palette modulated by intro white-fade + camera lens-flare flash.
    live_pal64: [64]u32,

    vbl_tick: u32 = 0,
    phase_tick: u32 = 0,
    ang_x: u16 = 0,
    ang_y: u16 = 0,
    ang_z: u16 = 0,
    /// Exact `12_part @ 0x03f4..0x0474` 28-VBL beat-pulse scale & Lissajous motion state
    beat_ctr: i32 = 0,
    pos_x_ang: u16 = 0,
    pos_y_ang: u16 = 0,
    sph_cx: i32 = INIT_CX,
    sph_cy: i32 = INIT_CY,
    sph_scale: i32 = INIT_SCALE,
    /// Current-frame (cx, cy, scale) used by sphere+beams (`0x010e`, `0x0116`) before `0x03f4` updates for portals/next frame
    draw_cx: i32 = INIT_CX,
    draw_cy: i32 = INIT_CY,
    draw_scale: i32 = INIT_SCALE,
    emitters_rot: [6]RotEmitter = undefined,

    pub fn init(self: *Part07Beams) void {
        self.reset();
    }

    pub fn reset(self: *Part07Beams) void {
        self.vbl_tick = 0;
        self.phase_tick = 0;
        self.ang_x = 0;
        self.ang_y = 0;
        self.ang_z = 0;
        self.beat_ctr = 0;
        self.pos_x_ang = 0;
        self.pos_y_ang = 0;
        self.sph_cx = INIT_CX;
        self.sph_cy = INIT_CY;
        self.sph_scale = INIT_SCALE;
        self.draw_cx = INIT_CX;
        self.draw_cy = INIT_CY;
        self.draw_scale = INIT_SCALE;
        @memset(&self.beam_count, 0);
        @memset(&self.portal_mask, 0);
        @memset(&self.canvas, 0xFFFF_FFFF);
        self.updateRotation();
        self.updatePalette();
    }

    /// Advances Part 7 by one 50Hz PAL VBL (`0100..0130` in `12_part_0a1f34.bin`).
    pub fn stepVbl(self: *Part07Beams) void {
        // Snapshot (cx, cy, scale) for sphere circle (`0x0262`) & beam cones (`0x04c6`)
        self.draw_cx = self.sph_cx;
        self.draw_cy = self.sph_cy;
        self.draw_scale = self.sph_scale;

        // Exact 4-phase rotation velocity schedule (`0d06..0d32`, 225 VBLs per phase)
        const phase = (self.phase_tick / 0xE1) % 4;
        const vel = ROT_VELS[phase];
        self.ang_x +%= @bitCast(vel[0]);
        self.ang_y +%= @bitCast(vel[1]);
        self.ang_z +%= @bitCast(vel[2]);
        self.phase_tick = (self.phase_tick + 1) % (0xE1 * 4);

        self.updateRotation();
        self.updatePalette();

        // Exact `12_part @ 0x03f4..0x046c` 28-VBL parabolic heartbeat scale (80..135) + Lissajous orbit
        var t: i32 = self.beat_ctr - 14;
        if (t == 14) {
            self.beat_ctr = 0;
            t = -14;
        }
        self.sph_scale = @divTrunc(t * t * 0x37, 0xC4) + 0x50;
        self.beat_ctr += 1;

        const sx_idx: i32 = @intCast((self.pos_x_ang & 0xFFE) >> 1);
        const sy_idx: i32 = @intCast((self.pos_y_ang & 0xFFE) >> 1);
        self.sph_cx = 160 + ((@as(i32, fixed.sinQ8(sx_idx)) * 0x41) >> 8);
        self.sph_cy = 128 + ((@as(i32, fixed.sinQ8(sy_idx)) * 0x23) >> 8);
        self.pos_x_ang +%= 0x10;
        self.pos_y_ang +%= 0x22;

        self.vbl_tick +%= 1;
    }

    /// Exact zero-multiply 3x3 trig-identity rotation matrix (`0d34..0e9a`).
    fn updateRotation(self: *Part07Beams) void {
        const a: i32 = @intCast((self.ang_x & 0xFFE) >> 1);
        const b: i32 = @intCast((self.ang_y & 0xFFE) >> 1);
        const c: i32 = @intCast((self.ang_z & 0xFFE) >> 1);

        const a3 = a - b;
        const a4 = a + c;
        const a5 = a - c;
        const d0 = a + b;
        const d1 = b - c;
        const d2 = b + c;
        const d3 = a - b + c;
        const d4 = a + b + c;
        const d5 = a + b - c;
        const d6 = a - b - c;

        const m0: i32 = (@as(i32, fixed.cosQ8(d2)) + @as(i32, fixed.cosQ8(d1))) >> 1;
        const m1: i32 = (@as(i32, fixed.sinQ8(d1)) - @as(i32, fixed.sinQ8(d2))) >> 1;
        const m2: i32 = -@as(i32, fixed.sinQ8(b));

        const m3: i32 = (((@as(i32, fixed.cosQ8(d4)) + @as(i32, fixed.cosQ8(d5)) - @as(i32, fixed.cosQ8(d3)) - @as(i32, fixed.cosQ8(d6))) >> 1) + @as(i32, fixed.sinQ8(a4)) - @as(i32, fixed.sinQ8(a5))) >> 1;
        const m4: i32 = (((@as(i32, fixed.sinQ8(d5)) + @as(i32, fixed.sinQ8(d3)) - @as(i32, fixed.sinQ8(d4)) - @as(i32, fixed.sinQ8(d6))) >> 1) + @as(i32, fixed.cosQ8(a4)) + @as(i32, fixed.cosQ8(a5))) >> 1;
        const m5: i32 = (-@as(i32, fixed.sinQ8(d0)) - @as(i32, fixed.sinQ8(a3))) >> 1;

        const m6: i32 = (((@as(i32, fixed.sinQ8(d4)) + @as(i32, fixed.sinQ8(d5)) - @as(i32, fixed.sinQ8(d3)) - @as(i32, fixed.sinQ8(d6))) >> 1) + @as(i32, fixed.cosQ8(a5)) - @as(i32, fixed.cosQ8(a4))) >> 1;
        const m7: i32 = (((@as(i32, fixed.cosQ8(d4)) - @as(i32, fixed.cosQ8(d5)) - @as(i32, fixed.cosQ8(d3)) + @as(i32, fixed.cosQ8(d6))) >> 1) + @as(i32, fixed.sinQ8(a4)) + @as(i32, fixed.sinQ8(a5))) >> 1;
        const m8: i32 = (@as(i32, fixed.cosQ8(d0)) + @as(i32, fixed.cosQ8(a3))) >> 1;

        for (EMITTERS, 0..) |e, i| {
            const ex = (m0 * e[0] + m1 * e[1] + m2 * e[2]) >> 8;
            const ey = (m3 * e[0] + m4 * e[1] + m5 * e[2]) >> 8;
            var ez = (m6 * e[0] + m7 * e[1] + m8 * e[2]) >> 8;
            if (ez == 0) ez = 1;
            self.emitters_rot[i] = .{ .x = ex, .y = ey, .z = ez };
        }
    }

    /// Replicates `0356..03f0`: initial fade down from Part 6's white flash + dynamic
    /// blinding white lens-flare whenever any beam points directly at the camera (`ez < -140`).
    fn updatePalette(self: *Part07Beams) void {
        // Check closest front-facing beam (`035a..0376`: d0 = 150 + min_z, capped at 10)
        var min_z: i32 = -140;
        for (self.emitters_rot) |e| {
            if (e.z <= -140) {
                min_z = e.z;
                break;
            }
        }
        const d0: i32 = std.math.clamp(150 + min_z, 0, 10); // 0 = blinding white, 10 = normal

        // Blend from `#ffffff` (d0=0) to `TARGET_PAL64` (d0=10) (`0394..04c4`)
        for (0..64) |i| {
            const c = TARGET_PAL64[i];
            const cr: i32 = @intCast((c >> 16) & 0xFF);
            const cg: i32 = @intCast((c >> 8) & 0xFF);
            const cb: i32 = @intCast(c & 0xFF);

            const r: u32 = @intCast(std.math.clamp(255 + @divTrunc((cr - 255) * d0, 10), 0, 255));
            const g: u32 = @intCast(std.math.clamp(255 + @divTrunc((cg - 255) * d0, 10), 0, 255));
            const b: u32 = @intCast(std.math.clamp(255 + @divTrunc((cb - 255) * d0, 10), 0, 255));
            self.live_pal64[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
        }
    }

    pub fn render(self: *Part07Beams, out_fb: []u32, width: usize, height: usize) void {
        @memset(&self.beam_count, 0);
        @memset(&self.portal_mask, 0);

        const cx_b: i32 = self.draw_cx;
        const cy_b: i32 = self.draw_cy;
        const sc_b: i32 = self.draw_scale;
        // Exact `12_part @ 0x0268..0x0270` Copper sphere radius = (160 * scale) >> 8 (50..84 px)
        const sph_r: i32 = (160 * sc_b) >> 8;
        const sph_r2: i32 = sph_r * sph_r;

        // 1. Rasterize volumetric translucent light-beam cones for all 6 emitters (`04c6..065c`)
        for (self.emitters_rot) |e| {
            const dx_f: f64 = @as(f64, @floatFromInt((e.x * sc_b) >> 8));
            const dy_f: f64 = @as(f64, @floatFromInt((e.y * sc_b) >> 8));
            const len_xy = @sqrt(dx_f * dx_f + dy_f * dy_f);
            if (len_xy < 2.0) continue;

            // Portal screen center & perspective radius (`0526..053e`)
            const px: f64 = @as(f64, @floatFromInt(cx_b)) + dx_f;
            const py: f64 = @as(f64, @floatFromInt(cy_b)) + dy_f;
            const r_portal: f64 = (180.0 * @as(f64, @floatFromInt(sc_b))) / @as(f64, @floatFromInt(e.z + 800));

            // Unit direction along beam and perpendicular tangent vector
            const ux = dx_f / len_xy;
            const uy = dy_f / len_xy;
            const tx = -uy * r_portal;
            const ty = ux * r_portal;

            // Cone base endpoints on portal rim (`12_part @ 0x0548..0x057a`)
            const bx0 = px + tx;
            const by0 = py + ty;
            const bx1 = px - tx;
            const by1 = py - ty;

            // Exact `12_part @ 0x0554..0x05ba` beam cone flare (`$8a / 128 = 138/128`):
            // Q0 = P0 + (dx_f, dy_f), Q1 = P1 + (dx_f, dy_f), then widened apart by 138/128.
            const q0x = bx0 + dx_f;
            const q0y = by0 + dy_f;
            const q1x = bx1 + dx_f;
            const q1y = by1 + dy_f;

            const q0x_w = q1x + (q0x - q1x) * (138.0 / 128.0);
            const q0y_w = q1y + (q0y - q1y) * (138.0 / 128.0);
            const q1x_w = q0x + (q1x - q0x) * (138.0 / 128.0);
            const q1y_w = q0y + (q1y - q0y) * (138.0 / 128.0);

            // Extend both exact cone rays (`P0 -> Q0'` and `P1 -> Q1'`) past the 320x256 border
            const r0x = q0x_w - bx0;
            const r0y = q0y_w - by0;
            const r0_len = @max(1.0, @sqrt(r0x * r0x + r0y * r0y));
            const r1x = q1x_w - bx1;
            const r1y = q1y_w - by1;
            const r1_len = @max(1.0, @sqrt(r1x * r1x + r1y * r1y));

            const far_dist: f64 = 520.0;
            const fx0 = bx0 + (r0x / r0_len) * far_dist;
            const fy0 = by0 + (r0y / r0_len) * far_dist;
            const fx1 = bx1 + (r1x / r1_len) * far_dist;
            const fy1 = by1 + (r1y / r1_len) * far_dist;

            // Rasterize volumetric light quad as two triangles adding +1 to `beam_count`
            self.fillBeamTri(bx0, by0, bx1, by1, fx1, fy1);
            self.fillBeamTri(bx0, by0, fx1, fy1, fx0, fy0);
        }

        // 2. Rasterize front-facing glowing portal ellipses (`0ac4..0be0`, `e.z < 0`, synced to same frame via `$c4a`)
        for (self.emitters_rot) |e| {
            if (e.z >= 0) continue;
            const dx_f: f64 = @as(f64, @floatFromInt((e.x * sc_b) >> 8));
            const dy_f: f64 = @as(f64, @floatFromInt((e.y * sc_b) >> 8));
            const px: f64 = @as(f64, @floatFromInt(cx_b)) + dx_f;
            const py: f64 = @as(f64, @floatFromInt(cy_b)) + dy_f;
            const r_maj: f64 = (180.0 * @as(f64, @floatFromInt(sc_b))) / @as(f64, @floatFromInt(e.z + 800));
            const cos_tilt: f64 = @max(0.12, @as(f64, @floatFromInt(-e.z)) / 150.0);
            const r_min: f64 = r_maj * cos_tilt;

            const len_xy = @sqrt(dx_f * dx_f + dy_f * dy_f);
            const ux = if (len_xy > 0.001) dx_f / len_xy else 1.0;
            const uy = if (len_xy > 0.001) dy_f / len_xy else 0.0;

            const bound: i32 = @intFromFloat(@ceil(r_maj) + 1.0);
            const ix0 = @max(@as(i32, 0), @as(i32, @intFromFloat(@floor(px))) - bound);
            const ix1 = @min(@as(i32, SRC_W - 1), @as(i32, @intFromFloat(@ceil(px))) + bound);
            const iy0 = @max(@as(i32, 0), @as(i32, @intFromFloat(@floor(py))) - bound);
            const iy1 = @min(@as(i32, SRC_H - 1), @as(i32, @intFromFloat(@ceil(py))) + bound);

            const inv_maj2 = 1.0 / (r_maj * r_maj);
            const inv_min2 = 1.0 / (r_min * r_min);

            var y = iy0;
            while (y <= iy1) : (y += 1) {
                const ry = @as(f64, @floatFromInt(y)) - py;
                const row = self.portal_mask[@as(usize, @intCast(y)) * SRC_W ..];
                var x = ix0;
                while (x <= ix1) : (x += 1) {
                    const rx = @as(f64, @floatFromInt(x)) - px;
                    const along = rx * ux + ry * uy;
                    const perp = -rx * uy + ry * ux;
                    if (along * along * inv_min2 + perp * perp * inv_maj2 <= 1.0) {
                        row[@intCast(x)] = 1;
                    }
                }
            }
        }

        // 3. Compose exact 6-bitplane AGA palette index per pixel:
        //    (bg << 4) | (in_sphere << 3) | (clamped_beams << 1) | portal_bit
        for (0..SRC_H) |y| {
            const dy: i32 = @as(i32, @intCast(y)) - cy_b;
            const dy2 = dy * dy;
            const row_off = y * SRC_W;

            for (0..SRC_W) |x| {
                const dx: i32 = @as(i32, @intCast(x)) - cx_b;
                const in_sphere: usize = if (dx * dx + dy2 <= sph_r2) 1 else 0;
                // Exact `12_part @ 0x1206` background bitplane remap relative to `part04_bg.bin`
                // (`06_part` color 2 `#260000` -> `12_part` blk 0; 1 `#001038` -> blk 1; 3 `#000a24` -> blk 2):
                const bg: usize = switch (BG_PIXELS[row_off + x]) {
                    2 => 0,
                    1 => 1,
                    3 => 2,
                    else => 3,
                };
                const beams: usize = @min(@as(usize, 3), self.beam_count[row_off + x]);
                const portal: usize = self.portal_mask[row_off + x];

                const pal_idx = (bg << 4) | (in_sphere << 3) | (beams << 1) | portal;
                self.canvas[row_off + x] = self.live_pal64[pal_idx];
            }
        }

        // 4. Present 320x256 edge-to-edge onto output framebuffer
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

    fn fillBeamTri(self: *Part07Beams, x0_f: f64, y0_f: f64, x1_f: f64, y1_f: f64, x2_f: f64, y2_f: f64) void {
        var x0 = x0_f;
        var y0 = y0_f;
        var x1 = x1_f;
        var y1 = y1_f;
        var x2 = x2_f;
        var y2 = y2_f;

        if (y0 > y1) {
            std.mem.swap(f64, &x0, &x1);
            std.mem.swap(f64, &y0, &y1);
        }
        if (y1 > y2) {
            std.mem.swap(f64, &x1, &x2);
            std.mem.swap(f64, &y1, &y2);
        }
        if (y0 > y1) {
            std.mem.swap(f64, &x0, &x1);
            std.mem.swap(f64, &y0, &y1);
        }

        const total_h = y2 - y0;
        if (total_h < 0.5) return;

        const iy_start = @max(@as(i32, 0), @as(i32, @intFromFloat(@ceil(y0))));
        const iy_end = @min(@as(i32, SRC_H - 1), @as(i32, @intFromFloat(@floor(y2))));
        if (iy_start > iy_end) return;

        var y = iy_start;
        while (y <= iy_end) : (y += 1) {
            const yf: f64 = @floatFromInt(y);
            const xa = x0 + (x2 - x0) * ((yf - y0) / total_h);
            const xb = if (yf < y1 and (y1 - y0) >= 0.5)
                x0 + (x1 - x0) * ((yf - y0) / (y1 - y0))
            else if ((y2 - y1) >= 0.5)
                x1 + (x2 - x1) * ((yf - y1) / (y2 - y1))
            else
                x1;

            const lx = @min(xa, xb);
            const rx = @max(xa, xb);
            const ix0 = @max(@as(i32, 0), @as(i32, @intFromFloat(@ceil(lx))));
            const ix1 = @min(@as(i32, SRC_W - 1), @as(i32, @intFromFloat(@floor(rx))));
            if (ix0 > ix1) continue;

            const row = self.beam_count[@as(usize, @intCast(y)) * SRC_W ..];
            var x = ix0;
            while (x <= ix1) : (x += 1) {
                row[@intCast(x)] +|= 1;
            }
        }
    }
};

test "Part07Beams renders 6-beam metallic sphere with volumetric cones and portals" {
    const allocator = std.testing.allocator;
    const p7 = try allocator.create(Part07Beams);
    defer allocator.destroy(p7);
    p7.init();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    for (0..45) |_| p7.stepVbl();
    p7.render(fb, 320, 256);

    var beam_px: usize = 0;
    var portal_px: usize = 0;
    for (p7.beam_count) |bc| {
        if (bc > 0) beam_px += 1;
    }
    for (p7.portal_mask) |pm| {
        if (pm > 0) portal_px += 1;
    }
    try std.testing.expect(beam_px > 5000);
    try std.testing.expect(portal_px > 300);
}
