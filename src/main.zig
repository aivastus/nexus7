//! Nexus 7 (Andromeda, 1994) — Native Reverse-Engineered Zig Port
//!
//! Driven directly by real assets extracted from `artifact/nexus7.exe` via
//! `tools/extract_nexus7.py` (zero invented artwork or procedural placeholders):
//!   - macOS (Apple Silicon / Intel) via SDL3 video + real MOD audio (`zig build run`)
//!   - NetBSD/earmv7hf (iPad 2 / Apple A5 Cortex-A9 + NEON) via `wscons` (`zig build netbsd`)
//!   - Headless verification/benchmark mode (`--headless --frames=250`)

const std = @import("std");
const builtin = @import("builtin");
const engine = @import("engine");

const Config = struct {
    max_frames: ?u64 = null,
    headless: bool = false,
    dump_raw: bool = false,
    render_w: usize = 1440,
    render_h: usize = 1080,
    end_hold_vbls: u64 = 500, // 10s of End Screen at 50Hz PAL
    audio_out: ?[:0]const u8 = null,
    no_audio: bool = false,
    start_stage: engine.ActiveStage = .part1_intro,
    start_perception: bool = false,
    start_ball: bool = false,
    fb_device: [:0]const u8 = "/dev/ttyE0",
};

pub fn main(init: std.process.Init) !void {
    const gpa = init.gpa;
    const arena = init.arena.allocator();
    const io = init.io;

    const args = try init.minimal.args.toSlice(arena);
    const cfg = try parseArgs(args);

    if (cfg.dump_raw) {
        try runRawDump(gpa, cfg);
        return;
    }

    if (cfg.headless) {
        try runHeadlessBenchmark(gpa, io, cfg);
        return;
    }

    switch (builtin.os.tag) {
        .macos, .linux => try runDesktopSdl3(gpa, io, cfg),
        .netbsd => try runNetbsdWscons(gpa, io, cfg),
        else => {
            std.log.warn("No interactive display backend for {s}; running headless benchmark.", .{@tagName(builtin.os.tag)});
            try runHeadlessBenchmark(gpa, io, cfg);
        },
    }
}

