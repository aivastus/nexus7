//! Exact reverse-engineered Zig port of Nexus 7 Part 1 (`04_part_0728e6.bin` +
//! `01_part_000faa.bin`, song positions `0x00:00` .. `0x04:1E`).
//!
//! Zero artistic choices: every single pixel, bitplane delta, 24-bit AGA palette
//! entry, 129-step fade curve, 39-glyph 32x38x2bpp font, proportional width,
//! deterministic PRNG scatter seed, and credits word comes directly from the
//! original 1994 Andromeda `nexus7.exe` binary.

const std = @import("std");

const INIT_FRAMES = @embedFile("part01_init.bin");
const DLTA_STREAMS = @embedFile("part01_dlta.bin");
const FONT_DATA = @embedFile("part01_font.bin");
const FADE_CURVE_BYTES = @embedFile("part01_fade_curve.bin");
const PALETTES_BYTES = @embedFile("part01_palettes.bin");

pub const SRC_W: usize = 704; // Amiga HIRES DDFSTRT=$30..DDFSTOP=$d8 (88 bytes/row)
pub const SRC_H: usize = 136; // DIWSTRT=$6851..DIWSTOP=$f0e1
const ROW_BYTES: usize = 88;
const INTERLEAVED_STRIDE: usize = ROW_BYTES * 2; // 0xb0 = 176 bytes
const HALF_BUF_BYTES: usize = INTERLEAVED_STRIDE * SRC_H; // 0x5d80 = 23,936 bytes
const FRAME_BUF_BYTES: usize = HALF_BUF_BYTES * 2; // 0xbb00 = 47,872 bytes
const DLTA_STREAM1_OFFSET: usize = 0x22CDC;

const FONT_STRIDE: usize = 156; // 39 glyphs * 4 bytes (32px wide)
const FONT_H: usize = 38;
const CHARSET = "abcdefghijklmnopqrstuvwxyz1234567890.,-";

/// Exact proportional glyph widths from `04_part_0728e6.bin` @ `0x0f37`.
const GLYPH_WIDTHS = [39]u8{
    0x14, 0x14, 0x14, 0x14, 0x14, 0x14, 0x14, 0x14, 0x04, // a..i
    0x14, 0x14, 0x14, 0x15, 0x15, 0x14, 0x14, 0x14, 0x14, // j..r
    0x15, 0x14, 0x14, 0x14, 0x14, 0x15, 0x14, 0x15, 0x08, // s..z, 1
    0x15, 0x14, 0x14, 0x15, 0x14, 0x14, 0x15, 0x14, 0x14, // 2..0
    0x04, 0x06, 0x0c, // . , -
};

const CreditDef = struct {
    y: i32,
    spacing: i32,
    text: []const u8,
};

/// Exact 6 opening credits records from `04_part_0728e6.bin` @ `0x0f60..0x0fb8`.
const CREDITS = [_]CreditDef{
    .{ .y = 0x28, .spacing = 0x37, .text = "andromeda" },
    .{ .y = 0x28, .spacing = 0x28, .text = "dr.jekyll" },
    .{ .y = 0x28, .spacing = 0x28, .text = "mr.hyde" },
    .{ .y = 0x28, .spacing = 0x28, .text = "interphace" },
    .{ .y = 0x28, .spacing = 0x28, .text = "archmage" },
    .{ .y = 0x28, .spacing = 0x28, .text = "view" },
};

const FADE_CURVE: [129]u16 = blk: {
    var arr: [129]u16 = undefined;
    for (0..129) |i| {
        arr[i] = std.mem.readInt(u16, FADE_CURVE_BYTES[i * 2 ..][0..2], .little);
    }
    break :blk arr;
};

const FG_TARGET: [3]u32 = blk: {
    var arr: [3]u32 = undefined;
    for (0..3) |i| {
        arr[i] = std.mem.readInt(u32, PALETTES_BYTES[i * 4 ..][0..4], .little);
    }
    break :blk arr;
};

const BG_TARGET: [16]u32 = blk: {
    var arr: [16]u32 = undefined;
    for (0..16) |i| {
        arr[i] = std.mem.readInt(u32, PALETTES_BYTES[(3 + i) * 4 ..][0..4], .little);
    }
    break :blk arr;
};

