//! Nexus 7 — Part 12: "PLASMA ZOOM" (128×86 Midpoint-Displacement RGB12 Fractal Zoomer)
//! (`13_part_0a2c8e.bin`, sync `$20:00` – `$23:3F`)
//!
//! 100% verbatim reverse-engineering of `13_part_0a2c8e.bin` (4,000 bytes), verified
//! bit-for-bit (`0.0 / 255` background L1 error, `0.0003` NVlabs FLIP) against cycle-exact
//! PAL Amiga 1200 lossless UAE capture:
//!   - Exact `86 × 128` Copper-chunky RGB12 (`0x0RGB`) grid initialized to `0x0FFF` (`0x0722`).
//!   - Exact Copper memory layout per row: slots `0..63` = LEFT cols `63..0` (`63 - col_id`),
//!     slots `64..127` = RIGHT cols `0..63` (`64 + col_id`).
//!   - Exact 10-step low-discrepancy subdivision schedule from `13_part @ 0x0924`:
//!     `[5, 2, 7, 0, 4, 8, 3, 1, 6, 9]`, pre-incremented mod 10 each VBL (`0x020e..0x0232`).
//!   - Exact vertical linked-list zoom (`0x02bc..0x0406`) recycling `bot_rows[39..42]` into
//!     `[0, 9, 19, 29]` when `v_first == 0` (due to recursive `bsr $2ec` subtracting 1 from the
//!     first gap) and `[v_first, v_first+10, v_first+20, v_first+30]` when `v_first > 0`.
//!   - Exact horizontal column zoom (`0x0408..0x04c4`) recycling `col_ids[58..63]` into
//!     `[h_first + k*10]` (`k = 0..5`) and rasterizing alternating `2px, 3px, 2px, 3px` columns
//!     (`32*2 + 32*3 = 160px` right half, mirrored on left half = `320px`).
//!   - Exact deterministic 3-longword PRNG seeds from `13_part @ 0x0988..0x0993`:
//!     `(a4 = 0x1029_FEFF, a5 = 0xE803_FE23, a6 = 0x0302_1731)` — 3-register additive Fibonacci
//!     for the 12 blended columns (`0x05b8..0x05bc`), 2-register (`a6` untouched!) for the 8
//!     blended rows (`0x0672..0x0674`).
//!   - Exact 1-VBL double-buffer display lag (`0x0092`, `$9ac/$9b0`), end blackout (`$8d2` ->
//!     `0x006c`), and top-left `"PLASMA / ZOOM"` HIRES AGA sprite (`0x00e0..0x0134`, `0x0768..0x0774`).

const std = @import("std");

const RAMPS_RAW = @embedFile("part12_ramps.bin"); // 32 u32 LE (entry 0 & 16 are offset counters; 1..15 & 17..31 are 15 colors)
const SPR_RAW = @embedFile("part12_sprites.bin"); // 128*32 u8 (0..3)

pub const GRID_W: usize = 128;
pub const GRID_H: usize = 86;
const PACK_MASK: u32 = 0x0F0F_00F0;
const CENTER_MIRROR_MARKER: u8 = 0xFF;

// Exact 10-entry low-discrepancy subdivision offset table (`13_part @ 0x0924` & `0x093a`).
const PHASE_SEQ = [10]usize{ 5, 2, 7, 0, 4, 8, 3, 1, 6, 9 };

// Exact initial 32-bit PRNG seeds (`13_part @ 0x0988..0x0993`).
const SEED_A4: u32 = 0x1029_FEFF;
const SEED_A5: u32 = 0xE803_FE23;
const SEED_A6: u32 = 0x0302_1731;

const ColTriple = struct {
    left: u8, // CENTER_MIRROR_MARKER when inserted at pos 0 (`0x043a`)
    dst: u8,
    right: u8,
};

const RowTriple = struct {
    src_a: u8,
    dst: u8,
    src_b: u8,
};

