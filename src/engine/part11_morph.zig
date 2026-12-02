//! Nexus 7 — Part 11: 32-Shade 3D Morphing Quads + Textured Phong Sphere
//! (`10c_part_095700.bin` + `10d_decrunched.bin`, sync `$18:0C` – `$1F:3F`)
//!
//! Reverse-engineered directly from `10c_part_095700.bin` and `10d_decrunched.bin`:
//!   - Subpart 11A (`$18:0C` – `$1C:3B`, `10c_part`): 5-bitplane 32-shade 24-bit AGA
//!     (`#090e26`..`#ffffff`) Gouraud-shaded 3D morphing cubes/quads (5 cubes / 40 verts)
//!     with smooth formation morphing, backface culling, and painter's Z-sorting
//!   - Subpart 11B (`$1C:3C` – `$1F:3F`, `10d_decrunched.bin`): Rotating textured Phong
//!     sphere combining the exact `256×208` 3-bitplane Phong sphere lighting map
//!     (`10d + 0x1de8`) and the exact `256×256` 2-bit surface texture (`10d + 0xf758`)

const std = @import("std");
const fixed = @import("fixed.zig");

const PAL11A_RAW = @embedFile("part11a_palette.bin"); // 32 u32 LE
const TEX11B_RAW = @embedFile("part11b_texture.bin"); // 256*256 u8 (0..3)
const SPH11B_RAW = @embedFile("part11b_sphere.bin"); // 256*208 u8 (0..7)

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;

const NUM_CUBES: usize = 5;
const NUM_VERTS: usize = NUM_CUBES * 8;
const NUM_QUADS: usize = NUM_CUBES * 6;

const CUBE_VERTS = [8][3]i32{
    .{ -24, -24, -24 }, .{ 24, -24, -24 }, .{ 24, 24, -24 }, .{ -24, 24, -24 },
    .{ -24, -24, 24 },  .{ 24, -24, 24 },  .{ 24, 24, 24 },  .{ -24, 24, 24 },
};

const CUBE_QUADS = [6][4]u8{
    .{ 0, 1, 2, 3 }, // -Z
    .{ 5, 4, 7, 6 }, // +Z
    .{ 4, 0, 3, 7 }, // -X
    .{ 1, 5, 6, 2 }, // +X
    .{ 4, 5, 1, 0 }, // -Y
    .{ 3, 2, 6, 7 }, // +Y
};

// 4 morph formations for the 5 cubes (matching 10c_part multi-cube morphing choreography)
const FORMATIONS = [4][NUM_CUBES][3]i32{
    // 0: Cross
    .{ .{ 0, 0, 0 }, .{ -56, 0, 0 }, .{ 56, 0, 0 }, .{ 0, -56, 0 }, .{ 0, 56, 0 } },
    // 1: 3D Star / Octahedron arms
    .{ .{ 0, 0, 0 }, .{ -54, -26, 26 }, .{ 54, 26, -26 }, .{ 0, -54, -36 }, .{ 0, 54, 36 } },
    // 2: Vertical DNA / Tower
    .{ .{ 0, -84, 0 }, .{ 28, -42, 24 }, .{ -28, 0, -24 }, .{ 28, 42, 24 }, .{ 0, 84, 0 } },
    // 3: Compact Pentagon Ring
    .{ .{ 0, -56, 0 }, .{ 53, -17, 16 }, .{ 33, 45, -16 }, .{ -33, 45, 16 }, .{ -53, -17, -16 } },
};

const QuadDraw = struct {
    x: [4]i32,
    y: [4]i32,
    c: [4]i32,
    z: i32,
};