fn parseArgs(args: []const [:0]const u8) !Config {
    var cfg: Config = .{};
    for (args[1..]) |arg| {
        if (std.mem.eql(u8, arg, "--headless")) {
            cfg.headless = true;
        } else if (std.mem.eql(u8, arg, "--dump-raw")) {
            cfg.dump_raw = true;
        } else if (std.mem.startsWith(u8, arg, "--width=")) {
            cfg.render_w = try std.fmt.parseInt(usize, arg["--width=".len..], 10);
        } else if (std.mem.startsWith(u8, arg, "--height=")) {
            cfg.render_h = try std.fmt.parseInt(usize, arg["--height=".len..], 10);
        } else if (std.mem.startsWith(u8, arg, "--end-hold=")) {
            cfg.end_hold_vbls = try std.fmt.parseInt(u64, arg["--end-hold=".len..], 10);
        } else if (std.mem.startsWith(u8, arg, "--audio-out=")) {
            cfg.audio_out = arg["--audio-out=".len..];
        } else if (std.mem.eql(u8, arg, "--no-audio")) {
            cfg.no_audio = true;
        } else if (std.mem.eql(u8, arg, "--part=1")) {
            cfg.start_stage = .part1_intro;
        } else if (std.mem.eql(u8, arg, "--part=2") or std.mem.eql(u8, arg, "--voxel")) {
            cfg.start_stage = .part2_voxel;
        } else if (std.mem.eql(u8, arg, "--part=3") or std.mem.eql(u8, arg, "--title")) {
            cfg.start_stage = .part3_title;
        } else if (std.mem.eql(u8, arg, "--part=4") or std.mem.eql(u8, arg, "--sphere")) {
            cfg.start_stage = .part4_sphere;
        } else if (std.mem.eql(u8, arg, "--part=5") or std.mem.eql(u8, arg, "--gouraud")) {
            cfg.start_stage = .part5_gouraud;
        } else if (std.mem.eql(u8, arg, "--part=6") or std.mem.eql(u8, arg, "--crack")) {
            cfg.start_stage = .part6_crack;
        } else if (std.mem.eql(u8, arg, "--part=7") or std.mem.eql(u8, arg, "--beams")) {
            cfg.start_stage = .part7_beams;
        } else if (std.mem.eql(u8, arg, "--part=8") or std.mem.eql(u8, arg, "--void")) {
            cfg.start_stage = .part8_void;
        } else if (std.mem.eql(u8, arg, "--perception")) {
            cfg.start_stage = .part8_void;
            cfg.start_perception = true;
        } else if (std.mem.eql(u8, arg, "--part=9") or std.mem.eql(u8, arg, "--warper")) {
            cfg.start_stage = .part9_warper;
        } else if (std.mem.eql(u8, arg, "--part=10") or std.mem.eql(u8, arg, "--flash")) {
            cfg.start_stage = .part10_flash;
        } else if (std.mem.eql(u8, arg, "--part=11") or std.mem.eql(u8, arg, "--morph")) {
            cfg.start_stage = .part11_morph;
        } else if (std.mem.eql(u8, arg, "--ball")) {
            cfg.start_stage = .part11_morph;
            cfg.start_ball = true;
        } else if (std.mem.eql(u8, arg, "--part=12") or std.mem.eql(u8, arg, "--plasma")) {
            cfg.start_stage = .part12_plasma;
        } else if (std.mem.eql(u8, arg, "--part=13") or std.mem.eql(u8, arg, "--scroller")) {
            cfg.start_stage = .part13_scroller;
        } else if (std.mem.eql(u8, arg, "--fly")) {
            cfg.start_stage = .part14_fly;
        } else if (std.mem.eql(u8, arg, "--part=14") or std.mem.eql(u8, arg, "--end")) {
            cfg.start_stage = .part14_end;
        } else if (std.mem.eql(u8, arg, "--glitch")) {
            cfg.start_stage = .part2_glitch;
        } else if (std.mem.startsWith(u8, arg, "--frames=")) {
            cfg.max_frames = try std.fmt.parseInt(u64, arg["--frames=".len..], 10);
        } else if (std.mem.startsWith(u8, arg, "--fb=")) {
            cfg.fb_device = arg["--fb=".len..];
        } else if (std.mem.eql(u8, arg, "--help") or std.mem.eql(u8, arg, "-h")) {
            printUsage();
            std.process.exit(0);
        }
    }
    return cfg;
}

fn printUsage() void {
    std.debug.print(
        \\Nexus 7 (Andromeda, 1994) — Native Reverse-Engineered Zig Port
        \\Source: artifact/nexus7.exe (extracted via tools/extract_nexus7.py)
        \\
        \\Usage: nexus7 [options]
        \\  --part=1..14       Jump directly to any of the 14 demo parts
        \\  --glitch           Start at Part 2 Glitch Transition ($04:3A)
        \\  --voxel / --title / --sphere / --gouraud / --crack / --beams
        \\  --void / --warper / --flash / --morph / --plasma / --scroller / --fly / --end
        \\  --no-audio         Disable audio output
        \\  --frames=N         Exit after N 50Hz PAL VBL ticks
        \\  --headless         Render offscreen + mix MOD audio and print throughput
        \\  --dump-raw         Stream raw 50Hz BGR0 frames to stdout (for tools/render_video.py)
        \\  --width=W --height=H --audio-out=PATH --end-hold=N
        \\  --fb=/dev/ttyE0    NetBSD wscons device path
        \\
        \\macOS SDL3 Hotkeys (chronological 01..18 across rows 1..0 and Q..I):
        \\  1..0     01 Intro (1), 02 Glitch (2), 03 Voxel (3), 04 Title (4), 05 Sphere (5),
        \\           06 Gouraud (6), 07 Crack (7), 08 Beams (8), 09 Shade Cluster (9), 10 Perception (0)
        \\  Q..I     11 Warper (Q), 12 Flash Card (W), 13 Natural Motion (E), 14 Swirl Ball (R),
        \\           15 Plasma Zoom (T), 16 Raytraced Scroller (Y), 17 Flying Triangle (U), 18 End Screen (I)
        \\  Left/Rt  Seek -1 / +1 song position
        \\  F        Toggle fullscreen (4:3 letterboxed)
        \\  Space    Pause / Resume
        \\  M        Mute / Unmute real Nexus 7 MOD audio
        \\  Esc      Quit
        \\
    , .{});
}

