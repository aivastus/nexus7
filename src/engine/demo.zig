//! Nexus 7 Master Demo Engine — drives the real extracted ProTracker music
//! (`assets/nexus7.mod`) and all 14 authentic reverse-engineered demo parts
//! locked to the original 50Hz PAL VBL and `(song_pos << 8) | row` sync word (`$6f8`).

const std = @import("std");
const mod_player = @import("mod_player.zig");
const part01 = @import("part01_intro.zig");
const part02 = @import("part02_voxel.zig");
const part03 = @import("part03_title.zig");
const part04 = @import("part04_sphere.zig");
const part05 = @import("part05_gouraud.zig");
const part06 = @import("part06_crack.zig");
const part07 = @import("part07_beams.zig");
const part08 = @import("part08_void.zig");
const part09 = @import("part09_warper.zig");
const part10 = @import("part10_flash.zig");
const part11 = @import("part11_morph.zig");
const part12 = @import("part12_plasma.zig");
const part13 = @import("part13_scroller.zig");
const part14 = @import("part14_end.zig");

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
    part8_void,
    part9_warper,
    part10_flash,
    part11_morph,
    part12_plasma,
    part13_scroller,
    part14_fly,
    part14_end,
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
    part8: part08.Part08Void,
    part9: part09.Part09Warper,
    part10: part10.Part10Flash,
    part11: part11.Part11Morph,
    part12: part12.Part12Plasma,
    part13: part13.Part13Scroller,
    part14: part14.Part14End,
    paused: bool = false,
    end_reached: bool = false,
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
        self.part8.init();
        self.part9.init();
        self.part10 = part10.Part10Flash.init();
        self.part11.init();
        self.part12.init();
        self.part13.init();
        self.part14.init();
        self.paused = false;
        self.end_reached = false;
        self.vbl_count = 0;
        self.prev_stage = .part1_intro;
    }

    pub fn syncWord(self: *const DemoEngine) u16 {
        return self.music.syncWord();
    }

    /// Exact master sequencer music-sync handoffs from `artifact/nexus7.exe` (`0x15a..0x402`).
    pub fn currentStage(self: *const DemoEngine) ActiveStage {
        if (self.end_reached) return .part14_end;
        const sw = self.syncWord();
        if (sw < 0x043A) return .part1_intro;
        if (sw < 0x0500) return .part2_glitch;
        if (sw < 0x070A) return .part2_voxel;
        if (sw < 0x0800) return .part3_title;
        if (sw < 0x0A00) return .part4_sphere;
        if (sw < 0x0C22) return .part5_gouraud;
        if (sw < 0x0C3C) return .part6_crack;
        if (sw < 0x0F00) return .part7_beams;
        if (sw < 0x1316) return .part8_void;
        if (sw < 0x1800) return .part9_warper;
        if (sw < 0x180C) return .part10_flash;
        if (sw < 0x2000) return .part11_morph;
        if (sw < 0x2400) return .part12_plasma;
        if (sw < 0x272E) return .part13_scroller;
        if (sw < 0x273F) return .part14_fly;
        return .part14_end;
    }

    pub fn activePartLabel(self: *const DemoEngine) []const u8 {
        return switch (self.currentStage()) {
            .part1_intro => "01/18: Opening Credits (DLTA Vortex)",
            .part2_glitch => "02/18: Glitch Collapse ($04:3A)",
            .part2_voxel => "03/18: Voxel Landscape + Logo ($05:00)",
            .part3_title => "04/18: Nexus 7 Title ($07:0A)",
            .part4_sphere => "05/18: Golden-Ring Sphere ($08:00)",
            .part5_gouraud => if (self.part5.use_mesh2)
                "06/18: Gouraud Pulse — Mesh 2 ($0A:00)"
            else
                "06/18: Gouraud Pulse — Torus ($0A:00)",
            .part6_crack => "07/18: Jagged Crack Shutter ($0C:22)",
            .part7_beams => "08/18: Volumetric Light Beams ($0C:3C)",
            .part8_void => if (self.part8.in_phase_b)
                "10/18: USE YOUR PERCEPTION ($12:32)"
            else
                "09/18: SHADE CLUSTER ($0F:00)",
            .part9_warper => "11/18: Bicubic Motion-Blur Warper ($13:16)",
            .part10_flash => "12/18: 3-Beat Title Reveal ($18:00)",
            .part11_morph => if (self.part11.is_sphere_phase)
                "14/18: Celtic Swirl Ball ($1C:3C)"
            else
                "13/18: NATURAL MOTION (3D Lamp) ($18:0C)",
            .part12_plasma => "15/18: PLASMA ZOOM ($20:00)",
            .part13_scroller => "16/18: Raytraced Scroller ($24:00)",
            .part14_fly => "17/18: Flying 3D Triangle ($27:2E)",
            .part14_end => "18/18: End Screen (NEXUS 7 / MCMXCIV)",
        };
    }

    fn resetStage(self: *DemoEngine, stage: ActiveStage) void {
        switch (stage) {
            .part1_intro => {},
            .part2_glitch => self.part2.glitch_vbl = 0,
            .part2_voxel => self.part2.resetState(),
            .part3_title => self.part3.reset(),
            .part4_sphere => self.part4.reset(),
            .part5_gouraud => self.part5.reset(),
            .part6_crack => self.part6.reset(),
            .part7_beams => self.part7.reset(),
            .part8_void => self.part8.reset(),
            .part9_warper => self.part9.reset(),
            .part10_flash => self.part10.reset(),
            .part11_morph => self.part11.reset(),
            .part12_plasma => self.part12.reset(),
            .part13_scroller => self.part13.reset(),
            .part14_fly => self.part14.resetFly(),
            .part14_end => self.part14.reset(),
        }
    }

    /// Jumps directly to any stage with synchronized music & state.
    pub fn jumpToStage(self: *DemoEngine, stage: ActiveStage) void {
        self.end_reached = (stage == .part14_end);
        switch (stage) {
            .part1_intro => {
                self.music.seek(0x00, 0x00);
                self.part1 = part01.Part01Intro.init();
            },
            .part2_glitch => {
                self.music.seek(0x04, 0x3A);
                if (self.part1.vbl_tick < 128) {
                    for (0..128) |_| self.part1.stepVbl();
                }
            },
            .part2_voxel => self.music.seek(0x05, 0x00),
            .part3_title => self.music.seek(0x07, 0x0A),
            .part4_sphere => self.music.seek(0x08, 0x00),
            .part5_gouraud => self.music.seek(0x0A, 0x00),
            .part6_crack => self.music.seek(0x0C, 0x22),
            .part7_beams => self.music.seek(0x0C, 0x3C),
            .part8_void => self.music.seek(0x0F, 0x00),
            .part9_warper => self.music.seek(0x13, 0x16),
            .part10_flash => self.music.seek(0x18, 0x00),
            .part11_morph => self.music.seek(0x18, 0x0C),
            .part12_plasma => self.music.seek(0x20, 0x00),
            .part13_scroller => self.music.seek(0x24, 0x00),
            .part14_fly => self.music.seek(0x27, 0x2E),
            .part14_end => self.music.seek(0x27, 0x3F),
        }
        self.resetStage(stage);
        self.prev_stage = self.currentStage();
    }

    /// Jumps directly to Part 8 Phase B ("USE YOUR PERCEPTION") at `$12:32`.
    pub fn jumpToPerception(self: *DemoEngine) void {
        self.end_reached = false;
        self.music.seek(0x12, 0x32);
        self.part8.reset();
        self.part8.in_phase_b = true;
        self.prev_stage = .part8_void;
    }

    /// Jumps directly to Part 11B (256-color Celtic Swirl Textured Sphere) at `$1C:3C`.
    pub fn jumpToBall(self: *DemoEngine) void {
        self.end_reached = false;
        self.music.seek(0x1C, 0x3C);
        self.part11.reset();
        self.part11.is_sphere_phase = true;
        self.prev_stage = .part11_morph;
    }

    pub fn seekSongPosDelta(self: *DemoEngine, delta: i32) void {
        self.end_reached = false;
        const cur: i32 = self.music.song_pos;
        const len: i32 = self.music.song_len;
        var next = cur + delta;
        if (next < 0) next = 0;
        if (next >= len) next = len - 1;
        self.music.seek(@intCast(next), 0);
        const st = self.currentStage();
        if (st == .part1_intro and self.part1.vbl_tick < 128 and next >= 1) {
            for (0..128) |_| self.part1.stepVbl();
        } else {
            self.resetStage(st);
        }
        self.prev_stage = st;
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
        if (sw >= 0x273F) self.end_reached = true;
        const stage = self.currentStage();
        if (stage != self.prev_stage) {
            self.resetStage(stage);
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
            .part8_void => self.part8.stepVbl(sw),
            .part9_warper => self.part9.stepVbl(sw),
            .part10_flash => self.part10.stepVbl(sw),
            .part11_morph => self.part11.stepVbl(sw),
            .part12_plasma => self.part12.stepVbl(),
            .part13_scroller => self.part13.stepVbl(),
            .part14_fly => self.part14.stepFlyVbl(),
            .part14_end => self.part14.stepVbl(),
        }
    }

    /// Renders the current authentic frame into a linear 32-bit XRGB8888 framebuffer.
    /// Uses `self.prev_stage` (the stage last reset and stepped by `stepVbl()`) so high-refresh
    /// live renders between an async audio callback and the next 50Hz VBL never flash an un-stepped stage.
    pub fn render(self: *DemoEngine, out_fb: []u32, width: usize, height: usize) void {
        switch (self.prev_stage) {
            .part1_intro => self.part1.render(out_fb, width, height),
            .part2_glitch => self.part2.renderGlitch(&self.part1, out_fb, width, height),
            .part2_voxel => self.part2.renderVoxel(out_fb, width, height),
            .part3_title => self.part3.render(out_fb, width, height),
            .part4_sphere => self.part4.render(out_fb, width, height),
            .part5_gouraud => self.part5.render(out_fb, width, height),
            .part6_crack => self.part6.render(out_fb, width, height),
            .part7_beams => self.part7.render(out_fb, width, height),
            .part8_void => self.part8.render(out_fb, width, height),
            .part9_warper => self.part9.render(out_fb, width, height),
            .part10_flash => self.part10.render(out_fb, width, height),
            .part11_morph => self.part11.render(out_fb, width, height),
            .part12_plasma => self.part12.render(out_fb, width, height),
            .part13_scroller => self.part13.render(out_fb, width, height),
            .part14_fly => self.part14.renderFly(out_fb, width, height),
            .part14_end => self.part14.render(out_fb, width, height),
        }
    }
};

test "DemoEngine transitions cleanly across all 18 stages of Nexus 7" {
    const allocator = std.testing.allocator;
    const eng = try allocator.create(DemoEngine);
    defer allocator.destroy(eng);
    eng.initInPlace();

    const fb = try allocator.alloc(u32, 320 * 256);
    defer allocator.free(fb);

    const stages = [_]ActiveStage{
        .part1_intro,   .part2_glitch,    .part2_voxel,  .part3_title,
        .part4_sphere,  .part5_gouraud,   .part6_crack,  .part7_beams,
        .part8_void,    .part9_warper,    .part10_flash, .part11_morph,
        .part12_plasma, .part13_scroller, .part14_fly,   .part14_end,
    };

    for (stages) |st| {
        eng.jumpToStage(st);
        try std.testing.expectEqual(st, eng.currentStage());
        for (0..5) |_| eng.stepVbl();
        eng.render(fb, 320, 256);
    }
}