const LetterAnim = struct {
    glyph_idx: u8,
    start_x: i32,
    start_y: i32,
    target_x: i32,
    target_y: i32,
};

const MAX_LETTERS = 16;

pub const Part01Intro = struct {
    /// Double-buffered 704x136x4bpp background frames (exact layout of `$43c0` & `$fec0`).
    bg_bufs: [2][FRAME_BUF_BYTES]u8,
    front_idx: usize = 0,

    /// Text overlay 2-bitplane chunky buffer (0..3 per pixel; 0 = transparent).
    text_overlay: [SRC_W * SRC_H]u8,

    /// Current byte cursors into `DLTA_STREAMS` for Stream 0 (planes 0-1) and Stream 1 (planes 2-3).
    stream0_pos: usize = 0,
    stream1_pos: usize = DLTA_STREAM1_OFFSET,

    /// Master VBL tick counter (`$190(a5)` in `04_part_0728e6.bin`).
    vbl_tick: u32 = 0,
    half_step_toggle: bool = false,

    /// Credits state machine (`$fbe(a5)` in `04_part_0728e6.bin`).
    word_idx: usize = 0,
    word_tick: u32 = 0,
    credits_done: bool = false,
    word_letters: [CREDITS.len][MAX_LETTERS]LetterAnim = undefined,
    word_counts: [CREDITS.len]usize = undefined,

    /// Live 64-entry XRGB8888 AGA palette (`(fg << 4) | bg`, updated every VBL).
    palette64: [64]u32 = undefined,

    /// Intermediate 704x136 XRGB8888 scanline buffer for fast scaled output.
    line_rgb: [SRC_W]u32 = undefined,

    pub fn init() Part01Intro {
        var self: Part01Intro = .{
            .bg_bufs = undefined,
            .text_overlay = undefined,
        };
        @memset(&self.text_overlay, 0);
        @memcpy(&self.bg_bufs[0], INIT_FRAMES[0..FRAME_BUF_BYTES]);
        @memcpy(&self.bg_bufs[1], INIT_FRAMES[FRAME_BUF_BYTES .. FRAME_BUF_BYTES * 2]);
        self.initCreditsScatter();
        self.updatePalettes();
        return self;
    }

    /// Replicates the exact deterministic PRNG (`$0eec`, seed `$0fda`) and word
    /// centering (`$0c5a..$0cf8`) from `04_part_0728e6.bin`.
    fn initCreditsScatter(self: *Part01Intro) void {
        // Initial 4x16-bit seed from 04_part_0728e6.bin @ 0x0fda
        var d0: u16 = 0xAEC2;
        var d1: u16 = 0x3F2B;
        var d2: u16 = 0xE9AD;
        var d3: u16 = 0xA39E;

        // Helper matching 68k `add.w d0,d1; addx.w d1,d2; addx.w d2,d3; addx.w d3,d0`
        const nextRand = struct {
            fn call(r0: *u16, r1: *u16, r2: *u16, r3: *u16) u16 {
                var sum: u32 = @as(u32, r1.*) + @as(u32, r0.*);
                r1.* = @truncate(sum);
                var x: u32 = sum >> 16;

                sum = @as(u32, r2.*) + @as(u32, r1.*) + x;
                r2.* = @truncate(sum);
                x = sum >> 16;

                sum = @as(u32, r3.*) + @as(u32, r2.*) + x;
                r3.* = @truncate(sum);
                x = sum >> 16;

                sum = @as(u32, r0.*) + @as(u32, r3.*) + x;
                r0.* = @truncate(sum);
                return r0.*;
            }
        }.call;

        // Pre-generate 47 (dx, dy) scatter pairs exactly like `$0ec4..$0eea`
        var rand_dx: [47]i32 = undefined;
        var rand_dy: [47]i32 = undefined;
        for (0..47) |i| {
            const rx = nextRand(&d0, &d1, &d2, &d3);
            rand_dx[i] = @as(i32, @intCast(rx % 0xC8)) - 0x64;
            const ry = nextRand(&d0, &d1, &d2, &d3);
            rand_dy[i] = @as(i32, @intCast(ry % 0x50)) - 0x28;
        }

        var r_idx: usize = 0;
        for (CREDITS, 0..) |cred, w_idx| {
            var total_w: i32 = 0;
            for (cred.text) |ch| {
                const g = glyphIndex(ch);
                total_w += @as(i32, GLYPH_WIDTHS[g]) + cred.spacing;
            }
            total_w -= cred.spacing;

            // Centered horizontally inside 704px (`$02c0`)
            var cur_x: i32 = @divTrunc(704 - total_w, 2);
            self.word_counts[w_idx] = cred.text.len;

            for (cred.text, 0..) |ch, c_idx| {
                const g = glyphIndex(ch);
                const sx = std.math.clamp(cur_x + rand_dx[r_idx], 0, 0x28F);
                const sy = std.math.clamp(cred.y + rand_dy[r_idx], 0, 0x61);
                r_idx += 1;

                self.word_letters[w_idx][c_idx] = .{
                    .glyph_idx = g,
                    .start_x = sx,
                    .start_y = sy,
                    .target_x = cur_x,
                    .target_y = cred.y,
                };
                cur_x += @as(i32, GLYPH_WIDTHS[g]) + cred.spacing;
            }
        }
    }

    /// Advances Part 1 by one 50Hz PAL VBL tick, matching `04_part_0728e6.bin` @ `$0100`.
    pub fn stepVbl(self: *Part01Intro) void {
        self.vbl_tick +%= 1;
        self.half_step_toggle = !self.half_step_toggle;

        const back_idx = 1 - self.front_idx;
        if (self.half_step_toggle) {
            // Odd VBL: apply Stream 0 delta to back buffer planes 0 & 1
            self.applyDltaHalf(
                self.bg_bufs[back_idx][0..HALF_BUF_BYTES],
                &self.stream0_pos,
                0,
            );
        } else {
            // Even VBL: apply Stream 1 delta to back buffer planes 2 & 3, then swap!
            self.applyDltaHalf(
                self.bg_bufs[back_idx][HALF_BUF_BYTES..FRAME_BUF_BYTES],
                &self.stream1_pos,
                DLTA_STREAM1_OFFSET,
            );
            self.front_idx = back_idx;
        }

        // Update flying credits starting at VBL 0x190 (400 = 8.0s @ 50Hz)
        if (self.vbl_tick >= 0x190 and !self.credits_done) {
            self.stepCredits();
        }

        self.updatePalettes();
    }

    fn applyDltaHalf(self: *Part01Intro, dst_half: []u8, cursor: *usize, stream_start: usize) void {
        _ = self;
        var pos = cursor.*;
        if (pos + 4 <= DLTA_STREAMS.len and std.mem.eql(u8, DLTA_STREAMS[pos .. pos + 4], "ENDP")) {
            pos = stream_start;
        }
        // Scan forward to "DLTA" header
        while (pos + 4 <= DLTA_STREAMS.len and !std.mem.eql(u8, DLTA_STREAMS[pos .. pos + 4], "DLTA")) {
            pos += 2;
        }
        if (pos + 4 > DLTA_STREAMS.len) {
            cursor.* = stream_start;
            return;
        }
        pos += 4; // skip "DLTA"

        // Decode vertical plane-pair delta runs until next "DLTA"
        while (pos + 4 <= DLTA_STREAMS.len and !std.mem.eql(u8, DLTA_STREAMS[pos .. pos + 4], "DLTA")) {
            const off_raw = std.mem.readInt(i16, DLTA_STREAMS[pos..][0..2], .big);
            const cnt_raw = std.mem.readInt(i16, DLTA_STREAMS[pos + 2 ..][0..2], .big);
            pos += 4;

            var dst_off: usize = @intCast(@max(@as(i32, 0), @as(i32, off_raw)));
            if (cnt_raw < 0) {
                const run_len: usize = @intCast(-@as(i32, cnt_raw));
                const b0 = DLTA_STREAMS[pos];
                const b1 = DLTA_STREAMS[pos + 1];
                pos += 2;
                for (0..run_len) |_| {
                    if (dst_off + ROW_BYTES < dst_half.len) {
                        dst_half[dst_off] = b0;
                        dst_half[dst_off + ROW_BYTES] = b1;
                    }
                    dst_off += INTERLEAVED_STRIDE;
                }
            } else {
                const run_len: usize = @intCast(cnt_raw);
                for (0..run_len) |_| {
                    const b0 = DLTA_STREAMS[pos];
                    const b1 = DLTA_STREAMS[pos + 1];
                    pos += 2;
                    if (dst_off + ROW_BYTES < dst_half.len) {
                        dst_half[dst_off] = b0;
                        dst_half[dst_off + ROW_BYTES] = b1;
                    }
                    dst_off += INTERLEAVED_STRIDE;
                }
            }
        }

        if (pos + 8 <= DLTA_STREAMS.len and std.mem.eql(u8, DLTA_STREAMS[pos .. pos + 8], "DLTAENDP")) {
            cursor.* = stream_start;
        } else {
            cursor.* = pos;
        }
    }

    fn stepCredits(self: *Part01Intro) void {
        self.word_tick += 1;
        if (self.word_tick > 0x132) {
            // Advance to next credit word
            self.word_tick = 1;
            self.word_idx += 1;
            if (self.word_idx >= CREDITS.len) {
                self.credits_done = true;
                @memset(&self.text_overlay, 0);
                return;
            }
        }

        // Redraw active word letters during flight phase (word_tick 1..128)
        if (self.word_tick <= 0x80) {
            @memset(&self.text_overlay, 0);
            const t: i32 = @intCast(self.word_tick);
            const count = self.word_counts[self.word_idx];
            for (0..count) |i| {
                const la = self.word_letters[self.word_idx][i];
                const x = la.start_x + @divTrunc((la.target_x - la.start_x) * t, 128);
                const y = la.start_y + @divTrunc((la.target_y - la.start_y) * t, 128);
                self.blitGlyph(la.glyph_idx, x, y);
            }
        }
    }

    fn blitGlyph(self: *Part01Intro, glyph_idx: u8, dst_x: i32, dst_y: i32) void {
        const g_off: usize = @as(usize, glyph_idx) * 4;
        for (0..FONT_H) |gy| {
            const py = dst_y + @as(i32, @intCast(gy));
            if (py < 0 or py >= @as(i32, SRC_H)) continue;

            const row0_off = (gy * 2) * FONT_STRIDE + g_off;
            const row1_off = (gy * 2 + 1) * FONT_STRIDE + g_off;
            const p0 = std.mem.readInt(u32, FONT_DATA[row0_off..][0..4], .big);
            const p1 = std.mem.readInt(u32, FONT_DATA[row1_off..][0..4], .big);

            const dst_row = self.text_overlay[@as(usize, @intCast(py)) * SRC_W ..];
            for (0..32) |gx| {
                const px = dst_x + @as(i32, @intCast(gx));
                if (px < 0 or px >= @as(i32, SRC_W)) continue;
                const shift: u5 = @intCast(31 - gx);
                const val: u8 = @intCast(((p0 >> shift) & 1) | (((p1 >> shift) & 1) << 1));
                if (val != 0) {
                    dst_row[@intCast(px)] |= val;
                }
            }
        }
    }

    /// Computes the exact 64-entry AGA 24-bit color table (`$02b0` + `$0346`).
    fn updatePalettes(self: *Part01Intro) void {
        const bg_fade_idx = @min(self.vbl_tick, 128);
        const bg_alpha: u32 = FADE_CURVE[bg_fade_idx];

        // Colors 0..15: faded background DLTA colors
        for (0..16) |bg| {
            self.palette64[bg] = blendRgb(0x000000, BG_TARGET[bg], bg_alpha);
        }

        // Compute text overlay alpha (fades in 0..128, holds 129..241, fades out 242..306)
        var text_alpha: u32 = 0;
        if (self.vbl_tick >= 0x190 and !self.credits_done) {
            if (self.word_tick <= 0x80) {
                text_alpha = FADE_CURVE[self.word_tick];
            } else if (self.word_tick < 0xF2) {
                text_alpha = 128;
            } else {
                const drop = (self.word_tick - 0xF2) * 2;
                const rem = 128 -| drop;
                text_alpha = FADE_CURVE[@min(rem, 128)];
            }
        }

        // Colors 16..63: 3 text brightness levels alpha-blended onto each of the 16 bg shades
        for (0..3) |fg_i| {
            const fg_col = FG_TARGET[fg_i];
            for (0..16) |bg| {
                const bg_col = self.palette64[bg] & 0x00FF_FFFF;
                self.palette64[(fg_i + 1) * 16 + bg] = blendRgb(bg_col, fg_col, text_alpha);
            }
        }
    }

    /// Converts the active 6-bitplane Amiga HIRES frame (`704x136`, 2:1 pixel aspect)
    /// into a linear XRGB8888 output buffer (`width x height`), preserving the
    /// exact letterboxed cinemascope framing of the original demo.
    pub fn render(self: *Part01Intro, out_fb: []u32, width: usize, height: usize) void {
        @memset(out_fb, 0xFF00_0000);

        // Part 1 displays `SRC_H = 136` active PAL scanlines centered inside the
        // 256-line PAL frame (53.1% of 4:3 screen height — exact cinemascope ratio
        // whether `out_fb` is non-square 640×256/320×256 or square-pixel 4:3!).
        const dst_w: usize = width;
        const dst_h: usize = @min(height, (height * SRC_H) / 256);
        const y_offset: usize = (height - dst_h) / 2;

        const front = &self.bg_bufs[self.front_idx];
        const pal = &self.palette64;

        for (0..dst_h) |dy| {
            const sy = (dy * SRC_H) / dst_h;
            const half0_row = sy * INTERLEAVED_STRIDE;
            const half1_row = HALF_BUF_BYTES + half0_row;
            const txt_row = self.text_overlay[sy * SRC_W ..][0..SRC_W];

            // Decode one full 704px scanline (88 bytes x 8 pixels) from 4 bitplanes + 2 text planes
            var x: usize = 0;
            for (0..ROW_BYTES) |bx| {
                const p0 = front[half0_row + bx];
                const p1 = front[half0_row + ROW_BYTES + bx];
                const p2 = front[half1_row + bx];
                const p3 = front[half1_row + ROW_BYTES + bx];

                inline for (0..8) |bit_i| {
                    const shift: u3 = @intCast(7 - bit_i);
                    const bg_idx: usize =
                        @as(usize, (p0 >> shift) & 1) |
                        (@as(usize, (p1 >> shift) & 1) << 1) |
                        (@as(usize, (p2 >> shift) & 1) << 2) |
                        (@as(usize, (p3 >> shift) & 1) << 3);
                    const fg_idx: usize = txt_row[x];
                    self.line_rgb[x] = pal[(fg_idx << 4) | bg_idx];
                    x += 1;
                }
            }

            // Horizontal scale 704 -> dst_w into output framebuffer
            const out_row = out_fb[(y_offset + dy) * width ..][0..width];
            const step_fp: u32 = @intCast((SRC_W << 16) / @max(dst_w, 1));
            var sx_fp: u32 = 0;
            for (0..dst_w) |dx| {
                out_row[dx] = self.line_rgb[sx_fp >> 16];
                sx_fp +%= step_fp;
            }
        }
    }
};

