//! Exact reverse-engineered Zig port of Nexus 7 Part 5 ("GOURAUD PULSE",
//! `07_part_08645e.bin`, song positions `0x0A:00` .. `0x0C:21`):
//!   - Two real 3D Gouraud-shaded meshes ripped directly from `07_part_08645e.bin`:
//!       Mesh 1 (`0x3c28` / `0x3ef8`): 120-vertex, 240-triangle torus
//!       Mesh 2 (`0x2bd4` / `0x314a`): 233-vertex, 463-triangle sculpted 3D object
//!   - Dual orbiting point lights driven by the exact cubic Hermite spline (`0418`)
//!   - Object flight & Mesh 1 -> Mesh 2 swap driven by the exact cubic Hermite spline (`5a76`)
//!   - 31-shade fiery crimson-orange-gold-white 24-bit AGA palette (`5b46`) with
//!     periodic inverted-luminance camera-flash pulses (`0284` + `5cb0` + `5f3c`)
//!   - 192x32 2-bitplane `"GOURAUD PULSE"` AGA sprite overlay (`4d62`) sliding in
//!     and out on the exact parabolic curve (`0230..0282`) over the starry nebula bg.

const std = @import("std");
const fixed = @import("fixed.zig");

const BG_PIXELS = @embedFile("part04_bg.bin");
const M1_VERTS_BYTES = @embedFile("part05_mesh1_verts.bin");
const M1_FACES_BYTES = @embedFile("part05_mesh1_faces.bin");
const M2_VERTS_BYTES = @embedFile("part05_mesh2_verts.bin");
const M2_FACES_BYTES = @embedFile("part05_mesh2_faces.bin");
const PALETTE_BYTES = @embedFile("part05_palette.bin");
const SPRITE_PIXELS = @embedFile("part05_sprites.bin");

pub const SRC_W: usize = 320;
pub const HIRES_W: usize = 640;
pub const SRC_H: usize = 256;
const SPR_W: usize = 192;
const SPR_H: usize = 32;

const M1_VERT_COUNT: usize = 120;
const M1_FACE_COUNT: usize = 240;
const M2_VERT_COUNT: usize = 233;
const M2_FACE_COUNT: usize = 463;
const MAX_VERTS: usize = M2_VERT_COUNT;
const MAX_FACES: usize = M2_FACE_COUNT;

const Vec3 = struct { x: i16, y: i16, z: i16 };
const Tri = struct { i0: u16, i1: u16, i2: u16 };
const Pt2 = struct { x: i32, y: i32 };
const SplineSeg = [4]Pt2;

fn loadVerts(comptime N: usize, comptime bytes: []const u8) [N]Vec3 {
    @setEvalBranchQuota(20000);
    var arr: [N]Vec3 = undefined;
    for (0..N) |i| {
        arr[i] = .{
            .x = std.mem.readInt(i16, bytes[i * 6 + 0 ..][0..2], .little),
            .y = std.mem.readInt(i16, bytes[i * 6 + 2 ..][0..2], .little),
            .z = std.mem.readInt(i16, bytes[i * 6 + 4 ..][0..2], .little),
        };
    }
    return arr;
}

fn loadFaces(comptime N: usize, comptime bytes: []const u8) [N]Tri {
    @setEvalBranchQuota(20000);
    var arr: [N]Tri = undefined;
    for (0..N) |i| {
        arr[i] = .{
            .i0 = std.mem.readInt(u16, bytes[i * 6 + 0 ..][0..2], .little),
            .i1 = std.mem.readInt(u16, bytes[i * 6 + 2 ..][0..2], .little),
            .i2 = std.mem.readInt(u16, bytes[i * 6 + 4 ..][0..2], .little),
        };
    }
    return arr;
}

const MESH1_VERTS = loadVerts(M1_VERT_COUNT, M1_VERTS_BYTES);
const MESH1_FACES = loadFaces(M1_FACE_COUNT, M1_FACES_BYTES);
const MESH2_VERTS = loadVerts(M2_VERT_COUNT, M2_VERTS_BYTES);
const MESH2_FACES = loadFaces(M2_FACE_COUNT, M2_FACES_BYTES);

const TARGET_PAL: [38]u32 = blk: {
    var arr: [38]u32 = undefined;
    for (0..38) |i| {
        arr[i] = std.mem.readInt(u32, PALETTE_BYTES[i * 4 ..][0..4], .little);
    }
    break :blk arr;
};

