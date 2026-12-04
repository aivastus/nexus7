//! Nexus 7 — Part 11: "NATURAL MOTION" (Hopping 3D Lamp + Staircase) & Textured Phong Sphere
//! (`10c_part_095700.bin` + `10d_decrunched.bin`, sync `$18:0C` – `$1F:3F`)
//!
//! Reverse-engineered directly from `10c_part_095700.bin` and `10d_decrunched.bin`:
//!   - **Subpart 11A (`$18:0C` – `$1C:3B`, `10c_part` — "NATURAL MOTION")**:
//!     * Renders the exact 4 pre-scaled 3D Gouraud checkerboard room/staircase meshes
//!       (`0x40b0/0x533e` Scene 1 stairs 228v/212q, `0x460c/0x59e2` Scene 2 room + `0x4ed8`,
//!       `0x4a00/0x5e5e` Scene 3 room + `0x4ed8`) using the exact camera angles, focal
//!       lengths, painter's Z-sort, alternating checkerboard tint (`+0`/`+4`), face-area +
//!       radial-vignette vertex lighting (`0x36c8..0x3734`), and exact 32-shade 24-bit
//!       ice-blue-to-white palette (`#090e26`..`#ffffff`)
//!     * Executes the exact 6-opcode articulated Luxo-style Desk Lamp rig VM (`0x2a32..0x3028`)
//!       directly on the original 21 cubic Bézier spline chains (`0x28d4`/`0x2946`/`0x29b8`),
//!       exact 2-bone circle-intersection elbow IK (`0x2ed4`, L1=74, L2=66), exact 40-vertex
//!       5-cuboid lamp geometry (`0x302a`), exact 30-face table (`0x3d00`), and exact 32-shade
//!       warm brown-to-cream AGA palette (`0x94e8`)
//!   - **Subpart 11B (`$1C:3C` – `$1F:3F`, `10d_decrunched.bin`)**:
//!     * Rotating textured Phong sphere combining the exact `256×208` 3-bitplane Phong
//!       lighting map (`10d + 0x1de8`) and exact `256×256` 2-bit surface texture (`10d + 0xf758`)

const std = @import("std");
const fixed = @import("fixed.zig");

const PAL11A_RAW = @embedFile("part11a_palette.bin"); // 32 u32 LE
const DATA11A = @embedFile("part11a_data.bin"); // 38,816 bytes (10c_part code/data segment)
const TEX11B_RAW = @embedFile("part11b_texture.bin"); // 128*128 u8 (0..15 Celtic swirl)
const BG11B_RAW = @embedFile("part11b_bg.bin"); // 320*256 u8 (0..3 burgundy nebula)
const PAL11B_RAW = @embedFile("part11b_palettes.bin"); // 32 silver + 32 swirl + 4 burgundy bg u32 LE
const SPH11B_RAW = @embedFile("part11b_sphere.bin"); // 256*208 u8 (0..7 Phong shade)
const UV11B_RAW = @embedFile("part11b_uv.bin"); // 104*104 pairs of (u: i16 LE, v: i16 LE) Q8.8 from 10d @ 0xd518
const ENV11B_RAW = @embedFile("part11b_env.bin"); // 352*306 1bpp Bitplane-1 env map (13,464 bytes @ 0xa080..0xd518)

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;

const MAX_ROOM_VERTS: usize = 256;
const MAX_ROOM_QUADS: usize = 256;
const MAX_NODES_WORDS: usize = 256; // 512 bytes covers all lamp nodes + 40 verts

const SceneCfg = struct {
    rig_table: usize,
    rx: i32,
    ry: i32,
    rz: i32,
    focal: i32,
    dx_off: i32,
    dy_off: i32,
    mesh_a_v: usize,
    mesh_a_f: usize,
    mesh_b_v: ?usize,
    mesh_b_f: ?usize,
    extra_dx: i32,
    extra_dy: i32,
    extra_dz: i32,
};

// Exact 3 scenes from `10c_part @ 0x034e`, `0x039e`, and `0x0422`
const SCENES = [3]SceneCfg{
    .{
        .rig_table = 0x28D4,
        .rx = 0x00F0,
        .ry = 0x0000,
        .rz = 0x0000,
        .focal = 0x02BC, // 700
        .dx_off = -2,
        .dy_off = 0,
        .mesh_a_v = 0x40B0,
        .mesh_a_f = 0x533E,
        .mesh_b_v = null,
        .mesh_b_f = null,
        .extra_dx = 0,
        .extra_dy = 0,
        .extra_dz = 0,
    },
    .{
        .rig_table = 0x2946,
        .rx = 0x0140,
        .ry = 0x00F0,
        .rz = 0x0000,
        .focal = 0x0258, // 600
        .dx_off = 0,
        .dy_off = 30,
        .mesh_a_v = 0x4ED8,
        .mesh_a_f = 0x63B2,
        .mesh_b_v = 0x460C,
        .mesh_b_f = 0x59E2,
        // Cumulative translation after 0x422 (-150,0,-500) + 0x39e (+200,-100,+1000)
        .extra_dx = 50,
        .extra_dy = -100,
        .extra_dz = 500,
    },
    .{
        .rig_table = 0x29B8,
        .rx = 0x00F0,
        .ry = 0x0890,
        .rz = 0x0000,
        .focal = 0x02BC, // 700
        .dx_off = -24,
        .dy_off = 0,
        .mesh_a_v = 0x4ED8,
        .mesh_a_f = 0x63B2,
        .mesh_b_v = 0x4A00,
        .mesh_b_f = 0x5E5E,
        .extra_dx = -150,
        .extra_dy = 0,
        .extra_dz = -500,
    },
};

const RoomQuad = struct {
    idx: [4]u16,
    z: i32,
    checker: i32,
};

const LampQuad = struct {
    x: [4]i32,
    y: [4]i32,
    z: i32,
    col: u32,
};

const Mat3 = struct {
    m: [9]i32, // Q8 fixed-point 3x3 rotation matrix
};

inline fn readU16BE(off: usize) u16 {
    return std.mem.readInt(u16, DATA11A[off..][0..2], .big);
}
inline fn readI16BE(off: usize) i16 {
    return std.mem.readInt(i16, DATA11A[off..][0..2], .big);
}
inline fn readU32BE(off: usize) u32 {
    return std.mem.readInt(u32, DATA11A[off..][0..4], .big);
}

fn isqrt(v_in: i64) i32 {
    if (v_in <= 0) return 0;
    const u: u64 = @intCast(v_in);
    return @intCast(std.math.sqrt(u));
}

fn agaHiLoToRgb(hi: u16, lo: u16) u32 {
    const r: u32 = (((hi >> 8) & 0xF) << 4) | ((lo >> 8) & 0xF);
    const g: u32 = (((hi >> 4) & 0xF) << 4) | ((lo >> 4) & 0xF);
    const b: u32 = ((hi & 0xF) << 4) | (lo & 0xF);
    return 0xFF00_0000 | (r << 16) | (g << 8) | b;
}