fn writeAllFd(fd: std.c.fd_t, data: []const u8) !void {
    var written: usize = 0;
    while (written < data.len) {
        const rc = std.c.write(fd, data.ptr + written, data.len - written);
        if (rc < 0) {
            return error.WriteFailed;
        }
        if (rc == 0) return error.WriteFailed;
        written += @intCast(rc);
    }
}

/// Streams exact 50Hz PAL VBL `XRGB8888` (little-endian `bgr0`) frames to stdout
/// and synchronized 44.1kHz stereo `s16le` PCM to `cfg.audio_out`, logging every
/// stage transition to stderr for lossless video encoding & FLIP verification.
fn runRawDump(allocator: std.mem.Allocator, cfg: Config) !void {
    const w = cfg.render_w;
    const h = cfg.render_h;
    const fb = try allocator.alloc(u32, w * h);
    defer allocator.free(fb);

    const demo = try allocator.create(engine.DemoEngine);
    defer allocator.destroy(demo);
    demo.initInPlace();
    if (cfg.start_perception) {
        demo.jumpToPerception();
    } else if (cfg.start_ball) {
        demo.jumpToBall();
    } else if (cfg.start_stage != .part1_intro) {
        demo.jumpToStage(cfg.start_stage);
    }

    var audio_fd: ?std.c.fd_t = null;
    if (cfg.audio_out) |path| {
        const fd = std.c.open(path.ptr, .{ .ACCMODE = .WRONLY, .CREAT = true, .TRUNC = true }, @as(std.c.mode_t, 0o644));
        if (fd < 0) return error.AudioOpenFailed;
        audio_fd = fd;
    }
    defer if (audio_fd) |fd| {
        _ = std.c.close(fd);
    };

    var audio_buf: [engine.AUDIO_SAMPLES_PER_VBL * 2]i16 = undefined;
    var vbl: u64 = 0;
    var end_vbls: u64 = 0;
    var last_label: []const u8 = "";

    while (true) {
        if (cfg.max_frames) |lim| {
            if (vbl >= lim) break;
        } else if (demo.end_reached) {
            if (end_vbls >= cfg.end_hold_vbls) break;
            end_vbls += 1;
        }

        const label = demo.activePartLabel();
        if (!std.mem.eql(u8, label, last_label)) {
            const sw = demo.syncWord();
            std.debug.print("STAGE {d} ${x:02}:{x:02} {s}\n", .{ vbl, sw >> 8, sw & 0xFF, label });
            last_label = label;
        }

        demo.mixAudio(&audio_buf);
        if (audio_fd) |fd| {
            try writeAllFd(fd, std.mem.sliceAsBytes(&audio_buf));
        }
        demo.stepVbl();
        demo.render(fb, w, h);
        try writeAllFd(1, std.mem.sliceAsBytes(fb));
        vbl += 1;
    }
    std.debug.print("DONE {d}\n", .{vbl});
}

fn runHeadlessBenchmark(allocator: std.mem.Allocator, io: std.Io, cfg: Config) !void {
    const frames = cfg.max_frames orelse 250;
    const fb = try allocator.alloc(u32, engine.NATIVE_W * engine.NATIVE_H);
    defer allocator.free(fb);

    const demo = try allocator.create(engine.DemoEngine);
    defer allocator.destroy(demo);
    demo.initInPlace();
    if (cfg.start_perception) {
        demo.jumpToPerception();
    } else if (cfg.start_ball) {
        demo.jumpToBall();
    } else if (cfg.start_stage != .part1_intro) demo.jumpToStage(cfg.start_stage);

    var audio_buf: [engine.AUDIO_SAMPLES_PER_VBL * 2]i16 = undefined;
    const t0 = std.Io.Clock.awake.now(io);

    var audio_checksum: i64 = 0;
    var i: u64 = 0;
    while (i < frames) : (i += 1) {
        demo.mixAudio(&audio_buf);
        demo.stepVbl();
        demo.render(fb, engine.NATIVE_W, engine.NATIVE_H);
        audio_checksum +%= audio_buf[0];
    }

    const t1 = std.Io.Clock.awake.now(io);
    const elapsed_ns = @max(@as(i96, 1), t0.durationTo(t1).nanoseconds);
    const elapsed_ms = @as(f64, @floatFromInt(elapsed_ns)) / 1_000_000.0;
    const fps = (@as(f64, @floatFromInt(frames)) * 1000.0) / elapsed_ms;

    var fb_checksum: u64 = 0;
    for (fb[fb.len / 2 .. fb.len / 2 + 1024]) |px| fb_checksum +%= px;

    const sw = demo.syncWord();
    std.debug.print(
        "Headless Nexus 7 ({s}): {d} VBLs in {d:.2} ms ({d:.1} FPS) | sync=${x:02}:{x:02} | fb=0x{x} audio={d}\n",
        .{ demo.activePartLabel(), frames, elapsed_ms, fps, sw >> 8, sw & 0xFF, fb_checksum, audio_checksum },
    );
}

