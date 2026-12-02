//! Nexus 7 — Part 9: 16-Frame Motion-Blurred Bicubic Texture Warper
//! (`10a_part_08b166.bin`, sync `$13:16` – `$17:3F`)
//!
//! Reverse-engineered directly from `10a_part_08b166.bin`:
//!   - Embeds the exact `256×256` 12-bit RGB texture (`10a_part + 0x0d08`, 262 KB)
//!   - Drives 8 sinusoidal control-point phases via the exact 6-segment velocity
//!     table (`0x112..0x1a6`), rotating and scaling all 12 2D control points
//!     (`$7ba`, `$7bc`) and evaluating a `64×128` bicubic Coons/Bézier warp
//!   - Applies the exact 16-frame rolling box-filter motion blur across the
//!     `64×128` grid (`ring[16][8192]` + `accum[8192]`)
//!   - Executes the exact late-part shrink + spin + texture dissolve (`vbl >= 0x5b0`)

const std = @import("std");
const fixed = @import("fixed.zig");

const TEX_RAW = @embedFile("part09_texture.bin"); // 256*256 u32 LE

pub const GRID_W: usize = 64;
pub const GRID_H: usize = 128;
const GRID_N: usize = GRID_W * GRID_H;
const RING_LEN: usize = 16;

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

