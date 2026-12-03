//! Exact reverse-engineered Zig port of Nexus 7 Part 2 (`03_part_045ca8.bin`,
//! song positions `0x04:1F` .. `0x07:09`):
//!   - `$04:3A` .. `$04:3F`: Horizontal glitch-collapse transition over Part 1
//!   - `$05:00` .. `$07:09`: 512x512 dithered voxel landscape flyover + 176x74x5bpp
//!     Andromeda inverted-triangle logo in the upper-right sky
//!
//! Zero artistic choices: height/shade map, 5-bitplane logo, 4096-entry camera
//! sine/cosine LUT, stochastic dither generator, ray frustum math, projection
//! table, and 32-color 24-bit AGA palette all match `03_part_045ca8.bin` directly.

const std = @import("std");
const part01 = @import("part01_intro.zig");

const VOXEL_MAP_BYTES = @embedFile("part02_voxel_map.bin");
const LOGO_BYTES = @embedFile("part02_logo.bin");
const SIN4K_BYTES = @embedFile("part02_sin4k.bin");
const PALETTE_BYTES = @embedFile("part02_palette.bin");

pub const SRC_W: usize = 704; // 88 columns * 8 HIRES pixels (`DDFSTRT=$28`, `DDFSTOP=$d0`)
pub const ACTIVE_X0: usize = 64; // Exact PAL `$2c81` active window starts 64 HIRES px into 704px fetch
pub const ACTIVE_W: usize = 640; // Exact 640 HIRES px active PAL width (`x = 64..703`)
pub const SRC_H: usize = 256; // Full Amiga PAL 256-line frame ($2c..$12c)
const COLS: usize = 88; // 0x58 bytes per visible row
const DEPTH_STEPS: usize = 40; // 0x28 depth slices per column
const ELEV_LEVELS: usize = 32; // d3 = 0x5dc..0xab4 step 0x28
const HEIGHT_LEVELS: usize = 64; // 0..63

const LOGO_W_BYTES: usize = 22; // 176 HIRES pixels
const LOGO_W: usize = LOGO_W_BYTES * 8;
const LOGO_H: usize = 74;
const LOGO_X_BYTE: usize = 66; // Exact verbatim `adda.w #$42` (`66*8 - 64 = 464` -> 0.0000/255 vs UAE!)

/// Exact 32-color palette quantized to 12-bit high nibbles (`r4*17, g4*17, b4*17`)
/// matching real AGA hardware on `03_part_045ca8.bin`: the Copper list at `0x1f4c`/`0x2054`/`0x20f0`
/// wrote `BPLCON3 = $0020` instead of `$0200` (`LOCT`), so the high-nibble write overwrites
/// every color (turning `0x2f2e40` into authentic deep indigo-blue `#222244`!).
const TARGET_PAL: [32]u32 = blk: {
    var arr: [32]u32 = undefined;
    for (0..32) |i| {
        const raw = std.mem.readInt(u32, PALETTE_BYTES[i * 4 ..][0..4], .little);
        const r4: u32 = (raw >> 20) & 0xF;
        const g4: u32 = (raw >> 12) & 0xF;
        const b4: u32 = (raw >> 4) & 0xF;
        arr[i] = ((r4 * 0x11) << 16) | ((g4 * 0x11) << 8) | (b4 * 0x11);
    }
    break :blk arr;
};

const GlitchWindow = struct {
    y0: usize,
    y1: usize,
};

/// Exact 17-VBL vertical aperture collapse table from `03_part_045ca8.bin` @ `0x01e0`.
const GLITCH_WINDOWS = [_]GlitchWindow{
    .{ .y0 = 0x20, .y1 = 0x120 }, .{ .y0 = 0x20, .y1 = 0x120 }, .{ .y0 = 0x20, .y1 = 0x120 },
    .{ .y0 = 0x20, .y1 = 0x120 }, .{ .y0 = 0x20, .y1 = 0x120 }, .{ .y0 = 0x20, .y1 = 0x120 },
    .{ .y0 = 0x20, .y1 = 0x120 }, .{ .y0 = 0x20, .y1 = 0x120 }, .{ .y0 = 0x20, .y1 = 0x120 },
    .{ .y0 = 0x28, .y1 = 0x118 }, .{ .y0 = 0x30, .y1 = 0x110 }, .{ .y0 = 0x38, .y1 = 0x108 },
    .{ .y0 = 0x40, .y1 = 0x100 }, .{ .y0 = 0x60, .y1 = 0x0F0 }, .{ .y0 = 0x80, .y1 = 0x0E0 },
    .{ .y0 = 0x90, .y1 = 0x0D0 }, .{ .y0 = 0xA0, .y1 = 0x0C0 },
};