/// Exact verbatim 68020 zero-multiply 3x3 rotation matrix from `10c_part @ 0x3b44..0x3c50`
fn buildCameraMat(rx_in: i32, ry_in: i32, rz_in: i32) Mat3 {
    // Inputs are byte offsets into 2048-entry i16 sine table (mask 0xffe -> word index >> 1)
    var d0: i32 = (rx_in >> 1) & 0x7FF;
    var d1: i32 = (ry_in >> 1) & 0x7FF;
    var d2: i32 = (rz_in >> 1) & 0x7FF;

    var d3: i32 = (d0 - d1) & 0x7FF;
    var d4: i32 = (d0 + d2) & 0x7FF;
    var d5: i32 = (d0 - d2) & 0x7FF;

    const a3: i32 = d3;
    const a4: i32 = d4;
    const a5: i32 = d5;

    const d6: i32 = (d3 - d2) & 0x7FF;
    d3 = (d3 + d2) & 0x7FF;
    d4 = (d4 + d1) & 0x7FF;
    d5 = (d5 + d1) & 0x7FF;
    d0 = (d0 + d1) & 0x7FF;
    const a6: i32 = d1;
    d1 = (d1 - d2) & 0x7FF;
    d2 = (d2 + a6) & 0x7FF;

    const s = fixed.sinQ8;
    const c = fixed.cosQ8;

    const r00: i32 = (@as(i32, c(d2)) + @as(i32, c(d1))) >> 1;
    const r01: i32 = (@as(i32, s(d1)) - @as(i32, s(d2))) >> 1;
    const r02: i32 = -@as(i32, s(a6));

    const r10: i32 = (((@as(i32, c(d4)) + @as(i32, c(d5)) - @as(i32, c(d3)) - @as(i32, c(d6))) >> 1) + @as(i32, s(a4)) - @as(i32, s(a5))) >> 1;
    const r11: i32 = (((@as(i32, s(d5)) + @as(i32, s(d3)) - @as(i32, s(d4)) - @as(i32, s(d6))) >> 1) + @as(i32, c(a4)) + @as(i32, c(a5))) >> 1;
    const r12: i32 = (-@as(i32, s(d0)) - @as(i32, s(a3))) >> 1;

    const r20: i32 = (((@as(i32, s(d4)) + @as(i32, s(d5)) - @as(i32, s(d3)) - @as(i32, s(d6))) >> 1) + @as(i32, c(a5)) - @as(i32, c(a4))) >> 1;
    const r21: i32 = (((@as(i32, c(d4)) - @as(i32, c(d5)) - @as(i32, c(d3)) + @as(i32, c(d6))) >> 1) + @as(i32, s(a4)) + @as(i32, s(a5))) >> 1;
    const r22: i32 = (@as(i32, c(d0)) + @as(i32, c(a3))) >> 1;

    return .{ .m = .{ r00, r01, r02, r10, r11, r12, r20, r21, r22 } };
}

