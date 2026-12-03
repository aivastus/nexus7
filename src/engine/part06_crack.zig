//! Exact reverse-engineered Zig port of Nexus 7 Part 6 (`11_part_0a16c6.bin`,
//! song positions `0x0C:22` .. `0x0C:3B`):
//!   - Tears the 320x256 starry nebula background open along the exact 8-segment
//!     jagged vertical crack (`0x0428`: `(160,0)..(158,256)`)
//!   - Two separating jagged doors slide apart over 170 frames (`progress = 0..510`
//!     step `+3`), revealing blinding white light (`#ffffff`) through the widening gap
//!   - 18 glowing vector sparks shoot along the 8 jagged segments (`0d50..0ee2`)
//!   - Palette smoothly swells to pure `#ffffff` white (`1206..1290`) directly into Part 7.

const std = @import("std");

const BG_PIXELS = @embedFile("part04_bg.bin");
const PALETTE_BYTES = @embedFile("part06_palette.bin");

pub const SRC_W: usize = 320;
pub const SRC_H: usize = 256;

/// Exact 9 jagged crack vertices from `11_part_0a16c6.bin` @ `0x0428`.
const CRACK_PTS = [9][2]i32{
    .{ 160, 0 },
    .{ 190, 32 },
    .{ 158, 64 },
    .{ 147, 96 },
    .{ 166, 128 },
    .{ 180, 160 },
    .{ 146, 192 },
    .{ 139, 224 },
    .{ 158, 256 },
};

const TARGET_PAL: [32]u32 = blk: {
    var arr: [32]u32 = undefined;
    for (0..32) |i| {
        arr[i] = std.mem.readInt(u32, PALETTE_BYTES[i * 4 ..][0..4], .little);
    }
    break :blk arr;
};

const Spark = struct {
    life: i16 = 0,
    seg_idx: u8 = 0,
    phase: i16 = 0,
    step: i16 = 0,
    side: i8 = -1, // -1 = left door, +1 = right door
};

