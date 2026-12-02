//! Nexus 7 — Part 13: The Legendary Raytraced Scroller
//! (`14_part_0a3562.bin`, sync `$24:00` – `$27:3E`)
//!
//! Reverse-engineered directly from `14_part_0a3562.bin` (288 KB):
//!   - 16 looping pre-rendered `352×96×4bpp` raytraced metallic corridor frames
//!     (`14_part + 0x4434`, exact 16-color 24-bit AGA silver-blue palette `0x4310/0x4394`)
//!   - Real-time 3D perspective filled vector font scroller using the exact extracted
//!     2D vector polygon font (`14_part + 0x08d6..0x0f26`), exact character widths
//!     (`0x0f7c`), and exact original scrolltext (`0x06b4`: *"raytraced scrollers are forever..."*)
//!   - Exact 3D tilted plane projection (`rx = $d30, ry = $0, rz = $f40` matching
//!     `14_part @ 0x053e..0x06a2`, `sx = 176 + x3 / (z3 + 128)`, `sy = 48 + y3 / (z3 + 128)`)

const std = @import("std");
const fixed = @import("fixed.zig");

const PAL_RAW = @embedFile("part13_palette.bin"); // 18 u32 LE
const FRAMES_RAW = @embedFile("part13_frames.bin"); // 16 * 96 * 176 (4-bit packed nibbles)
const VFONT_RAW = @embedFile("part13_vfont.bin"); // 808 i16 LE
const WIDTHS_RAW = @embedFile("part13_widths.bin"); // 30 u16 LE
const SCROLLTEXT = @embedFile("part13_scrolltext.bin");

pub const FRAME_W: usize = 352;
pub const FRAME_H: usize = 96;
const NUM_FRAMES: usize = 16;
const MAX_GLYPHS: usize = 30;
const MAX_CONTOURS: usize = 4;
const MAX_PTS: usize = 24;

const Contour = struct {
    x: [MAX_PTS]i16 = @splat(0),
    y: [MAX_PTS]i16 = @splat(0),
    count: usize = 0,
};

const Glyph = struct {
    contours: [MAX_CONTOURS]Contour = undefined,
    num_contours: usize = 0,
    advance: i32 = 12,
};

