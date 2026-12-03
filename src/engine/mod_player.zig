//! Exact 4-channel Amiga Paula ProTracker MOD replayer for `assets/nexus7.mod`
//! (converted losslessly from the original P60A module inside `artifact/nexus7.exe`).
//!
//! Runs at exact Amiga PAL 50Hz VBL timing (`44100 / 50 = 882` stereo frames per
//! VBL tick) and exposes `syncWord() = (song_pos << 8) | row`, matching `$6f8`
//! (`$c(a0)`) in the original 68020 master VBL interrupt handler.

const std = @import("std");

pub const SAMPLE_RATE: u32 = 44_100;
pub const PAL_VBL_HZ: u32 = 50;
pub const SAMPLES_PER_TICK: usize = SAMPLE_RATE / PAL_VBL_HZ; // 882 stereo frames/VBL
const PAULA_PAL_CLOCK: f64 = 3_546_894.6;

const MOD_DATA = @embedFile("nexus7.mod");

const PT_PERIODS = [_]u16{
    856, 808, 762, 720, 678, 640, 604, 570, 538, 508, 480, 453,
    428, 404, 381, 360, 339, 320, 302, 285, 269, 254, 240, 226,
    214, 202, 190, 180, 170, 160, 151, 143, 135, 127, 120, 113,
};

const VIBRATO_SINE = [32]u8{
    0,   24,  49,  74,  97,  120, 141, 161,
    180, 197, 212, 224, 235, 244, 250, 253,
    255, 253, 250, 244, 235, 224, 212, 197,
    180, 161, 141, 120, 97,  74,  49,  24,
};

const Sample = struct {
    data: []const i8,
    volume: u8,
    finetune: u4,
    loop_start: usize,
    loop_len: usize,
    has_loop: bool,
};

const Channel = struct {
    sample_idx: u8 = 0, // 1..31, 0 = none
    pos_fp: u64 = 0, // 32.32 fixed-point sample index
    step_fp: u64 = 0, // 32.32 fixed-point step per output sample
    period: u16 = 0,
    target_period: u16 = 0,
    porta_speed: u8 = 0,
    vib_param: u8 = 0,
    vib_pos: u8 = 0,
    sample_offset_mem: u8 = 0,
    volume: i16 = 0,
    effect: u8 = 0,
    param: u8 = 0,
    active: bool = false,
};

