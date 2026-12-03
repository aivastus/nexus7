//! Nexus 7 — Part 13: The Legendary Raytraced Scroller
//! (`14_part_0a3562.bin`, sync `$24:00` – `$27:3E`)
//!
//! 100% verbatim reverse-engineering of `14_part_0a3562.bin`:
//!   - 16 looping pre-raytraced `352×96×4bpp` tilted metallic ribbon texture frames
//!     (`14_part + 0x4434`, stride `$4200`, 4 bitplanes × `$1080` bytes each).
//!   - Full 32-color 24-bit AGA palette (`14_part + 0x430c..0x4414`):
//!       * Colors `0..15`  (bitplane 5 = 0): cooler silver-blue extruded vertical walls
//!       * Colors `16..31` (bitplane 5 = 1): bright silver-white lit top surface of the letters
//!   - Exact 68020 3×3 Q8 rotation matrix (`0x053a..0x0648`, angles `$d30, $000, $f40` via
//!     shared `sin_lut.bin`) pre-transforming all 30 vector glyphs (`a..z . , - !`) shifted by
//!     `(+160, -46)` plus entry 0 `(-164, 46)` -> exact 3D scroll velocity `(-264, -980, +136)`.
//!   - Exact 16-slot active character ring buffer (`0x0186..0x024a`, widths `0x0f7c`, space = 11
//!     VBLs, expiry at `timer == -65`), perspective projection (`denom = (z >> 8) + 128`,
//!     `px = x / denom + 176`, `py = y / denom + 48`), and Amiga Blitter even-odd XOR fill
//!     (`0x024c..0x0280`) onto the 5th bitplane (`352×96`).
//!   - Exact single-pass 4-channel Amiga Blitter extrusion (`0x0110..0x0184`, `BLTCON0 = $0FB8`,
//!     minterm `$B8`: `D[y,x] = mask[y,x] ? tex[y,x] : D[y-1,x]`).
//!   - Exact PAL AGA Copper display window (`0x42bc..0x4434`):
//!       * Scanlines `0..95`   (`$2c..$8b`, before `DIWSTRT = $8c71`): pure black
//!       * Scanlines `96..191` (`$8c..$eb`, 5 bitplanes `$5201`): textured top + extruded walls
//!       * Scanlines `192..255` (`$ec..$12b`, Copper `BPLxMOD = -56`, `BPLCON0 = $4201`):
//!         repeats scanline 95 in 4-bitplane wall palette straight to the bottom edge.

const std = @import("std");
const fixed = @import("fixed.zig");

const PAL_RAW = @embedFile("part13_palette.bin"); // 32 u32 LE (0..15 walls, 16..31 top)
const FRAMES_RAW = @embedFile("part13_frames.bin"); // 16 * 96 * 176 (4-bit packed nibbles)
const VFONT_RAW = @embedFile("part13_vfont.bin"); // 808 i16 LE (entry 0 = vel, 1..30 = glyphs)
const WIDTHS_RAW = @embedFile("part13_widths.bin"); // 30 u16 LE
const SCROLLTEXT = @embedFile("part13_scrolltext.bin");

pub const FRAME_W: usize = 352;
pub const FRAME_H: usize = 96;
const NUM_FRAMES: usize = 16;
const MAX_GLYPHS: usize = 30;
const MAX_CONTOURS: usize = 4;
const MAX_PTS: usize = 24;
const MAX_SLOTS: usize = 16;

const Contour3D = struct {
    z: [MAX_PTS]i32 = @splat(0),
    x: [MAX_PTS]i32 = @splat(0),
    y: [MAX_PTS]i32 = @splat(0),
    count: usize = 0,
};

const Glyph3D = struct {
    contours: [MAX_CONTOURS]Contour3D = @splat(Contour3D{}),
    num_contours: usize = 0,
    width_vbls: i16 = 12,
};

const ActiveSlot = struct {
    contours: [MAX_CONTOURS]Contour3D = @splat(Contour3D{}),
    num_contours: usize = 0,
    timer: i16 = 0,
};

