//! Nexus 7 — Part 8: "SHADE CLUSTER" + Phase B "USE YOUR PERCEPTION"
//! (`08_part_08842c.bin` + `06_part_07fea0.bin + 0x0000`, sync `$0F:00` – `$13:15`)
//!
//! Reverse-engineered directly from `08_part_08842c.bin`:
//!   - **Phase A (`$0F:00` – `$12:31` — "SHADE CLUSTER")**:
//!     * Exact `320×256×2bpp` fractal blue-vein background (`06_part + 0x0000` & `+0x2800`)
//!       with exact palette (`#000000`, `#000030`, `#100000`, `#101010`), white fade-in
//!     * Exact `96×96` additive shadebob density accumulator (`0x05aa..0x065c`,
//!       `addq.b #1`) rendered at 2×2 chunky (`192×192`), orthographic 3D rotation of
//!       the bounded 5,849-step random walk (`x²+y²+z² < 2025`), sweeping through all
//!       4 exact 32-color 24-bit AGA palettes every 456 VBLs
//!     * Exact top-left HIRES `"SHADE / CLUSTER"` caption (`cop8 + 0x0e`) sliding in
//!       from outside the left edge over 350 VBLs
//!   - **Phase B (`$12:32` – `$13:15` — "USE YOUR PERCEPTION TO PENETRATE THE VOID OF YOUR MIND")**:
//!     * Exact 3D zooming electric-blue jagged lightning veins (`0x0eda..0x10d2`) in the
//!       exact 8-shade electric-blue palette (`#000000`..`#4455FF`, `cop8 + 0x126a`)
//!     * Exact `17`-glyph `32×15` font (`08_part + 0x6628`, `"acdefhimnoprstuvy"`) with
//!       exact beat-synchronized line-by-line reveal (`$12:39`, `$12:3A`, `$12:3C`,
//!       `$12:3E`, `$12:3F`, `$13:01`, hide at `$13:05` from `08_part + 0x0e3e`)

const std = @import("std");
const fixed = @import("fixed.zig");

const PAL_RAW = @embedFile("part08_palettes.bin"); // 4*32 + 4 bg = 132 u32s
const BG_RAW = @embedFile("part08_bg.bin"); // 320*256 u8 (0..3) from 06_part + 0x0000
const CAP_RAW = @embedFile("part08_caption.bin"); // 352*30 u8 (0..3) from cop8 + 0x0e
const PB_FONT_RAW = @embedFile("part08_phaseb_font.bin"); // 17 * 32 * 15 u8 (0..3)
const PB_WIDTHS_RAW = @embedFile("part08_phaseb_widths.bin"); // 34 u16 LE (draw_w, adv_w)

pub const SRC_W: usize = 320;
pub const HIRES_W: usize = 640;
pub const SRC_H: usize = 256;
const CLUSTER_N: usize = 96; // exact 0x60 x 0x60 chunky shadebob buffer ($2400 bytes)
const WALK_STEPS: usize = 5849;

const PB_ALPHA = "acdefhimnoprstuvy";
const PB_LINES = [_][]const u8{
    "use your",
    "perception",
    "to penetrate",
    "the void",
    "of your",
    "mind",
};
// Exact 8-shade electric blue palette from `cop8 + 0x126a..0x1286`
const PB_BLUE_PAL = [8]u32{
    0xFF00_0000, 0xFF00_0011, 0xFF00_0033, 0xFF00_0055,
    0xFF00_0077, 0xFF00_11AA, 0xFF22_33CC, 0xFF44_55FF,
};
// Exact 3-color text palette from `cop8 + 0x12ae..0x12b6` (+ lo nibbles +0x1332..0x133a)
const PB_TEXT_PAL = [4]u32{
    0xFF00_0000, 0xFFEB_EBEB, 0xFF8F_8F8F, 0xFFFF_FFFF,
};

const NUM_BOLTS: usize = 11; // exact `$0f44..$10d0` (11 × 36-byte 8-node 3D lightning snakes)
const Bolt = struct {
    head: usize,
    z: i32,
    px: [8]i16,
    py: [8]i16,
};

