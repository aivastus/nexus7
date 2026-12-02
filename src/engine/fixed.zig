//! Authentic 68000/68020 fixed-point helpers and the exact shared sine/cosine
//! lookup table extracted from Nexus 7 (`00_player.bin` + `0xfb0`, originally
//! delta-decoded into `hunk1 + $b6b88` and passed to every part via `$14(a0)`).

const std = @import("std");

const SIN_LUT_BYTES = @embedFile("sin_lut.bin");

pub const SIN_PERIOD: usize = 2048;
pub const SIN_MASK: usize = SIN_PERIOD - 1;
pub const SIN_TABLE_LEN: usize = 2560; // 2048 + 512 so cos(x) = sin[x + 512]

/// Exact 2560-entry Q8.8 signed sine table (`[-256, +256]`) ripped from `nexus7.exe`.
pub const SIN_LUT: [SIN_TABLE_LEN]i16 = blk: {
    @setEvalBranchQuota(10000);
    if (SIN_LUT_BYTES.len != SIN_TABLE_LEN * 2) {
        @compileError("assets/sin_lut.bin must be exactly 5120 bytes (2560 x i16 LE)");
    }
    var tbl: [SIN_TABLE_LEN]i16 = undefined;
    for (0..SIN_TABLE_LEN) |i| {
        tbl[i] = std.mem.readInt(i16, SIN_LUT_BYTES[i * 2 ..][0..2], .little);
    }
    break :blk tbl;
};

pub inline fn sinQ8(angle: i32) i16 {
    return SIN_LUT[@as(usize, @intCast(angle & @as(i32, SIN_MASK)))];
}

pub inline fn cosQ8(angle: i32) i16 {
    return SIN_LUT[@as(usize, @intCast(angle & @as(i32, SIN_MASK))) + 512];
}

test "ripped Nexus 7 shared sine LUT matches original 68k table" {
    try std.testing.expectEqual(@as(i16, 0), SIN_LUT[0]);
    try std.testing.expectEqual(@as(i16, 256), SIN_LUT[512]);
    try std.testing.expectEqual(@as(i16, 0), SIN_LUT[1024]);
    try std.testing.expectEqual(@as(i16, -256), SIN_LUT[1536]);
    try std.testing.expectEqual(@as(i16, 0), SIN_LUT[2048]);
    try std.testing.expectEqual(@as(i16, 256), cosQ8(0));
}