pub const Part13Scroller = struct {
    pal: [32]u32,
    glyphs: [MAX_GLYPHS]Glyph3D,
    vel_z: i32,
    vel_x: i32,
    vel_y: i32,

    slots: [MAX_SLOTS]ActiveSlot,
    head: usize,
    tail: usize,
    text_pos: usize,
    finished: bool,

    // 5th bitplane filled vector mask (352×96) and 5-bitplane extruded framebuffer (0..31)
    mask: [FRAME_W * FRAME_H]u8,
    fb96: [FRAME_W * FRAME_H]u8,

    vbl: u32,
    frame_idx: usize,

    inline fn sByte(byte_off: i32) i32 {
        return @as(i32, fixed.sinQ8((byte_off & 0x0FFF) >> 1));
    }

    inline fn cByte(byte_off: i32) i32 {
        return @as(i32, fixed.cosQ8((byte_off & 0x0FFF) >> 1));
    }

    pub fn init(self: *Part13Scroller) void {
        // Exact 32-color 24-bit AGA palette (`14_part @ 0x430c..0x4414`)
        for (0..32) |i| {
            const rgb = std.mem.readInt(u32, PAL_RAW[i * 4 ..][0..4], .little);
            self.pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }

        // Verbatim 68020 3×3 Q8 rotation matrix (`14_part @ 0x053a..0x0648`)
        var d0: i32 = 0x0D30;
        var d1: i32 = 0x0000;
        var d2: i32 = 0x0F40;
        const d7: i32 = 0x0FFF;

        var d3: i32 = (d0 - d1) & d7;
        var d4: i32 = (d0 + d2) & d7;
        var d5: i32 = (d0 - d2) & d7;
        const a4 = d4;
        const a5 = d5;
        const d6: i32 = (d3 - d2) & d7;
        d3 = (d3 + d2) & d7;
        d4 = (d4 + d1) & d7;
        d5 = (d5 + d1) & d7;
        d0 = (d0 + d1) & d7;
        const a6 = d1;
        d1 = (d1 - d2) & d7;
        d2 = (d2 + a6) & d7;

        const m0: i32 = (cByte(d2) + cByte(d1)) >> 1; // $0f26 -> 245
        const m1: i32 = (sByte(d1) - sByte(d2)) >> 1; // $0f28 -> 74
        const m3: i32 = (((cByte(d4) + cByte(d5) - cByte(d3) - cByte(d6)) >> 1) + sByte(a4) - sByte(a5)) >> 1; // $0f2c -> -34
        const m4: i32 = (((sByte(d5) + sByte(d3) - sByte(d4) - sByte(d6)) >> 1) + cByte(a4) + cByte(a5)) >> 1; // $0f2e -> 110
        const m6: i32 = (((sByte(d4) + sByte(d5) - sByte(d3) - sByte(d6)) >> 1) + cByte(a5) - cByte(a4)) >> 1; // $0f32 -> 66
        const m7: i32 = (((cByte(d4) - cByte(d5) - cByte(d3) + cByte(d6)) >> 1) + sByte(a4) + sByte(a5)) >> 1; // $0f34 -> -219

        for (0..MAX_GLYPHS) |g| {
            self.glyphs[g] = .{
                .contours = @splat(Contour3D{}),
                .num_contours = 0,
                .width_vbls = @intCast(std.mem.readInt(u16, WIDTHS_RAW[g * 2 ..][0..2], .little)),
            };
        }
        self.vel_z = 0;
        self.vel_x = 0;
        self.vel_y = 0;

        // Verbatim `0x0656..0x06ac` parser & 3D pre-transformer:
        // Entry 0 = (-164, 46) -> shifted (+160, -46) = (-4, 0) -> 3D scroll velocity!
        // Entries 1..30 = glyphs 'a'..'z', '.', ',', '-', '!'
        const total_words = VFONT_RAW.len / 2;
        var wi: usize = 0;
        var entry_idx: usize = 0;
        if (wi < total_words) {
            var x_raw: i16 = std.mem.readInt(i16, VFONT_RAW[wi * 2 ..][0..2], .little);
            wi += 1;
            while (true) {
                var contours_tmp: [MAX_CONTOURS]Contour3D = @splat(Contour3D{});
                var nc: usize = 0;
                while (true) {
                    var contour = Contour3D{};
                    while (true) {
                        if (wi >= total_words) break;
                        const y_raw: i16 = std.mem.readInt(i16, VFONT_RAW[wi * 2 ..][0..2], .little);
                        wi += 1;

                        const px_w: i32 = @as(i32, x_raw) + 160; // addi.w #$a0, d4
                        const py_w: i32 = @as(i32, y_raw) - 46; // subi.w #$2e, d5
                        const pz: i32 = m6 * px_w + m7 * py_w;
                        const px: i32 = m0 * px_w + m1 * py_w;
                        const py: i32 = m3 * px_w + m4 * py_w;

                        if (contour.count < MAX_PTS) {
                            contour.z[contour.count] = pz;
                            contour.x[contour.count] = px;
                            contour.y[contour.count] = py;
                            contour.count += 1;
                        }

                        if (wi >= total_words) break;
                        x_raw = std.mem.readInt(i16, VFONT_RAW[wi * 2 ..][0..2], .little);
                        wi += 1;
                        if (x_raw < 0) break;
                    }
                    if (contour.count > 0 and nc < MAX_CONTOURS) {
                        contours_tmp[nc] = contour;
                        nc += 1;
                    }
                    if (wi >= total_words) break;
                    x_raw = std.mem.readInt(i16, VFONT_RAW[wi * 2 ..][0..2], .little);
                    wi += 1;
                    if (x_raw < 0) break;
                }

                if (entry_idx == 0) {
                    if (nc > 0 and contours_tmp[0].count > 0) {
                        self.vel_z = contours_tmp[0].z[0];
                        self.vel_x = contours_tmp[0].x[0];
                        self.vel_y = contours_tmp[0].y[0];
                    }
                } else if (entry_idx - 1 < MAX_GLYPHS) {
                    self.glyphs[entry_idx - 1].contours = contours_tmp;
                    self.glyphs[entry_idx - 1].num_contours = nc;
                }
                entry_idx += 1;

                if (wi >= total_words) break;
                x_raw = std.mem.readInt(i16, VFONT_RAW[wi * 2 ..][0..2], .little);
                wi += 1;
                if (x_raw < 0) break;
            }
        }

        self.reset();
    }

    pub fn reset(self: *Part13Scroller) void {
        self.vbl = 0;
        // Exact `14_part @ 0x00f2..0x0104` triple-buffered mask ring (`$fd0 -> $fd8 -> $fd4`):
        // `$110` extrudes the 2-VBL-delayed mask `$fd4` against the live 16-frame ribbon (`+2` phase).
        self.frame_idx = 2;
        self.slots = @splat(ActiveSlot{});
        // Exact initial state (`0x0f58 = 0, 0x0f5a = $200, 0x0f5c[0] = 1`)
        self.head = 0;
        self.tail = 1;
        self.slots[0].num_contours = 0;
        self.slots[0].timer = 1;
        self.text_pos = 0;
        self.finished = false;
        @memset(&self.mask, 0);
        @memset(&self.fb96, 0);
    }

    /// Exact character remapping from `14_part @ 0x0500..0x0534`:
    /// `'a'..'z'` -> `0..25`, `'.'` -> `26`, `','` -> `27`, `'-'` -> `28`, `'!'` -> `29`.
    fn charToGlyph(ch: u8) ?usize {
        if (ch >= 'a' and ch <= 'z') return ch - 'a';
        return switch (ch) {
            '.' => 26,
            ',' => 27,
            '-' => 28,
            '!' => 29,
            else => null,
        };
    }

    fn drawFilledPoly(self: *Part13Scroller, pts_x: []const i32, pts_y: []const i32) void {
        const n = pts_x.len;
        if (n < 3) return;
        var min_y: i32 = FRAME_H;
        var max_y: i32 = -1;
        for (pts_y) |py| {
            if (py < min_y) min_y = py;
            if (py > max_y) max_y = py;
        }
        min_y = @max(0, min_y);
        max_y = @min(@as(i32, FRAME_H - 1), max_y);
        if (min_y > max_y) return;

        var nodes: [MAX_PTS]i32 = undefined;
        var y = min_y;
        while (y <= max_y) : (y += 1) {
            var nc: usize = 0;
            var j: usize = n - 1;
            for (0..n) |i| {
                const yi = pts_y[i];
                const yj = pts_y[j];
                if ((yi < y and yj >= y) or (yj < y and yi >= y)) {
                    if (nc < MAX_PTS) {
                        nodes[nc] = pts_x[i] + @divTrunc((y - yi) * (pts_x[j] - pts_x[i]), yj - yi);
                        nc += 1;
                    }
                }
                j = i;
            }
            var a: usize = 1;
            while (a < nc) : (a += 1) {
                const key = nodes[a];
                var b = a;
                while (b > 0 and nodes[b - 1] > key) : (b -= 1) {
                    nodes[b] = nodes[b - 1];
                }
                nodes[b] = key;
            }
            const row = self.mask[@as(usize, @intCast(y)) * FRAME_W ..][0..FRAME_W];
            var k: usize = 0;
            while (k + 1 < nc) : (k += 2) {
                const x0 = @max(0, nodes[k]);
                const x1 = @min(@as(i32, FRAME_W - 1), nodes[k + 1]);
                if (x0 <= x1) {
                    // Exact Amiga Blitter even-odd XOR fill (`BLTCON1 = $0012`)
                    for (@intCast(x0)..@as(usize, @intCast(x1)) + 1) |x| {
                        row[x] ^= 1;
                    }
                }
            }
        }
    }

    pub fn stepVbl(self: *Part13Scroller) void {
        self.vbl += 1;
        // Authentic stock 14 MHz A1200 decrunch lead-in of the 287 KB `14_part_0a3562.bin` chunk
        // (`13_part` exits ~1.1s before `$24:00`, decrunch + `0x04d4` init finishes 38 VBLs past `$24:00`)
        if (self.vbl <= 38) return;
        // 1. Exact 16-frame loop of the pre-raytraced metallic ribbon (`14_part @ 0x00a4`)
        self.frame_idx = (self.frame_idx + 1) & (NUM_FRAMES - 1);

        // 2. Step all active 3D characters & spawn/retire (`14_part @ 0x0186..0x024a`)
        var slot_idx = self.head;
        while (slot_idx != self.tail) {
            var slot = &self.slots[slot_idx];
            for (0..slot.num_contours) |ci| {
                var c = &slot.contours[ci];
                for (0..c.count) |pi| {
                    c.z[pi] += self.vel_z;
                    c.x[pi] += self.vel_x;
                    c.y[pi] += self.vel_y;
                }
            }

            slot.timer -= 1;
            if (slot.timer == 0) {
                const next_slot = self.tail;
                if (self.text_pos < SCROLLTEXT.len) {
                    const ch = SCROLLTEXT[self.text_pos];
                    self.text_pos += 1;
                    if (charToGlyph(ch)) |gi| {
                        const g = &self.glyphs[gi];
                        self.slots[next_slot] = .{
                            .contours = g.contours,
                            .num_contours = g.num_contours,
                            .timer = g.width_vbls,
                        };
                    } else {
                        // Space (`0x01e2: move.w #$b, (a0, d4.w)`)
                        self.slots[next_slot] = .{
                            .contours = @splat(Contour3D{}),
                            .num_contours = 0,
                            .timer = 11,
                        };
                    }
                } else {
                    // Loop scrolltext cleanly if Part 13 runs standalone past end of message
                    self.finished = true;
                    self.text_pos = 0;
                    self.slots[next_slot] = .{
                        .contours = @splat(Contour3D{}),
                        .num_contours = 0,
                        .timer = 11,
                    };
                }
                self.tail = (self.tail + 1) & (MAX_SLOTS - 1);
            }

            if (slot.timer == -65) {
                // `0x0226: cmpi.w #$ffbf, (a0, d4.w)` -> retire oldest letter
                self.head = (self.head + 1) & (MAX_SLOTS - 1);
            }

            slot_idx = (slot_idx + 1) & (MAX_SLOTS - 1);
        }

        // 3. Project & XOR-fill all active 3D contours onto 352×96 bitplane 5 (`0x0282..0x03b2`)
        @memset(&self.mask, 0);
        slot_idx = self.head;
        while (slot_idx != self.tail) {
            const slot = &self.slots[slot_idx];
            for (0..slot.num_contours) |ci| {
                const c = &slot.contours[ci];
                if (c.count < 3) continue;
                var sx: [MAX_PTS]i32 = undefined;
                var sy: [MAX_PTS]i32 = undefined;
                var ok = true;
                for (0..c.count) |pi| {
                    const denom: i32 = (c.z[pi] >> 8) + 128;
                    if (denom <= 1) {
                        ok = false;
                        break;
                    }
                    sx[pi] = @divTrunc(c.x[pi], denom) + 176;
                    sy[pi] = @divTrunc(c.y[pi], denom) + 48;
                }
                if (ok) {
                    self.drawFilledPoly(sx[0..c.count], sy[0..c.count]);
                }
            }
            slot_idx = (slot_idx + 1) & (MAX_SLOTS - 1);
        }

        // 4. Exact Amiga Blitter minterm `$B8` vertical extrusion (`14_part @ 0x0110..0x0184`):
        //    `D[y, x] = mask[y, x] ? tex[frame_idx, y, x] : D[y - 1, x]`
        //    Bitplane 5 (`mask`) selects bright top palette `16..31` vs dark wall palette `0..15`.
        const fbase = self.frame_idx * FRAME_H * 176;
        var col_val: [FRAME_W]u8 = @splat(0);
        for (0..FRAME_H) |y| {
            const mrow = y * FRAME_W;
            const trow = fbase + y * 176;
            for (0..FRAME_W) |x| {
                if (self.mask[mrow + x] != 0) {
                    const packed_b = FRAMES_RAW[trow + (x >> 1)];
                    const tex_v: u8 = if ((x & 1) == 0) (packed_b >> 4) else (packed_b & 0x0F);
                    col_val[x] = tex_v;
                    self.fb96[mrow + x] = 16 | tex_v; // Bitplane 5 = 1: lit top face
                } else {
                    self.fb96[mrow + x] = col_val[x]; // Bitplane 5 = 0: extruded vertical wall
                }
            }
        }
    }

    pub fn render(self: *const Part13Scroller, out_fb: []u32, width: usize, height: usize) void {
        // Exact PAL AGA Copper display window (`14_part @ 0x42bc..0x4434`):
        //   DIWSTRT = $8c71, DIWSTOP = $2cd1 -> 352px overscan ($71..$d1), active 320px PAL ($81..$c1) = fx 16..335!
        //   sy = 0..95    ($2c..$8b, before DIWSTRT=$8c71): pure black
        //   sy = 96..191  ($8c..$eb, 5 bitplanes $5201):   textured top + extruded vertical walls
        //   sy = 192..255 ($ec..$12b, BPLxMOD=-56, 4 bitplanes $4201): row 95 extruded walls
        const last_row = (FRAME_H - 1) * FRAME_W;
        for (0..height) |dy| {
            const sy = (dy * 256) / height;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            if (sy < 96) {
                @memset(dst_row, 0xFF00_0000);
                continue;
            }

            if (sy < 192) {
                const row_off = (sy - 96) * FRAME_W;
                for (0..width) |dx| {
                    const fx = 16 + (dx * 320) / width;
                    dst_row[dx] = self.pal[self.fb96[row_off + fx]];
                }
            } else {
                // Copper wait `$eb`: `BPLxMOD = -56` repeats row 95, `BPLCON0 = $4201` drops bitplane 5
                for (0..width) |dx| {
                    const fx = 16 + (dx * 320) / width;
                    dst_row[dx] = self.pal[self.fb96[last_row + fx] & 0x0F];
                }
            }
        }
    }
};