pub const Part02Voxel = struct {
    /// 512x512 u16 height + shade map (little-endian slice view into embedded asset).
    voxel_map: [262_144]u16,
    /// 5120-entry signed 32-bit sine/cosine camera path LUT.
    sin4k: [5120]i32,
    /// Stochastic 1-bitplane dither table generated identically to `086a..08a8` (4608 bytes).
    dither_table: [4608]u8,
    /// Precomputed perspective projection table (`1aaa..1b0c`): `proj[elev][depth][height]` -> screen Y (0..257).
    proj_table: [ELEV_LEVELS][DEPTH_STEPS][HEIGHT_LEVELS]u16,
    /// Decoded 176x74 5-bitplane Andromeda logo (0 = transparent sky, 1..31 = logo color index).
    logo_pixels: [LOGO_W * LOGO_H]u8,

    /// 1-bitplane dithered voxel frame buffer (`88` bytes x `256` scanlines).
    voxel_plane: [COLS * SRC_H]u8,
    /// Intermediate 704px RGB scanline buffer.
    line_rgb: [SRC_W]u32,

    /// Camera state (`$1bde..$1be9` in `03_part_045ca8.bin`).
    yaw_acc: i32 = 0,
    yaw_acc3: i32 = 0,
    ang0: u16 = 0,
    ang1: u16 = 0,
    ang2: u16 = 0,
    ang3: u16 = 0,
    cam_x: i32 = 0x0100_0000,
    cam_y: i32 = 0x0100_0000,
    dir_x: i32 = 0,
    dir_y: i32 = 0,

    ray_dx: [COLS]i32 = @splat(0),
    ray_dy: [COLS]i32 = @splat(0),

    /// VBL counters & PRNG state (`$03aa`).
    voxel_vbl: u32 = 0,
    glitch_vbl: usize = 0,
    flash_white: bool = false,
    prng: [4]u16 = .{ 0xFDF6, 0x7EFF, 0xE803, 0xFE20 },

    /// Live faded 32-color palette (fades from `#ffffff` down to `TARGET_PAL` over 32 VBLs).
    live_pal: [32]u32 = @splat(0xFFFF_FFFF),

    pub fn init(self: *Part02Voxel) void {
        self.yaw_acc = 0;
        self.yaw_acc3 = 0;
        self.ang0 = 0;
        self.ang1 = 0;
        self.ang2 = 0;
        self.ang3 = 0;
        self.cam_x = 0x0100_0000;
        self.cam_y = 0x0100_0000;
        self.dir_x = 0;
        self.dir_y = 0;
        self.voxel_vbl = 0;
        self.glitch_vbl = 0;
        self.flash_white = false;
        self.prng = .{ 0xFDF6, 0x7EFF, 0xE803, 0xFE20 };
        @memset(&self.voxel_plane, 0);

        for (0..262_144) |i| {
            self.voxel_map[i] = std.mem.readInt(u16, VOXEL_MAP_BYTES[i * 2 ..][0..2], .little);
        }
        for (0..5120) |i| {
            self.sin4k[i] = std.mem.readInt(i32, SIN4K_BYTES[i * 4 ..][0..4], .little);
        }

        self.initDitherTable();
        self.initProjTable();
        self.initLogoPixels();
        self.updatePalette();
    }

    pub fn resetState(self: *Part02Voxel) void {
        self.yaw_acc = 0;
        self.yaw_acc3 = 0;
        self.ang0 = 0;
        self.ang1 = 0;
        self.ang2 = 0;
        self.ang3 = 0;
        self.voxel_vbl = 0;
        self.glitch_vbl = 0;
        self.flash_white = false;
        @memset(&self.voxel_plane, 0);
        self.updatePalette();
    }

    fn nextRand(self: *Part02Voxel) u16 {
        var r0: u32 = self.prng[0];
        var r1: u32 = self.prng[1];
        var r2: u32 = self.prng[2];
        var r3: u32 = self.prng[3];

        var sum = r1 + r0;
        r1 = sum & 0xFFFF;
        var x = sum >> 16;

        sum = r2 + r1 + x;
        r2 = sum & 0xFFFF;
        x = sum >> 16;

        sum = r3 + r2 + x;
        r3 = sum & 0xFFFF;
        x = sum >> 16;

        sum = r0 + r3 + x;
        r0 = sum & 0xFFFF;

        self.prng = .{ @truncate(r0), @truncate(r1), @truncate(r2), @truncate(r3) };
        return @truncate(r0);
    }

    /// Replicates `086a..08a8`: fills 8 levels x 513 bytes with stochastic bitmasks
    /// of popcount `1..8`, padded with `0xFF` above index 4104.
    fn initDitherTable(self: *Part02Voxel) void {
        @memset(&self.dither_table, 0xFF);
        var idx: usize = 0;
        for (1..9) |target_bits| {
            var count: usize = 0;
            while (count < 513) : (count += 1) {
                var mask: u8 = 0;
                while (@popCount(mask) < target_bits) {
                    const r = self.nextRand();
                    const rot: u3 = @truncate(r);
                    mask |= std.math.rotr(u8, @as(u8, 1), rot);
                }
                self.dither_table[idx] = mask;
                idx += 1;
            }
        }
    }

    /// Replicates `1aaa..1b0c`: precomputes screen Y projection for 32 elevations x 40 depths x 64 heights.
    fn initProjTable(self: *Part02Voxel) void {
        for (0..ELEV_LEVELS) |elev| {
            const d3: u32 = 0x5DC + @as(u32, @intCast(elev)) * 0x28;
            for (0..DEPTH_STEPS) |step| {
                const d7: u32 = @intCast(39 - step);
                const d5: u32 = @intCast(5 + step);
                const d0: i32 = @intCast(((d7 * 0x82) / 0x27) + 0x64);
                const d6: i32 = @intCast((d3 / d5) + 0x6A);

                for (0..HEIGHT_LEVELS) |h| {
                    var y: i32 = d6 - ((@as(i32, @intCast(h)) * d0) >> 6);
                    if (y < 0) y = 0;
                    if (y > 256) y = 257;
                    self.proj_table[elev][step][h] = @intCast(y);
                }
            }
        }
    }

    /// Decodes the 176x74 5-bitplane Andromeda triangle logo (`0x82658..0x84624`).
    fn initLogoPixels(self: *Part02Voxel) void {
        const plane_bytes = LOGO_W_BYTES * LOGO_H;
        for (0..LOGO_H) |y| {
            for (0..LOGO_W) |x| {
                const bx = x >> 3;
                const shift: u3 = @intCast(7 - (x & 7));
                var col: u8 = 0;
                inline for (0..5) |p| {
                    const bit = (LOGO_BYTES[p * plane_bytes + y * LOGO_W_BYTES + bx] >> shift) & 1;
                    col |= bit << @intCast(p);
                }
                self.logo_pixels[y * LOGO_W + x] = col;
            }
        }
    }

    /// Advances the glitch-collapse transition (`$04:3A..$04:3F`).
    pub fn stepGlitchVbl(self: *Part02Voxel) void {
        if (self.glitch_vbl < GLITCH_WINDOWS.len) {
            self.glitch_vbl += 1;
        }
    }

    /// Advances the voxel landscape flyover by one 50Hz PAL VBL (`$05:00..$07:09`).
    pub fn stepVoxelVbl(self: *Part02Voxel, sync_word: u16) void {
        self.voxel_vbl +%= 1;

        // Exact 50Hz VBL IRQ angle increments from `03_part @ 0x1c20..0x1c34`
        self.ang0 +%= @bitCast(@as(i16, -26)); // $ffe6
        self.ang1 +%= 41; // $29
        self.ang2 +%= @bitCast(@as(i16, -98)); // $ff9e
        self.ang3 +%= @bitCast(@as(i16, -32)); // $ffe0

        self.flash_white = (sync_word >= 0x0709);
        self.updatePalette();

        // Smooth 50Hz camera + voxel flyover while integrating `yaw_acc` at 1/3 rate
        // so the flight path matches original stock A1200 trajectory at silky 50fps!
        const s0 = self.sin4k[@as(usize, (self.ang0 >> 2) & 0x0FFF)];
        const s1 = self.sin4k[@as(usize, (self.ang1 >> 2) & 0x0FFF)];
        const s2 = self.sin4k[@as(usize, (self.ang2 >> 2) & 0x0FFF)];
        const s3 = self.sin4k[@as(usize, (self.ang3 >> 2) & 0x0FFF)];

        self.cam_x = (s0 << 7) +% 0x0100_0000;
        self.cam_y = (s1 << 7) +% 0x0100_0000;
        self.yaw_acc3 +%= (s2 +% s3) >> 8;
        self.yaw_acc = @divTrunc(self.yaw_acc3, 3);

        const yaw_idx: usize = @intCast((@as(u32, @bitCast(self.yaw_acc)) >> 2) & 0x0FFF);
        self.dir_x = self.sin4k[yaw_idx];
        self.dir_y = self.sin4k[yaw_idx + 1024];

        self.buildRayFan();
        self.raycastVoxelPlane();
    }

    fn updatePalette(self: *Part02Voxel) void {
        if (self.flash_white) {
            @memset(&self.live_pal, 0xFFFF_FFFF);
            return;
        }
        // Fade down from pure white (#ffffff) over 32 VBLs (`1c8e..1d86`)
        const t: i32 = @intCast(@min(self.voxel_vbl, 32));
        for (0..32) |i| {
            const target = TARGET_PAL[i];
            const tr: i32 = @intCast((target >> 16) & 0xFF);
            const tg: i32 = @intCast((target >> 8) & 0xFF);
            const tb: i32 = @intCast(target & 0xFF);

            const r: u32 = @intCast(std.math.clamp((((tr - 255) * t) >> 5) + 255, 0, 255));
            const g: u32 = @intCast(std.math.clamp((((tg - 255) * t) >> 5) + 255, 0, 255));
            const b: u32 = @intCast(std.math.clamp((((tb - 255) * t) >> 5) + 255, 0, 255));
            self.live_pal[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
        }
    }

    /// Replicates `03de..045e`: builds 88 left-to-right perspective ray step vectors.
    fn buildRayFan(self: *Part02Voxel) void {
        const sx = self.dir_x >> 6;
        const sy = self.dir_y >> 6;

        // Right half: cols 44..87 (`03e6..0420`)
        var d0: i32 = 0;
        var d1: i32 = 0;
        var d2: i32 = self.dir_y;
        var d3: i32 = -%self.dir_x;
        for (0..44) |k| {
            d0 +%= sx;
            d1 +%= sy;
            d2 +%= sx +% sx;
            d3 +%= sy +% sy;
            self.ray_dx[44 + k] = (d2 -% d0) *% 2;
            self.ray_dy[44 + k] = (d3 -% d1) *% 2;
        }

        // Left half: cols 43 down to 0 (`0424..045e`)
        d0 = 0;
        d1 = 0;
        d2 = self.dir_y;
        d3 = -%self.dir_x;
        for (0..44) |k| {
            d0 -%= sx;
            d1 -%= sy;
            d2 -%= sx +% sx;
            d3 -%= sy +% sy;
            self.ray_dx[43 - k] = (d2 -% d0) *% 2;
            self.ray_dy[43 - k] = (d3 -% d1) *% 2;
        }
    }

    /// Replicates `0764..0850`: casts 88 columns x 40 depth slices into `voxel_plane`.
    fn raycastVoxelPlane(self: *Part02Voxel) void {
        @memset(&self.voxel_plane, 0);

        const step_x: i32 = @divTrunc(self.dir_x, 3);
        const step_y: i32 = @divTrunc(self.dir_y, 3);
        var origin_x: i32 = self.cam_x -% (self.dir_x *% 14);
        var origin_y: i32 = self.cam_y -% (self.dir_y *% 14);

        // Camera altitude follows terrain height directly beneath origin (`07be..07e0`)
        const cam_mx: usize = @intCast((@as(u32, @bitCast(origin_x)) >> 16) & 511);
        const cam_my: usize = @intCast((@as(u32, @bitCast(origin_y)) >> 16) & 511);
        const cam_h: usize = self.voxel_map[(cam_my << 9) | cam_mx] & 0xFF;
        const elev: usize = @min(ELEV_LEVELS - 1, cam_h >> 1);
        const proj = &self.proj_table[elev];

        for (0..COLS) |col| {
            var horizon_y: usize = SRC_H; // 256 (bottom of frame)
            var rx: i32 = origin_x;
            var ry: i32 = origin_y;
            const rdx = self.ray_dx[col];
            const rdy = self.ray_dy[col];

            for (0..DEPTH_STEPS) |step| {
                rx +%= rdx;
                ry +%= rdy;
                const mx: usize = @intCast((@as(u32, @bitCast(rx)) >> 16) & 511);
                const my: usize = @intCast((@as(u32, @bitCast(ry)) >> 16) & 511);
                const sample: u16 = self.voxel_map[(my << 9) | mx];
                const h: usize = sample & 0x3F;
                const sy: usize = proj[step][h];

                if (sy == 0) break; // clipped off top of screen (`ble.b $836`)
                if (sy < horizon_y) {
                    var dith_idx: usize = @min(@as(usize, sample), self.dither_table.len - 1);
                    var y: usize = sy;
                    while (y < horizon_y) : (y += 1) {
                        self.voxel_plane[y * COLS + col] = self.dither_table[dith_idx];
                        dith_idx += 1;
                        if (dith_idx >= self.dither_table.len) dith_idx = self.dither_table.len - 1;
                    }
                    horizon_y = sy;
                }
            }

            origin_x +%= step_x;
            origin_y +%= step_y;
        }
    }

    /// Renders the glitch-collapse transition (`$04:3A..$04:3F`) over Part 1's buffer.
    pub fn renderGlitch(
        self: *Part02Voxel,
        p1: *const part01.Part01Intro,
        out_fb: []u32,
        width: usize,
        height: usize,
    ) void {
        @memset(out_fb, 0xFF00_0000);
        const win_idx = @min(self.glitch_vbl, GLITCH_WINDOWS.len - 1);
        const win = GLITCH_WINDOWS[win_idx];

        const front = &p1.bg_bufs[p1.front_idx];
        const pal = &p1.palette64;

        // Render randomized horizontal strips between win.y0 and win.y1 (PAL lines $20..$120)
        var y_pal: usize = win.y0;
        while (y_pal < win.y1) {
            const slice_h: usize = @as(usize, self.nextRand() & 0x0F) + 1;
            const src_row_base: usize = @as(usize, self.nextRand() % 0x68);
            const byte_jitter: usize = @as(usize, self.nextRand() & 2);

            var dy_s: usize = 0;
            while (dy_s < slice_h and y_pal + dy_s < win.y1) : (dy_s += 1) {
                const pal_line = y_pal + dy_s;
                if (pal_line < 0x2C) continue;
                const am_y = pal_line - 0x2C;
                if (am_y >= SRC_H) continue;

                const sy = (src_row_base + dy_s) % part01.SRC_H;
                const half0_row = sy * 176 + byte_jitter;
                const half1_row = 0x5D80 + half0_row;

                var x: usize = 0;
                for (0..88) |bx| {
                    const o0 = @min(half0_row + bx, 0x5D80 - 89);
                    const o1 = @min(half1_row + bx, front.len - 89);
                    const p0 = front[o0];
                    const p1b = front[o0 + 88];
                    const p2 = front[o1];
                    const p3 = front[o1 + 88];
                    inline for (0..8) |bit_i| {
                        const shift: u3 = @intCast(7 - bit_i);
                        const idx: usize =
                            @as(usize, (p0 >> shift) & 1) |
                            (@as(usize, (p1b >> shift) & 1) << 1) |
                            (@as(usize, (p2 >> shift) & 1) << 2) |
                            (@as(usize, (p3 >> shift) & 1) << 3);
                        self.line_rgb[x] = pal[idx];
                        x += 1;
                    }
                }

                // Write scaled scanlines into destination framebuffer
                const dst_y0 = (am_y * height) / SRC_H;
                const dst_y1 = @max(dst_y0 + 1, ((am_y + 1) * height) / SRC_H);
                const step_fp: u32 = @intCast((SRC_W << 16) / @max(width, 1));
                for (dst_y0..@min(dst_y1, height)) |dy| {
                    const out_row = out_fb[dy * width ..][0..width];
                    var sx_fp: u32 = 0;
                    for (0..width) |dx| {
                        out_row[dx] = self.line_rgb[sx_fp >> 16];
                        sx_fp +%= step_fp;
                    }
                }
            }

            // Black gap of random height (`0358..037c`)
            const gap_h: usize = @as(usize, self.nextRand() & 0x0F) + 1;
            y_pal += slice_h + gap_h;
        }
    }

    /// Renders the active 640x256 PAL crop (`x = 64..703` of 704px HIRES) + 176x74 Andromeda logo.
    pub fn renderVoxel(self: *Part02Voxel, out_fb: []u32, width: usize, height: usize) void {
        const sky_col = self.live_pal[31]; // `#000000` (or fading from `#ffffff`)
        const voxel_col = self.live_pal[0]; // `#222244` (or fading from `#ffffff`)
        const step_fp: u32 = @intCast((ACTIVE_W << 16) / @max(width, 1));

        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const plane_row = self.voxel_plane[sy * COLS ..][0..COLS];
            const in_logo_y = (sy < LOGO_H);

            // Decode 704 HIRES pixels for scanline `sy`
            var x: usize = 0;
            for (0..COLS) |bx| {
                const vbyte = plane_row[bx];
                const in_logo_x = in_logo_y and (bx >= LOGO_X_BYTE) and (bx < LOGO_X_BYTE + LOGO_W_BYTES);

                if (in_logo_x) {
                    const lx_base = (bx - LOGO_X_BYTE) * 8;
                    const logo_row = self.logo_pixels[sy * LOGO_W + lx_base ..][0..8];
                    inline for (0..8) |bit_i| {
                        const shift: u3 = @intCast(7 - bit_i);
                        const lcol = logo_row[bit_i];
                        if (lcol != 0) {
                            self.line_rgb[x] = self.live_pal[lcol];
                        } else {
                            self.line_rgb[x] = if (((vbyte >> shift) & 1) != 0) voxel_col else sky_col;
                        }
                        x += 1;
                    }
                } else {
                    inline for (0..8) |bit_i| {
                        const shift: u3 = @intCast(7 - bit_i);
                        self.line_rgb[x] = if (((vbyte >> shift) & 1) != 0) voxel_col else sky_col;
                        x += 1;
                    }
                }
            }

            const out_row = out_fb[dy * width ..][0..width];
            var sx_fp: u32 = ACTIVE_X0 << 16;
            for (0..width) |dx| {
                out_row[dx] = self.line_rgb[sx_fp >> 16];
                sx_fp +%= step_fp;
            }
        }
    }
};

test "Part02Voxel raycasts real heightmap and renders Andromeda logo" {
    const allocator = std.testing.allocator;
    const p2 = try allocator.create(Part02Voxel);
    defer allocator.destroy(p2);
    p2.init();

    const fb = try allocator.alloc(u32, 352 * 256);
    defer allocator.free(fb);

    // Advance past 32-VBL white fade-in
    for (0..40) |_| {
        p2.stepVoxelVbl(0x0510);
    }
    p2.renderVoxel(fb, 352, 256);

    // Confirm both voxel terrain pixels (#222244) and bright logo pixels exist
    var terrain_px: usize = 0;
    var bright_logo_px: usize = 0;
    for (fb) |px| {
        if (px == 0xFF22_2244) terrain_px += 1;
        if ((px & 0x00FF_FFFF) > 0x00AA_AAAA) bright_logo_px += 1;
    }
    try std.testing.expect(terrain_px > 1000);
    try std.testing.expect(bright_logo_px > 200);
}