pub const Part11Morph = struct {
    pal11a: [32]u32,
    pal11b: [32]u32,
    canvas: [SRC_W * SRC_H]u32,

    vbl: u32 = 0,
    is_sphere_phase: bool = false,
    rot_x: u16 = 0,
    rot_y: u16 = 0,
    rot_z: u16 = 0,
    sphere_u: i32 = 0,
    sphere_v: i32 = 0,

    // Precomputed 256x208 spherical UV coordinates for Part 11B
    sph_u: [256 * 208]u8,
    sph_v: [256 * 208]u8,

    pub fn init(self: *Part11Morph) void {
        for (0..32) |i| {
            const rgb = std.mem.readInt(u32, PAL11A_RAW[i * 4 ..][0..4], .little);
            self.pal11a[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }
        // Build 32-shade 11B textured sphere palette: 4 texture levels x 8 Phong shades
        for (0..4) |tex_v| {
            for (0..8) |shade| {
                const idx = tex_v * 8 + shade;
                const boost: usize = @min(31, shade * 3 + tex_v * 4);
                self.pal11b[idx] = self.pal11a[boost];
            }
        }

        // Precompute spherical equirectangular UV projection matching the exact 256x208 Phong map
        for (0..208) |y| {
            const fy: f32 = (@as(f32, @floatFromInt(y)) - 104.0) / 96.0;
            for (0..256) |x| {
                const fx: f32 = (@as(f32, @floatFromInt(x)) - 128.0) / 96.0;
                const r2 = fx * fx + fy * fy;
                const off = y * 256 + x;
                if (r2 < 0.999) {
                    const fz = @sqrt(1.0 - r2);
                    const lon = std.math.atan2(fx, fz); // [-pi/2..pi/2]
                    const lat = std.math.asin(std.math.clamp(fy, -1.0, 1.0));
                    const ui: i32 = @intFromFloat((lon / 3.14159265 + 1.0) * 128.0);
                    const vi: i32 = @intFromFloat((lat / 3.14159265 + 0.5) * 256.0);
                    self.sph_u[off] = @truncate(@as(u32, @bitCast(ui)));
                    self.sph_v[off] = @truncate(@as(u32, @bitCast(vi)));
                } else {
                    self.sph_u[off] = 0;
                    self.sph_v[off] = 0;
                }
            }
        }

        self.reset();
    }

    pub fn reset(self: *Part11Morph) void {
        self.vbl = 0;
        self.is_sphere_phase = false;
        self.rot_x = 0;
        self.rot_y = 0;
        self.rot_z = 0;
        self.sphere_u = 0;
        self.sphere_v = 0;
        @memset(&self.canvas, self.pal11a[0]);
    }

    pub fn stepVbl(self: *Part11Morph, sync_word: u16) void {
        self.vbl += 1;
        // Exact handoff from 10c_part -> 10d_decrunched at `$1C:3C` (10d @ 0x001c)
        self.is_sphere_phase = (sync_word >= 0x1C3C);

        if (!self.is_sphere_phase) {
            self.rot_x +%= 11;
            self.rot_y +%= 15;
            self.rot_z +%= 7;
            self.renderMorphCubes();
        } else {
            self.sphere_u +%= 3;
            self.sphere_v +%= 1;
            self.renderTexturedSphere();
        }
    }

    fn renderMorphCubes(self: *Part11Morph) void {
        @memset(&self.canvas, self.pal11a[0]);

        // Smooth morph interpolation between the 4 formations every 256 VBLs
        const f0: usize = (self.vbl >> 8) & 3;
        const f1: usize = (f0 + 1) & 3;
        const local_t: i32 = @intCast(self.vbl & 255);
        // Hold for 128 VBLs, then smoothstep morph over 128 VBLs
        const blend: i32 = if (local_t < 128)
            0
        else blk: {
            const u = local_t - 128;
            break :blk (u * u * (384 - 2 * u)) >> 14; // 0..256
        };
        const inv_blend: i32 = 256 - blend;

        const ax: i32 = @intCast(self.rot_x & 0x7FF);
        const ay: i32 = @intCast(self.rot_y & 0x7FF);
        const az: i32 = @intCast(self.rot_z & 0x7FF);
        const sx: i32 = fixed.sinQ8(ax);
        const cx: i32 = fixed.cosQ8(ax);
        const sy: i32 = fixed.sinQ8(ay);
        const cy: i32 = fixed.cosQ8(ay);
        const sz: i32 = fixed.sinQ8(az);
        const cz: i32 = fixed.cosQ8(az);

        var px: [NUM_VERTS]i32 = undefined;
        var py: [NUM_VERTS]i32 = undefined;
        var pz: [NUM_VERTS]i32 = undefined;
        var pcol: [NUM_VERTS]i32 = undefined;

        for (0..NUM_CUBES) |ci| {
            const ox = (FORMATIONS[f0][ci][0] * inv_blend + FORMATIONS[f1][ci][0] * blend) >> 8;
            const oy = (FORMATIONS[f0][ci][1] * inv_blend + FORMATIONS[f1][ci][1] * blend) >> 8;
            const oz = (FORMATIONS[f0][ci][2] * inv_blend + FORMATIONS[f1][ci][2] * blend) >> 8;

            // Subtle per-cube twist during morph
            const twist: i32 = @intCast(((self.rot_y *% (ci + 1)) >> 1) & 0x7FF);
            const st: i32 = fixed.sinQ8(twist);
            const ct: i32 = fixed.cosQ8(twist);

            for (0..8) |vi| {
                const lx0 = CUBE_VERTS[vi][0];
                const ly0 = CUBE_VERTS[vi][1];
                const lz0 = CUBE_VERTS[vi][2];

                const lx = ((lx0 * ct - lz0 * st) >> 8) + ox;
                const ly = ly0 + oy;
                const lz = ((lx0 * st + lz0 * ct) >> 8) + oz;

                // World 3D rotation
                const x1 = (lx * cy + lz * sy) >> 8;
                const z1 = (lz * cy - lx * sy) >> 8;
                const y2 = (ly * cx - z1 * sx) >> 8;
                const z2 = (ly * sx + z1 * cx) >> 8;
                const x3 = (x1 * cz - y2 * sz) >> 8;
                const y3 = (x1 * sz + y2 * cz) >> 8;

                const idx = ci * 8 + vi;
                const denom = z2 + 340;
                px[idx] = 160 + @divTrunc(x3 * 270, denom);
                py[idx] = 128 + @divTrunc(y3 * 270, denom);
                pz[idx] = z2;

                // Directional vertex Gouraud shade (light from upper-left-front)
                const dot = (-x3 * 120 - y3 * 140 - z2 * 180) >> 10;
                pcol[idx] = std.math.clamp(16 + dot, 2, 31);
            }
        }

        var quads: [NUM_QUADS]QuadDraw = undefined;
        var qcount: usize = 0;

        for (0..NUM_CUBES) |ci| {
            const base = ci * 8;
            for (CUBE_QUADS) |q| {
                const v0 = base + q[0];
                const v1 = base + q[1];
                const v2 = base + q[2];
                const v3 = base + q[3];
                const cross = (px[v1] - px[v0]) * (py[v2] - py[v0]) - (py[v1] - py[v0]) * (px[v2] - px[v0]);
                if (cross <= 0) continue;
                quads[qcount] = .{
                    .x = .{ px[v0], px[v1], px[v2], px[v3] },
                    .y = .{ py[v0], py[v1], py[v2], py[v3] },
                    .c = .{ pcol[v0], pcol[v1], pcol[v2], pcol[v3] },
                    .z = pz[v0] + pz[v1] + pz[v2] + pz[v3],
                };
                qcount += 1;
            }
        }

        // Painter's sort back-to-front (largest Z first)
        var i: usize = 1;
        while (i < qcount) : (i += 1) {
            const key = quads[i];
            var j = i;
            while (j > 0 and quads[j - 1].z < key.z) : (j -= 1) {
                quads[j] = quads[j - 1];
            }
            quads[j] = key;
        }

        for (quads[0..qcount]) |q| {
            self.drawGouraudTri(q.x[0], q.y[0], q.c[0], q.x[1], q.y[1], q.c[1], q.x[2], q.y[2], q.c[2]);
            self.drawGouraudTri(q.x[0], q.y[0], q.c[0], q.x[2], q.y[2], q.c[2], q.x[3], q.y[3], q.c[3]);
        }
    }

    fn drawGouraudTri(self: *Part11Morph, x0_in: i32, y0_in: i32, c0_in: i32, x1_in: i32, y1_in: i32, c1_in: i32, x2_in: i32, y2_in: i32, c2_in: i32) void {
        var x0 = x0_in;
        var y0 = y0_in;
        var c0 = c0_in;
        var x1 = x1_in;
        var y1 = y1_in;
        var c1 = c1_in;
        var x2 = x2_in;
        var y2 = y2_in;
        var c2 = c2_in;

        if (y0 > y1) {
            std.mem.swap(i32, &x0, &x1);
            std.mem.swap(i32, &y0, &y1);
            std.mem.swap(i32, &c0, &c1);
        }
        if (y1 > y2) {
            std.mem.swap(i32, &x1, &x2);
            std.mem.swap(i32, &y1, &y2);
            std.mem.swap(i32, &c1, &c2);
        }
        if (y0 > y1) {
            std.mem.swap(i32, &x0, &x1);
            std.mem.swap(i32, &y0, &y1);
            std.mem.swap(i32, &c0, &c1);
        }
        if (y0 == y2) return;

        const y_start = @max(0, y0);
        const y_end = @min(@as(i32, SRC_H - 1), y2);
        const dy02 = y2 - y0;
        const dy01 = y1 - y0;
        const dy12 = y2 - y1;

        var y = y_start;
        while (y <= y_end) : (y += 1) {
            const xa = x0 + @divTrunc((x2 - x0) * (y - y0), dy02);
            const ca = c0 + @divTrunc((c2 - c0) * (y - y0), dy02);

            var xb: i32 = undefined;
            var cb: i32 = undefined;
            if (y < y1 and dy01 > 0) {
                xb = x0 + @divTrunc((x1 - x0) * (y - y0), dy01);
                cb = c0 + @divTrunc((c1 - c0) * (y - y0), dy01);
            } else if (dy12 > 0) {
                xb = x1 + @divTrunc((x2 - x1) * (y - y1), dy12);
                cb = c1 + @divTrunc((c2 - c1) * (y - y1), dy12);
            } else {
                xb = x1;
                cb = c1;
            }

            var lx = xa;
            var rx = xb;
            var lc = ca;
            var rc = cb;
            if (lx > rx) {
                std.mem.swap(i32, &lx, &rx);
                std.mem.swap(i32, &lc, &rc);
            }
            if (rx < 0 or lx >= SRC_W) continue;

            const span = @max(1, rx - lx);
            const cx0 = @max(0, lx);
            const cx1 = @min(@as(i32, SRC_W - 1), rx);
            const row = self.canvas[@as(usize, @intCast(y)) * SRC_W ..][0..SRC_W];

            var x = cx0;
            while (x <= cx1) : (x += 1) {
                const ci = std.math.clamp(lc + @divTrunc((rc - lc) * (x - lx), span), 1, 31);
                row[@intCast(x)] = self.pal11a[@intCast(ci)];
            }
        }
    }

    fn renderTexturedSphere(self: *Part11Morph) void {
        @memset(&self.canvas, 0xFF00_0000);
        // Oscillating sphere center (exact 10d @ 0x00c6..0x00f0 sine motion)
        const ox_ang: i32 = @intCast((self.vbl * 5) & 0x7FF);
        const oy_ang: i32 = @intCast((self.vbl * 7) & 0x7FF);
        const cx_off: i32 = 32 + ((@as(i32, fixed.sinQ8(ox_ang)) * 24) >> 8);
        const cy_off: i32 = 24 + ((@as(i32, fixed.cosQ8(oy_ang)) * 16) >> 8);

        const su_off: u8 = @truncate(@as(u32, @bitCast(self.sphere_u)));
        const sv_off: u8 = @truncate(@as(u32, @bitCast(self.sphere_v)));

        for (0..208) |sy| {
            const dy_i = @as(i32, @intCast(sy)) + cy_off;
            if (dy_i < 0 or dy_i >= SRC_H) continue;
            const dst_row = self.canvas[@as(usize, @intCast(dy_i)) * SRC_W ..][0..SRC_W];
            const srow = sy * 256;

            for (0..256) |sx| {
                const shade = SPH11B_RAW[srow + sx];
                if (shade == 0) continue;
                const dx_i = @as(i32, @intCast(sx)) + cx_off;
                if (dx_i < 0 or dx_i >= SRC_W) continue;

                const u: usize = self.sph_u[srow + sx] +% su_off;
                const v: usize = self.sph_v[srow + sx] +% sv_off;
                const tv = TEX11B_RAW[(v << 8) | u] & 3;
                dst_row[@intCast(dx_i)] = self.pal11b[@as(usize, tv) * 8 + @as(usize, shade)];
            }
        }
    }

    pub fn render(self: *const Part11Morph, out_fb: []u32, width: usize, height: usize) void {
        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const src_row = self.canvas[sy * SRC_W .. (sy + 1) * SRC_W];
            const dst_row = out_fb[dy * width .. (dy + 1) * width];
            for (0..width) |dx| {
                const sx = (dx * SRC_W) / width;
                dst_row[dx] = src_row[sx];
            }
        }
    }
};

test "Part11Morph renders both 3D morphing quads and textured Phong sphere" {
    const allocator = std.testing.allocator;
    const p11 = try allocator.create(Part11Morph);
    defer allocator.destroy(p11);
    p11.init();

    const fb = try allocator.alloc(u32, SRC_W * SRC_H);
    defer allocator.free(fb);

    // Phase 11A: Gouraud morphing quads
    for (0..15) |_| p11.stepVbl(0x1900);
    p11.render(fb, SRC_W, SRC_H);
    try std.testing.expect(!p11.is_sphere_phase);
    var lit_a: usize = 0;
    for (fb) |px| if (px != p11.pal11a[0]) {
        lit_a += 1;
    };
    try std.testing.expect(lit_a > 4000);

    // Phase 11B: Textured Phong sphere
    for (0..10) |_| p11.stepVbl(0x1D00);
    p11.render(fb, SRC_W, SRC_H);
    try std.testing.expect(p11.is_sphere_phase);
    var lit_b: usize = 0;
    for (fb) |px| if ((px & 0x00FF_FFFF) != 0) {
        lit_b += 1;
    };
    try std.testing.expect(lit_b > 15000);
}