/// Exact inverted-luminance flash target computed identically to `0284..02e2`.
const PULSE_FLASH_PAL: [38]u32 = blk: {
    var arr: [38]u32 = undefined;
    for (0..38) |i| {
        const c = TARGET_PAL[i];
        const r: i32 = @intCast((c >> 16) & 0xFF);
        const g: i32 = @intCast((c >> 8) & 0xFF);
        const b: i32 = @intCast(c & 0xFF);
        const luma = @divTrunc(r * 60, 100) + @divTrunc(g * 30, 100) + @divTrunc(b * 10, 100);
        const inv: u32 = @intCast(std.math.clamp(256 - luma, 0, 255));
        arr[i] = (inv << 16) | (inv << 8) | inv;
    }
    break :blk arr;
};

/// Exact pulse recovery curve from `07_part_08645e.bin` @ `0x5c78` (0 = full flash, 16 = normal).
const PULSE_CURVE = [_]u8{
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
};

/// Exact orbiting light spline from `07_part_08645e.bin` @ `0x0418`.
const LIGHT_SPLINE = [_]SplineSeg{
    .{ .{ .x = 188, .y = 128 }, .{ .x = 188, .y = 108 }, .{ .x = 68, .y = 108 }, .{ .x = 68, .y = 128 } },
    .{ .{ .x = 68, .y = 128 }, .{ .x = 68, .y = 148 }, .{ .x = 188, .y = 148 }, .{ .x = 188, .y = 128 } },
};

/// Exact object flight spline from `07_part_08645e.bin` @ `0x5a76` (seg 4 swaps Mesh 1 -> Mesh 2).
const POS_SPLINE = [_]SplineSeg{
    // Mesh 1 (Gouraud Torus)
    .{ .{ .x = 0, .y = 0 }, .{ .x = 0, .y = 0 }, .{ .x = 110, .y = 356 }, .{ .x = 130, .y = 256 } },
    .{ .{ .x = 130, .y = 256 }, .{ .x = 150, .y = 156 }, .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 } },
    .{ .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 } },
    .{ .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 }, .{ .x = 190, .y = 300 }, .{ .x = 240, .y = 600 } },
    // Mesh 2 (233-vert sculpted object)
    .{ .{ .x = 0, .y = 600 }, .{ .x = 40, .y = 156 }, .{ .x = 200, .y = 300 }, .{ .x = 130, .y = 256 } },
    .{ .{ .x = 130, .y = 256 }, .{ .x = 60, .y = 212 }, .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 } },
    .{ .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 } },
    .{ .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 256 }, .{ .x = 130, .y = 40 }, .{ .x = 130, .y = 0 } },
    .{ .{ .x = 130, .y = 0 }, .{ .x = 130, .y = 400 }, .{ .x = 130, .y = 900 }, .{ .x = 130, .y = 1000 } },
};

const ProjVert = struct {
    sx: i32,
    sy: i32,
    z: i32,
    shade: i32, // 1..31
};

const DrawFace = struct {
    idx: u16,
    z_key: i32,
};