fn runDesktopSdl3(allocator: std.mem.Allocator, io: std.Io, cfg: Config) !void {
    if (builtin.os.tag != .macos and builtin.os.tag != .linux) return;
    const sdl = @import("platform/macos_sdl3.zig");

    var display = try sdl.Display.init(
        allocator,
        engine.NATIVE_W,
        engine.NATIVE_H,
        engine.AUDIO_SAMPLE_RATE,
        !cfg.no_audio,
        "Nexus 7 (Andromeda, 1994) [Zig/macOS] — [1] Intro  [2] Glitch  [3] Voxel",
    );
    defer display.deinit();

    const demo = try allocator.create(engine.DemoEngine);
    defer allocator.destroy(demo);
    demo.initInPlace();
    if (cfg.start_perception) {
        demo.jumpToPerception();
    } else if (cfg.start_ball) {
        demo.jumpToBall();
    } else if (cfg.start_stage != .part1_intro) demo.jumpToStage(cfg.start_stage);

    var audio_tick_buf: [engine.AUDIO_SAMPLES_PER_VBL * 2]i16 = undefined;
    const pal_period_ns: i96 = @divTrunc(@as(i96, std.time.ns_per_s), @as(i96, engine.PAL_VBL_HZ));
    const target_audio_bytes: usize = engine.AUDIO_SAMPLES_PER_VBL * 2 * @sizeOf(i16) * 4;

    var prev_time = std.Io.Clock.awake.now(io);
    var vbl_accum_ns: i96 = 0;
    var vbl_total: u64 = 0;

    var fps_frames: u64 = 0;
    var fps_window_start = prev_time;
    var title_buf: [192:0]u8 = undefined;

    if (!cfg.no_audio) {
        for (0..2) |_| {
            demo.mixAudio(&audio_tick_buf);
            display.queueAudio(&audio_tick_buf);
        }
    }

    main_loop: while (true) {
        if (cfg.max_frames) |limit| {
            if (vbl_total >= limit) break;
        }

        while (true) {
            const action = display.pollAction();
            switch (action) {
                .none => break,
                .quit => break :main_loop,
                .toggle_pause => demo.paused = !demo.paused,
                .toggle_mute => display.muted = !display.muted,
                .jump_part1 => demo.jumpToStage(.part1_intro),
                .jump_part2_glitch => demo.jumpToStage(.part2_glitch),
                .jump_part2_voxel => demo.jumpToStage(.part2_voxel),
                .jump_part3_title => demo.jumpToStage(.part3_title),
                .jump_part4_sphere => demo.jumpToStage(.part4_sphere),
                .jump_part5_gouraud => demo.jumpToStage(.part5_gouraud),
                .jump_part6_crack => demo.jumpToStage(.part6_crack),
                .jump_part7_beams => demo.jumpToStage(.part7_beams),
                .jump_part8_void => demo.jumpToStage(.part8_void),
                .jump_part8_perception => demo.jumpToPerception(),
                .jump_part9_warper => demo.jumpToStage(.part9_warper),
                .jump_part10_flash => demo.jumpToStage(.part10_flash),
                .jump_part11_morph => demo.jumpToStage(.part11_morph),
                .jump_part11_ball => demo.jumpToBall(),
                .jump_part12_plasma => demo.jumpToStage(.part12_plasma),
                .jump_part13_scroller => demo.jumpToStage(.part13_scroller),
                .jump_part14_fly => demo.jumpToStage(.part14_fly),
                .jump_part14_end => demo.jumpToStage(.part14_end),
                .seek_prev => demo.seekSongPosDelta(-1),
                .seek_next => demo.seekSongPosDelta(1),
            }
        }

        const now = std.Io.Clock.awake.now(io);
        const dt_ns = @min(prev_time.durationTo(now).nanoseconds, pal_period_ns * 4);
        prev_time = now;
        vbl_accum_ns += dt_ns;

        while (vbl_accum_ns >= pal_period_ns) {
            vbl_accum_ns -= pal_period_ns;
            demo.stepVbl();
            vbl_total += 1;

            if (!cfg.no_audio and display.queuedAudioBytes() < target_audio_bytes) {
                demo.mixAudio(&audio_tick_buf);
                display.queueAudio(&audio_tick_buf);
            }
        }

        if (!cfg.no_audio and display.queuedAudioBytes() < target_audio_bytes / 2) {
            demo.mixAudio(&audio_tick_buf);
            display.queueAudio(&audio_tick_buf);
        }

        demo.render(display.backbuffer, display.width, display.height);
        try display.present();
        fps_frames += 1;

        const fps_elapsed_ns = fps_window_start.durationTo(now).nanoseconds;
        if (fps_elapsed_ns >= std.time.ns_per_s / 2) {
            const fps = (@as(f64, @floatFromInt(fps_frames)) * @as(f64, std.time.ns_per_s)) /
                @as(f64, @floatFromInt(@max(fps_elapsed_ns, 1)));
            const sw = demo.syncWord();
            if (std.fmt.bufPrint(
                title_buf[0 .. title_buf.len - 1],
                "Nexus 7 [Zig/macOS] | {s} | Sync ${x:02}:{x:02} | {d:.1} FPS{s}{s}",
                .{
                    demo.activePartLabel(),
                    sw >> 8,
                    sw & 0xFF,
                    fps,
                    if (demo.paused) " [PAUSED]" else "",
                    if (display.muted) " [MUTED]" else "",
                },
            )) |title_slice| {
                title_buf[title_slice.len] = 0;
                display.setTitle(title_buf[0..title_slice.len :0].ptr);
            } else |_| {
                display.setTitle("Nexus 7 [Zig/macOS]");
            }
            fps_frames = 0;
            fps_window_start = now;
        }
    }
}