pub const ModPlayer = struct {
    samples: [31]Sample,
    order_list: [128]u8,
    song_len: u8,
    num_pats: usize,
    pat_data: []const u8,

    channels: [4]Channel = .{ .{}, .{}, .{}, .{} },
    song_pos: u8 = 0,
    row: u8 = 0,
    tick: u8 = 0,
    speed: u8 = 6,
    halted: bool = false,
    next_song_pos: ?u8 = null,
    tick_sample_rem: usize = 0,

    pub fn init() ModPlayer {
        std.debug.assert(MOD_DATA.len > 1084);
        std.debug.assert(std.mem.eql(u8, MOD_DATA[1080..1084], "M.K."));

        const song_len = MOD_DATA[950];
        var order_list: [128]u8 = undefined;
        @memcpy(&order_list, MOD_DATA[952..1080]);

        var max_pat: u8 = 0;
        for (order_list[0..song_len]) |p| {
            if (p > max_pat) max_pat = p;
        }
        const num_pats: usize = @as(usize, max_pat) + 1;
        const pat_bytes = num_pats * 1024;
        const pat_data = MOD_DATA[1084 .. 1084 + pat_bytes];

        var samples: [31]Sample = undefined;
        var smp_off: usize = 1084 + pat_bytes;
        for (0..31) |i| {
            const hdr = MOD_DATA[20 + i * 30 ..][0..30];
            const len_words = std.mem.readInt(u16, hdr[22..24], .big);
            const finetune: u4 = @truncate(hdr[24] & 0x0F);
            const volume = @min(@as(u8, 64), hdr[25]);
            const rep_off_w = std.mem.readInt(u16, hdr[26..28], .big);
            const rep_len_w = std.mem.readInt(u16, hdr[28..30], .big);

            const byte_len: usize = @as(usize, len_words) * 2;
            const raw_slice = MOD_DATA[smp_off .. smp_off + byte_len];
            smp_off += byte_len;

            const pcm: []const i8 = @ptrCast(raw_slice);
            const loop_start: usize = @as(usize, rep_off_w) * 2;
            const loop_len: usize = @as(usize, rep_len_w) * 2;
            const has_loop = rep_len_w > 1 and (loop_start + loop_len) <= byte_len;

            samples[i] = .{
                .data = pcm,
                .volume = volume,
                .finetune = finetune,
                .loop_start = loop_start,
                .loop_len = loop_len,
                .has_loop = has_loop,
            };
        }

        var player: ModPlayer = .{
            .samples = samples,
            .order_list = order_list,
            .song_len = song_len,
            .num_pats = num_pats,
            .pat_data = pat_data,
        };
        // Process row 0 tick 0 immediately so audio is ready from sample 0
        player.processRow();
        player.tick = 1;
        player.tick_sample_rem = SAMPLES_PER_TICK;
        return player;
    }

    /// Returns `(song_pos << 8) | row`, matching `$6f8` (`$c(a0)`) in Nexus 7's
    /// original 68020 VBL handler (`0x000588..0x0005a6`).
    pub fn syncWord(self: *const ModPlayer) u16 {
        return (@as(u16, self.song_pos) << 8) | @as(u16, self.row);
    }

    /// Jumps playback cleanly to an exact `(song_pos, row)` for part inspection,
    /// scanning prior rows to restore the exact active ProTracker speed (`Fxx`).
    pub fn seek(self: *ModPlayer, pos: u8, row: u8) void {
        const target_pos = if (pos < self.song_len) pos else 0;
        const target_row = row & 63;

        // Reconstruct active Fxx speed at (target_pos, target_row)
        var active_speed: u8 = 6;
        var scan_pos: u8 = 0;
        var steps: usize = 0;
        outer: while (scan_pos < self.song_len and steps < 512) : (steps += 1) {
            const pat = self.order_list[scan_pos];
            const pat_base = @as(usize, pat) * 1024;
            const end_row: usize = if (scan_pos == target_pos) target_row else 64;
            var next_pos: ?u8 = null;
            for (0..end_row) |r| {
                const row_off = pat_base + r * 16;
                for (0..4) |ch_idx| {
                    const cell = self.pat_data[row_off + ch_idx * 4 ..][0..4];
                    const eff = cell[2] & 0x0F;
                    const par = cell[3];
                    if (eff == 0xF and par >= 1 and par <= 31) {
                        active_speed = par;
                    } else if (eff == 0xB) {
                        next_pos = par;
                    }
                }
                if (next_pos) |jp| {
                    if (jp > scan_pos and jp <= target_pos) {
                        scan_pos = jp;
                        continue :outer;
                    }
                    break;
                }
            }
            if (scan_pos == target_pos) break;
            scan_pos += 1;
        }

        self.song_pos = target_pos;
        self.row = target_row;
        self.speed = active_speed;
        self.halted = false;
        self.tick = 0;
        self.next_song_pos = null;
        for (&self.channels) |*ch| {
            ch.* = .{};
        }
        // End-screen jump (`$27:3F`): row `$3E` triggers the 3 looping ambient drone voices
        // (`s23/p856`, `s23/p856`, `s22/p604` @ `C00`) before row `$3F` raises them with `EA6`
        // and executes `F00` to halt the sequencer while the drone loops infinitely.
        if (target_pos == 0x27 and target_row == 0x3F) {
            self.row = 0x3E;
            self.processRow();
            self.row = 0x3F;
        }
        self.processRow();
        self.tick = 1;
        self.tick_sample_rem = SAMPLES_PER_TICK;
    }

    /// Mixes `out_stereo.len / 2` stereo 16-bit signed PCM frames at 44,100 Hz.
    pub fn renderStereoI16(self: *ModPlayer, out_stereo: []i16) void {
        const frames = out_stereo.len / 2;
        var i: usize = 0;
        while (i < frames) {
            if (self.tick_sample_rem == 0) {
                self.advanceTick();
                self.tick_sample_rem = SAMPLES_PER_TICK;
            }
            const chunk = @min(frames - i, self.tick_sample_rem);
            self.mixChunk(out_stereo[i * 2 .. (i + chunk) * 2]);
            i += chunk;
            self.tick_sample_rem -= chunk;
        }
    }

    fn advanceTick(self: *ModPlayer) void {
        if (self.halted) return;
        if (self.tick >= self.speed) {
            self.tick = 0;
            if (self.next_song_pos) |jump_pos| {
                self.song_pos = if (jump_pos < self.song_len) jump_pos else 0;
                self.row = 0;
                self.next_song_pos = null;
            } else {
                self.row += 1;
                if (self.row >= 64) {
                    self.row = 0;
                    self.song_pos += 1;
                    if (self.song_pos >= self.song_len) {
                        self.song_pos = 0;
                    }
                }
            }
            self.processRow();
        } else {
            self.processTickEffects();
        }
        self.tick += 1;
    }

    fn processRow(self: *ModPlayer) void {
        const pat = self.order_list[self.song_pos];
        const row_off = @as(usize, pat) * 1024 + @as(usize, self.row) * 16;

        for (0..4) |ch_idx| {
            const cell = self.pat_data[row_off + ch_idx * 4 ..][0..4];
            const smp_num: u8 = (cell[0] & 0xF0) | (cell[2] >> 4);
            const period: u16 = (@as(u16, cell[0] & 0x0F) << 8) | cell[1];
            const eff: u8 = cell[2] & 0x0F;
            const par: u8 = cell[3];

            var ch = &self.channels[ch_idx];
            ch.effect = eff;
            ch.param = par;

            if (smp_num >= 1 and smp_num <= 31) {
                ch.sample_idx = smp_num;
                ch.volume = self.samples[smp_num - 1].volume;
            }

            const is_tone_porta = (eff == 0x3 or eff == 0x5);
            if (eff == 0x9 and par != 0) {
                ch.sample_offset_mem = par;
            }
            if (period != 0) {
                if (is_tone_porta) {
                    ch.target_period = period;
                } else {
                    ch.period = period;
                    ch.vib_pos = 0;
                    const start_byte: u64 = if (eff == 0x9) (@as(u64, ch.sample_offset_mem) << 8) else 0;
                    ch.pos_fp = start_byte << 32;
                    ch.active = (ch.sample_idx >= 1 and ch.sample_idx <= 31 and start_byte < self.samples[ch.sample_idx - 1].data.len);
                    ch.step_fp = periodToStepFp(ch.period);
                }
            } else if (ch.period != 0) {
                // Snap back from any previous row's vibrato detune
                ch.step_fp = periodToStepFp(ch.period);
            }

            // Row-0 effects
            switch (eff) {
                0x3 => {
                    if (par != 0) ch.porta_speed = par;
                },
                0x4 => {
                    if ((par & 0xF0) != 0) ch.vib_param = (ch.vib_param & 0x0F) | (par & 0xF0);
                    if ((par & 0x0F) != 0) ch.vib_param = (ch.vib_param & 0xF0) | (par & 0x0F);
                },
                0xB => {
                    self.next_song_pos = par;
                },
                0xC => {
                    ch.volume = @min(@as(i16, 64), @as(i16, par));
                },
                0xE => {
                    const sub = par >> 4;
                    const val: i16 = par & 0x0F;
                    if (sub == 0xA) {
                        ch.volume = @min(@as(i16, 64), ch.volume + val);
                    } else if (sub == 0xB) {
                        ch.volume = @max(@as(i16, 0), ch.volume - val);
                    }
                },
                0xF => {
                    if (par == 0) {
                        // ProTracker / P60A `F00`: halt pattern sequencer while active
                        // looping Paula voices (end-screen ambient drone) play forever.
                        self.halted = true;
                    } else if (par <= 31) {
                        self.speed = par;
                    }
                },
                else => {},
            }
        }
    }

    fn processTickEffects(self: *ModPlayer) void {
        for (0..4) |ch_idx| {
            var ch = &self.channels[ch_idx];
            switch (ch.effect) {
                0x1 => {
                    ch.period = @max(@as(u16, 113), ch.period -| ch.param);
                    ch.step_fp = periodToStepFp(ch.period);
                },
                0x2 => {
                    ch.period = @min(@as(u16, 856), ch.period +| ch.param);
                    ch.step_fp = periodToStepFp(ch.period);
                },
                0x3 => {
                    if (ch.target_period != 0 and ch.period != 0) {
                        if (ch.period < ch.target_period) {
                            ch.period = @min(ch.target_period, ch.period +| ch.porta_speed);
                        } else if (ch.period > ch.target_period) {
                            ch.period = @max(ch.target_period, ch.period -| ch.porta_speed);
                        }
                        ch.step_fp = periodToStepFp(ch.period);
                    }
                },
                0x4 => {
                    if (ch.period != 0) {
                        const speed = ch.vib_param >> 4;
                        const depth: i32 = ch.vib_param & 0x0F;
                        const pos = ch.vib_pos & 63;
                        const sine: i32 = VIBRATO_SINE[pos & 31];
                        const delta: i32 = (sine * depth) >> 7;
                        const eff_period: i32 = if (pos < 32)
                            @as(i32, ch.period) + delta
                        else
                            @as(i32, ch.period) - delta;
                        ch.step_fp = periodToStepFp(@intCast(std.math.clamp(eff_period, 113, 856)));
                        ch.vib_pos +%= speed;
                    }
                },
                0xA => {
                    const up: i16 = ch.param >> 4;
                    const down: i16 = ch.param & 0x0F;
                    if (up > 0) {
                        ch.volume = @min(@as(i16, 64), ch.volume + up);
                    } else {
                        ch.volume = @max(@as(i16, 0), ch.volume - down);
                    }
                },
                0xE => {
                    const sub = ch.param >> 4;
                    const val = ch.param & 0x0F;
                    if (sub == 0x9 and val > 0 and (self.tick % val) == 0) {
                        ch.pos_fp = 0;
                        ch.active = (ch.sample_idx >= 1 and ch.sample_idx <= 31 and self.samples[ch.sample_idx - 1].data.len > 0);
                    }
                },
                else => {},
            }
        }
    }

    fn mixChunk(self: *ModPlayer, out_stereo: []i16) void {
        const frames = out_stereo.len / 2;
        for (0..frames) |f| {
            var left: i32 = 0;
            var right: i32 = 0;

            // Amiga Paula stereo layout: ch 0 & 3 Left, ch 1 & 2 Right (with 25% stereo crossfeed)
            for (0..4) |ch_idx| {
                var ch = &self.channels[ch_idx];
                if (!ch.active or ch.sample_idx == 0 or ch.step_fp == 0) continue;

                const smp = &self.samples[ch.sample_idx - 1];
                const end_limit: usize = if (smp.has_loop) smp.loop_start + smp.loop_len else smp.data.len;
                const idx: usize = @intCast(ch.pos_fp >> 32);
                if (idx >= smp.data.len) {
                    ch.active = false;
                    continue;
                }

                // 4-tap Catmull-Rom cubic spline interpolation (matches xmp quality)
                const i_m1: usize = if (idx > 0)
                    (if (smp.has_loop and idx == smp.loop_start) end_limit - 1 else idx - 1)
                else if (smp.has_loop and smp.loop_start == 0)
                    end_limit - 1
                else
                    0;
                const i_p1: usize = if (idx + 1 < end_limit)
                    idx + 1
                else if (smp.has_loop)
                    smp.loop_start
                else
                    end_limit - 1;
                const i_p2: usize = if (i_p1 + 1 < end_limit)
                    i_p1 + 1
                else if (smp.has_loop)
                    smp.loop_start
                else
                    end_limit - 1;

                const ym1: f32 = @floatFromInt(smp.data[i_m1]);
                const y0: f32 = @floatFromInt(smp.data[idx]);
                const y1: f32 = @floatFromInt(smp.data[i_p1]);
                const y2: f32 = @floatFromInt(smp.data[i_p2]);
                const t: f32 = @as(f32, @floatFromInt(ch.pos_fp & 0xFFFF_FFFF)) * (1.0 / 4294967296.0);

                // Catmull-Rom spline evaluation
                const c0 = y0;
                const c1 = 0.5 * (y1 - ym1);
                const c2 = ym1 - 2.5 * y0 + 2.0 * y1 - 0.5 * y2;
                const c3 = 0.5 * (y2 - ym1) + 1.5 * (y0 - y1);
                const interp_f = ((c3 * t + c2) * t + c1) * t + c0;
                const sample_val: i32 = @intFromFloat(interp_f * @as(f32, @floatFromInt(ch.volume))); // ~[-8192..+8192]

                // Amiga Paula LRRL stereo layout with xmp-style ~50% stereo separation
                if (ch_idx == 0 or ch_idx == 3) {
                    left += (sample_val * 3) >> 2;
                    right += sample_val >> 2;
                } else {
                    right += (sample_val * 3) >> 2;
                    left += sample_val >> 2;
                }

                ch.pos_fp += ch.step_fp;
                const new_idx: usize = @intCast(ch.pos_fp >> 32);
                if (smp.has_loop) {
                    if (new_idx >= end_limit) {
                        const overshoot = new_idx - end_limit;
                        const wrapped = smp.loop_start + (overshoot % smp.loop_len);
                        ch.pos_fp = (@as(u64, wrapped) << 32) | (ch.pos_fp & 0xFFFF_FFFF);
                    }
                } else if (new_idx >= smp.data.len) {
                    ch.active = false;
                }
            }

            // Scale cleanly to 16-bit PCM with headroom
            out_stereo[f * 2] = @intCast(std.math.clamp(left * 2, -32767, 32767));
            out_stereo[f * 2 + 1] = @intCast(std.math.clamp(right * 2, -32767, 32767));
        }
    }
};