pub const Part05Gouraud = struct {
    /// Internal 320x256 XRGB8888 canvas.
    canvas: [SRC_W * SRC_H]u32,

    /// Scratch buffers for 3D projection and painter's sort.
    proj_verts: [MAX_VERTS]ProjVert,
    vis_faces: [MAX_FACES]DrawFace,

    /// Live 38-entry palette (4 bg + 31 Gouraud + 3 sprite, modulated by pulse flashes).
    live_pal: [38]u32,

    vbl_tick: u32 = 0,
    ang0: u16 = 0,
    ang1: u16 = 0,
    light_x: i32 = 0,
    light_y: i32 = 0,
    obj_cx: i32 = 160,
    obj_cy: i32 = 128,
    use_mesh2: bool = false,

    /// Pulse strobe state (`$5c76` & `$5f6c`).
    pulse_timer: u16 = 150,
    pulse_idx: usize = PULSE_CURVE.len - 1,
    prng: [5]u16 = .{ 0x1029, 0xFEFF, 0xE8E3, 0xF286, 0xFFFF },

    pub fn init(self: *Part05Gouraud) void {
        self.reset();
    }

    pub fn reset(self: *Part05Gouraud) void {
        self.vbl_tick = 0;
        self.ang0 = 0;
        self.ang1 = 0;
        self.light_x = 0;
        self.light_y = 0;
        self.obj_cx = 160;
        self.obj_cy = 128;
        self.use_mesh2 = false;
        self.pulse_timer = 150;
        self.pulse_idx = PULSE_CURVE.len - 1;
        self.prng = .{ 0x1029, 0xFEFF, 0xE8E3, 0xF286, 0xFFFF };
        @memset(&self.canvas, 0xFF00_0000);
        self.updatePalette();
    }

    fn nextRand(self: *Part05Gouraud) u16 {
        var r0: u32 = self.prng[0];
        var r1: u32 = self.prng[1];
        var r2: u32 = self.prng[2];
        var r3: u32 = self.prng[3];
        var r4: u32 = self.prng[4];

        var s = r1 + r0;
        r1 = s & 0xFFFF;
        var x = s >> 16;
        s = r2 + r1 + x;
        r2 = s & 0xFFFF;
        x = s >> 16;
        s = r3 + r2 + x;
        r3 = s & 0xFFFF;
        x = s >> 16;
        s = r4 + r3 + x;
        r4 = s & 0xFFFF;
        x = s >> 16;
        s = r0 + r4 + x;
        r0 = s & 0xFFFF;

        self.prng = .{ @truncate(r0), @truncate(r1), @truncate(r2), @truncate(r3), @truncate(r4) };
        return @truncate(r0);
    }

    fn evalHermite1D(p0: i32, p1: i32, p2: i32, p3: i32, step: u32) i32 {
        const u: f64 = @as(f64, @floatFromInt(step)) / 128.0;
        const m0: f64 = @floatFromInt((p1 - p0) * 4);
        const m1: f64 = @floatFromInt((p3 - p2) * 4);
        const f0: f64 = @floatFromInt(p0);
        const f3: f64 = @floatFromInt(p3);
        const c3 = 2.0 * (f0 - f3) + m0 + m1;
        const c2 = 3.0 * (f3 - f0) - 2.0 * m0 - m1;
        const val = ((c3 * u + c2) * u + m0) * u + f0;
        return @intFromFloat(@round(val));
    }

    fn evalSpline(seg: SplineSeg, step: u32) Pt2 {
        return .{
            .x = evalHermite1D(seg[0].x, seg[1].x, seg[2].x, seg[3].x, step),
            .y = evalHermite1D(seg[0].y, seg[1].y, seg[2].y, seg[3].y, step),
        };
    }

    /// Advances Part 5 by one 50Hz PAL VBL (`5e8c` + `01ea..01fa`).
    pub fn stepVbl(self: *Part05Gouraud) void {
        // 1. Exact rotation angle steps (`5e90`: +12/+6 in VBL, `4d38`: +9/+15 per frame)
        self.ang0 +%= 12 + 9;
        self.ang1 +%= 6 + 15;

        // 2. Orbiting point-light Hermite spline (`02f4..03f4`)
        const l_seg_idx = (self.vbl_tick / 128) % LIGHT_SPLINE.len;
        const l_step = self.vbl_tick % 128;
        const lp = evalSpline(LIGHT_SPLINE[l_seg_idx], l_step);
        self.light_x = lp.x - 128;
        self.light_y = lp.y - 128;

        // 3. Object flight Hermite spline + automatic Mesh 1 -> Mesh 2 swap (`5966..5a74`)
        const total_pos_ticks: u32 = @intCast(POS_SPLINE.len * 128);
        const p_tick = self.vbl_tick % total_pos_ticks;
        const p_seg_idx = p_tick / 128;
        const p_step = p_tick % 128;
        self.use_mesh2 = (p_seg_idx >= 4);
        const pp = evalSpline(POS_SPLINE[p_seg_idx], p_step);
        self.obj_cx = (pp.x - 130) + 160;
        self.obj_cy = (pp.y - 256) + 128;

        // 4. Periodic negative-luminance pulse strobe (`5f3c..5f5c` + `5cb0`)
        if (self.pulse_timer > 0) {
            self.pulse_timer -= 1;
            if (self.pulse_timer == 0) {
                self.pulse_timer = @intCast(250 + (self.nextRand() & 0xFF));
                self.pulse_idx = 0;
            }
        }
        self.updatePalette();
        if (self.pulse_idx + 1 < PULSE_CURVE.len) {
            self.pulse_idx += 1;
        }

        self.vbl_tick +%= 1;
    }

    fn updatePalette(self: *Part05Gouraud) void {
        const t: i32 = PULSE_CURVE[self.pulse_idx]; // 0 = full flash, 16 = normal target
        for (0..38) |i| {
            const dst = TARGET_PAL[i];
            const src = PULSE_FLASH_PAL[i];
            const dr: i32 = @intCast((dst >> 16) & 0xFF);
            const dg: i32 = @intCast((dst >> 8) & 0xFF);
            const db: i32 = @intCast(dst & 0xFF);
            const sr: i32 = @intCast((src >> 16) & 0xFF);
            const sg: i32 = @intCast((src >> 8) & 0xFF);
            const sb: i32 = @intCast(src & 0xFF);

            const r: u32 = @intCast(std.math.clamp((((dr - sr) * t) >> 4) + sr, 0, 255));
            const g: u32 = @intCast(std.math.clamp((((dg - sg) * t) >> 4) + sg, 0, 255));
            const b: u32 = @intCast(std.math.clamp((((db - sb) * t) >> 4) + sb, 0, 255));
            self.live_pal[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
        }
    }

    pub fn render(self: *Part05Gouraud, out_fb: []u32, width: usize, height: usize) void {
        // 1. Background: starry nebula (`part04_bg.bin`) with live pulse-modulated palette[0..3]
        for (0..SRC_W * SRC_H) |i| {
            self.canvas[i] = self.live_pal[BG_PIXELS[i]];
        }

        // 2. Transform, light, sort, and Gouraud-rasterize active 3D mesh
        const verts: []const Vec3 = if (self.use_mesh2) &MESH2_VERTS else &MESH1_VERTS;
        const faces: []const Tri = if (self.use_mesh2) &MESH2_FACES else &MESH1_FACES;

        const a0_idx: i32 = @intCast((self.ang0 & 0xFFE) >> 1);
        const a1_idx: i32 = @intCast((self.ang1 & 0xFFE) >> 1);
        const s0: i32 = fixed.sinQ8(a0_idx);
        const c0: i32 = fixed.cosQ8(a0_idx);
        const s1: i32 = fixed.sinQ8(a1_idx);
        const c1: i32 = fixed.cosQ8(a1_idx);

        // Dual orbiting point lights (`0306..0314` + `4cb0..4d00`):
        //   Light 1 orbits in XY plane: (lx, ly, 0)  [$4d52, $4d54, $4d56]
        //   Light 2 orbits in YZ plane: (0, lx, ly)  [$4d58, $4d5a, $4d5c]
        const lx = self.light_x;
        const ly = self.light_y;

        for (verts, 0..) |v, i| {
            const vx: i32 = v.x;
            const vy: i32 = v.y;
            const vz: i32 = v.z;

            // Exact rotation order from `4c76..4caa`
            const rx = (c0 * vx - s0 * vy) >> 8;
            const ty = (s0 * vx + c0 * vy) >> 8;
            const rz = (c1 * vz - s1 * ty) >> 8;
            const ry = (c1 * ty + s1 * vz) >> 8;

            // Exact dual point-light intensity (`4cb0..4d12`)
            const d1x = rx - lx;
            const d1y = ry - ly;
            const d1z = rz;
            const l1 = @max(@as(i32, 0), 31 - ((d1x * d1x + d1y * d1y + d1z * d1z) >> 8));

            const d2x = rx;
            const d2y = ry - lx;
            const d2z = rz - ly;
            const l2 = @max(@as(i32, 0), 31 - ((d2x * d2x + d2y * d2y + d2z * d2z) >> 8));

            const shade = std.math.clamp(l1 + l2, 1, 31);

            const z_proj = @max(@as(i32, 32), rz + 400);
            const sx = @divTrunc(rx * 400, z_proj) + self.obj_cx;
            const sy = @divTrunc(ry * 400, z_proj) + self.obj_cy;

            self.proj_verts[i] = .{
                .sx = sx,
                .sy = sy,
                .z = rz,
                .shade = shade,
            };
        }

        // Exact backface cull (`0x2666..0x2726`): front-facing triangles have cross > 0!
        var vis_count: usize = 0;
        for (faces, 0..) |f, idx| {
            const p0 = self.proj_verts[f.i0];
            const p1 = self.proj_verts[f.i1];
            const p2 = self.proj_verts[f.i2];

            const cross = (p1.sx - p0.sx) * (p2.sy - p0.sy) - (p1.sy - p0.sy) * (p2.sx - p0.sx);
            if (cross <= 0) continue;

            self.vis_faces[vis_count] = .{
                .idx = @intCast(idx),
                .z_key = (p0.z * 2 + p1.z + p2.z) >> 2,
            };
            vis_count += 1;
        }

        // Painter's sort back-to-front (largest z farthest away -> draw descending, `0x052e..0x05d8`)
        const vis = self.vis_faces[0..vis_count];
        std.sort.pdq(DrawFace, vis, {}, struct {
            fn lessThan(_: void, a: DrawFace, b: DrawFace) bool {
                return a.z_key > b.z_key;
            }
        }.lessThan);

        for (vis) |df| {
            const f = faces[df.idx];
            self.rasterizeGouraudTri(
                self.proj_verts[f.i0],
                self.proj_verts[f.i1],
                self.proj_verts[f.i2],
            );
        }

        // 3. Present 320x256 -> output framebuffer (exact 3x integer scale on 1024x768)
        if (width == 1024 and height == 768) {
            const border_x: usize = 32;
            const border_col = self.live_pal[0];
            for (0..SRC_H) |sy| {
                const src_row = self.canvas[sy * SRC_W ..][0..SRC_W];
                const dy0 = sy * 3;
                const dst_row0 = out_fb[dy0 * width ..][0..width];

                @memset(dst_row0[0..border_x], border_col);
                @memset(dst_row0[width - border_x .. width], border_col);

                var dx: usize = border_x;
                for (0..SRC_W) |sx| {
                    const px = src_row[sx];
                    dst_row0[dx] = px;
                    dst_row0[dx + 1] = px;
                    dst_row0[dx + 2] = px;
                    dx += 3;
                }
                @memcpy(out_fb[(dy0 + 1) * width ..][0..width], dst_row0);
                @memcpy(out_fb[(dy0 + 2) * width ..][0..width], dst_row0);
            }
            // 4. Overlay native HIRES (640px) "GOURAUD PULSE" AGA sprites (`BPLCON3 = $00A0`)
            self.renderTitleSprites(out_fb, width, height, border_x, width - 2 * border_x);
            return;
        }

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
        self.renderTitleSprites(out_fb, width, height, 0, width);
    }

    /// Overlays the 192×32 AGA HIRES (`640×256`, `BPLCON3=$00A0`, `FMODE=$000F`)
    /// `"GOURAUD PULSE"` sprite (`0x0230..0x0282`, resting `hx = 466`, `y = 214`).
    fn renderTitleSprites(
        self: *const Part05Gouraud,
        out_fb: []u32,
        fb_w: usize,
        fb_h: usize,
        active_x0: usize,
        active_w: usize,
    ) void {
        const v: i32 = @intCast(self.vbl_tick % 1100);
        const dist: i32 = @intCast(@abs(v - 0x226));
        if (dist >= 0x1C2) return; // off-screen right

        var slide_dx_hires: i32 = 0;
        if (dist >= 0x17C) {
            const d = dist - 0x17C;
            // `0x024e..0x0252`: `(d * d) >> 3` in SHRES ticks = `(d * d) >> 4` HIRES px
            slide_dx_hires = (d * d) >> 4;
        }
        // Resting `$05a8` -> SPRxPOS `$b5` (181) -> `(181*2 - 129)*2 = 466` HIRES px, `y = $102 - $2c = 214`
        const spr_hx: i32 = 466 + slide_dx_hires;
        const spr_y: i32 = 214;

        for (0..fb_h) |dy| {
            const py: i32 = @intCast((dy * SRC_H) / fb_h);
            if (py < spr_y or py >= spr_y + @as(i32, SPR_H)) continue;
            const src_row = SPRITE_PIXELS[@as(usize, @intCast(py - spr_y)) * SPR_W ..][0..SPR_W];
            const dst_row = out_fb[dy * fb_w ..][0..fb_w];

            for (0..active_w) |ax| {
                const hx: i32 = @intCast((ax * HIRES_W) / active_w);
                if (hx < spr_hx or hx >= spr_hx + @as(i32, SPR_W)) continue;
                const col_idx = src_row[@intCast(hx - spr_hx)];
                if (col_idx != 0) {
                    // Palette entries 35, 36, 37 = sprite colors 1, 2, 3
                    dst_row[active_x0 + ax] = self.live_pal[34 + col_idx];
                }
            }
        }
    }

    fn rasterizeGouraudTri(self: *Part05Gouraud, v0_in: ProjVert, v1_in: ProjVert, v2_in: ProjVert) void {
        var v0 = v0_in;
        var v1 = v1_in;
        var v2 = v2_in;
        if (v0.sy > v1.sy) std.mem.swap(ProjVert, &v0, &v1);
        if (v1.sy > v2.sy) std.mem.swap(ProjVert, &v1, &v2);
        if (v0.sy > v1.sy) std.mem.swap(ProjVert, &v0, &v1);

        const total_h = v2.sy - v0.sy;
        if (total_h <= 0) return;
        if (v2.sy < 0 or v0.sy >= @as(i32, SRC_H)) return;

        const dx_long = @divTrunc((v2.sx - v0.sx) << 16, total_h);
        const ds_long = @divTrunc((v2.shade - v0.shade) << 16, total_h);

        // Top half: v0 -> v1
        const top_h = v1.sy - v0.sy;
        if (top_h > 0) {
            const dx_short = @divTrunc((v1.sx - v0.sx) << 16, top_h);
            const ds_short = @divTrunc((v1.shade - v0.shade) << 16, top_h);
            const y_s = @max(v0.sy, 0);
            const y_e = @min(v1.sy, @as(i32, SRC_H));
            var y = y_s;
            while (y < y_e) : (y += 1) {
                const dy = y - v0.sy;
                self.drawGouraudSpan(
                    @intCast(y),
                    (v0.sx << 16) + dx_long * dy,
                    (v0.shade << 16) + ds_long * dy,
                    (v0.sx << 16) + dx_short * dy,
                    (v0.shade << 16) + ds_short * dy,
                );
            }
        }

        // Bottom half: v1 -> v2
        const bot_h = v2.sy - v1.sy;
        if (bot_h > 0) {
            const dx_short = @divTrunc((v2.sx - v1.sx) << 16, bot_h);
            const ds_short = @divTrunc((v2.shade - v1.shade) << 16, bot_h);
            const y_s = @max(v1.sy, 0);
            const y_e = @min(v2.sy, @as(i32, SRC_H));
            var y = y_s;
            while (y < y_e) : (y += 1) {
                const dy_l = y - v0.sy;
                const dy_s = y - v1.sy;
                self.drawGouraudSpan(
                    @intCast(y),
                    (v0.sx << 16) + dx_long * dy_l,
                    (v0.shade << 16) + ds_long * dy_l,
                    (v1.sx << 16) + dx_short * dy_s,
                    (v1.shade << 16) + ds_short * dy_s,
                );
            }
        }
    }

    inline fn drawGouraudSpan(
        self: *Part05Gouraud,
        y: usize,
        xa_in: i32,
        sa_in: i32,
        xb_in: i32,
        sb_in: i32,
    ) void {
        var xa = xa_in;
        var sa = sa_in;
        var xb = xb_in;
        var sb = sb_in;
        if (xa > xb) {
            std.mem.swap(i32, &xa, &xb);
            std.mem.swap(i32, &sa, &sb);
        }

        const x0_raw = xa >> 16;
        const x1_raw = xb >> 16;
        const span_w = x1_raw - x0_raw;
        if (x1_raw <= 0 or x0_raw >= @as(i32, SRC_W) or span_w <= 0) return;

        const ds_dx = @divTrunc(sb - sa, span_w);
        const x0 = @max(x0_raw, 0);
        const x1 = @min(x1_raw, @as(i32, SRC_W));
        var s = sa + ds_dx * (x0 - x0_raw);
        const row = self.canvas[y * SRC_W ..][0..SRC_W];

        var x = x0;
        while (x < x1) : (x += 1) {
            const shade_idx: usize = @intCast(std.math.clamp(s >> 16, 1, 31));
            // Palette entries 4..34 = fiery Gouraud shades 1..31
            row[@intCast(x)] = self.live_pal[3 + shade_idx];
            s +%= ds_dx;
        }
    }
};

test "Part05Gouraud renders both Mesh 1 torus and Mesh 2 with fiery shading" {
    const allocator = std.testing.allocator;
    const p5 = try allocator.create(Part05Gouraud);
    defer allocator.destroy(p5);
    p5.init();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    // Advance to VBL 200 (Mesh 1 torus centered + sprites visible)
    for (0..200) |_| p5.stepVbl();
    try std.testing.expect(!p5.use_mesh2);
    p5.render(fb, 320, 256);

    var fiery_px: usize = 0;
    for (fb) |px| {
        const r = (px >> 16) & 0xFF;
        if (r > 0xA0) fiery_px += 1;
    }
    try std.testing.expect(fiery_px > 500);

    // Advance to VBL 700 (Mesh 2 active and centered)
    for (0..500) |_| p5.stepVbl();
    try std.testing.expect(p5.use_mesh2);
    p5.render(fb, 320, 256);
}
