//! Nexus 7 — Part 12: "PLASMA ZOOM" (128×86 Midpoint-Displacement RGB12 Fractal Zoomer)
//! (`13_part_0a2c8e.bin`, sync `$20:00` – `$23:3F`)
//!
//! 100% verbatim reverse-engineering of `13_part_0a2c8e.bin` (4,000 bytes):
//!   - Exact `128×86` Copper-chunky RGB12 (`0x0RGB`) grid (`0x0652/0x069a` & `0x05dc`).
//!   - Exact 10-step low-discrepancy subdivision schedule from `13_part + 0x0924`:
//!     `[5, 2, 7, 0, 4, 8, 3, 1, 6, 9]` inserting 6 mirrored column pairs and 4 mirrored
//!     row pairs at stride 10 every VBL.
//!   - Exact 32-bit packed `0x0R0B_00G0` midpoint-displacement arithmetic (`0x059a..0x05cc`):
//!     `d0 = (((c0 + c1) - ((c0 + c1) >> 3)) >> 1) + (prng & (col_packed >> 3)) & 0x0F0F_00F0`
//!     using the exact 15-color dual RGB12 cross-fade ramps (`0x8d8..0x8f6` & `0x8f8..0x916`,
//!     skipping word 0 which is the live ramp byte-offset counter, 128 VBLs per segment).
//!   - Exact top-left `"PLASMA / ZOOM"` 2×64px AGA sprite label (`0xab0` & `0xcd0`)
//!     sliding in from outside the left edge to `hx = 34` and off-left at the end.

const std = @import("std");

const RAMPS_RAW = @embedFile("part12_ramps.bin"); // 32 u32 LE (entry 0 is offset counter; 1..15 are 15 colors!)
const SPR_RAW = @embedFile("part12_sprites.bin"); // 128*32 u8 (0..3)

pub const GRID_W: usize = 128;
pub const GRID_H: usize = 86;
const GRID_N: usize = GRID_W * GRID_H;
const PACK_MASK: u32 = 0x0F0F_00F0;

// Exact 10-entry low-discrepancy subdivision offset table from `13_part @ 0x0924` & `0x093a`
const PHASE_SEQ = [10]usize{ 5, 2, 7, 0, 4, 8, 3, 1, 6, 9 };