test "Part13Scroller decodes all 30 glyphs, extrudes raytraced 3D letters, and renders Copper walls" {
    const allocator = std.testing.allocator;
    const p13 = try allocator.create(Part13Scroller);
    defer allocator.destroy(p13);
    p13.init();

    // Verify exact 68020 3D velocity vector from entry 0 (-164, 46)
    try std.testing.expectEqual(@as(i32, -264), p13.vel_z);
    try std.testing.expectEqual(@as(i32, -980), p13.vel_x);
    try std.testing.expectEqual(@as(i32, 136), p13.vel_y);
    try std.testing.expectEqual(@as(usize, 2), p13.glyphs[0].num_contours); // 'a' has outer + hole

    for (0..100) |_| p13.stepVbl();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);
    p13.render(fb, 320, 256);

    // Top 96 scanlines must be pure black (DIWSTRT = $8c71)
    for (0..96 * 320) |i| {
        try std.testing.expectEqual(@as(u32, 0xFF00_0000), fb[i]);
    }
    // Extruded letters + bottom walls must have substantial lit pixels
    var lit: usize = 0;
    for (fb[96 * 320 ..]) |px| if ((px & 0x00FF_FFFF) != 0) {
        lit += 1;
    };
    try std.testing.expect(lit > 10_000);
}
