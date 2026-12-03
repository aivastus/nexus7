# Nexus 7 — Pure-JS Web Port & Real-Hardware Engineering Notes

This document records the real-hardware discoveries, workarounds, and performance engineering verified while bringing the zero-dependency JavaScript port of Andromeda's 1994 Amiga AGA demo ***Nexus 7*** (`web/js/` → single-file `work/nexus7-demo.js`) to desktop browsers, iPhone, Smart TVs, and legacy iPad hardware.

---

## 1. LG CX 65" OLED TV (webOS 5.0 / `Linux; NetCast; U; Chrome/79.0.3945.79`)

### 1.1 Defeating the LG OLED 2-Minute Screensaver from a Plain Webpage
LG OLED TVs remove the user "Screen Saver On/Off" toggle and enforce a hard **2-minute fireworks burn-in screensaver** inside the built-in Web Browser app (`Chrome/79`, no `navigator.wakeLock`, no `WebOSServiceBridge` exposed to normal web pages).

#### Approaches tested on real LG CX 65" OLED hardware that **failed**:
| Approach | Observed Result on LG CX OLED |
|---|---|
| `navigator.wakeLock` | `undefined` on webOS 5.0 Chrome 79 |
| `canvas.captureStream(5)` → muted `<video>` (`2×2`, `opacity: 0.01`) | Screensaver triggered at `t = 132 s` (`rAF` throttled to `1.0 Hz`) |
| `128×96` 25 fps H.264 + `8 kbps` 48 kHz AAC MP4 (`Blob`) | LG `uMediaServer` hardware decoder rejected stream with `MEDIA_ERR_DECODE (err: 3)` (`ct = 0`) |
| Single continuously-looping `320×240` H.264 Baseline 3.0 + `64 kbps` silent AAC-LC MP4 (`100% × 100%`, `opacity: 1`, `muted: false`) | Decoded cleanly (`err = 0, readyState = 4`), **but** reusing one `uMediaServer` session still allowed the screensaver to trigger at `t = 135 s` |
| `canvas.captureStream(25)` → `video.requestFullscreen()` (`fullscreenElement.tagName === 'VIDEO'`, `640×480`, `muted: false`) | Entered true `<video>` fullscreen (`ct` advancing smoothly), **still** triggered screensaver at `t = 136 s` because `MediaStream` bypasses `uMediaServer` |

#### The Working Solution (**Verified `6.5+ minutes` / 7 consecutive pulses, ZERO screensaver!**):
In `web/js/main.js` (`startTvWakeVideo` / `respawnTvWakeVideo`):
1. Embed a tiny **6.0 KB** standards-compliant pure-black MP4 (`TV_WAKE_MP4_B64`):
   - **Video**: `320×240`, 25 fps, H.264 Baseline Profile Level 3.0 (`yuv420p`, `crf 35`, `+faststart`) — meets LG `uMediaServer` hardware decode minimums.
   - **Audio**: 48 kHz stereo silent AAC-LC at **`64 kbps`** (`anullsrc`) — meets LG hardware AAC minimums while outputting digital silence.