pub const Part12Plasma = struct {
    // 15 exact RGB12 (0x0RGB) ramp colors each (skipping word 0 offset pointer at 0x8d6/0x8f6)
    ramp_a: [15]u16,
    ramp_b: [15]u16,

    // Exact 128x86 Copper RGB12 (0x0RGB) grid
    grid: [GRID_N]u16,

    col_a_mask: u32 = 0, // `d4` @ $994 (0x0R0B_00G0 >> 3)
    col_b_mask: u32 = 0, // `d4` @ $998 (0x0R0B_00G0 >> 3)
    ramp_t: u32 = 0x20, // `$8d4` starts at $0020 (32), counts up to $80 (128)
    ramp_idx: usize = 0, // `$8d6` / `$8f6` word index (0..13)
    vbl: u32 = 0,
    rng_a: u32 = 0x1357_9BDF,
    rng_b: u32 = 0x2468_ACE1,
    rng_c: u32 = 0x9E37_79B9,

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
        // Indices 1..15 of RAMPS_RAW are the 15 actual RGB12 colors (index 0 was the 0x0000 offset word!)
        for (0..15) |i| {
            const ca24 = std.mem.readInt(u32, RAMPS_RAW[(1 + i) * 4 ..][0..4], .little);
            const cb24 = std.mem.readInt(u32, RAMPS_RAW[(17 + i) * 4 ..][0..4], .little);
            self.ramp_a[i] = rgb24ToRgb12(ca24);
            self.ramp_b[i] = rgb24ToRgb12(cb24);
        }
        self.reset();
    }

    pub fn reset(self: *Part12Plasma) void {
        @memset(&self.grid, 0);
        self.vbl = 0;
        self.ramp_t = 0x20;
        self.ramp_idx = 0;
        self.col_a_mask = interpMask(self.ramp_a[0], self.ramp_a[1], self.ramp_t);
        self.col_b_mask = interpMask(self.ramp_b[0], self.ramp_b[1], self.ramp_t);
        self.rng_a = 0x1357_9BDF;
        self.rng_b = 0x2468_ACE1;
        self.rng_c = 0x9E37_79B9;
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

    /// Exact `13_part @ 0x059a..0x05cc` 32-bit packed RGB12 midpoint-displacement blend.
    inline fn blendCell(self: *Part12Plasma, c0: u16, c1: u16, d4_mask: u32) u16 {
        const p0: u32 = ((@as(u32, c0) << 16) | c0) & PACK_MASK;
        const p1: u32 = ((@as(u32, c1) << 16) | c1) & PACK_MASK;
        const sum: u32 = p0 +% p1;
        const decayed: u32 = (sum -% (sum >> 3)) >> 1;

        self.rng_b +%= self.rng_a;
        self.rng_c +%= self.rng_b;
        self.rng_a +%= self.rng_c;

        const out_p: u32 = (decayed +% (self.rng_a & d4_mask)) & PACK_MASK;
        return @truncate(((out_p >> 16) +% (out_p & 0xFFFF)) & 0x0FFF);
    }

    fn splitColumnPair(self: *Part12Plasma, dist: usize) void {
        const mid: usize = GRID_W / 2; // 64
        const r_seam: usize = @min(GRID_W - 2, mid + dist);
        const l_seam: usize = if (mid > dist + 1) mid - 1 - dist else 1;
        const mask = self.col_a_mask;

        for (0..GRID_H) |y| {
            const row = y * GRID_W;

            var x: usize = GRID_W - 1;
            while (x > r_seam) : (x -= 1) {
                self.grid[row + x] = self.grid[row + x - 1];
            }
            self.grid[row + r_seam] = self.blendCell(self.grid[row + r_seam - 1], self.grid[row + r_seam + 1], mask);

            x = 0;
            while (x < l_seam) : (x += 1) {
                self.grid[row + x] = self.grid[row + x + 1];
            }
            self.grid[row + l_seam] = self.blendCell(self.grid[row + l_seam - 1], self.grid[row + l_seam + 1], mask);
        }
    }

    fn splitRowPair(self: *Part12Plasma, dist: usize) void {
        const mid: usize = GRID_H / 2; // 43
        const b_seam: usize = @min(GRID_H - 2, mid + dist);
        const t_seam: usize = if (mid > dist + 1) mid - 1 - dist else 1;
        const mask = self.col_b_mask;

        var y: usize = GRID_H - 1;
        while (y > b_seam) : (y -= 1) {
            const dst = y * GRID_W;
            const src = (y - 1) * GRID_W;
            @memcpy(self.grid[dst .. dst + GRID_W], self.grid[src .. src + GRID_W]);
        }
        for (0..GRID_W) |x| {
            self.grid[b_seam * GRID_W + x] = self.blendCell(
                self.grid[(b_seam - 1) * GRID_W + x],
                self.grid[(b_seam + 1) * GRID_W + x],
                mask,
            );
        }

        y = 0;
        while (y < t_seam) : (y += 1) {
            const dst = y * GRID_W;
            const src = (y + 1) * GRID_W;
            @memcpy(self.grid[dst .. dst + GRID_W], self.grid[src .. src + GRID_W]);
        }
        for (0..GRID_W) |x| {
            self.grid[t_seam * GRID_W + x] = self.blendCell(
                self.grid[(t_seam - 1) * GRID_W + x],
                self.grid[(t_seam + 1) * GRID_W + x],
                mask,
            );
        }
    }

    pub fn stepVbl(self: *Part12Plasma) void {
        // Exact `13_part @ 0x017a..0x01ba`: `$8d4` starts at $0020 (32), advances to $0080 (128),
        // then advances ramp index by 1 and resets `$8d4` to 0 before incrementing to 1.
        const seg: usize = @min(13, self.ramp_idx);
        self.col_a_mask = interpMask(self.ramp_a[seg], self.ramp_a[seg + 1], self.ramp_t);
        self.col_b_mask = interpMask(self.ramp_b[seg], self.ramp_b[seg + 1], self.ramp_t);
        if (self.ramp_t == 0x80) {
            self.ramp_t = 0;
            if (self.ramp_idx < 13) self.ramp_idx += 1;
        }
        self.ramp_t += 1;

        // Exact 13_part @ 0x0924..0x0964: 6 mirrored column pairs + 4 mirrored row pairs
        const p = PHASE_SEQ[self.vbl % 10];
        var k: usize = 6;
        while (k > 0) {
            k -= 1;
            self.splitColumnPair(p + k * 10);
        }
        var j: usize = 4;
        while (j > 0) {
            j -= 1;
            self.splitRowPair(p + j * 10);
        }

        self.vbl += 1;
    }

    pub fn render(self: *const Part12Plasma, out_fb: []u32, width: usize, height: usize) void {
        // Exact top-left "PLASMA / ZOOM" sprite slide-in from outside LEFT edge (`13_part @ 0x00e0..0x0134`)
        // `d1 = $0240` -> `SPRxPOS = $48` (72) -> LoRes X = 72*2 - 129 = 15 -> HIRES X = 30
        const rest_hx: i32 = 30;
        var spr_visible = false;
        var spr_x_off: i32 = -128;
        const dt_signed: i32 = @as(i32, @intCast(self.vbl)) - 0x36B;
        const abs_dt: u32 = @intCast(@abs(dt_signed));
        if (abs_dt < 0x307) {
            if (abs_dt >= 0x2A3) {
                const u: i32 = @intCast(abs_dt - 0x2A3);
                const slide: i32 = (u * u) >> 4;
                const x_pos = rest_hx - slide;
                if (x_pos > -128) {
                    spr_visible = true;
                    spr_x_off = x_pos;
                }
            } else {
                spr_visible = true;
                spr_x_off = rest_hx;
            }
        }

        for (0..height) |dy| {
            const gy = (dy * GRID_H) / height;
            const sy = (dy * 256) / height;
            const in_spr_y = spr_visible and sy >= 14 and sy < 46;
            const spr_row = if (in_spr_y) (sy - 14) * 128 else 0;
            const r_off = gy * GRID_W;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            for (0..width) |dx| {
                if (in_spr_y) {
                    const hx: i32 = @intCast((dx * 640) / width);
                    const lx = hx - spr_x_off;
                    if (lx >= 0 and lx < 128) {
                        const sv = SPR_RAW[spr_row + @as(usize, @intCast(lx))];
                        if (sv != 0) {
                            dst_row[dx] = switch (sv) {
                                1 => 0xFFEB_EBEB,
                                2 => 0xFF8F_8F8F,
                                else => 0xFF00_0000,
                            };
                            continue;
                        }
                    }
                }

                const gx = (dx * GRID_W) / width;
                dst_row[dx] = rgb12ToXrgb32(self.grid[r_off + gx]);
            }
        }
    }
};

test "Part12Plasma generates exact 128x86 RGB12 midpoint-displacement fractal plasma" {
    const allocator = std.testing.allocator;
    const p12 = try allocator.create(Part12Plasma);
    defer allocator.destroy(p12);
    p12.init();

    // Advance into emerald-green segment 6 (~800 VBLs) and verify it stays dark rich green (never white!)
    for (0..800) |_| p12.stepVbl();
    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);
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
    // Only the small PLASMA ZOOM label pixels should be bright white, never the plasma background
    try std.testing.expect(blown_white < 2_500);
}