inline fn periodToStepFp(period: u16) u64 {
    if (period == 0) return 0;
    // Paula AUDxPER counts PAL color-clock (3.5468946 MHz) ticks per 8-bit sample:
    // e.g., C-2 (period 428) = 3546894.6 / 428 = 8287.14 Hz.
    const hz = PAULA_PAL_CLOCK / @as(f64, @floatFromInt(period));
    const step = hz / @as(f64, @floatFromInt(SAMPLE_RATE));
    return @intFromFloat(step * 4294967296.0);
}

test "ModPlayer loads real Nexus 7 module with exact Paula pitch and seek speed" {
    var mp = ModPlayer.init();
    try std.testing.expectEqual(@as(u8, 40), mp.song_len);
    try std.testing.expectEqual(@as(usize, 39), mp.num_pats);
    try std.testing.expectEqual(@as(u8, 8), mp.speed);

    // Verify exact Amiga PAL Paula frequency for C-2 (period 428 -> ~8287.14 Hz)
    const c2_step = periodToStepFp(428);
    const c2_hz = (@as(f64, @floatFromInt(c2_step)) / 4294967296.0) * @as(f64, @floatFromInt(SAMPLE_RATE));
    try std.testing.expect(c2_hz > 8280.0 and c2_hz < 8295.0);

    // Verify seek() restores speed=7 for Part 2+ ($05:00 onwards) and Part 6 ($0C:22)
    mp.seek(0x0c, 0x22);
    try std.testing.expectEqual(@as(u8, 7), mp.speed);
    mp.seek(0x00, 0x00);
    try std.testing.expectEqual(@as(u8, 8), mp.speed);

    var pcm: [SAMPLES_PER_TICK * 2 * 10]i16 = undefined;
    mp.renderStereoI16(&pcm);

    var peak: i32 = 0;
    for (pcm) |s| {
        const a: i32 = @abs(s);
        if (a > peak) peak = a;
    }
    try std.testing.expect(peak > 100);
}