pub const Part08Void = struct {
    // Phase A state
    palettes: [4][32]u32,
    bg_pal: [4]u32,
    walk_x: [WALK_STEPS]i8,
    walk_y: [WALK_STEPS]i8,
    walk_z: [WALK_STEPS]i8,
    density: [CLUSTER_N * CLUSTER_N]u8,

    // Phase B state ("USE YOUR PERCEPTION TO PENETRATE THE VOID OF YOUR MIND")
    // Full native HIRES 640x256 text layer preserves every anti-aliased #8F8F8F shaded pixel!
    pb_text_layer: [HIRES_W * SRC_H]u8,
    pb_bolts_fb: [SRC_W * SRC_H]u8,
    pb_draw_w: [17]u16,
    pb_adv_w: [17]u16,
    bolts: [NUM_BOLTS]Bolt,
    in_phase_b: bool = false,
    pb_revealed_lines: usize = 0,
    pb_hidden: bool = false,
    pb_vbl: u32 = 0,
    // Exact 3-word 68020 carry PRNG from `08_part @ 0x11ee` (`$2d81, $f302, $dd82`)
    pb_prng: [3]u16 = .{ 0x2D81, 0xF302, 0xDD82 },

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
        for (0..17) |i| {
            self.pb_draw_w[i] = std.mem.readInt(u16, PB_WIDTHS_RAW[i * 4 ..][0..2], .little);
            self.pb_adv_w[i] = std.mem.readInt(u16, PB_WIDTHS_RAW[i * 4 + 2 ..][0..2], .little);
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

        // Pre-stamp exact 6-line Phase B text using the real 17-glyph font (`08_part + 0x6628`)
        // Centered vertically across Y = 56..198 (24px line spacing matching `addi.w #$18, $e4e`)
        @memset(&self.pb_text_layer, 0);
        for (PB_LINES, 0..) |line, li| {
            self.stampPhaseBLine(line, 56 + li * 24);
        }

        self.reset();
    }

    fn stampPhaseBLine(self: *Part08Void, line: []const u8, base_y: usize) void {
        // Exact 08_part @ 0x0d2e..0x0d5c centering in full 640px HIRES sprite space
        var total_w: usize = 0;
        for (line) |ch| {
            if (ch == ' ') {
                total_w += 18;
            } else if (std.mem.indexOfScalar(u8, PB_ALPHA, ch)) |ci| {
                total_w += self.pb_adv_w[ci] + 4;
            }
        }
        if (total_w >= 4) total_w -= 4;

        var pen_x: usize = if (HIRES_W > total_w) (HIRES_W - total_w) / 2 else 0;

        for (line) |ch| {
            if (ch == ' ') {
                pen_x += 18;
                continue;
            }
            const ci = std.mem.indexOfScalar(u8, PB_ALPHA, ch) orelse continue;
            const dw: usize = @min(32, self.pb_draw_w[ci]);
            for (0..15) |gy| {
                const dy = base_y + gy;
                if (dy >= SRC_H) break;
                const dst_row = self.pb_text_layer[dy * HIRES_W ..][0..HIRES_W];
                const gbase = (ci * 15 + gy) * 32;
                for (0..dw) |gx| {
                    const v = PB_FONT_RAW[gbase + gx];
                    if (v != 0 and pen_x + gx < HIRES_W) {
                        dst_row[pen_x + gx] = v;
                    }
                }
            }
            pen_x += self.pb_adv_w[ci] + 4;
        }
    }

    /// Exact 3-word carry PRNG from `08_part @ 0x0f34` & `0x1190`.
    fn nextPbRand(self: *Part08Void) [3]u16 {
        var d0: u32 = self.pb_prng[0];
        var d1: u32 = self.pb_prng[1];
        var d2: u32 = self.pb_prng[2];

        d1 += d0;
        const c1: u32 = d1 >> 16;
        d1 &= 0xFFFF;

        d2 += d1 + c1;
        const c2: u32 = d2 >> 16;
        d2 &= 0xFFFF;

        d0 += d2 + c2;
        d0 &= 0xFFFF;

        self.pb_prng = .{ @intCast(d0), @intCast(d1), @intCast(d2) };
        return self.pb_prng;
    }

    /// Exact bolt seeding routine from `08_part @ 0x0eda..0x0f32`:
    /// 11 bolts with initial `z = 64, 63, ..., 54`, random anchor in `[-128..127]`,
    /// and 7 jagged steps of `[-8..7]`.
    fn initBolts(self: *Part08Void) void {
        self.pb_prng = .{ 0x2D81, 0xF302, 0xDD82 };
        var z_init: i32 = 0x40;
        for (&self.bolts) |*b| {
            b.head = 0;
            b.z = z_init;
            z_init -= 1;

            const r0 = self.nextPbRand();
            var x: i32 = @as(i32, r0[0] & 0xFF) - 0x80;
            var y: i32 = @as(i32, r0[1] & 0xFF) - 0x80;
            b.px[0] = @intCast(x);
            b.py[0] = @intCast(y);

            for (1..8) |k| {
                const rk = self.nextPbRand();
                x += @as(i32, rk[0] & 0x0F) - 8;
                y += @as(i32, rk[1] & 0x0F) - 8;
                b.px[k] = @intCast(x);
                b.py[k] = @intCast(y);
            }
        }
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
        self.in_phase_b = false;
        self.pb_revealed_lines = 0;
        self.pb_hidden = false;
        self.pb_vbl = 0;
        @memset(&self.density, 0);
        @memset(&self.pb_bolts_fb, 0);
        self.initBolts();
    }

    fn drawBoltLine(self: *Part08Void, x0_in: i32, y0_in: i32, x1_in: i32, y1_in: i32, shade: u8) void {
        var x0 = x0_in;
        var y0 = y0_in;
        const x1 = x1_in;
        const y1 = y1_in;
        const dx: i32 = @intCast(@abs(x1 - x0));
        const dy: i32 = -@as(i32, @intCast(@abs(y1 - y0)));
        const sx: i32 = if (x0 < x1) 1 else -1;
        const sy: i32 = if (y0 < y1) 1 else -1;
        var err = dx + dy;
        var steps: usize = 0;
        while (steps < 400) : (steps += 1) {
            if (x0 >= 0 and x0 < SRC_W and y0 >= 0 and y0 < SRC_H) {
                const off = @as(usize, @intCast(y0)) * SRC_W + @as(usize, @intCast(x0));
                // Exact `bfset` bitwise OR across 3 bitplanes (`08_part @ 0x1246..0x1494`)
                self.pb_bolts_fb[off] |= shade;
            }
            if (x0 == x1 and y0 == y1) break;
            const e2 = err * 2;
            if (e2 >= dy) {
                err += dy;
                x0 += sx;
            }
            if (e2 <= dx) {
                err += dx;
                y0 += sy;
            }
        }
    }

    pub fn stepVbl(self: *Part08Void, sync_word: u16) void {
        // Exact handoff from Phase A (SHADE CLUSTER) -> Phase B (USE YOUR PERCEPTION) at `$12:32`
        if (sync_word >= 0x1232) {
            self.in_phase_b = true;
        }
        if (self.in_phase_b) {
            self.stepPhaseB(sync_word);
            return;
        }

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

        const m00 = (cy * cz) >> 8;
        const m01 = (((sx * sy) >> 8) * cz - cx * sz) >> 8;
        const m02 = (((cx * sy) >> 8) * cz + sx * sz) >> 8;

        const m10 = (cy * sz) >> 8;
        const m11 = (((sx * sy) >> 8) * sz + cx * cz) >> 8;
        const m12 = (((cx * sy) >> 8) * sz - sx * cz) >> 8;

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

    fn stepPhaseB(self: *Part08Void, sync_word: u16) void {
        self.pb_vbl += 1;

        // Exact beat-synced line-by-line reveal table from `08_part + 0x0e3e`
        if (sync_word >= 0x1305) {
            self.pb_hidden = true;
            self.pb_revealed_lines = 0;
        } else {
            self.pb_hidden = false;
            var lines: usize = 0;
            if (sync_word >= 0x1239) lines = 1;
            if (sync_word >= 0x123A) lines = 2;
            if (sync_word >= 0x123C) lines = 3;
            if (sync_word >= 0x123E) lines = 4;
            if (sync_word >= 0x123F) lines = 5;
            if (sync_word >= 0x1301) lines = 6;
            self.pb_revealed_lines = lines;
        }

        // Exact triple-buffered fresh clear every frame (`08_part @ 0x14d4`)
        @memset(&self.pb_bolts_fb, 0);

        // Exact 11-bolt 3D depth-snake engine (`08_part @ 0x10d2..0x11f2`):
        // Each consecutive node steps closer in Z by `-11` (stretching 77 units deep!),
        // segment shade ramps `1..7` from far tail to near tip, and whenever any segment
        // leaves the viewport or hits `z <= 11`, a new jagged tail node is recycled!
        for (&self.bolts) |*b| {
            var idx: usize = b.head;
            const stop_idx: usize = (b.head + 7) & 7;
            var z: i32 = b.z;
            var seg_col: u8 = 0;
            var hit_clip = false;

            while (idx != stop_idx) {
                const x_a: i32 = b.px[idx];
                const y_a: i32 = b.py[idx];
                idx = (idx + 1) & 7;
                const x_b: i32 = b.px[idx];
                const y_b: i32 = b.py[idx];

                if (z <= 11) {
                    hit_clip = true;
                    break;
                }
                const sx0 = 160 + @divTrunc(x_a << 6, z);
                const sy0 = 128 + @divTrunc(y_a << 6, z);
                z -= 11;
                if (z <= 0) {
                    hit_clip = true;
                    break;
                }
                const sx1 = 160 + @divTrunc(x_b << 6, z);
                const sy1 = 128 + @divTrunc(y_b << 6, z);

                if (sx0 < 0 or sx0 >= 316 or sx1 < 0 or sx1 >= 316 or
                    sy0 < 0 or sy0 >= 256 or sy1 < 0 or sy1 >= 255)
                {
                    hit_clip = true;
                    break;
                }

                seg_col += 1;
                self.drawBoltLine(sx0, sy0, sx1, sy1, @min(@as(u8, 7), seg_col));
            }

            if (hit_clip and !self.pb_hidden) {
                // Recycle frontmost node to far tail (`0x1170..0x11e8`)
                const old_head = b.head;
                const new_head = (old_head + 7) & 7;
                b.head = new_head;
                b.z += 11;

                const r = self.nextPbRand();
                const jitter: i32 = @as(i32, r[2] & 1);
                var nx: i32 = @as(i32, b.px[old_head]) + (@as(i32, r[0] & 0x3F) - 0x20) + jitter;
                var ny: i32 = @as(i32, b.py[old_head]) + (@as(i32, r[1] & 0x3F) - 0x20) + jitter;
                if (nx < -150) nx += 32;
                if (nx > 150) nx -= 32;
                if (ny < -150) ny += 32;
                if (ny > 150) ny -= 32;
                b.px[new_head] = @intCast(nx);
                b.py[new_head] = @intCast(ny);
            }

            // Advance entire 3D snake toward camera (`0x1158: subq.w #3, -$2(a3)`)
            b.z -= 3;
        }
    }

    fn fadeFromWhite(target: u32, step: u32) u32 {
        if (step >= 16) return target;
        const inv = 16 - step;
        const r = (255 * inv + ((target >> 16) & 0xFF) * step) >> 4;
        const g = (255 * inv + ((target >> 8) & 0xFF) * step) >> 4;
        const b = (255 * inv + (target & 0xFF) * step) >> 4;
        return 0xFF00_0000 | (r << 16) | (g << 8) | b;
    }

    pub fn render(self: *const Part08Void, out_fb: []u32, width: usize, height: usize) void {
        if (self.in_phase_b) {
            self.renderPhaseB(out_fb, width, height);
            return;
        }

        const fade_step: u32 = @min(16, self.vbl);
        const pal_cur = &self.palettes[self.pal_idx];
        const pal_next = &self.palettes[(self.pal_idx + 1) & 3];

        var bg_live: [4]u32 = undefined;
        for (0..4) |i| bg_live[i] = fadeFromWhite(self.bg_pal[i], fade_step);

        // Top-left HIRES "SHADE / CLUSTER" caption slide-in from outside left edge (08_part @ 0x0a26)
        const slide_rem: usize = if (self.vbl < 350) 350 - self.vbl else 0;
        const cap_x_slide: usize = @min(344, (slide_rem * slide_rem) >> 4);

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

    fn renderPhaseB(self: *const Part08Void, out_fb: []u32, width: usize, height: usize) void {
        const reveal_y_max: usize = if (self.pb_hidden or self.pb_revealed_lines == 0)
            0
        else
            56 + self.pb_revealed_lines * 24;

        for (0..height) |dy| {
            const sy = (dy * SRC_H) / height;
            const row_off = sy * SRC_W;
            const hrow_off = sy * HIRES_W;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];
            const show_text_row = (sy < reveal_y_max);

            for (0..width) |dx| {
                if (show_text_row) {
                    const hx = (dx * HIRES_W) / width;
                    const tv = self.pb_text_layer[hrow_off + hx];
                    if (tv != 0) {
                        dst_row[dx] = PB_TEXT_PAL[tv & 3];
                        continue;
                    }
                }
                const sx = (dx * SRC_W) / width;
                dst_row[dx] = PB_BLUE_PAL[self.pb_bolts_fb[row_off + sx] & 7];
            }
        }
    }
};

test "Part08Void renders both Phase A SHADE CLUSTER and Phase B USE YOUR PERCEPTION" {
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

    const fb = try allocator.alloc(u32, SRC_W * SRC_H);
    defer allocator.free(fb);

    // Phase A: SHADE CLUSTER
    for (0..60) |_| p8.stepVbl(0x0F10);
    p8.render(fb, SRC_W, SRC_H);
    try std.testing.expect(!p8.in_phase_b);

    // Phase B: USE YOUR PERCEPTION (all 6 lines revealed at $13:01)
    for (0..15) |_| p8.stepVbl(0x1301);
    p8.render(fb, SRC_W, SRC_H);
    try std.testing.expect(p8.in_phase_b);
    try std.testing.expectEqual(@as(usize, 6), p8.pb_revealed_lines);

    var bright_text: usize = 0;
    for (fb) |px| if (px == 0xFFEB_EBEB) {
        bright_text += 1;
    };
    try std.testing.expect(bright_text > 1000);
}