fn runNetbsdWscons(allocator: std.mem.Allocator, io: std.Io, cfg: Config) !void {
    if (builtin.os.tag != .netbsd) return;
    const wscons = @import("platform/netbsd_wscons.zig");

    var display = try wscons.Display.init(allocator, cfg.fb_device.ptr);
    defer display.deinit();

    const demo = try allocator.create(engine.DemoEngine);
    defer allocator.destroy(demo);
    demo.initInPlace();
    if (cfg.start_perception) {
        demo.jumpToPerception();
    } else if (cfg.start_ball) {
        demo.jumpToBall();
    } else if (cfg.start_stage != .part1_intro) demo.jumpToStage(cfg.start_stage);

    var audio_tick_buf: [engine.AUDIO_SAMPLES_PER_VBL * 2]i16 = undefined;
    const pal_period_ns: i96 = @divTrunc(@as(i96, std.time.ns_per_s), @as(i96, engine.PAL_VBL_HZ));

    var frames_total: u64 = 0;
    while (!wscons.shouldStop()) {
        if (cfg.max_frames) |limit| {
            if (frames_total >= limit) break;
        }

        const frame_start = std.Io.Clock.awake.now(io);

        demo.mixAudio(&audio_tick_buf);
        demo.stepVbl();
        demo.render(display.backbuffer, display.width, display.height);
        display.present();
        frames_total += 1;

        const elapsed_ns = frame_start.durationTo(std.Io.Clock.awake.now(io)).nanoseconds;
        if (elapsed_ns < pal_period_ns) {
            const sleep_dur = std.Io.Duration.fromNanoseconds(pal_period_ns - elapsed_ns);
            io.sleep(sleep_dur, .awake) catch {};
        }
    }
}