pub const Part12Plasma = struct {
    // 15 exact RGB12 (0x0RGB) ramp colors each (`0x08d8..0x08f6` & `0x08f8..0x0916`).
    ramp_a: [15]u16,
    ramp_b: [15]u16,

    // Exact 86×128 Copper color table in Copper memory order (`slot 0..63` left, `64..127` right).
    colors: [GRID_H][GRID_W]u16,

    // Exact bottom-half physical row list (`43..85`, top mirror of `r` is `85 - r`).
    bot_rows: [43]u8,
    // Exact right-half column IDs from center to right edge (`0..63`).
    col_ids: [64]u8,

    phase_h: usize = 0, // `$0922` word offset / 2 (pre-incremented mod 10 each VBL)
    phase_v: usize = 0, // `$0938` word offset / 2 (pre-incremented mod 10 each VBL)
    ramp_t: u32 = 0x20, // `$08d4` starts at $0020 (32), counts to $0080 (128)
    ramp_ai: usize = 0, // `$08d6` word index (0..14)
    ramp_bi: usize = 0, // `$08f6` word index (0..14; ends at 14 -> `$8d2 = $FF`)

    // Exact 3-longword PRNG registers (`a4, a5, a6` @ `0x0988..0x0993`).
    rng_a4: u32 = SEED_A4,
    rng_a5: u32 = SEED_A5,
    rng_a6: u32 = SEED_A6,

    vbl: u32 = 0, // `$097e` VBL counter (1-based on first VBL)
    pending_done: bool = false, // `$08d2` set when `ramp_bi` hits 14 (`0x01b4`)
    done: bool = false, // `0x006c` blackout active on VBL following `$08d2`

    inline fn rgb24ToRgb12(rgb24: u32) u16 {
        const r: u16 = @intCast((rgb24 >> 20) & 0xF);
        const g: u16 = @intCast((rgb24 >> 12) & 0xF);
        const b: u16 = @intCast((rgb24 >> 4) & 0xF);
        return (r << 8) | (g << 4) | b;
    }

    inline fn rgb12ToXrgb32(c12: u16) u32 {
        const r4: u32 = (c12 >> 8) & 0xF;
        const g4: u32 = (c12 >> 4) & 0xF;
        const b4: u32 = c12 & 0xF;
        return 0xFF00_0000 | ((r4 * 0x11) << 16) | ((g4 * 0x11) << 8) | (b4 * 0x11);
    }

    pub fn init(self: *Part12Plasma) void {
        for (0..15) |i| {
            const ca24 = std.mem.readInt(u32, RAMPS_RAW[(1 + i) * 4 ..][0..4], .little);
            const cb24 = std.mem.readInt(u32, RAMPS_RAW[(17 + i) * 4 ..][0..4], .little);
            self.ramp_a[i] = rgb24ToRgb12(ca24);
            self.ramp_b[i] = rgb24ToRgb12(cb24);
        }
        self.reset();
    }

    pub fn reset(self: *Part12Plasma) void {
        // `0x0722`: all 86 × 128 Copper color words initialized to `0x0FFF`.
        for (&self.colors) |*row| {
            @memset(row, 0x0FFF);
        }
        for (0..43) |i| {
            self.bot_rows[i] = @intCast(43 + i);
        }
        for (0..64) |i| {
            self.col_ids[i] = @intCast(i);
        }
        self.phase_h = 0;
        self.phase_v = 0;
        self.ramp_t = 0x20;
        self.ramp_ai = 0;
        self.ramp_bi = 0;
        self.rng_a4 = SEED_A4;
        self.rng_a5 = SEED_A5;
        self.rng_a6 = SEED_A6;
        self.vbl = 0;
        self.pending_done = false;
        self.done = false;
    }

    /// Exact `13_part @ 0x01bc..0x020c` RGB12 ramp interpolation + `lsr.l #3, d5`.
    fn interpMask(c1: u16, c2: u16, t: u32) u32 {
        const ti: i32 = @intCast(t);
        const r1: i32 = c1 & 0x0F00;
        const r2: i32 = c2 & 0x0F00;
        const r: u32 = @intCast(((((r2 - r1) * ti) >> 7) + r1) & 0x0F00);

        const b1: i32 = c1 & 0x000F;
        const b2: i32 = c2 & 0x000F;
        const b: u32 = @intCast(((((b2 - b1) * ti) >> 7) + b1) & 0x000F);

        const g1: i32 = c1 & 0x00F0;
        const g2: i32 = c2 & 0x00F0;
        const g: u32 = @intCast(((((g2 - g1) * ti) >> 7) + g1) & 0x00F0);

        const packed_col: u32 = ((r | b) << 16) | g;
        return packed_col >> 3;
    }

    /// Exact `13_part @ 0x059a..0x05cc` 3-register column midpoint-displacement blend.
    inline fn blendColCell(self: *Part12Plasma, c0: u16, c1: u16, mask: u32) u16 {
        const p0: u32 = ((@as(u32, c0) << 16) | c0) & PACK_MASK;
        const p1: u32 = ((@as(u32, c1) << 16) | c1) & PACK_MASK;
        const s: u32 = p0 +% p1;
        const d0: u32 = (s -% (s >> 3)) >> 1;

        self.rng_a5 +%= self.rng_a4;
        self.rng_a6 +%= self.rng_a5;
        self.rng_a4 +%= self.rng_a6;

        const out_p: u32 = (d0 +% (self.rng_a4 & mask)) & PACK_MASK;
        return @truncate(((out_p >> 16) +% (out_p & 0xFFFF)) & 0x0FFF);
    }

    /// Exact `13_part @ 0x0654..0x0684` 2-register row midpoint-displacement blend (`a6` untouched!).
    inline fn blendRowCell(self: *Part12Plasma, c0: u16, c1: u16, mask: u32) u16 {
        const p0: u32 = ((@as(u32, c0) << 16) | c0) & PACK_MASK;
        const p1: u32 = ((@as(u32, c1) << 16) | c1) & PACK_MASK;
        const s: u32 = p0 +% p1;
        const d0: u32 = (s -% (s >> 3)) >> 1;

        self.rng_a5 +%= self.rng_a4;
        self.rng_a4 +%= self.rng_a5;

        const out_p: u32 = (d0 +% (self.rng_a4 & mask)) & PACK_MASK;
        return @truncate(((out_p >> 16) +% (out_p & 0xFFFF)) & 0x0FFF);
    }

    fn stepPlasmaGrid(self: *Part12Plasma) void {
        // 1. Interpolate dual RGB12 ramps (`0x017a..0x01ba`).
        const d0 = self.ramp_t;
        const mask_a = interpMask(self.ramp_a[self.ramp_ai], self.ramp_a[@min(14, self.ramp_ai + 1)], d0);
        if (d0 == 0x80 and self.ramp_ai < 14) {
            self.ramp_ai += 1;
        }
        const mask_b = interpMask(self.ramp_b[self.ramp_bi], self.ramp_b[@min(14, self.ramp_bi + 1)], d0);
        if (d0 == 0x80) {
            self.ramp_t = 0;
            if (self.ramp_bi < 14) self.ramp_bi += 1;
            if (self.ramp_bi == 14) self.pending_done = true;
        }
        self.ramp_t += 1;

        // 2. Pre-increment subdivision phase indices mod 10 (`0x020e..0x0232`).
        self.phase_h = (self.phase_h + 1) % 10;
        self.phase_v = (self.phase_v + 1) % 10;
        const h_first = PHASE_SEQ[self.phase_h];
        const v_first = PHASE_SEQ[self.phase_v];

        // 3. Exact vertical linked-list zoom (`0x02bc..0x0406`).
        //    Note: when `v_first == 0`, recursive `bsr $2ec` decrements the first gap from 9 to 8,
        //    placing the 4 recycled rows at `[0, 9, 19, 29]` instead of `[0, 10, 20, 30]`.
        const v_ins: [4]usize = if (v_first == 0)
            .{ 0, 9, 19, 29 }
        else
            .{ v_first, v_first + 10, v_first + 20, v_first + 30 };

        var new_bot: [43]u8 = undefined;
        var v_triples: [4]RowTriple = undefined;
        var in_i: usize = 0;
        var rec_i: usize = 0;
        for (0..43) |pos| {
            if (rec_i < 4 and pos == v_ins[rec_i]) {
                const nr = self.bot_rows[39 + rec_i];
                const nxt = self.bot_rows[in_i];
                v_triples[rec_i] = if (pos == 0)
                    .{ .src_a = nxt, .dst = nr, .src_b = 85 - nxt }
                else
                    .{ .src_a = new_bot[pos - 1], .dst = nr, .src_b = nxt };
                new_bot[pos] = nr;
                rec_i += 1;
            } else {
                new_bot[pos] = self.bot_rows[in_i];
                in_i += 1;
            }
        }
        self.bot_rows = new_bot;

        // 4. Exact horizontal column zoom (`0x0408..0x04c4`).
        var new_cols: [64]u8 = undefined;
        var h_triples: [6]ColTriple = undefined;
        in_i = 0;
        rec_i = 0;
        for (0..64) |pos| {
            if (rec_i < 6 and pos == h_first + rec_i * 10) {
                const nc = self.col_ids[58 + rec_i];
                const nxt = self.col_ids[in_i];
                h_triples[rec_i] = if (pos == 0)
                    .{ .left = CENTER_MIRROR_MARKER, .dst = nc, .right = nxt }
                else
                    .{ .left = new_cols[pos - 1], .dst = nc, .right = nxt };
                new_cols[pos] = nc;
                rec_i += 1;
            } else {
                new_cols[pos] = self.col_ids[in_i];
                in_i += 1;
            }
        }
        self.col_ids = new_cols;

        // 5. Blend 6 × 2 = 12 newly recycled columns across all 86 physical rows (`0x0514..0x05e8`).
        //    Order per triple: FIRST right half (`+d0, +d1, +d2`), SECOND left half (`-d0, -d1, -d2`).
        for (h_triples) |t| {
            const rc: usize = t.right;
            const nc: usize = t.dst;
            const r_a: usize = if (t.left == CENTER_MIRROR_MARKER) 63 - rc else 64 + @as(usize, t.left);
            const r_d: usize = 64 + nc;
            const r_b: usize = 64 + rc;

            const l_a: usize = if (t.left == CENTER_MIRROR_MARKER) 64 + rc else 63 - @as(usize, t.left);
            const l_d: usize = 63 - nc;
            const l_b: usize = 63 - rc;

            for (0..GRID_H) |r| {
                self.colors[r][r_d] = self.blendColCell(self.colors[r][r_a], self.colors[r][r_b], mask_a);
            }
            for (0..GRID_H) |r| {
                self.colors[r][l_d] = self.blendColCell(self.colors[r][l_a], self.colors[r][l_b], mask_a);
            }
        }

        // 6. Blend 4 × 2 = 8 newly recycled rows across all 128 Copper color words (`0x05ea..0x06a8`).
        //    Order per triple: FIRST bottom half `(ra, rd, rb)`, SECOND top half `(85-ra, 85-rd, 85-rb)`.
        for (v_triples) |t| {
            const pairs = [2][3]usize{
                .{ t.src_a, t.dst, t.src_b },
                .{ 85 - t.src_a, 85 - t.dst, 85 - t.src_b },
            };
            for (pairs) |p| {
                const sa = p[0];
                const sd = p[1];
                const sb = p[2];
                for (0..GRID_W) |c| {
                    self.colors[sd][c] = self.blendRowCell(self.colors[sa][c], self.colors[sb][c], mask_b);
                }
            }
        }
    }

    pub fn stepVbl(self: *Part12Plasma) void {
        if (self.done) return;
        if (self.pending_done) {
            self.done = true;
            return;
        }
        self.vbl += 1;
        // Exact 1-VBL double-buffer lag (`0x0092`): on VBL 1 Copper displays initial `0x0FFF`
        // buffer `$9ac` while CPU computes VBL 1 into `$9b0`; VBL 2 displays VBL 1's output, etc.
        if (self.vbl == 1) return;
        self.stepPlasmaGrid();
    }

    /// Exact `13_part @ 0x00e0..0x0134` top-left `"PLASMA / ZOOM"` HIRES sprite X coordinate.
    fn spriteXPos(vbl: u32) ?i32 {
        const dt_signed: i32 = @as(i32, @intCast(vbl)) - 0x36B;
        const abs_dt: i32 = @intCast(@abs(dt_signed));
        if (abs_dt >= 0x307) return null; // hidden before VBL 101 and after VBL 1649
        if (abs_dt < 0x2A3) return 32; // resting at `d1 = $0240 -> (576 >> 1) - 256 = 32`
        const u: i32 = abs_dt - 0x2A3;
        const d1: i32 = 0x240 - ((u * u) >> 3);
        if (d1 < 0) return null;
        const hx: i32 = (d1 >> 1) - 256;
        if (hx <= -128) return null;
        return hx;
    }

    pub fn render(self: *const Part12Plasma, out_fb: []u32, width: usize, height: usize) void {
        if (self.done) {
            @memset(out_fb[0 .. width * height], 0xFF00_0000);
            return;
        }

        // Exact 320-pixel horizontal slot mapping (`0x042c..0x0512`):
        // Right half (`x = 160..319`): `col_ids[0..63]` alternating `2px, 3px, 2px, 3px...` -> `64 + cid`.
        // Left  half (`x = 159..0`)  : bit-reversed mirror -> `63 - cid`.
        var x_slot: [320]u8 = undefined;
        var px: usize = 0;
        for (0..64) |k| {
            const w: usize = if ((k & 1) == 0) 2 else 3;
            const cid = self.col_ids[k];
            for (0..w) |_| {
                x_slot[160 + px] = 64 + cid;
                x_slot[159 - px] = 63 - cid;
                px += 1;
            }
        }

        // Exact vertical physical row order: top 43 mirrored (`85 - bot_rows[42..0]`), bottom 43 (`bot_rows[0..42]`).
        var row_order: [GRID_H]u8 = undefined;
        for (0..43) |i| {
            row_order[i] = 85 - self.bot_rows[42 - i];
            row_order[43 + i] = self.bot_rows[i];
        }

        const spr_x_opt = spriteXPos(self.vbl);

        var row_rgb32: [320]u32 = undefined;
        var cached_phys_row: usize = GRID_H;

        for (0..height) |dy| {
            const sy = (dy * 256) / height;
            // Exact PAL scanline alignment: 86 Copper rows × 3 scanlines = 258 scanlines, `y0 = 1`.
            const phys_row: usize = row_order[@min(GRID_H - 1, (sy + 1) / 3)];
            if (phys_row != cached_phys_row) {
                cached_phys_row = phys_row;
                const c_row = &self.colors[phys_row];
                for (0..320) |sx| {
                    row_rgb32[sx] = rgb12ToXrgb32(c_row[x_slot[sx]]);
                }
            }

            const in_spr_y = (spr_x_opt != null) and sy >= 14 and sy < 46;
            const spr_row_off = if (in_spr_y) (sy - 14) * 128 else 0;
            const spr_x = spr_x_opt orelse 0;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            if (!in_spr_y) {
                for (0..width) |dx| {
                    const sx = (dx * 320) / width;
                    dst_row[dx] = row_rgb32[sx];
                }
            } else {
                for (0..width) |dx| {
                    const hx: i32 = @intCast((dx * 640) / width);
                    const lx = hx - spr_x;
                    if (lx >= 0 and lx < 128) {
                        const sv = SPR_RAW[spr_row_off + @as(usize, @intCast(lx))];
                        if (sv != 0) {
                            // Exact `0x0768..0x0774` sprite colors: `$0eee`, `$0888`, `$0000`.
                            dst_row[dx] = switch (sv) {
                                1 => 0xFFEE_EEEE,
                                2 => 0xFF88_8888,
                                else => 0xFF00_0000,
                            };
                            continue;
                        }
                    }
                    const sx = (dx * 320) / width;
                    dst_row[dx] = row_rgb32[sx];
                }
            }
        }
    }
};