pub const Part06Crack = struct {
    crack_x: [SRC_H]i32,
    canvas: [SRC_W * SRC_H]u32,
    sparks: [18]Spark,

    progress: i32 = 0, // 0..510 step +3 (`$1c6`)
    prng: [3]u16 = .{ 0xA419, 0x3F72, 0xE10D },

    /// Live faded 4-color door palette (indices 0..3 from TARGET_PAL + black bg0).
    door_pal: [4]u32 = undefined,
    spark_col: u32 = 0xFFFF_FFFF,
    crack_glow: u32 = 0xFFFF_FFFF,

    pub fn init(self: *Part06Crack) void {
        for (0..8) |seg| {
            const x0 = CRACK_PTS[seg][0];
            const y0 = CRACK_PTS[seg][1];
            const x1 = CRACK_PTS[seg + 1][0];
            const y1 = CRACK_PTS[seg + 1][1];
            const dy = y1 - y0;
            for (0..@as(usize, @intCast(dy))) |k| {
                const y: usize = @intCast(y0 + @as(i32, @intCast(k)));
                if (y < SRC_H) {
                    self.crack_x[y] = x0 + @divTrunc((x1 - x0) * @as(i32, @intCast(k)), dy);
                }
            }
        }
        self.reset();
    }

    pub fn reset(self: *Part06Crack) void {
        self.progress = 0;
        self.prng = .{ 0xA419, 0x3F72, 0xE10D };
        for (&self.sparks, 0..) |*sp, i| {
            sp.* = .{
                .life = @intCast((i * 7) % 24),
                .seg_idx = @intCast(i % 8),
                .phase = @intCast((i * 19) & 0x7F),
                .step = 0,
                .side = if (i < 9) -1 else 1,
            };
        }
        @memset(&self.canvas, 0xFF00_0000);
        self.updatePalette();
    }

    fn nextRand(self: *Part06Crack) u16 {
        var r0: u32 = self.prng[0];
        var r1: u32 = self.prng[1];
        var r2: u32 = self.prng[2];
        var s = r1 + r0;
        r1 = s & 0xFFFF;
        var x = s >> 16;
        s = r2 + r1 + x;
        r2 = s & 0xFFFF;
        x = s >> 16;
        s = r0 + r2 + x;
        r0 = s & 0xFFFF;
        self.prng = .{ @truncate(r0), @truncate(r1), @truncate(r2) };
        return @truncate(r0);
    }

    /// Advances Part 6 by one 50Hz PAL VBL (`0188..01b6` in `11_part_0a16c6.bin`).
    pub fn stepVbl(self: *Part06Crack) void {
        if (self.progress < 0x1FE) {
            self.progress = @min(0x1FE, self.progress + 3);
        }

        // Update 18 glowing spark segments along the 8 jagged crack edges (`0dd4..0ee2`)
        for (&self.sparks) |*sp| {
            sp.life -= 1;
            sp.step += 6;
            if (sp.life < 0 or sp.phase + sp.step >= 128) {
                sp.life = @intCast((self.nextRand() & 0x1F) + 6);
                sp.seg_idx = @intCast(self.nextRand() & 7);
                sp.phase = @intCast(self.nextRand() & 0x5F);
                sp.step = 0;
            }
        }

        self.updatePalette();
    }

    /// Replicates `1206..1290`: smoothly fades door colors up toward `#ffffff` white.
    fn updatePalette(self: *Part06Crack) void {
        var t: i32 = @divTrunc(self.progress * 0x9E, 0x1FE) - 0x1E;
        if (t < 0) t = 0;
        const fade_to_white: i32 = @min(128, t); // 0 = normal nebula, 128 = pure #ffffff

        // Base nebula colors: 0 = black, 1 = #001038, 2 = #260000, 3 = #000a24
        const base_cols = [4]u32{ 0x000000, TARGET_PAL[0], TARGET_PAL[1], TARGET_PAL[2] };
        for (0..4) |i| {
            const c = base_cols[i];
            const cr: i32 = @intCast((c >> 16) & 0xFF);
            const cg: i32 = @intCast((c >> 8) & 0xFF);
            const cb: i32 = @intCast(c & 0xFF);
            const r: u32 = @intCast(std.math.clamp(cr + (((255 - cr) * fade_to_white) >> 7), 0, 255));
            const g: u32 = @intCast(std.math.clamp(cg + (((255 - cg) * fade_to_white) >> 7), 0, 255));
            const b: u32 = @intCast(std.math.clamp(cb + (((255 - cb) * fade_to_white) >> 7), 0, 255));
            self.door_pal[i] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
        }
        self.spark_col = 0xFFFF_FFFF;
        self.crack_glow = 0xFFFF_FFFF;
    }

    pub fn render(self: *Part06Crack, out_fb: []u32, width: usize, height: usize) void {
        // Exact LoRes opening half-width from `11_part @ 0x0244..0x0268`:
        // `progress >> 1` is in quarter-LoRes (SHRES BPLCON1) units -> `progress >> 3` LoRes px (0..63)!
        const sep: i32 = self.progress >> 3;

        for (0..SRC_H) |y| {
            const cx = self.crack_x[y];
            const left_edge = cx - sep;
            const right_edge = cx + sep;
            const bg_row = BG_PIXELS[y * SRC_W ..][0..SRC_W];
            const dst_row = self.canvas[y * SRC_W ..][0..SRC_W];

            for (0..SRC_W) |x_u| {
                const x: i32 = @intCast(x_u);
                if (x < left_edge) {
                    // Left door: sample original nebula shifted right by +sep
                    const sx = x + sep;
                    const idx: usize = if (sx >= 0 and sx < @as(i32, SRC_W)) bg_row[@intCast(sx)] else 0;
                    // Subtle bright rim along the torn edge
                    dst_row[x_u] = if (left_edge - x <= 2) 0xFFDD_DDDD else self.door_pal[idx];
                } else if (x > right_edge) {
                    // Right door: sample original nebula shifted left by -sep
                    const sx = x - sep;
                    const idx: usize = if (sx >= 0 and sx < @as(i32, SRC_W)) bg_row[@intCast(sx)] else 0;
                    dst_row[x_u] = if (x - right_edge <= 2) 0xFFDD_DDDD else self.door_pal[idx];
                } else {
                    // Widening jagged crack flooded with blinding white light
                    dst_row[x_u] = self.crack_glow;
                }
            }
        }

        // Draw 18 glowing crack sparks shooting along both jagged door edges
        for (self.sparks) |sp| {
            const p0 = CRACK_PTS[sp.seg_idx];
            const p1 = CRACK_PTS[sp.seg_idx + 1];
            const dx = p1[0] - p0[0];
            const dy = p1[1] - p0[1];
            const t0: i32 = sp.phase;
            const t1: i32 = @min(127, sp.phase + @max(sp.step, 12));
            const x_off: i32 = if (sp.side < 0) -sep - 2 else sep + 2;

            const sx0 = p0[0] + ((dx * t0) >> 7) + x_off;
            const sy0 = p0[1] + ((dy * t0) >> 7);
            const sx1 = p0[0] + ((dx * t1) >> 7) + x_off;
            const sy1 = p0[1] + ((dy * t1) >> 7);
            self.drawLine(sx0, sy0, sx1, sy1, self.spark_col);
        }

        // Present 320x256 -> output framebuffer (exact 3x integer scale on 1024x768)
        if (width == 1024 and height == 768) {
            const border_x: usize = 32;
            const border_col = self.door_pal[0];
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
    }

    fn drawLine(self: *Part06Crack, x0_in: i32, y0_in: i32, x1: i32, y1: i32, col: u32) void {
        var x0 = x0_in;
        var y0 = y0_in;
        const dx: i32 = @intCast(@abs(x1 - x0));
        const dy: i32 = -@as(i32, @intCast(@abs(y1 - y0)));
        const sx: i32 = if (x0 < x1) 1 else -1;
        const sy: i32 = if (y0 < y1) 1 else -1;
        var err = dx + dy;
        while (true) {
            if (x0 >= 0 and x0 < @as(i32, SRC_W) and y0 >= 0 and y0 < @as(i32, SRC_H)) {
                self.canvas[@as(usize, @intCast(y0)) * SRC_W + @as(usize, @intCast(x0))] = col;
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
};

test "Part06Crack opens jagged crack to full white flash" {
    const allocator = std.testing.allocator;
    const p6 = try allocator.create(Part06Crack);
    defer allocator.destroy(p6);
    p6.init();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    for (0..60) |_| p6.stepVbl();
    p6.render(fb, 320, 256);
    // Center pixel should be pure white inside the open crack
    try std.testing.expectEqual(@as(u32, 0xFFFF_FFFF), fb[128 * 320 + 160]);

    // At completion (170 VBLs), entire screen is pure white
    for (0..120) |_| p6.stepVbl();
    p6.render(fb, 320, 256);
    try std.testing.expectEqual(@as(u32, 0xFFFF_FFFF), fb[0]);
}
