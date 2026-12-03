//! macOS (and desktop) display, real-time audio, and input backend built on SDL3.
//!
//! Presents the linear XRGB8888 framebuffer in a 1024x768 window (matching iPad 2
//! LCD geometry) and streams 44.1kHz stereo 16-bit PCM from the real Nexus 7
//! ProTracker module via `SDL_OpenAudioDeviceStream`.

const std = @import("std");
const c = @import("sdl3");

pub const Action = enum {
    none,
    quit,
    toggle_pause,
    toggle_mute,
    jump_part1,
    jump_part2_glitch,
    jump_part2_voxel,
    jump_part3_title,
    jump_part4_sphere,
    jump_part5_gouraud,
    jump_part6_crack,
    jump_part7_beams,
    jump_part8_void,
    jump_part8_perception,
    jump_part9_warper,
    jump_part10_flash,
    jump_part11_morph,
    jump_part11_ball,
    jump_part12_plasma,
    jump_part13_scroller,
    jump_part14_fly,
    jump_part14_end,
    seek_prev,
    seek_next,
};

pub const Display = struct {
    window: *c.SDL_Window,
    renderer: *c.SDL_Renderer,
    texture: *c.SDL_Texture,
    audio_stream: ?*c.SDL_AudioStream,
    width: usize,
    height: usize,
    backbuffer: []u32,
    allocator: std.mem.Allocator,
    muted: bool = false,
    fullscreen: bool = false,

    pub fn init(
        allocator: std.mem.Allocator,
        width: usize,
        height: usize,
        sample_rate: u32,
        enable_audio: bool,
        title: [*:0]const u8,
    ) !Display {
        const init_flags: u32 = c.SDL_INIT_VIDEO | (if (enable_audio) c.SDL_INIT_AUDIO else 0);
        if (!c.SDL_Init(init_flags)) {
            std.log.err("SDL_Init failed: {s}", .{c.SDL_GetError()});
            return error.SdlInitFailed;
        }
        errdefer c.SDL_Quit();

        // Disable macOS Spaces fullscreen and menu-bar reveal so fullscreen captures
        // the display at shielding level and covers all open windows/requesters.
        _ = c.SDL_SetHint(c.SDL_HINT_VIDEO_MAC_FULLSCREEN_SPACES, "0");
        _ = c.SDL_SetHint(c.SDL_HINT_VIDEO_MAC_FULLSCREEN_MENU_VISIBILITY, "0");

        const window = c.SDL_CreateWindow(
            title,
            @intCast(width),
            @intCast(height),
            c.SDL_WINDOW_RESIZABLE,
        ) orelse {
            std.log.err("SDL_CreateWindow failed: {s}", .{c.SDL_GetError()});
            return error.SdlWindowFailed;
        };
        errdefer c.SDL_DestroyWindow(window);

        const renderer = c.SDL_CreateRenderer(window, null) orelse {
            std.log.err("SDL_CreateRenderer failed: {s}", .{c.SDL_GetError()});
            return error.SdlRendererFailed;
        };
        errdefer c.SDL_DestroyRenderer(renderer);

        _ = c.SDL_SetRenderVSync(renderer, 1);
        _ = c.SDL_SetRenderDrawColor(renderer, 0, 0, 0, 255);
        _ = c.SDL_SetRenderLogicalPresentation(
            renderer,
            @intCast(width),
            @intCast(height),
            c.SDL_LOGICAL_PRESENTATION_LETTERBOX,
        );

        const texture = c.SDL_CreateTexture(
            renderer,
            c.SDL_PIXELFORMAT_XRGB8888,
            c.SDL_TEXTUREACCESS_STREAMING,
            @intCast(width),
            @intCast(height),
        ) orelse {
            std.log.err("SDL_CreateTexture failed: {s}", .{c.SDL_GetError()});
            return error.SdlTextureFailed;
        };
        errdefer c.SDL_DestroyTexture(texture);

        _ = c.SDL_SetTextureScaleMode(texture, c.SDL_SCALEMODE_NEAREST);

        var audio_stream: ?*c.SDL_AudioStream = null;
        if (enable_audio) {
            const spec: c.SDL_AudioSpec = .{
                .format = c.SDL_AUDIO_S16,
                .channels = 2,
                .freq = @intCast(sample_rate),
            };
            audio_stream = c.SDL_OpenAudioDeviceStream(
                c.SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK,
                &spec,
                null,
                null,
            );
            if (audio_stream) |stream| {
                _ = c.SDL_ResumeAudioStreamDevice(stream);
            } else {
                std.log.warn("SDL audio unavailable ({s}); continuing muted", .{c.SDL_GetError()});
            }
        }
        errdefer if (audio_stream) |stream| c.SDL_DestroyAudioStream(stream);

        const backbuffer = try allocator.alloc(u32, width * height);
        @memset(backbuffer, 0xFF00_0000);

        return .{
            .window = window,
            .renderer = renderer,
            .texture = texture,
            .audio_stream = audio_stream,
            .width = width,
            .height = height,
            .backbuffer = backbuffer,
            .allocator = allocator,
        };
    }

    pub fn deinit(self: *Display) void {
        self.allocator.free(self.backbuffer);
        if (self.audio_stream) |stream| c.SDL_DestroyAudioStream(stream);
        c.SDL_DestroyTexture(self.texture);
        c.SDL_DestroyRenderer(self.renderer);
        c.SDL_DestroyWindow(self.window);
        c.SDL_Quit();
    }

    pub fn setTitle(self: *Display, title: [*:0]const u8) void {
        _ = c.SDL_SetWindowTitle(self.window, title);
    }

    pub fn toggleFullscreen(self: *Display) void {
        const next_fs = !self.fullscreen;
        if (next_fs) {
            // Request exclusive fullscreen at the display's native desktop mode so macOS
            // captures the display at shielding level (above all other windows/requesters,
            // floating panels, Dock, menu bar, and notifications) without switching resolution.
            const disp = c.SDL_GetDisplayForWindow(self.window);
            if (disp != 0) {
                if (c.SDL_GetDesktopDisplayMode(disp)) |dm| {
                    var excl_mode: c.SDL_DisplayMode = undefined;
                    if (c.SDL_GetClosestFullscreenDisplayMode(
                        disp,
                        dm.*.w,
                        dm.*.h,
                        dm.*.refresh_rate,
                        true,
                        &excl_mode,
                    )) {
                        _ = c.SDL_SetWindowFullscreenMode(self.window, &excl_mode);
                    }
                }
            }
        }

        if (!c.SDL_SetWindowFullscreen(self.window, next_fs)) {
            std.log.warn("SDL_SetWindowFullscreen failed: {s}", .{c.SDL_GetError()});
            if (next_fs) _ = c.SDL_SetWindowFullscreenMode(self.window, null);
            return;
        }
        self.fullscreen = next_fs;
        if (self.fullscreen) {
            _ = c.SDL_SetWindowAlwaysOnTop(self.window, true);
            _ = c.SDL_RaiseWindow(self.window);
            _ = c.SDL_HideCursor();
        } else {
            _ = c.SDL_SetWindowFullscreenMode(self.window, null);
            _ = c.SDL_SetWindowAlwaysOnTop(self.window, false);
            _ = c.SDL_ShowCursor();
        }
    }

    /// Returns how many bytes are currently queued in the SDL audio stream.
    pub fn queuedAudioBytes(self: *const Display) usize {
        if (self.audio_stream) |stream| {
            const q = c.SDL_GetAudioStreamQueued(stream);
            return if (q > 0) @intCast(q) else 0;
        }
        return 0;
    }

    /// Pushes interleaved stereo i16 PCM frames to SDL3 audio playback.
    /// When muted, pushes matching silent frames so audio timing stays locked to 50Hz VBL.
    pub fn queueAudio(self: *Display, pcm_stereo: []const i16) void {
        if (self.audio_stream) |stream| {
            if (self.muted) {
                var zeros: [2048]i16 = @splat(0);
                var rem = pcm_stereo.len;
                while (rem > 0) {
                    const n = @min(rem, zeros.len);
                    const zbytes = std.mem.sliceAsBytes(zeros[0..n]);
                    _ = c.SDL_PutAudioStreamData(stream, zbytes.ptr, @intCast(zbytes.len));
                    rem -= n;
                }
                return;
            }
            const bytes = std.mem.sliceAsBytes(pcm_stereo);
            _ = c.SDL_PutAudioStreamData(stream, bytes.ptr, @intCast(bytes.len));
        }
    }

    pub fn pollAction(self: *Display) Action {
        var ev: c.SDL_Event = undefined;
        while (c.SDL_PollEvent(&ev)) {
            switch (ev.type) {
                c.SDL_EVENT_QUIT => return .quit,
                c.SDL_EVENT_KEY_DOWN => {
                    switch (ev.key.key) {
                        c.SDLK_ESCAPE => return .quit,
                        c.SDLK_F => {
                            if (!ev.key.repeat) self.toggleFullscreen();
                        },
                        c.SDLK_SPACE => return .toggle_pause,
                        c.SDLK_M => return .toggle_mute,
                        // Row 1 (1..0): Parts 1 through 8B in exact chronological demo order
                        c.SDLK_1 => return .jump_part1,
                        c.SDLK_2 => return .jump_part2_glitch,
                        c.SDLK_3 => return .jump_part2_voxel,
                        c.SDLK_4 => return .jump_part3_title,
                        c.SDLK_5 => return .jump_part4_sphere,
                        c.SDLK_6 => return .jump_part5_gouraud,
                        c.SDLK_7 => return .jump_part6_crack,
                        c.SDLK_8 => return .jump_part7_beams,
                        c.SDLK_9 => return .jump_part8_void,
                        c.SDLK_0 => return .jump_part8_perception,
                        // Row 2 (Q..I): Stages 11 through 18 in exact chronological demo order
                        c.SDLK_Q => return .jump_part9_warper,
                        c.SDLK_W => return .jump_part10_flash,
                        c.SDLK_E => return .jump_part11_morph,
                        c.SDLK_R => return .jump_part11_ball,
                        c.SDLK_T => return .jump_part12_plasma,
                        c.SDLK_Y => return .jump_part13_scroller,
                        c.SDLK_U => return .jump_part14_fly,
                        c.SDLK_I => return .jump_part14_end,
                        c.SDLK_LEFT => return .seek_prev,
                        c.SDLK_RIGHT => return .seek_next,
                        else => {},
                    }
                },
                else => {},
            }
        }
        return .none;
    }

    pub fn present(self: *Display) !void {
        const pitch: c_int = @intCast(self.width * @sizeOf(u32));
        if (!c.SDL_UpdateTexture(self.texture, null, self.backbuffer.ptr, pitch)) {
            std.log.err("SDL_UpdateTexture failed: {s}", .{c.SDL_GetError()});
            return error.SdlPresentFailed;
        }
        _ = c.SDL_RenderClear(self.renderer);
        _ = c.SDL_RenderTexture(self.renderer, self.texture, null, null);
        _ = c.SDL_RenderPresent(self.renderer);
    }
};