2. Render it at **`position: fixed; top: 0; left: 0; width: 100%; height: 100%; object-fit: fill; z-index: 0`** with **`opacity: 1`**, `muted = false`, `volume = 0.05` directly behind the centered 4:3 `#nexus7-stage` (`z-index: 2`). Because the MP4 is pure `#000000`, it is visually identical to OLED black pillarbox bars.
3. **The key breakthrough — 55-Second Fresh `uMediaServer` Session Pulse**:
   Every **55 seconds** (safely inside LG's 120-second idle timer), tear down the previous `<video>` (`pause()`, `removeAttribute('src')`, `load()`, remove from DOM), revoke its old `Blob` URL (`URL.revokeObjectURL`), and mount a **brand-new `<video>` with a newly allocated unique `Blob` URL** (`URL.createObjectURL(tvWakeBlob)`).
   - Each new `<video>` + unique URL forces Chromium/webOS to open a **fresh `uMediaServer` media-start IPC session on the Luna bus**, resetting webOS's 2-minute OLED screensaver timer back to zero without ever interrupting fullscreen visuals or audio!
   - When the user pauses the demo (`Space` / HUD Pause), the pulse timer stops and the video pauses so LG's OLED burn-in protection remains intact while paused.
   - If ever packaged as a native webOS `.ipk`, `initWebOsBridgeWake()` also subscribes to `luna://com.webos.service.tvpower/power/registerScreenSaverRequest` and responds `ack: false`.

### 1.2 Zero-Dropout Sound Continuity on Embedded Smart TVs (`web/js/audio_driver.js`)
- LG CX webOS Chrome 79 reports `ctx.baseLatency ≈ 43 ms` (2048-frame 48 kHz ALSA quantum). Over HTTPS, Chrome 79 enables `AudioWorklet` (128-sample / `2.67 ms` render callbacks), where any embedded TV GC/compositor stall causes audible audio dropouts.
- `WebAudioDriver` detects Smart TV user agents (`NetCast`, `Web0S`, `webOS`, `Tizen`, `SmartTV`, `BRAVIA`, `HbbTV`, `Viera`, `CrKey`) or `ctx.baseLatency >= 0.030` and automatically uses our **Lookahead `AudioBufferSourceNode` scheduler** with **`2.5 seconds`** of pre-rendered 0.50 s stereo PCM chunks queued ahead in native C++ audio buffers.
- Verified on LG CX: **0 audio underruns**, minimum headroom **`2,332 – 2,492 ms`** across the entire 6-minute show (even surviving 1-second UI stalls with zero audible glitches).

---

## 2. 2011 iPad 2 (Apple A5, Non-Jailbroken iOS 7.1.2 / Safari 7 & iOS 9.3.5)

### 2.1 Pure ES5 Single-File Bundler (`tools/build_web_bundle.py`)
- Keeps modular `web/js/` clean ES6 while compiling `work/nexus7-demo.js` down to **100% pure ES5**:
  - Lowers `class` declarations → `function` + `.prototype` methods, and `let`/`const` → `var`.
  - Polyfills `Promise`, `Math.imul`, `Math.trunc`, `Math.hypot`, and `TypedArray.prototype.fill` in `web/js/engine/fixed.js`.
  - Built-in pure-JS RFC 1951/1952 `gunzipBytesSync()` unpacks all 56 embedded gzip-9 assets in `~1.1 s` on an Apple A5 when `DecompressionStream` is absent.
  - Verified automatically in `tools/verify_web_parity.mjs` against a strict iOS 7.1.2 ES5 VM sandbox (no `globalThis`, no `Promise`, all 17 ES6 `Math.*` methods stripped) across **all 18 stages**.

### 2.2 iOS 7.1.2 Bugs Caught & Fixed on Real Hardware
1. **Part 7 (`08/18 Volumetric Beams`) white-screen freeze**: `Math.hypot` was introduced in iOS 8.0, throwing `TypeError` on iOS 7.1.2. Replaced all 4 calls with `Math.sqrt(x*x + y*y)` + polyfilled `Math.hypot`.
2. **Part 11A (`13/18 NATURAL MOTION`) missing Scene 3 room backdrop**: Real-hardware telemetry hashes proved Scene 1 (`d93c13a8`) and Scene 2 (`3c607790`) matched desktop bit-for-bit, while Scene 3 produced `28356978` (solid `pal11a[0]` navy with 0 room pixels). Isolating via `/probe11` traced it to an **iOS 7.1.2 JavaScriptCore ARMv7 DFG JIT miscompilation** of `Math.min(MAX_ROOM_QUADS, (readU32BE(data, foff) + 1) >>> 1)` — after call #4, DFG compiled `nq` to `0`! Replacing `>>> 1` + `Math.min` with signed `>> 1` and a ternary clamp fixed all 3 scenes (`61,440 / 58,954 / 61,410` px, exact hashes on both passes after JIT tier-up).
3. **Bit-exact performance & GPU hardware-sprite overlays**:
   - Adaptive `640×256 → 320×256` LoRes playfield after 8 consecutive `> 28 ms` frames (never triggers on modern devices or 4-core TVs; keeps iPad 2 at **`25.6 – 45.7 fps`** across all 18/18 stages!).
   - Scanline-differential prefix-sum / XOR-edge rasterizers for Part 6 Crack, Part 7 Volumetric Beams (`11.8 → 37.1 fps`), and Part 14 End Screen (`5.8 → 29.8 fps`).
   - Deferred rasterization out of `stepVbl()` into `render()` for Part 2 Voxel, Part 13 Scroller, and Part 14 Fly/End so catch-up VBLs never rasterize skipped frames.
   - Authentic Amiga AGA Lisa-style GPU hardware-sprite overlay (`<canvas id="nexus7-sprite" width="128" height="32">` moved via `translate3d`) engaged automatically in `320×256` LoRes mode so `"MOTION BLUR"` and `"PLASMA ZOOM"` stay crisp native 640-wide HIRES and glide smoothly at 40–46 fps.

---

## 3. iPhone, Modern Desktop, & Big-Endian Amiga/PowerPC Browsers
- **iPhone Safari**: Uses a 4:3 `640×480` offscreen mirror canvas + `captureStream(50)` + `HTMLVideoElement.webkitEnterFullscreen()` for true fullscreen playback, and `navigator.wakeLock` for sleep prevention.
- **Part 1 Cinemascope Aspect Ratio**: Both Zig (`part01_intro.zig`) and JS (`part01_intro.js`) compute `dstH = (height * 136) / 256` (`53.1%` PAL height) so the opening credits match authentic CRT proportions on both non-square `640×256` and square `1024×768` framebuffers.
- **Big-Endian PowerPC (MorphOS Wayfarer / AmigaOS 4.1 Odyssey)**: `fixed.js` detects host endianness at runtime (`IS_BIG_ENDIAN`) and packs `Uint32Array` Canvas2D pixels as `0xRRGGBBAA` on big-endian hosts vs `0xAABBGGRR` on little-endian hosts.