fn glyphIndex(ch: u8) u8 {
    for (CHARSET, 0..) |c, i| {
        if (c == ch) return @intCast(i);
    }
    return 0;
}

inline fn blendRgb(from_rgb: u32, to_rgb: u32, alpha_128: u32) u32 {
    const a = @min(alpha_128, 128);
    const inv = 128 - a;
    const r0 = (from_rgb >> 16) & 0xFF;
    const g0 = (from_rgb >> 8) & 0xFF;
    const b0 = from_rgb & 0xFF;
    const r1 = (to_rgb >> 16) & 0xFF;
    const g1 = (to_rgb >> 8) & 0xFF;
    const b1 = to_rgb & 0xFF;

    const r = (r0 * inv + r1 * a) >> 7;
    const g = (g0 * inv + g1 * a) >> 7;
    const b = (b0 * inv + b1 * a) >> 7;
    return 0xFF00_0000 | (r << 16) | (g << 8) | b;
}

test "Part01Intro decodes real DLTA frames and credits without crashing" {
    const allocator = std.testing.allocator;
    const fb = try allocator.alloc(u32, 352 * 256);
    defer allocator.free(fb);

    var p1 = Part01Intro.init();
    // Advance past fade-in and into credits flight (VBL 420)
    for (0..420) |_| {
        p1.stepVbl();
    }
    p1.render(fb, 352, 256);

    // Verify bright pixels exist in the decoded nebula + credits
    var bright_count: usize = 0;
    for (fb) |px| {
        if ((px & 0xFF) > 0x40) bright_count += 1;
    }
    try std.testing.expect(bright_count > 100);
}