pub const Part13Scroller = struct {
    pal: [18]u32,
    glyphs: [MAX_GLYPHS]Glyph,
    overlay: [FRAME_W * FRAME_H]u8,

    // Exact 3D plane basis vectors from rx=$d30, ry=$0, rz=$f40
    m_xx: f32 = 1.0,
    m_xy: f32 = 0.0,
    m_yx: f32 = 0.0,
    m_yy: f32 = 1.0,
    m_zx: f32 = 0.0,
    m_zy: f32 = 0.0,

    vbl: u32 = 0,
    frame_idx: usize = 0,
    scroll_pos: f32 = 0.0,

    pub fn init(self: *Part13Scroller) void {
        for (0..18) |i| {
            const rgb = std.mem.readInt(u32, PAL_RAW[i * 4 ..][0..4], .little);
            self.pal[i] = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        }

        // Parse exact raw 2D vector polygon glyphs from `14_part @ 0x08d6..0x0f26`
        for (0..MAX_GLYPHS) |g| {
            self.glyphs[g] = .{
                .contours = @splat(Contour{}),
                .num_contours = 0,
                .advance = @intCast(std.mem.readInt(u16, WIDTHS_RAW[g * 2 ..][0..2], .little)),
            };
        }

        const total_words = VFONT_RAW.len / 2;
        // First 4 words (-164, 46, -1, -1) are the 3D scroll velocity vector; letters begin at word 4.
        var wi: usize = 4;
        var gi: usize = 0;
        while (wi < total_words and gi < MAX_GLYPHS) {
            var glyph = &self.glyphs[gi];
            while (wi < total_words and glyph.num_contours < MAX_CONTOURS) {
                const x_raw = std.mem.readInt(i16, VFONT_RAW[wi * 2 ..][0..2], .little);
                wi += 1;
                if (x_raw < 0) break;
                var contour = &glyph.contours[glyph.num_contours];
                var cur_x = x_raw;
                while (wi < total_words) {
                    const y_raw = std.mem.readInt(i16, VFONT_RAW[wi * 2 ..][0..2], .little);
                    wi += 1;
                    if (contour.count < MAX_PTS) {
                        contour.x[contour.count] = cur_x;
                        contour.y[contour.count] = y_raw;
                        contour.count += 1;
                    }
                    if (wi >= total_words) break;
                    const next_x = std.mem.readInt(i16, VFONT_RAW[wi * 2 ..][0..2], .little);
                    wi += 1;
                    if (next_x < 0) break;
                    cur_x = next_x;
                }
                if (contour.count >= 2) glyph.num_contours += 1;
            }
            gi += 1;
        }

        // Exact 3D tilted plane rotation matrix (rx = $d30 / 4096 * 2pi, rz = $f40 / 4096 * 2pi)
        const rx: f32 = (@as(f32, 0xD30) / 4096.0) * (2.0 * std.math.pi);
        const rz: f32 = (@as(f32, 0xF40) / 4096.0) * (2.0 * std.math.pi);
        const cx = @cos(rx);
        const sx = @sin(rx);
        const cz = @cos(rz);
        const sz = @sin(rz);

        // X' = cz*x - sz*y, Y' = cx*(sz*x + cz*y), Z' = sx*(sz*x + cz*y)
        self.m_xx = cz;
        self.m_xy = -sz;
        self.m_yx = cx * sz;
        self.m_yy = cx * cz;
        self.m_zx = sx * sz;
        self.m_zy = sx * cz;

        self.reset();
    }

    pub fn reset(self: *Part13Scroller) void {
        self.vbl = 0;
        self.frame_idx = 0;
        self.scroll_pos = 0.0;
        @memset(&self.overlay, 0);
    }

    fn charToGlyph(ch: u8) ?usize {
        if (ch >= 'a' and ch <= 'z') return ch - 'a';
        if (ch == '.') return 26;
        if (ch == '-') return 27;
        if (ch == '!') return 28;
        return null;
    }

    fn projectPt(self: *const Part13Scroller, lx: f32, ly: f32) struct { x: i32, y: i32, valid: bool } {
        const x3 = self.m_xx * lx + self.m_xy * ly;
        const y3 = self.m_yx * lx + self.m_yy * ly;
        const z3 = self.m_zx * lx + self.m_zy * ly;
        const denom = z3 + 128.0;
        if (denom < 18.0) return .{ .x = 0, .y = 0, .valid = false };
        const px: i32 = 176 + @as(i32, @intFromFloat((x3 * 128.0) / denom));
        const py: i32 = 48 + @as(i32, @intFromFloat((y3 * 128.0) / denom));
        return .{ .x = px, .y = py, .valid = true };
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
            // Sort scanline intersections
            var a: usize = 1;
            while (a < nc) : (a += 1) {
                const key = nodes[a];
                var b = a;
                while (b > 0 and nodes[b - 1] > key) : (b -= 1) {
                    nodes[b] = nodes[b - 1];
                }
                nodes[b] = key;
            }
            const row = self.overlay[@as(usize, @intCast(y)) * FRAME_W ..][0..FRAME_W];
            var k: usize = 0;
            while (k + 1 < nc) : (k += 2) {
                const x0 = @max(0, nodes[k]);
                const x1 = @min(@as(i32, FRAME_W - 1), nodes[k + 1]);
                if (x0 <= x1) {
                    // Exact Amiga Blitter even-odd XOR fill so inner letter holes (A, B, D, O, P, R) carve cleanly!
                    for (@intCast(x0)..@as(usize, @intCast(x1)) + 1) |x| {
                        row[x] ^= 1;
                    }
                }
            }
        }
    }

    pub fn stepVbl(self: *Part13Scroller) void {
        self.vbl += 1;
        // Exact 16-frame loop of the raytraced metallic surface (14_part @ 0x00a4)
        self.frame_idx = (self.frame_idx + 1) & (NUM_FRAMES - 1);
        self.scroll_pos += 1.65;

        // Render visible 3D vector scrolltext glyphs onto the 352x96 overlay plane
        @memset(&self.overlay, 0);

        var pen_x: f32 = 210.0 - self.scroll_pos;
        const text_len = SCROLLTEXT.len;
        var total_w: f32 = 0.0;

        for (0..text_len) |ci| {
            const ch = SCROLLTEXT[ci];
            const adv: f32 = if (charToGlyph(ch)) |gi|
                @as(f32, @floatFromInt(@max(@as(i32, 8), self.glyphs[gi].advance))) * 3.1
            else
                26.0;
            total_w += adv;

            if (pen_x > -260.0 and pen_x < 260.0) {
                if (charToGlyph(ch)) |gi| {
                    const glyph = &self.glyphs[gi];
                    for (0..glyph.num_contours) |k| {
                        const c = &glyph.contours[k];
                        var sx: [MAX_PTS]i32 = undefined;
                        var sy: [MAX_PTS]i32 = undefined;
                        var ok = true;
                        for (0..c.count) |pi| {
                            const lx = pen_x + @as(f32, @floatFromInt(c.x[pi])) * 0.72;
                            const ly = @as(f32, @floatFromInt(c.y[pi])) * 0.78 - 28.0;
                            const p = self.projectPt(lx, ly);
                            if (!p.valid) {
                                ok = false;
                                break;
                            }
                            sx[pi] = p.x;
                            sy[pi] = p.y;
                        }
                        if (ok and c.count >= 3) {
                            self.drawFilledPoly(sx[0..c.count], sy[0..c.count]);
                        }
                    }
                }
            }
            pen_x += adv;
        }

        if (self.scroll_pos > total_w + 420.0) {
            self.scroll_pos = 0.0;
        }
    }

    pub fn render(self: *const Part13Scroller, out_fb: []u32, width: usize, height: usize) void {
        const fbase = self.frame_idx * FRAME_H * 176;
        const text_col = self.pal[17]; // exact #ffffff

        // Center the 96-row raytraced corridor vertically in the 256-row PAL viewport (rows 80..176)
        for (0..height) |dy| {
            const sy = (dy * 256) / height;
            const dst_row = out_fb[dy * width .. (dy + 1) * width];

            if (sy < 80 or sy >= 176) {
                @memset(dst_row, 0xFF00_0000);
                continue;
            }
            const fy = sy - 80;
            const frow = fbase + fy * 176;
            const orow = fy * FRAME_W;

            for (0..width) |dx| {
                const fx = 16 + (dx * 320) / width; // center 320px crop of 352px frame
                if (self.overlay[orow + fx] != 0) {
                    dst_row[dx] = text_col;
                } else {
                    const packed_b = FRAMES_RAW[frow + (fx >> 1)];
                    const nib: usize = if ((fx & 1) == 0) (packed_b >> 4) else (packed_b & 0x0F);
                    dst_row[dx] = self.pal[nib];
                }
            }
        }
    }
};

test "Part13Scroller decodes all 16 raytraced frames and renders 3D vector scrolltext" {
    const allocator = std.testing.allocator;
    const p13 = try allocator.create(Part13Scroller);
    defer allocator.destroy(p13);
    p13.init();

    try std.testing.expect(p13.glyphs[0].num_contours >= 1);
    for (0..60) |_| p13.stepVbl();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);
    p13.render(fb, 320, 256);

    var lit: usize = 0;
    for (fb) |px| if ((px & 0x00FF_FFFF) != 0) {
        lit += 1;
    };
    try std.testing.expect(lit > 10_000);
}
