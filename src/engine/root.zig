pub const fixed = @import("fixed.zig");
pub const mod_player = @import("mod_player.zig");
pub const part01_intro = @import("part01_intro.zig");
pub const part02_voxel = @import("part02_voxel.zig");
pub const part03_title = @import("part03_title.zig");
pub const part04_sphere = @import("part04_sphere.zig");
pub const part05_gouraud = @import("part05_gouraud.zig");
pub const part06_crack = @import("part06_crack.zig");
pub const part07_beams = @import("part07_beams.zig");
pub const part08_void = @import("part08_void.zig");
pub const part09_warper = @import("part09_warper.zig");
pub const part10_flash = @import("part10_flash.zig");
pub const part11_morph = @import("part11_morph.zig");
pub const part12_plasma = @import("part12_plasma.zig");
pub const part13_scroller = @import("part13_scroller.zig");
pub const part14_end = @import("part14_end.zig");
pub const demo = @import("demo.zig");

pub const DemoEngine = demo.DemoEngine;
pub const ActiveStage = demo.ActiveStage;
pub const ModPlayer = mod_player.ModPlayer;
pub const NATIVE_W = demo.NATIVE_W;
pub const NATIVE_H = demo.NATIVE_H;
pub const PAL_VBL_HZ = demo.PAL_VBL_HZ;
pub const AUDIO_SAMPLE_RATE = mod_player.SAMPLE_RATE;
pub const AUDIO_SAMPLES_PER_VBL = mod_player.SAMPLES_PER_TICK;

test {
    @import("std").testing.refAllDecls(@This());
}