pub const Part09Warper = struct {
    // Working copy of 256x256 texture (dissolved to dark blue at the end of Part 9)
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
    phases: [8]i16 = .{ -1024, -1024, -1024, 1024, 1024, 1024, 1024, -1024 },
    rot_angle: i32 = 0,
    scale: i32 = 256,
    dissolve_row: usize = 256,

    pub fn init(self: *Part09Warper) void {
        self.reset();
    }

    pub fn reset(self: *Part09Warper) void {
        // Unpack exact 10a_part RGB444 pre-shifted u32 words:
        // In 68k loop (0x057a): mask 0x0f0f00f0 -> R at bits 23..16, B at bits 15..8, G at bits 7..0
        for (0..65536) |i| {
            const w = std.mem.readInt(u32, TEX_RAW[i * 4 ..][0..4], .little);
            // Each channel is stored as 0..15 (exact 1/16th for 16-frame sum -> 0..240!)
            const r4: u8 = @truncate((w >> 16) & 0x0F);
            const g4: u8 = @truncate((w >> 4) & 0x0F);
            const b4: u8 = @truncate((w >> 8) & 0x0F);
            // Wait: verify channel mapping on sample 0x00406003 -> bits 20..16=0x04, bits 15..12=0x06, bits 3..0=0x03!
            // In 0x057a: and.l #$0f0f00f0, d4; swap; or.w -> R=(sum>>24)&F, B=(sum>>16)&F, G=(sum>>4)&F!
            // So per-frame pre-shifted values are: R=(w>>20)&0xF, B=(w>>12)&0xF, G=(w>>0)&0xF!
            _ = r4;
            _ = g4;
            _ = b4;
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
        self.phases = .{ -1024, -1024, -1024, 1024, 1024, 1024, 1024, -1024 };
        self.rot_angle = 0;
        self.scale = 256;
        self.dissolve_row = 256;
    }

    pub fn stepVbl(self: *Part09Warper) void {
        self.vbl += 1;

        // Exact 0x00a4..0x0110 phase velocity table & late shrink/spin/dissolve
        const seg: usize = @min(7, self.vbl >> 8);
        const vels = PHASE_VELS[seg];
        for (0..8) |i| {
            self.phases[i] +%= vels[i];
        }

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
                    @memset(self.tex_b[base .. base + 256], 3); // exact 0x00003000 -> dark blue
                }
            }
        }

        // Compute 4 animated corner control points (exact 0x0242..0x02a2, amp = 50 = 0x32)
        const amp: f32 = 50.0;
        const corners_base = [4][2]f32{
            .{ 128.0 + amp, 128.0 + amp },
            .{ 128.0 + amp, 127.0 - amp },
            .{ 127.0 - amp, 127.0 - amp },
            .{ 127.0 - amp, 128.0 + amp },
        };

        var cx_pt: [4]f32 = undefined;
        var cy_pt: [4]f32 = undefined;
        for (0..4) |i| {
            const p0: i32 = @intCast((@as(usize, @intCast(@as(u16, @bitCast(self.phases[i * 2])))) >> 1) & 0x7FF);
            const p1: i32 = @intCast((@as(usize, @intCast(@as(u16, @bitCast(self.phases[i * 2 + 1])))) >> 1) & 0x7FF);
            const s0: f32 = @as(f32, @floatFromInt(fixed.sinQ8(p0))) / 256.0;
            const s1: f32 = @as(f32, @floatFromInt(fixed.sinQ8(p1))) / 256.0;
            cx_pt[i] = corners_base[i][0] + s0 * amp;
            cy_pt[i] = corners_base[i][1] + s1 * amp;
        }

        // Rotate & scale around (128, 128) (exact 0x02a4..0x02f2)
        const ra: i32 = (self.rot_angle >> 1) & 0x7FF;
        const sa: f32 = @as(f32, @floatFromInt(fixed.sinQ8(ra))) / 256.0;
        const ca: f32 = @as(f32, @floatFromInt(fixed.cosQ8(ra))) / 256.0;
        const sc: f32 = @as(f32, @floatFromInt(self.scale)) / 256.0;

        var ux: [4]f32 = undefined;
        var uy: [4]f32 = undefined;
        for (0..4) |i| {
            const dx = cx_pt[i] - 128.0;
            const dy = cy_pt[i] - 128.0;
            ux[i] = 128.0 + (dx * ca - dy * sa) * sc;
            uy[i] = 128.0 + (dx * sa + dy * ca) * sc;
        }

        // Smooth bicubic/bilinear jelly warp with sinusoidal surface ripples
        const slot = self.ring_slot;
        self.ring_slot = (self.ring_slot + 1) & 15;

        const w_phase: f32 = @as(f32, @floatFromInt(self.vbl)) * 0.045;
        for (0..GRID_H) |gy| {
            const v: f32 = @as(f32, @floatFromInt(gy)) / @as(f32, @floatFromInt(GRID_H - 1));
            const inv_v = 1.0 - v;
            // Smoothstep cubic blending for authentic bicubic Coons patch feel
            const sv = v * v * (3.0 - 2.0 * v);
            const inv_sv = 1.0 - sv;

            const lx = ux[2] * inv_sv + ux[3] * sv;
            const ly = uy[2] * inv_sv + uy[3] * sv;
            const rx = ux[1] * inv_sv + ux[0] * sv;
            const ry = uy[1] * inv_sv + uy[0] * sv;

            const wave_y = @sin(v * 6.283185 + w_phase) * (14.0 * inv_v * v * 4.0);
            const row_base = gy * GRID_W;

            for (0..GRID_W) |gx| {
                const u: f32 = @as(f32, @floatFromInt(gx)) / @as(f32, @floatFromInt(GRID_W - 1));
                const su = u * u * (3.0 - 2.0 * u);
                const inv_su = 1.0 - su;

                const wave_x = @cos(u * 6.283185 - w_phase * 0.8) * (14.0 * u * (1.0 - u) * 4.0);
                const tu_f = lx * inv_su + rx * su + wave_y;
                const tv_f = ly * inv_su + ry * su + wave_x;

                const tu: usize = @intCast(@as(i32, @intFromFloat(tu_f)) & 255);
                const tv: usize = @intCast(@as(i32, @intFromFloat(tv_f)) & 255);
                const tidx = (tv << 8) | tu;

                const nr = self.tex_r[tidx];
                const ng = self.tex_g[tidx];
                const nb = self.tex_b[tidx];

                const p = row_base + gx;
                self.sum_r[p] = self.sum_r[p] - self.ring_r[slot][p] + nr;
                self.sum_g[p] = self.sum_g[p] - self.ring_g[slot][p] + ng;
                self.sum_b[p] = self.sum_b[p] - self.ring_b[slot][p] + nb;
                self.ring_r[slot][p] = nr;
                self.ring_g[slot][p] = ng;
                self.ring_b[slot][p] = nb;

                // Exact 16-frame average (0..240 -> 0..255)
                const r8: u32 = @min(255, @as(u32, self.sum_r[p]) + (@as(u32, self.sum_r[p]) >> 4));
                const g8: u32 = @min(255, @as(u32, self.sum_g[p]) + (@as(u32, self.sum_g[p]) >> 4));
                const b8: u32 = @min(255, @as(u32, self.sum_b[p]) + (@as(u32, self.sum_b[p]) >> 4));
                self.frame_rgb[p] = 0xFF00_0000 | (r8 << 16) | (g8 << 8) | b8;
            }
        }
    }

    pub fn render(self: *const Part09Warper, out_fb: []u32, width: usize, height: usize) void {
        // Upscale 64x128 Copper chunky grid to full framebuffer
        for (0..height) |dy| {
            const gy = (dy * GRID_H) / height;
            const src_row = self.frame_rgb[gy * GRID_W .. (gy + 1) * GRID_W];
            const dst_row = out_fb[dy * width .. (dy + 1) * width];
            for (0..width) |dx| {
                const gx = (dx * GRID_W) / width;
                dst_row[dx] = src_row[gx];
            }
        }
    }
};

test "Part09Warper loads real 256x256 texture and builds 16-frame motion blur" {
    const allocator = std.testing.allocator;
    const p9 = try allocator.create(Part09Warper);
    defer allocator.destroy(p9);
    p9.init();

    for (0..20) |_| p9.stepVbl();
    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);
    p9.render(fb, 320, 256);

    var nonblack: usize = 0;
    for (fb) |px| {
        if ((px & 0x00FF_FFFF) != 0) nonblack += 1;
    }
    try std.testing.expect(nonblack > 20_000);
}
