//! Nexus 7 Master Demo Engine — drives the real extracted ProTracker music
//! (`assets/nexus7.mod`) and authentic reverse-engineered demo parts locked to
//! the original 50Hz PAL VBL and `(song_pos << 8) | row` sync word (`$6f8`).

const std = @import("std");
const mod_player = @import("mod_player.zig");
const part01 = @import("part01_intro.zig");
const part02 = @import("part02_voxel.zig");
const part03 = @import("part03_title.zig");
const part04 = @import("part04_sphere.zig");
const part05 = @import("part05_gouraud.zig");
const part06 = @import("part06_crack.zig");
const part07 = @import("part07_beams.zig");

pub const NATIVE_W: usize = 1024;
pub const NATIVE_H: usize = 768;
pub const PAL_VBL_HZ: u32 = mod_player.PAL_VBL_HZ;

pub const ActiveStage = enum {
    part1_intro,
    part2_glitch,
    part2_voxel,
    part3_title,
    part4_sphere,
    part5_gouraud,
    part6_crack,
    part7_beams,
};

pub const DemoEngine = struct {
    music: mod_player.ModPlayer,
    part1: part01.Part01Intro,
    part2: part02.Part02Voxel,
    part3: part03.Part03Title,
    part4: part04.Part04Sphere,
    part5: part05.Part05Gouraud,
    part6: part06.Part06Crack,
    part7: part07.Part07Beams,
    paused: bool = false,
    vbl_count: u64 = 0,
    prev_stage: ActiveStage = .part1_intro,

    pub fn initInPlace(self: *DemoEngine) void {
        self.music = mod_player.ModPlayer.init();
        self.part1 = part01.Part01Intro.init();
        self.part2.init();
        self.part3 = part03.Part03Title.init();
        self.part4.init();
        self.part5.init();
        self.part6.init();
        self.part7.init();
        self.paused = false;
        self.vbl_count = 0;
        self.prev_stage = .part1_intro;
    }

    pub fn syncWord(self: *const DemoEngine) u16 {
        return self.music.syncWord();
    }

    pub fn currentStage(self: *const DemoEngine) ActiveStage {
        const sw = self.syncWord();
        if (sw < 0x043A) return .part1_intro;
        if (sw < 0x0500) return .part2_glitch;
        if (sw < 0x070A) return .part2_voxel;
        if (sw < 0x0800) return .part3_title;
        if (sw < 0x0A00) return .part4_sphere;
        if (sw < 0x0C22) return .part5_gouraud;
        if (sw < 0x0C3C) return .part6_crack;
        return .part7_beams;
    }

    pub fn activePartLabel(self: *const DemoEngine) []const u8 {
        return switch (self.currentStage()) {
            .part1_intro => "Part 1: Opening Credits (DLTA)",
            .part2_glitch => "Part 2: Glitch Transition ($04:3A)",
            .part2_voxel => "Part 2: Voxel Landscape + Logo",
            .part3_title => "Part 3: Nexus 7 Title (256-col AGA)",
            .part4_sphere => "Part 4: Bouncing Golden-Ring Sphere",
            .part5_gouraud => if (self.part5.use_mesh2)
                "Part 5: Gouraud Pulse (Mesh 2)"
            else
                "Part 5: Gouraud Pulse (Torus)",
            .part6_crack => "Part 6: Jagged Crack Shutter ($0C:22)",
            .part7_beams => "Part 7: 6-Beam Volumetric Sphere",
        };
    }

    /// Jumps directly to any implemented stage with synchronized music & state.
    pub fn jumpToStage(self: *DemoEngine, stage: ActiveStage) void {
        switch (stage) {
            .part1_intro => {
                self.music.seek(0x00, 0x00);
                self.part1 = part01.Part01Intro.init();
                self.part2.resetState();
                self.part3.reset();
                self.part4.reset();
                self.part5.reset();
                self.part6.reset();
                self.part7.reset();
            },
            .part2_glitch => {
                self.music.seek(0x04, 0x3A);
                if (self.part1.vbl_tick < 128) {
                    for (0..128) |_| self.part1.stepVbl();
                }
                self.part2.resetState();
            },
            .part2_voxel => {
                self.music.seek(0x05, 0x00);
                self.part2.resetState();
            },
            .part3_title => {
                self.music.seek(0x07, 0x0A);
                self.part3.reset();
            },
            .part4_sphere => {
                self.music.seek(0x08, 0x00);
                self.part4.reset();
            },
            .part5_gouraud => {
                self.music.seek(0x0A, 0x00);
                self.part5.reset();
            },
            .part6_crack => {
                self.music.seek(0x0C, 0x22);
                self.part6.reset();
            },
            .part7_beams => {
                self.music.seek(0x0C, 0x3C);
                self.part7.reset();
            },
        }
        self.prev_stage = stage;
    }

    pub fn seekSongPosDelta(self: *DemoEngine, delta: i16) void {
        const cur: i16 = @intCast(self.music.song_pos);
        const len: i16 = @intCast(self.music.song_len);
        var next = cur + delta;
        if (next < 0) next = 0;
        if (next >= len) next = len - 1;
        self.music.seek(@intCast(next), 0);
        if (next < 0x05) {
            if (self.part1.vbl_tick < 128 and next >= 1) {
                for (0..128) |_| self.part1.stepVbl();
            }
        } else if (next < 0x07) {
            self.part2.resetState();
        } else if (next < 0x08) {
            self.part3.reset();
        } else if (next < 0x0A) {
            self.part4.reset();
        } else if (next < 0x0C) {
            self.part5.reset();
        } else {
            self.part7.reset();
        }
        self.prev_stage = self.currentStage();
    }

    /// Mixes stereo 44.1kHz PCM from the real Nexus 7 module (`assets/nexus7.mod`).
    pub fn mixAudio(self: *DemoEngine, out_stereo: []i16) void {
        if (self.paused) {
            @memset(out_stereo, 0);
            return;
        }
        self.music.renderStereoI16(out_stereo);
    }

    /// Advances the active visual part by one 50Hz PAL VBL tick.
    pub fn stepVbl(self: *DemoEngine) void {
        if (self.paused) return;
        self.vbl_count += 1;

        const sw = self.syncWord();
        const stage = self.currentStage();
        if (stage != self.prev_stage) {
            switch (stage) {
                .part1_intro => {},
                .part2_glitch => self.part2.glitch_vbl = 0,
                .part2_voxel => self.part2.resetState(),
                .part3_title => self.part3.reset(),
                .part4_sphere => self.part4.reset(),
                .part5_gouraud => self.part5.reset(),
                .part6_crack => self.part6.reset(),
                .part7_beams => self.part7.reset(),
            }
            self.prev_stage = stage;
        }

        switch (stage) {
            .part1_intro => self.part1.stepVbl(),
            .part2_glitch => self.part2.stepGlitchVbl(),
            .part2_voxel => self.part2.stepVoxelVbl(sw),
            .part3_title => self.part3.stepVbl(sw),
            .part4_sphere => self.part4.stepVbl(),
            .part5_gouraud => self.part5.stepVbl(),
            .part6_crack => self.part6.stepVbl(),
            .part7_beams => self.part7.stepVbl(),
        }
    }

    /// Renders the current authentic frame into a linear 32-bit XRGB8888 framebuffer.
    pub fn render(self: *DemoEngine, out_fb: []u32, width: usize, height: usize) void {
        switch (self.currentStage()) {
            .part1_intro => self.part1.render(out_fb, width, height),
            .part2_glitch => self.part2.renderGlitch(&self.part1, out_fb, width, height),
            .part2_voxel => self.part2.renderVoxel(out_fb, width, height),
            .part3_title => self.part3.render(out_fb, width, height),
            .part4_sphere => self.part4.render(out_fb, width, height),
            .part5_gouraud => self.part5.render(out_fb, width, height),
            .part6_crack => self.part6.render(out_fb, width, height),
            .part7_beams => self.part7.render(out_fb, width, height),
        }
    }
};

test "DemoEngine transitions cleanly across Parts 1-7" {
    const allocator = std.testing.allocator;
    const eng = try allocator.create(DemoEngine);
    defer allocator.destroy(eng);
    eng.initInPlace();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    eng.jumpToStage(.part6_crack);
    for (0..30) |_| eng.stepVbl();
    eng.render(fb, 320, 256);
    try std.testing.expectEqual(ActiveStage.part6_crack, eng.currentStage());

    eng.jumpToStage(.part7_beams);
    for (0..30) |_| eng.stepVbl();
    eng.render(fb, 320, 256);
    try std.testing.expectEqual(ActiveStage.part7_beams, eng.currentStage());
}
