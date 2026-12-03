const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    // Shared, OS-independent Nexus 7 engine (embeds real extracted assets from artifact/nexus7.exe)
    const engine_mod = createEngineModule(b, target, optimize);

    const exe_mod = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
        .imports = &.{
            .{ .name = "engine", .module = engine_mod },
        },
        .link_libc = true,
    });
    configurePlatformLink(b, exe_mod, target, optimize);

    const exe = b.addExecutable(.{
        .name = "nexus7",
        .root_module = exe_mod,
    });
    b.installArtifact(exe);

    // `zig build run` — launches the native macOS SDL3 port with real music & Part 1
    const run_step = b.step("run", "Run the native Nexus 7 port (macOS SDL3 + real MOD audio)");
    const run_cmd = b.addRunArtifact(exe);
    run_cmd.step.dependOn(b.getInstallStep());
    run_cmd.addPassthruArgs();
    run_step.dependOn(&run_cmd.step);

    // `zig build netbsd` — zero-sysroot cross-compile for iPad 2 (Apple A5: Cortex-A9 + NEON)
    const netbsd_target = b.resolveTargetQuery(.{
        .cpu_arch = .arm,
        .os_tag = .netbsd,
        .abi = .eabihf,
        .cpu_model = .{ .explicit = &std.Target.arm.cpu.cortex_a9 },
        .cpu_features_add = std.Target.arm.featureSet(&.{.neon}),
    });
    const netbsd_optimize = if (optimize == .debug) .fast else optimize;

    const netbsd_engine_mod = createEngineModule(b, netbsd_target, netbsd_optimize);
    const netbsd_exe_mod = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = netbsd_target,
        .optimize = netbsd_optimize,
        .imports = &.{
            .{ .name = "engine", .module = netbsd_engine_mod },
        },
        .link_libc = true,
    });

    const netbsd_exe = b.addExecutable(.{
        .name = "nexus7-netbsd-earmv7hf",
        .root_module = netbsd_exe_mod,
    });
    const install_netbsd = b.addInstallArtifact(netbsd_exe, .{});
    const netbsd_step = b.step("netbsd", "Cross-compile for NetBSD/earmv7hf (iPad 2 / Apple A5 Cortex-A9+NEON)");
    netbsd_step.dependOn(&install_netbsd.step);

    // `zig build test` — unit tests for extracted assets, MOD mixer, Part 1, and NetBSD wscons ioctls
    const engine_tests = b.addTest(.{
        .root_module = createEngineModule(b, target, optimize),
    });
    const run_engine_tests = b.addRunArtifact(engine_tests);

    const wscons_tests = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/platform/netbsd_wscons.zig"),
            .target = target,
            .optimize = optimize,
            .link_libc = true,
        }),
    });
    const run_wscons_tests = b.addRunArtifact(wscons_tests);

    const test_step = b.step("test", "Run engine and platform unit tests");
    test_step.dependOn(&run_engine_tests.step);
    test_step.dependOn(&run_wscons_tests.step);
}