pub const Part11Morph = struct {
    pal11a: [32]u32,
    lamp_pal: [32]u32,
    // Exact 10d silver-to-color crossfade palettes (32 monochrome silver -> 32 terracotta/purple swirls)
    pal11b_silver: [32]u32,
    pal11b_color: [32]u32,
    bg11b_pal: [4]u32,

    // Pre-rendered static Gouraud checkerboard room backdrop for current scene + composite canvas
    room_bg: [SRC_W * SRC_H]u32,
    canvas: [SRC_W * SRC_H]u32,

    // Mutable runtime state for the 14 rig ops of the active scene
    scene_idx: usize = 0,
    cam_mat: Mat3 = .{ .m = .{ 256, 0, 0, 0, 256, 0, 0, 0, 256 } },
    rig_ptrs: [14]usize = @splat(0),
    rig_ops: [14]u32 = @splat(0),
    spline_frames: [14]u16 = @splat(0),
    scene_done: bool = false,
    all_scenes_done: bool = false,
    scene_black_vbls: u16 = 0,

    // Live lamp node workspace (`a4` @ 0x869c in 68k, stored as i16 words)
    nodes: [MAX_NODES_WORDS]i16 = @splat(0),
    lamp_face_norm: [32]i32 = @splat(2048),
    last_op4_cross: [3]i32 = .{ 0, 128, 0 },

    vbl: u32 = 0,
    sphere_vbl: u32 = 0,
    is_sphere_phase: bool = false,
    sphere_u: i32 = 0,
    sphere_v: i32 = 0,
    sphere_du: i32 = 5,
    sphere_dv: i32 = -3,
    sphere_roll: i32 = 0, // `$e48` (0..127 Z-axis roll)
    sphere_droll: i32 = 0, // `$e46`
    sphere_y_off: u32 = 0,
    sphere_y_per: u32 = 112,
    sphere_dropped_off: bool = false,
    sphere_spin_idx: usize = 0,

    // Exact 104x104 Q8.8 (u, v) sphere UV table from `10d @ 0xd518..0xf758` + 90-deg rotated texture (`0x0692`)
    sph_u16: [104 * 104]i16,
    sph_v16: [104 * 104]i16,
    tex90: [128 * 128]u8,
    // Exact unpacked 306x176 2-bit environment reflection map (`10d @ 0x08ac..0x08de`)
    env_pairs: [6732 * 8]u8,
    // Double-buffered 5-bitplane sphere surface state (`10d @ 0x0044..0x0088`):
    // Copper (cx, cy) glides at full 50 Hz while stock-A1200 `bsr $32e` snapshots every 2 VBLs and swaps 2 VBLs later.
    pend_roll: i32 = 0,
    pend_su: i32 = 0,
    pend_sv: i32 = 0,
    pend_efc: i32 = 0x52AC,
    disp_roll: i32 = 0,
    disp_su: i32 = 0,
    disp_sv: i32 = 0,
    disp_efc: i32 = 0x52AC,

    pub fn init(self: *Part11Morph) void {
        for (0..32) |i| {
            const rgb = std.mem.readInt(u32, PAL11A_RAW[i * 4 ..][0..4], .little);
            self.pal11a[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }
        // Extract exact 32-shade warm brown-to-cream Luxo lamp palette from `10c_part @ 0x94e8`
        for (0..32) |i| {
            const w = readU32BE(0x94E8 + i * 4);
            const hi: u16 = @truncate(w >> 16);
            const lo: u16 = @truncate(w & 0xFFFF);
            self.lamp_pal[i] = agaHiLoToRgb(hi, lo);
        }
        // Load exact 10d initial silver palette (0x0c36), target Celtic swirl palette (0x0cb6), and burgundy bg (0x0bea)
        for (0..32) |i| {
            const s_rgb = std.mem.readInt(u32, PAL11B_RAW[i * 4 ..][0..4], .little);
            const c_rgb = std.mem.readInt(u32, PAL11B_RAW[(32 + i) * 4 ..][0..4], .little);
            self.pal11b_silver[i] = 0xFF00_0000 | (s_rgb & 0x00FF_FFFF);
            self.pal11b_color[i] = 0xFF00_0000 | (c_rgb & 0x00FF_FFFF);
        }
        for (0..4) |i| {
            const rgb = std.mem.readInt(u32, PAL11B_RAW[(64 + i) * 4 ..][0..4], .little);
            self.bg11b_pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }

        // Precompute exact 3D face normal magnitudes (`norm_div`) for all 30 lamp faces (`10c_part @ 0x04d4..0x0552`)
        var foff: usize = 0x3D00;
        var fidx: usize = 0;
        while (fidx < 32) {
            const grp_cnt = readI16BE(foff);
            foff += 2;
            if (grp_cnt < 0) break;
            var fi: i32 = 0;
            while (fi <= grp_cnt and fidx < 32) : (fi += 1) {
                const v0: usize = readU16BE(foff + 2);
                const v1: usize = readU16BE(foff + 4);
                const v2: usize = readU16BE(foff + 6);
                const init_div: i32 = readI16BE(foff + 12);
                foff += 16;

                // Base lamp vertices live at 0x303C (0x302A + 18)
                const p0 = [3]i64{
                    readI16BE(0x303C + v0 * 6),
                    readI16BE(0x303C + v0 * 6 + 2),
                    readI16BE(0x303C + v0 * 6 + 4),
                };
                const p1 = [3]i64{
                    readI16BE(0x303C + v1 * 6),
                    readI16BE(0x303C + v1 * 6 + 2),
                    readI16BE(0x303C + v1 * 6 + 4),
                };
                const p2 = [3]i64{
                    readI16BE(0x303C + v2 * 6),
                    readI16BE(0x303C + v2 * 6 + 2),
                    readI16BE(0x303C + v2 * 6 + 4),
                };
                const e1 = [3]i64{ p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2] };
                const e2 = [3]i64{ p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2] };
                const nx = e1[1] * e2[2] - e1[2] * e2[1];
                const ny = e1[2] * e2[0] - e1[0] * e2[2];
                const nz = e1[0] * e2[1] - e1[1] * e2[0];
                const area = isqrt(nx * nx + ny * ny + nz * nz);
                self.lamp_face_norm[fidx] = @max(1, area + init_div);
                fidx += 1;
            }
        }

        // Load exact 104×104 Q8.8 (u, v) sphere UV table from `10d_decrunched @ 0xd518..0xf758`
        for (0..104 * 104) |i| {
            self.sph_u16[i] = std.mem.readInt(i16, UV11B_RAW[i * 4 ..][0..2], .little);
            self.sph_v16[i] = std.mem.readInt(i16, UV11B_RAW[i * 4 + 2 ..][0..2], .little);
        }
        // Build exact 90°-rotated copy of 128×128 Celtic texture (`10d @ 0x0692..0x06e8`)
        // `0x06a4` starts at row 127, col 64 for v=0..63; `0x06c6` starts at row 127, col 0 for v=64..127.
        for (0..128) |v| {
            for (0..128) |u| {
                self.tex90[(v << 7) | u] = TEX11B_RAW[((127 - u) << 7) | ((v + 64) & 127)];
            }
        }
        // Unpack exact 352×306 Bitplane-1 environment reflection map (`10d @ 0x08ac..0x08de`) into 2-bit pairs
        var ep_idx: usize = 0;
        for (0..6732) |wi| {
            const w: u16 = std.mem.readInt(u16, ENV11B_RAW[wi * 2 ..][0..2], .big);
            for (0..8) |k| {
                const shift: u4 = @intCast(14 - k * 2);
                self.env_pairs[ep_idx] = @truncate((w >> shift) & 3);
                ep_idx += 1;
            }
        }

        self.reset();
    }

    pub fn reset(self: *Part11Morph) void {
        self.vbl = 0;
        self.sphere_vbl = 0;
        self.is_sphere_phase = false;
        self.sphere_u = 0;
        self.sphere_v = 0;
        self.sphere_du = 5;
        self.sphere_dv = -3;
        self.sphere_roll = 0;
        self.sphere_droll = 0;
        self.sphere_y_off = 0;
        self.sphere_y_per = 112;
        self.sphere_dropped_off = false;
        self.sphere_spin_idx = 0;
        self.pend_roll = 0;
        self.pend_su = 0;
        self.pend_sv = 0;
        self.pend_efc = 0x52AC;
        self.disp_roll = 0;
        self.disp_su = 0;
        self.disp_sv = 0;
        self.disp_efc = 0x52AC;
        self.all_scenes_done = false;
        self.scene_black_vbls = 20; // ~0.4s black while 68EC020 renders Scene 1 Gouraud staircase
        self.loadScene(0);
    }

    fn loadScene(self: *Part11Morph, idx: usize) void {
        self.scene_idx = idx % 3;
        const sc = SCENES[self.scene_idx];
        self.cam_mat = buildCameraMat(sc.rx, sc.ry, sc.rz);
        self.scene_done = false;
        @memset(&self.nodes, 0);
        self.last_op4_cross = .{ 0, 128, 0 };

        // Load exact 14 rig op pointers from 10c_part scene table
        for (0..14) |k| {
            self.rig_ptrs[k] = readU32BE(sc.rig_table + k * 8);
            self.rig_ops[k] = readU32BE(sc.rig_table + k * 8 + 4);
            self.spline_frames[k] = 0;
        }

        // Render the exact Gouraud-shaded checkerboard 3D room/staircase backdrop once for this scene
        @memset(&self.room_bg, self.pal11a[0]);
        self.renderRoomMesh(sc.mesh_a_v, sc.mesh_a_f, sc.focal, sc.dx_off, sc.dy_off, sc.extra_dx, sc.extra_dy, sc.extra_dz);
        if (sc.mesh_b_v) |mv| {
            if (sc.mesh_b_f) |mf| {
                self.renderRoomMesh(mv, mf, sc.focal, sc.dx_off, sc.dy_off, 0, 0, 0);
            }
        }
        @memcpy(&self.canvas, &self.room_bg);
    }

    fn renderRoomMesh(
        self: *Part11Morph,
        voff: usize,
        foff: usize,
        focal: i32,
        dx_off: i32,
        dy_off: i32,
        tx: i32,
        ty: i32,
        tz: i32,
    ) void {
        const nv: usize = @min(MAX_ROOM_VERTS, @as(usize, readU32BE(voff)) + 1);
        const nf_raw: usize = @as(usize, readU32BE(foff)) + 1;
        const nq: usize = @min(MAX_ROOM_QUADS, nf_raw / 2);

        var sx: [MAX_ROOM_VERTS]i32 = undefined;
        var sy: [MAX_ROOM_VERTS]i32 = undefined;
        var rx_arr: [MAX_ROOM_VERTS]i32 = undefined;
        var ry_arr: [MAX_ROOM_VERTS]i32 = undefined;
        var rz_arr: [MAX_ROOM_VERTS]i32 = undefined;

        const m = self.cam_mat.m;
        // Exact `10c_part` center: `0x05ae` `cx_buf = 176` (`0x3c5e` `208 - 32 = 176`),
        // Copper `DDFSTRT=$0030` (-16 LoRes vs `$38`) + `BPLCON1=$0055` (+5 LoRes) -> `176 - 16 + 5 = 165`.
        const cx_scr: i32 = 165 + dx_off;
        const cy_scr: i32 = 128 + dy_off;

        // Exact 0x34f2 prescale (`* 0x164 >> 8`, `y += 0x46`) + 0x3c7a camera transform
        for (0..nv) |i| {
            const x0: i32 = ((@as(i32, readI16BE(voff + 4 + i * 6)) * 0x164) >> 8) + tx;
            const y0: i32 = ((@as(i32, readI16BE(voff + 4 + i * 6 + 2)) * 0x164) >> 8) + 0x46 + ty;
            const z0: i32 = ((@as(i32, readI16BE(voff + 4 + i * 6 + 4)) * 0x164) >> 8) + tz;

            const xr = (x0 * m[0] + y0 * m[1] + z0 * m[2]) >> 8;
            const yr = (x0 * m[3] + y0 * m[4] + z0 * m[5]) >> 8;
            const zr = (x0 * m[6] + y0 * m[7] + z0 * m[8]) >> 8;

            rx_arr[i] = xr;
            ry_arr[i] = yr;
            rz_arr[i] = zr;

            const denom = @max(64, zr + 0x5DC);
            sx[i] = cx_scr + @divTrunc(xr * focal, denom);
            sy[i] = cy_scr + @divTrunc(yr * focal, denom);
        }

        // Gather quads and Z-sort back-to-front (exact 0x358a..0x3660)
        var quads: [MAX_ROOM_QUADS]RoomQuad = undefined;
        for (0..nq) |qi| {
            const q0 = readU16BE(foff + 4 + qi * 8);
            const q1 = readU16BE(foff + 4 + qi * 8 + 2);
            const q2 = readU16BE(foff + 4 + qi * 8 + 4);
            const q3 = readU16BE(foff + 4 + qi * 8 + 6);
            const avg_z = (rz_arr[q0] + rz_arr[q1] + rz_arr[q2] + rz_arr[q3]) >> 2;
            quads[qi] = .{
                .idx = .{ q0, q1, q2, q3 },
                .z = avg_z,
                .checker = if ((qi & 1) != 0) 4 else 0, // exact 0x36f8 `andi.w #4, d0` checkerboard tint!
            };
        }

        var i: usize = 1;
        while (i < nq) : (i += 1) {
            const key = quads[i];
            var j = i;
            while (j > 0 and quads[j - 1].z < key.z) : (j -= 1) {
                quads[j] = quads[j - 1];
            }
            quads[j] = key;
        }

        // Exact 0x36c8..0x3734 Gouraud checkerboard quad lighting
        for (quads[0..nq]) |q| {
            const v0 = q.idx[0];
            const v1 = q.idx[1];
            const v2 = q.idx[2];
            const v3 = q.idx[3];

            // 2D view-space face cross product -> facing brightness
            const dx1 = rx_arr[v1] - rx_arr[v0];
            const dy1 = ry_arr[v1] - ry_arr[v0];
            const dx2 = rx_arr[v3] - rx_arr[v0];
            const dy2 = ry_arr[v3] - ry_arr[v0];
            const area_abs: i32 = @intCast(@abs(dx1 * dy2 - dy1 * dx2));
            const base_shade: i32 = @divTrunc(area_abs * 15, 4450) + 12 + q.checker;

            var vc: [4]i32 = undefined;
            for (0..4) |k| {
                const vi = q.idx[k];
                const r2: i32 = (rx_arr[vi] * rx_arr[vi] + ry_arr[vi] * ry_arr[vi] + rz_arr[vi] * rz_arr[vi]) >> 14;
                const vig: i32 = @max(0, 32 - r2);
                vc[k] = std.math.clamp((base_shade * vig) >> 5, 1, 31);
            }

            self.drawGouraudTri(&self.room_bg, sx[v0], sy[v0], vc[0], sx[v1], sy[v1], vc[1], sx[v2], sy[v2], vc[2]);
            self.drawGouraudTri(&self.room_bg, sx[v0], sy[v0], vc[0], sx[v2], sy[v2], vc[2], sx[v3], sy[v3], vc[3]);
        }
    }

    inline fn getNode(self: *const Part11Morph, byte_off: usize) [3]i32 {
        const wi = byte_off >> 1;
        return .{ self.nodes[wi], self.nodes[wi + 1], self.nodes[wi + 2] };
    }
    inline fn setNode(self: *Part11Morph, byte_off: usize, v: [3]i32) void {
        const wi = byte_off >> 1;
        self.nodes[wi] = @truncate(v[0]);
        self.nodes[wi + 1] = @truncate(v[1]);
        self.nodes[wi + 2] = @truncate(v[2]);
    }

    /// Executes the exact 6-opcode Luxo Lamp IK + Cubic Bézier Rig VM (`10c_part @ 0x2a32..0x3028`)
    fn stepLampRig(self: *Part11Morph) void {
        for (0..14) |k| {
            const ptr = self.rig_ptrs[k];
            switch (self.rig_ops[k]) {
                0 => {
                    // Exact Cubic Bézier spline evaluation (`0x2f9e..0x3028` + `0x288c` control-pt conversion)
                    var cur = ptr;
                    while (true) {
                        if (readU16BE(cur) == 0x8888) {
                            self.scene_done = true;
                            break;
                        }
                        const dur = readU16BE(cur + 2);
                        if (self.spline_frames[k] >= dur) {
                            cur += 0x1E;
                            self.rig_ptrs[k] = cur;
                            self.spline_frames[k] = 0;
                            continue;
                        }
                        const fr = self.spline_frames[k];
                        self.spline_frames[k] = fr + 1;

                        const t_idx: usize = @min(255, @divTrunc(@as(usize, fr) * 256, @max(@as(usize, 1), dur)));
                        const b_off = 0x8A5A + t_idx * 8;
                        const w0: i32 = readI16BE(b_off);
                        const w1: i32 = readI16BE(b_off + 2);
                        const w2: i32 = readI16BE(b_off + 4);
                        const w3: i32 = readI16BE(b_off + 6);

                        // Exact 0x288c pre-pass: c0 = p0, c1 = p0 + t0, c2 = p1 - t1, c3 = p1
                        const p0 = [3]i32{ readI16BE(cur + 6), readI16BE(cur + 8), readI16BE(cur + 10) };
                        const t0 = [3]i32{ readI16BE(cur + 12), readI16BE(cur + 14), readI16BE(cur + 16) };
                        const t1 = [3]i32{ readI16BE(cur + 18), readI16BE(cur + 20), readI16BE(cur + 22) };
                        const p1 = [3]i32{ readI16BE(cur + 24), readI16BE(cur + 26), readI16BE(cur + 28) };

                        const c1 = [3]i32{ p0[0] + t0[0], p0[1] + t0[1], p0[2] + t0[2] };
                        const c2 = [3]i32{ p1[0] - t1[0], p1[1] - t1[1], p1[2] - t1[2] };

                        const out = [3]i32{
                            (p0[0] * w0 + c1[0] * w1 + c2[0] * w2 + p1[0] * w3) >> 15,
                            (p0[1] * w0 + c1[1] * w1 + c2[1] * w2 + p1[1] * w3) >> 15,
                            (p0[2] * w0 + c1[2] * w1 + c2[2] * w2 + p1[2] * w3) >> 15,
                        };
                        const dst_off: usize = readU16BE(cur + 4);
                        self.setNode(dst_off, out);
                        break;
                    }
                },
                1 => {
                    // Exact 2-bone circle-intersection elbow IK (`0x2ed4..0x2f62`)
                    const off0: usize = readU16BE(ptr);
                    const off1: usize = readU16BE(ptr + 2);
                    const l2_sq: i64 = readI16BE(ptr + 4);
                    const l1_sq: i64 = readI16BE(ptr + 6);
                    const dst: usize = readU16BE(ptr + 8);

                    const p0 = self.getNode(off0);
                    const p1 = self.getNode(off1);
                    const dx: i64 = p1[0] - p0[0];
                    const dy: i64 = p1[1] - p0[1];
                    const d2: i64 = @max(1, dx * dx + dy * dy);
                    const d5: i64 = l1_sq - l2_sq + d2;
                    const two_d2: i64 = d2 * 2;

                    const mx: i32 = @intCast(p0[0] + @divTrunc(dx * d5, two_d2));
                    const my: i32 = @intCast(p0[1] + @divTrunc(dy * d5, two_d2));
                    const dist: i64 = @max(1, isqrt(d2));
                    const h2: i64 = @max(0, l1_sq - @divTrunc(d5 * d5, two_d2 * 2));
                    const h: i64 = isqrt(h2);

                    const ex: i32 = @intCast(mx + @divTrunc(dy * h, dist));
                    const ey: i32 = @intCast(my + @divTrunc(-dx * h, dist));
                    self.setNode(dst, .{ ex, ey, p0[2] });
                },
                2 => {
                    // Exact orthonormal basis frame + cuboid local-to-world transform (`0x2ade..0x2cb0`)
                    const orig_off: usize = readU16BE(ptr);
                    const v_off: usize = readU16BE(ptr + 2);
                    const v_cnt: usize = @as(usize, readU16BE(ptr + 4)) + 1;
                    const u_off: usize = readU16BE(ptr + 6);
                    const u_ref: i16 = readI16BE(ptr + 8);
                    const v1_off: usize = readU16BE(ptr + 10);
                    const v1_ref: i16 = readI16BE(ptr + 12);

                    var u = self.getNode(u_off);
                    if (u_ref >= 0) {
                        const r = self.getNode(@intCast(u_ref));
                        u = .{ u[0] - r[0], u[1] - r[1], u[2] - r[2] };
                    }
                    var v1 = self.getNode(v1_off);
                    if (v1_ref >= 0) {
                        const r = self.getNode(@intCast(v1_ref));
                        v1 = .{ v1[0] - r[0], v1[1] - r[1], v1[2] - r[2] };
                    }

                    const u_len = @max(1, isqrt(@as(i64, u[0]) * u[0] + @as(i64, u[1]) * u[1] + @as(i64, u[2]) * u[2]));
                    u = .{ @divTrunc(u[0] * 128, u_len), @divTrunc(u[1] * 128, u_len), @divTrunc(u[2] * 128, u_len) };
                    self.setNode(u_off, u);

                    // Cross W = normalize(u x v1)
                    var w = [3]i32{
                        u[1] * v1[2] - u[2] * v1[1],
                        u[2] * v1[0] - u[0] * v1[2],
                        u[0] * v1[1] - u[1] * v1[0],
                    };
                    const w_len = @max(1, isqrt(@as(i64, w[0]) * w[0] + @as(i64, w[1]) * w[1] + @as(i64, w[2]) * w[2]));
                    w = .{ @divTrunc(w[0] * 128, w_len), @divTrunc(w[1] * 128, w_len), @divTrunc(w[2] * 128, w_len) };
                    self.setNode(v1_off, w);

                    // Third orthogonal axis T = (u x w) >> 7
                    const t = [3]i32{
                        (u[1] * w[2] - u[2] * w[1]) >> 7,
                        (u[2] * w[0] - u[0] * w[2]) >> 7,
                        (u[0] * w[1] - u[1] * w[0]) >> 7,
                    };

                    const orig = self.getNode(orig_off);
                    for (0..v_cnt) |vi| {
                        const bo = v_off + vi * 6;
                        const lx: i32 = readI16BE(0x302A + bo);
                        const ly: i32 = readI16BE(0x302A + bo + 2);
                        const lz: i32 = readI16BE(0x302A + bo + 4);
                        const wx = orig[0] + ((lx * u[0] + ly * w[0] + lz * t[0]) >> 7);
                        const wy = orig[1] + ((lx * u[1] + ly * w[1] + lz * t[1]) >> 7);
                        const wz = orig[2] + ((lx * u[2] + ly * w[2] + lz * t[2]) >> 7);
                        self.setNode(bo, .{ wx, wy, wz });
                    }
                },
                3 => {
                    // Exact copy static lamp nodes from `0x302a` (`0x2aac..0x2adc`)
                    var p = ptr;
                    while (readU16BE(p) != 0x8888) : (p += 4) {
                        const src: usize = readU16BE(p);
                        const dst_raw: u16 = readU16BE(p + 2);
                        const dst: usize = if (dst_raw == 0xFFFF) src else dst_raw;
                        const v = [3]i32{
                            readI16BE(0x302A + src),
                            readI16BE(0x302A + src + 2),
                            readI16BE(0x302A + src + 4),
                        };
                        self.setNode(dst, v);
                    }
                },
                4 => {
                    // Exact world orientation transform on all 40 lamp vertices (`0x2cb2..0x2eaa`)
                    const orig_off: usize = readU16BE(ptr);
                    const u_off: usize = readU16BE(ptr + 2);
                    const u_ref: i16 = readI16BE(ptr + 4);
                    const v1_off: usize = readU16BE(ptr + 6);
                    const v1_ref: i16 = readI16BE(ptr + 8);

                    var u = self.getNode(u_off);
                    if (u_ref >= 0) {
                        const r = self.getNode(@intCast(u_ref));
                        u = .{ u[0] - r[0], u[1] - r[1], u[2] - r[2] };
                    }
                    var v1 = self.getNode(v1_off);
                    if (v1_ref >= 0) {
                        const r = self.getNode(@intCast(v1_ref));
                        v1 = .{ v1[0] - r[0], v1[1] - r[1], v1[2] - r[2] };
                    }

                    const u_len = @max(1, isqrt(@as(i64, u[0]) * u[0] + @as(i64, u[1]) * u[1] + @as(i64, u[2]) * u[2]));
                    u = .{ @divTrunc(u[0] * 128, u_len), @divTrunc(u[1] * 128, u_len), @divTrunc(u[2] * 128, u_len) };

                    var w = [3]i32{
                        u[1] * v1[2] - u[2] * v1[1],
                        u[2] * v1[0] - u[0] * v1[2],
                        u[0] * v1[1] - u[1] * v1[0],
                    };
                    var w2: i64 = @as(i64, w[0]) * w[0] + @as(i64, w[1]) * w[1] + @as(i64, w[2]) * w[2];
                    if (w2 == 0) {
                        w = self.last_op4_cross;
                        w2 = @max(1, @as(i64, w[0]) * w[0] + @as(i64, w[1]) * w[1] + @as(i64, w[2]) * w[2]);
                    } else {
                        self.last_op4_cross = w;
                    }
                    const w_len = @max(1, isqrt(w2));
                    w = .{ @divTrunc(w[0] * 128, w_len), @divTrunc(w[1] * 128, w_len), @divTrunc(w[2] * 128, w_len) };

                    const t = [3]i32{
                        (u[1] * w[2] - u[2] * w[1]) >> 7,
                        (u[2] * w[0] - u[0] * w[2]) >> 7,
                        (u[0] * w[1] - u[1] * w[0]) >> 7,
                    };

                    const orig = self.getNode(orig_off);
                    for (0..40) |vi| {
                        const bo = 18 + vi * 6;
                        const p = self.getNode(bo);
                        const dx = p[0] - orig[0];
                        const dy = p[1] - orig[1];
                        const dz = p[2] - orig[2];
                        const wx = orig[0] + ((dx * u[0] + dy * t[0] + dz * w[0]) >> 7);
                        const wy = orig[1] + ((dx * u[1] + dy * t[1] + dz * w[1]) >> 7);
                        const wz = orig[2] + ((dx * u[2] + dy * t[2] + dz * w[2]) >> 7);
                        self.setNode(bo, .{ wx, wy, wz });
                    }
                },
                5 => {
                    // Exact X/Z offset add (`0x2a90..0x2aaa`)
                    var p = ptr;
                    while (readU16BE(p) != 0x8888) : (p += 4) {
                        const src: usize = readU16BE(p);
                        const dst: usize = readU16BE(p + 2);
                        const s = self.getNode(src);
                        var d = self.getNode(dst);
                        d[0] += s[0];
                        d[2] += s[2];
                        self.setNode(dst, d);
                    }
                },
                else => {},
            }
        }
    }

    fn renderLampOverlay(self: *Part11Morph) void {
        @memcpy(&self.canvas, &self.room_bg);

        const sc = SCENES[self.scene_idx];
        const m = self.cam_mat.m;
        // Exact `10c_part` center: `0x05ae` `176` + `DDFSTRT=$30` (-16) + `BPLCON1=$55` (+5) = `165`.
        const cx_scr: i32 = 165 + sc.dx_off;
        const cy_scr: i32 = 128 + sc.dy_off;

        // Project all 40 live lamp vertices (`nodes[18..258]`) through exact scene camera (`0x05a0..0x064c`)
        var px: [40]i32 = undefined;
        var py: [40]i32 = undefined;
        var pz: [40]i32 = undefined;
        var vx: [40]i32 = undefined;
        var vy: [40]i32 = undefined;

        for (0..40) |i| {
            const p = self.getNode(18 + i * 6);
            const xr = (p[0] * m[0] + p[1] * m[1] + p[2] * m[2]) >> 8;
            const yr = (p[0] * m[3] + p[1] * m[4] + p[2] * m[5]) >> 8;
            const zr = (p[0] * m[6] + p[1] * m[7] + p[2] * m[8]) >> 8;

            vx[i] = xr;
            vy[i] = yr;
            pz[i] = zr;
            const denom = @max(64, zr + 0x5DC);
            px[i] = cx_scr + @divTrunc(xr * sc.focal, denom);
            py[i] = cy_scr + @divTrunc(yr * sc.focal, denom);
        }

        // Parse exact 5-group lamp face table @ 0x3d00 (`0x3244..0x32f4`)
        var draw_list: [32]LampQuad = undefined;
        var draw_cnt: usize = 0;

        var foff: usize = 0x3D00;
        var fidx: usize = 0;
        while (draw_cnt < 32 and fidx < 32) {
            const grp_cnt = readI16BE(foff);
            foff += 2;
            if (grp_cnt < 0) break;
            var fi: i32 = 0;
            while (fi <= grp_cnt and fidx < 32) : (fi += 1) {
                const v0: usize = readU16BE(foff + 2);
                const v1: usize = readU16BE(foff + 4);
                const v2: usize = readU16BE(foff + 6);
                const v3: usize = readU16BE(foff + 8);
                const norm_div: i32 = self.lamp_face_norm[fidx];
                foff += 16;
                fidx += 1;

                if (v0 >= 40 or v1 >= 40 or v2 >= 40 or v3 >= 40) continue;

                // Exact backface cull (`0x3262..0x328a`)
                const cross_scr = (px[v1] - px[v0]) * (py[v2] - py[v0]) - (py[v1] - py[v0]) * (px[v2] - px[v0]);
                if (cross_scr >= 0) continue;

                // Exact view-space face shade (`0x32a0..0x32e0`)
                const cross_v = (vx[v1] - vx[v0]) * (vy[v2] - vy[v0]) - (vy[v1] - vy[v0]) * (vx[v2] - vx[v0]);
                const shade_raw = @divTrunc(-cross_v * 31, norm_div);
                const shade: usize = @intCast(std.math.clamp(shade_raw, 1, 31));

                draw_list[draw_cnt] = .{
                    .x = .{ px[v0], px[v1], px[v2], px[v3] },
                    .y = .{ py[v0], py[v1], py[v2], py[v3] },
                    .z = (pz[v0] + pz[v1] + pz[v2] + pz[v3]) >> 2,
                    .col = self.lamp_pal[shade],
                };
                draw_cnt += 1;
            }
        }

        // Painter's sort back-to-front across all 5 lamp segments
        var i: usize = 1;
        while (i < draw_cnt) : (i += 1) {
            const key = draw_list[i];
            var j = i;
            while (j > 0 and draw_list[j - 1].z < key.z) : (j -= 1) {
                draw_list[j] = draw_list[j - 1];
            }
            draw_list[j] = key;
        }

        for (draw_list[0..draw_cnt]) |q| {
            self.drawFlatTri(q.x[0], q.y[0], q.x[1], q.y[1], q.x[2], q.y[2], q.col);
            self.drawFlatTri(q.x[0], q.y[0], q.x[2], q.y[2], q.x[3], q.y[3], q.col);
        }
    }

    pub fn stepVbl(self: *Part11Morph, sync_word: u16) void {
        self.vbl += 1;
        self.is_sphere_phase = (sync_word >= 0x1C3C);

        if (!self.is_sphere_phase) {
            if (self.all_scenes_done) return;
            if (self.scene_black_vbls > 0) {
                self.scene_black_vbls -= 1;
                return;
            }
            self.stepLampRig();
            if (self.scene_done) {
                if (self.scene_idx + 1 < SCENES.len) {
                    // Authentic 68EC020 static Gouraud room pre-render blackout (~45 VBLs 1->2, ~44 VBLs 2->3)
                    self.scene_black_vbls = if (self.scene_idx == 0) 45 else 44;
                    self.loadScene(self.scene_idx + 1);
                } else {
                    // Scene 3 finished: exit cleanly to black until `$1C:3C` (never restart Scene 1!)
                    self.all_scenes_done = true;
                }
                return;
            }
            self.renderLampOverlay();
        } else {
            self.renderTexturedSphere();
            self.sphere_vbl += 1;
        }
    }

    fn drawGouraudTri(
        self: *const Part11Morph,
        dst: *[SRC_W * SRC_H]u32,
        x0_in: i32,
        y0_in: i32,
        c0_in: i32,
        x1_in: i32,
        y1_in: i32,
        c1_in: i32,
        x2_in: i32,
        y2_in: i32,
        c2_in: i32,
    ) void {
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
            const row = dst[@as(usize, @intCast(y)) * SRC_W ..][0..SRC_W];

            var x = cx0;
            while (x <= cx1) : (x += 1) {
                const ci = std.math.clamp(lc + @divTrunc((rc - lc) * (x - lx), span), 1, 31);
                row[@intCast(x)] = self.pal11a[@intCast(ci)];
            }
        }
    }

    fn drawFlatTri(self: *Part11Morph, x0_in: i32, y0_in: i32, x1_in: i32, y1_in: i32, x2_in: i32, y2_in: i32, col: u32) void {
        var x0 = x0_in;
        var y0 = y0_in;
        var x1 = x1_in;
        var y1 = y1_in;
        var x2 = x2_in;
        var y2 = y2_in;

        if (y0 > y1) {
            std.mem.swap(i32, &x0, &x1);
            std.mem.swap(i32, &y0, &y1);
        }
        if (y1 > y2) {
            std.mem.swap(i32, &x1, &x2);
            std.mem.swap(i32, &y1, &y2);
        }
        if (y0 > y1) {
            std.mem.swap(i32, &x0, &x1);
            std.mem.swap(i32, &y0, &y1);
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
            const xb = if (y < y1 and dy01 > 0)
                x0 + @divTrunc((x1 - x0) * (y - y0), dy01)
            else if (dy12 > 0)
                x1 + @divTrunc((x2 - x1) * (y - y1), dy12)
            else
                x1;

            const lx = @max(0, @min(xa, xb));
            const rx = @min(@as(i32, SRC_W - 1), @max(xa, xb));
            if (lx <= rx) {
                const row = self.canvas[@as(usize, @intCast(y)) * SRC_W ..][0..SRC_W];
                @memset(row[@intCast(lx) .. @as(usize, @intCast(rx)) + 1], col);
            }
        }
    }

    fn lerpRgb(c0: u32, c1: u32, t: u32) u32 {
        const inv: u32 = 128 - t;
        const r = (((c0 >> 16) & 0xFF) * inv + ((c1 >> 16) & 0xFF) * t) >> 7;
        const g = (((c0 >> 8) & 0xFF) * inv + ((c1 >> 8) & 0xFF) * t) >> 7;
        const b = ((c0 & 0xFF) * inv + (c1 & 0xFF) * t) >> 7;
        return 0xFF00_0000 | (r << 16) | (g << 8) | b;
    }

    fn renderTexturedSphere(self: *Part11Morph) void {
        const d5: u32 = self.sphere_vbl;

        // Exact 10d @ 0x012c..0x0138 palette cross-fade timing:
        //   VBL 0..225 ($0..$e1): Monochrome silver Celtic ball over pure #000000 black
        //   VBL 226..258 ($e2..$102): Snappy 32-VBL bloom into burgundy cloud nebula + purple/terracotta swirls
        const color_t: u32 = if (d5 <= 0xE1)
            0
        else if (d5 < 0x102)
            (d5 - 0xE1) * 4
        else
            128;

        // Live 4-color background (fades from #000000 -> burgundy cloud nebula).
        // `10d @ 0x1074`: `DIWSTRT = $2b81` (1 scanline above standard PAL `$2c` -> shift up by 1 row).
        var bg_live: [4]u32 = undefined;
        for (0..4) |i| {
            bg_live[i] = lerpRgb(0xFF00_0000, self.bg11b_pal[i], color_t);
        }
        for (0..SRC_H) |sy| {
            const src_y = if (sy + 1 < SRC_H) sy + 1 else SRC_H - 1;
            const dst_row = self.canvas[sy * SRC_W ..][0..SRC_W];
            const src_row = BG11B_RAW[src_y * SRC_W ..][0..SRC_W];
            for (0..SRC_W) |sx| {
                dst_row[sx] = bg_live[src_row[sx] & 3];
            }
        }

        // Build live 8-bank × 32-color Phong palette (`10d @ 0x0ab0..0x0b16`):
        // Bits 0..3 = 16-color Celtic swirl, Bit 4 (+16) = glossy burgundy nebula reflection (`pal11b[16..31]`),
        // Bits 5..7 = 7 Phong shade banks (bank 7 = 128/128, stepping down by 18/128 -> bank 1 = 20/128).
        var banks: [8][32]u32 = undefined;
        for (0..8) |bank| {
            const bright: u32 = if (bank == 0) 0 else @intCast(128 - (7 - bank) * 18);
            for (0..32) |c| {
                const base = lerpRgb(self.pal11b_silver[c], self.pal11b_color[c], color_t);
                const r = (((base >> 16) & 0xFF) * bright) >> 7;
                const g = (((base >> 8) & 0xFF) * bright) >> 7;
                const b = ((base & 0xFF) * bright) >> 7;
                banks[bank][c] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
            }
        }

        // Exact 10d @ 0x0150..0x01b8 snappy ping-pong X + parabolic gravity Y bounce physics!
        // X ping-pong: x_raw = |(d5 % 176) - 88| (0..88), cx_off = x_raw * 2 - 32
        const xm: i32 = @as(i32, @intCast(d5 % 176)) - 88;
        const x_raw: i32 = @intCast(@abs(xm));
        const cx_off: i32 = (x_raw * 2) - 32;

        // Y gravity parabola: starts rising from bottom (per=112), switches to fast bounce (per=56, off=28)
        // at apex (t==0), drops cleanly off-screen at d5==0x428!
        const per: u32 = self.sphere_y_per;
        const half_per: i32 = @intCast(per >> 1);
        const ym: i32 = @as(i32, @intCast((d5 + self.sphere_y_off) % per)) - half_per;
        const y_sq: i32 = ym * ym;
        if (y_sq == 0) {
            if (d5 >= 0x428) {
                self.sphere_y_off = 0;
                self.sphere_y_per = 112;
            } else {
                self.sphere_y_off = 28;
                self.sphere_y_per = 56;
            }
        }
        var cy_off_raw: i32 = (y_sq >> 2) - 32;
        if (self.sphere_dropped_off) {
            cy_off_raw = 0x102;
        } else {
            if (cy_off_raw == 0xA4) {
                // Exact 18-entry 3-word floor-impact spin table from `10d @ 0x0e4c`: (du, dv, d_roll)
                const SPIN_TBL = [_][3]i32{
                    .{ 5, -3, 0 },   .{ 5, -6, 1 },  .{ 5, -6, 1 },  .{ 10, 3, 1 },
                    .{ 10, 3, 1 },   .{ 10, 3, 1 },  .{ 8, 6, -1 },  .{ 8, 6, -1 },
                    .{ -4, 2, -1 },  .{ -5, -3, 1 }, .{ 5, -5, 1 },  .{ 5, -9, -1 },
                    .{ 3, 4, -1 },   .{ -3, 4, 0 },  .{ -8, -6, -1 }, .{ -6, 4, 1 },
                    .{ 5, 11, -1 },  .{ 6, -7, 1 },
                };
                const sp = SPIN_TBL[self.sphere_spin_idx % SPIN_TBL.len];
                self.sphere_du = sp[0];
                self.sphere_dv = sp[1];
                self.sphere_droll = sp[2];
                self.sphere_spin_idx += 1;
            }
            if (cy_off_raw >= 0x102) {
                cy_off_raw = 0x102;
                if (d5 >= 0x428 and self.sphere_y_per == 112) {
                    self.sphere_dropped_off = true;
                }
            }
        }

        // Exact `10d @ 0x009a..0x01d0` VBL IRQ updates (run every 50 Hz VBL):
        const roll_vbl: i32 = self.sphere_roll & 0x7F;
        self.sphere_roll +%= self.sphere_droll;

        const u_idx: i32 = (self.sphere_u & 0xFFE) >> 1;
        const v_idx: i32 = (self.sphere_v & 0xFFE) >> 1;
        self.sphere_u +%= self.sphere_du;
        self.sphere_v +%= self.sphere_dv;

        const s_u_vbl: i32 = fixed.sinQ8(u_idx);
        const s_v_vbl: i32 = fixed.sinQ8(v_idx);
        const efc_vbl: i32 = 0x52AC + cy_off_raw * 176 + x_raw;

        // Authentic stock-A1200 `10d @ 0x0044..0x0088` 2-VBL double-buffered sphere surface render:
        // Hardware Copper (cx_off, cy_off) glides at full 50 Hz while the CPU 5-bitplane sphere renderer
        // (`bsr $32e`) snapshots (roll, s_u, s_v, efc) every 2 VBLs and swaps onto screen 2 VBLs later.
        if (d5 == 0) {
            self.pend_roll = roll_vbl;
            self.pend_su = s_u_vbl;
            self.pend_sv = s_v_vbl;
            self.pend_efc = efc_vbl;
            self.disp_roll = roll_vbl;
            self.disp_su = s_u_vbl;
            self.disp_sv = s_v_vbl;
            self.disp_efc = efc_vbl;
        } else if ((d5 & 1) == 1) {
            self.disp_roll = self.pend_roll;
            self.disp_su = self.pend_su;
            self.disp_sv = self.pend_sv;
            self.disp_efc = self.pend_efc;
            self.pend_roll = roll_vbl;
            self.pend_su = s_u_vbl;
            self.pend_sv = s_v_vbl;
            self.pend_efc = efc_vbl;
        }

        const roll_cur: i32 = self.disp_roll;
        const s_u: i32 = self.disp_su;
        const s_v: i32 = self.disp_sv;
        const efc: i32 = self.disp_efc;

        // Exact `10d @ 0x00f2..0x011a`:
        //   bclr #6, d2; seq $bdc -> flip180 loop (`0x0496`) runs when (roll & 64) == 0!
        //   cmpi #$20, d2; bcs $0104 -> tex90 runs when (roll & 63) < 32!
        const flip180: bool = (roll_cur & 64) == 0;
        const rot90: bool = (roll_cur & 63) < 32;
        const ang_idx: i32 = (roll_cur & 31) * 16; // `a6 = 0..0x3e0 step 0x20` -> 0..496 in 2048 LUT
        const sin_a: i32 = fixed.sinQ8(ang_idx);
        const cos_a: i32 = fixed.cosQ8(ang_idx);

        // Exact `10d @ 0x0104..0x011e` linear texel offset (tex0 starts at $ecc = row 64; tex90 at row 0):
        const base_tex: i32 = if (rot90) 0 else (64 * 128);
        const d2_off: i32 = if (rot90)
            ((64 - s_v) & 127) + (s_u << 7)
        else
            ((64 + s_u) & 127) + (s_v << 7);
        const tex_src: []const u8 = if (rot90) &self.tex90 else TEX11B_RAW;

        // `10d @ 0x0254`: DIWSTRT vertical base is $2b (43, 1 scanline above standard PAL $2c = 44)
        const cy_off: i32 = cy_off_raw - 1;

        for (0..208) |sy| {
            const dy_i = @as(i32, @intCast(sy)) + cy_off;
            if (dy_i < 0 or dy_i >= SRC_H) continue;
            const dst_row = self.canvas[@as(usize, @intCast(dy_i)) * SRC_W ..][0..SRC_W];
            const srow = sy * 256;
            const top_half: bool = (sy < 104);
            const by_top: usize = if (top_half) (sy >> 1) else (103 - (sy >> 1));
            const uv_row = by_top * 104;
            const use_neg: bool = (!top_half) != flip180;

            for (0..208) |sx| {
                const shade = SPH11B_RAW[srow + sx] & 7;
                if (shade == 0) continue;
                const dx_i = @as(i32, @intCast(sx)) + cx_off;
                if (dx_i < 0 or dx_i >= SRC_W) continue;

                const bx_top: usize = if (top_half) (sx >> 1) else (103 - (sx >> 1));
                const uv_u: i32 = self.sph_u16[uv_row + bx_top];
                var tv: usize = 0;
                var eb: usize = 0;
                if (uv_u != -32768) {
                    const uv_v: i32 = self.sph_v16[uv_row + bx_top];
                    // Exact `10d @ 0x083e..0x0858` Q8.8 × Q8 rotation -> signed linear texel delta
                    const u_rot: i32 = (uv_u * cos_a - uv_v * sin_a) >> 16;
                    const v_rot: i32 = (uv_u * sin_a + uv_v * cos_a) >> 16;
                    const uv_lin: i32 = (v_rot << 7) + u_rot;
                    const tidx_i: i32 = if (use_neg)
                        base_tex + d2_off - 129 - uv_lin
                    else
                        base_tex + d2_off + uv_lin;
                    tv = tex_src[@as(usize, @intCast(@as(u32, @bitCast(tidx_i)) & 16383))] & 15;

                    // Exact `10d @ 0x0810..0x0824` & `0x03e0..0x0462` Bit-4 glossy reflection map
                    // (world-space environment never flips upside down with `flip180`!)
                    const eoff: i32 = (uv_v >> 8) * 176 + (uv_u >> 9);
                    const eidx: i32 = if (top_half) (efc + eoff) else (efc - 177 - eoff);
                    if (eidx >= 0 and eidx < self.env_pairs.len) {
                        const ep: u8 = self.env_pairs[@intCast(eidx)];
                        eb = (ep >> @as(u3, @intCast(1 - (sx & 1)))) & 1;
                    }
                }
                dst_row[@intCast(dx_i)] = banks[shade][tv | (eb << 4)];
            }
        }
    }

    pub fn render(self: *const Part11Morph, out_fb: []u32, width: usize, height: usize) void {
        if (!self.is_sphere_phase) {
            if (self.all_scenes_done or self.scene_black_vbls > 0) {
                @memset(out_fb[0 .. width * height], 0xFF00_0000);
                return;
            }
            // Exact 10c_part Copper window (`0x95b8`: DIWSTRT=$4c77 -> y0=32, DIWSTOP=$0cc7 -> y1=224):
            // 192-row 3D viewport centered vertically with 32px pure black letterbox top & bottom.
            for (0..height) |dy| {
                const sy = (dy * SRC_H) / height;
                const dst_row = out_fb[dy * width .. (dy + 1) * width];
                if (sy < 32 or sy >= 224) {
                    @memset(dst_row, 0xFF00_0000);
                    continue;
                }
                const src_row = self.canvas[(sy - 32) * SRC_W .. (sy - 31) * SRC_W];
                for (0..width) |dx| {
                    const sx = (dx * SRC_W) / width;
                    dst_row[dx] = src_row[sx];
                }
            }
            return;
        }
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

test "Part11Morph executes authentic Natural Motion Luxo lamp rig + checkerboard stairs" {
    const allocator = std.testing.allocator;
    const p11 = try allocator.create(Part11Morph);
    defer allocator.destroy(p11);
    p11.init();

    const fb = try allocator.alloc(u32, SRC_W * SRC_H);
    defer allocator.free(fb);

    // Phase 11A: Natural Motion hopping desk lamp + checkerboard staircase room
    for (0..60) |_| p11.stepVbl(0x1900);
    p11.render(fb, SRC_W, SRC_H);
    try std.testing.expect(!p11.is_sphere_phase);
    var lit_room: usize = 0;
    for (fb) |px| if (px != p11.pal11a[0]) {
        lit_room += 1;
    };
    try std.testing.expect(lit_room > 40_000);

    // Phase 11B: Textured Phong sphere (rising silver -> burgundy + purple/terracotta swirls)
    for (0..180) |_| p11.stepVbl(0x1D00);
    p11.render(fb, SRC_W, SRC_H);
    try std.testing.expect(p11.is_sphere_phase);
    var lit_b: usize = 0;
    for (fb) |px| if ((px & 0x00FF_FFFF) != 0) {
        lit_b += 1;
    };
    try std.testing.expect(lit_b > 15_000);
}