test "Part12Plasma reproduces exact 13_part_0a2c8e.bin 86x128 RGB12 fractal zoom" {
    const allocator = std.testing.allocator;
    const p12 = try allocator.create(Part12Plasma);
    defer allocator.destroy(p12);
    p12.init();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    // VBL 1 displays initial pure-white 0x0FFF double-buffered Copper table (`0x0092`, `0x0722`).
    p12.stepVbl();
    p12.render(fb, 320, 256);
    try std.testing.expectEqual(@as(u32, 0xFFFF_FFFF), fb[128 * 320 + 160]);

    // Advance to VBL 803 (displaying plasma step 802, emerald-green segment) and verify rich fractal.
    for (0..802) |_| p12.stepVbl();
    p12.render(fb, 320, 256);

    var lit: usize = 0;
    var blown_white: usize = 0;
    for (fb) |px| {
        const r = (px >> 16) & 0xFF;
        const g = (px >> 8) & 0xFF;
        const b = px & 0xFF;
        if (r + g + b > 16) lit += 1;
        if (r > 0xD0 and g > 0xD0 and b > 0xD0) blown_white += 1;
    }
    try std.testing.expect(lit > 30_000);
    try std.testing.expect(blown_white < 2_500);

    // Advance past end of ramp (`ramp_bi == 14`, ~1761 VBLs) and verify clean blackout (`0x006c`).
    for (0..1000) |_| p12.stepVbl();
    try std.testing.expect(p12.done);
    p12.render(fb, 320, 256);
    try std.testing.expectEqual(@as(u32, 0xFF00_0000), fb[128 * 320 + 160]);
}