fn createEngineModule(
    b: *std.Build,
    target: std.Build.ResolvedTarget,
    optimize: std.builtin.Optimize,
) *std.Build.Module {
    const mod = b.createModule(.{
        .root_source_file = b.path("src/engine/root.zig"),
        .target = target,
        .optimize = optimize,
    });

    // Real binary assets extracted from artifact/nexus7.exe via tools/extract_nexus7.py
    const asset_files = .{
        .{ "nexus7.mod", "assets/nexus7.mod" },
        .{ "sin_lut.bin", "assets/sin_lut.bin" },
        .{ "part01_init.bin", "assets/part01_init.bin" },
        .{ "part01_dlta.bin", "assets/part01_dlta.bin" },
        .{ "part01_font.bin", "assets/part01_font.bin" },
        .{ "part01_fade_curve.bin", "assets/part01_fade_curve.bin" },
        .{ "part01_palettes.bin", "assets/part01_palettes.bin" },
        .{ "part02_voxel_map.bin", "assets/part02_voxel_map.bin" },
        .{ "part02_logo.bin", "assets/part02_logo.bin" },
        .{ "part02_sin4k.bin", "assets/part02_sin4k.bin" },
        .{ "part02_palette.bin", "assets/part02_palette.bin" },
        .{ "part03_title_pixels.bin", "assets/part03_title_pixels.bin" },
        .{ "part03_palette.bin", "assets/part03_palette.bin" },
        .{ "part04_bg.bin", "assets/part04_bg.bin" },
        .{ "part04_sphere_shade.bin", "assets/part04_sphere_shade.bin" },
        .{ "part04_palette.bin", "assets/part04_palette.bin" },
        .{ "part05_mesh1_verts.bin", "assets/part05_mesh1_verts.bin" },
        .{ "part05_mesh1_faces.bin", "assets/part05_mesh1_faces.bin" },
        .{ "part05_mesh2_verts.bin", "assets/part05_mesh2_verts.bin" },
        .{ "part05_mesh2_faces.bin", "assets/part05_mesh2_faces.bin" },
        .{ "part05_palette.bin", "assets/part05_palette.bin" },
        .{ "part05_sprites.bin", "assets/part05_sprites.bin" },
        .{ "part06_palette.bin", "assets/part06_palette.bin" },
        .{ "part07_palette.bin", "assets/part07_palette.bin" },
        .{ "part08_palettes.bin", "assets/part08_palettes.bin" },
        .{ "part08_bg.bin", "assets/part08_bg.bin" },
        .{ "part08_caption.bin", "assets/part08_caption.bin" },
        .{ "part08_phaseb_font.bin", "assets/part08_phaseb_font.bin" },
        .{ "part08_phaseb_widths.bin", "assets/part08_phaseb_widths.bin" },
        .{ "part09_texture.bin", "assets/part09_texture.bin" },
        .{ "part09_sprites.bin", "assets/part09_sprites.bin" },
        .{ "part10_center.bin", "assets/part10_center.bin" },
        .{ "part10_top.bin", "assets/part10_top.bin" },
        .{ "part10_bot.bin", "assets/part10_bot.bin" },
        .{ "part10_palettes.bin", "assets/part10_palettes.bin" },
        .{ "part11a_palette.bin", "assets/part11a_palette.bin" },
        .{ "part11a_data.bin", "assets/part11a_data.bin" },
        .{ "part11b_texture.bin", "assets/part11b_texture.bin" },
        .{ "part11b_bg.bin", "assets/part11b_bg.bin" },
        .{ "part11b_palettes.bin", "assets/part11b_palettes.bin" },
        .{ "part11b_sphere.bin", "assets/part11b_sphere.bin" },
        .{ "part11b_uv.bin", "assets/part11b_uv.bin" },
        .{ "part11b_env.bin", "assets/part11b_env.bin" },
        .{ "part12_ramps.bin", "assets/part12_ramps.bin" },
        .{ "part12_sprites.bin", "assets/part12_sprites.bin" },
        .{ "part13_palette.bin", "assets/part13_palette.bin" },
        .{ "part13_frames.bin", "assets/part13_frames.bin" },
        .{ "part13_vfont.bin", "assets/part13_vfont.bin" },
        .{ "part13_widths.bin", "assets/part13_widths.bin" },
        .{ "part13_scrolltext.bin", "assets/part13_scrolltext.bin" },
        .{ "part14_font.bin", "assets/part14_font.bin" },
        .{ "part14_widths.bin", "assets/part14_widths.bin" },
        .{ "part14_palette.bin", "assets/part14_palette.bin" },
        .{ "part14_triangle.bin", "assets/part14_triangle.bin" },
        .{ "part14_fly_ramp.bin", "assets/part14_fly_ramp.bin" },
        .{ "part14_fly_verts.bin", "assets/part14_fly_verts.bin" },
    };
    inline for (asset_files) |entry| {
        mod.addAnonymousImport(entry[0], .{
            .root_source_file = b.path(entry[1]),
        });
    }
    return mod;
}

fn configurePlatformLink(
    b: *std.Build,
    mod: *std.Build.Module,
    target: std.Build.ResolvedTarget,
    optimize: std.builtin.Optimize,
) void {
    switch (target.result.os.tag) {
        .macos => {
            const sdl_c = b.addTranslateC(.{
                .root_source_file = b.path("src/platform/sdl3_shim.h"),
                .target = target,
                .optimize = optimize,
            });
            sdl_c.addIncludePath(.{ .cwd_relative = "/opt/homebrew/include" });
            sdl_c.addIncludePath(.{ .cwd_relative = "/usr/local/include" });
            mod.addImport("sdl3", sdl_c.createModule());

            mod.addLibraryPath(.{ .cwd_relative = "/opt/homebrew/lib" });
            mod.addRPath(.{ .cwd_relative = "/opt/homebrew/lib" });
            mod.addLibraryPath(.{ .cwd_relative = "/usr/local/lib" });
            mod.linkSystemLibrary("SDL3", .{});
        },
        .linux => {
            const sdl_c = b.addTranslateC(.{
                .root_source_file = b.path("src/platform/sdl3_shim.h"),
                .target = target,
                .optimize = optimize,
            });
            mod.addImport("sdl3", sdl_c.createModule());
            mod.linkSystemLibrary("SDL3", .{});
        },
        .netbsd => {
            // Zero-sysroot: pure-Zig wscons + /dev/audio ioctl definitions + NetBSD libc stubs.
        },
        else => {},
    }
}
