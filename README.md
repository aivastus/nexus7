# Nexus 7 — Native Reverse-Engineered Zig Port

A faithful, clean-room native **Zig** reverse-engineering of Andromeda's classic 1994 Amiga AGA demo ***Nexus 7*** (music by Interphace), built directly from data extracted from the original Amiga executable (`nexus7.exe`). The core 4:3 native Zig engine (and 4:3 browser mode) uses zero invented artwork or procedural placeholders; the browser port also offers an optional widescreen mode that seamlessly extends the side margins using palette-matched procedural and AI-outpainted wings.

Targets:
- **macOS (`aarch64-macos` / `x86_64-macos`)** via SDL3 (`1024×768` window + 44.1 kHz stereo Paula ProTracker audio)
- **NetBSD/earmv7hf (`arm-netbsd-eabihf`, `-mcpu=cortex_a9+neon`)** zero-sysroot cross-compilation for **iPad 2 (Apple A5)** via `wscons` (`/dev/ttyE0`)

## Status

| Part | Sync Range | Effect | Status |
| :--- | :--- | :--- | :--- |
| Audio | `$00:00`–`$27:3F` | Pure-Zig 4-channel Amiga Paula ProTracker MOD mixer (Catmull-Rom cubic spline, P60A extraction) | Done |
| Part 1 | `$00:00`–`$04:39` | Dual-stream `DLTA` 16-frame vortex (`704×136`) & flying 2bpp scatter credits | Done |
| Part 2 | `$04:3A`–`$07:09` | Horizontal glitch-collapse transition, `512×512` stochastic-dither voxel landscape & Andromeda triangle logo | Done |
| Part 3 | `$07:0A`–`$07:3F` | `320×256` 256-color *Nexus 7* title artwork & per-scanline `BPLCON1` shatter | Done |
| Part 4 | `$08:00`–`$09:3F` | Starry nebula + bouncing hollow 5-ring Phong-mapped golden sphere | Done |
| Part 5 | `$0A:00`–`$0C:21` | *Gouraud Pulse* — dual-light Gouraud rasterizer, spline mesh swap, pulse flashes & AGA sprite overlay | Done |
| Part 6 | `$0C:22`–`$0C:3B` | Jagged vertical crack shutter with sparks tearing into white flash | Done |
| Part 7 | `$0C:3C`–`$0E:3F` | 6-beam volumetric light-beam sphere with foreshortened portals & camera lens-flare flash | Done |
| Part 8 | `$0F:00`–`$13:15` | 3D random-walk dot cloud (5,849 steps) with 4-frame trails, Copper palette splits & caption | Done |
| Part 9 | `$13:16`–`$17:3F` | 16-frame rolling box-filter motion-blurred bicubic texture warper (`256×256` RGB444) | Done |
| Part 10 | `$18:00`–`$18:0B` | 3-beat synchronized reveal card (`320×107×5bpp` center + HIRES top & bottom banners) | Done |
| Part 11 | `$18:0C`–`$1F:3F` | 32-shade 24-bit ice-blue 3D morphing quads (`10c`) + `256×208` textured Phong sphere (`10d`) | Done |
| Part 12 | `$20:00`–`$23:3F` | 7-bitplane real-time neon feedback plasma zoomer with dual 16-step cross-fading ramps & sprites | Done |
| Part 13 | `$24:00`–`$27:3E` | 16-frame `352×96` raytraced metallic corridor + 3D perspective filled vector font scroller | Done |
| Part 14 | `$27:3F` | End screen — 8-frame radial starburst, Andromeda triangle with 15 light rays & `"nexus 7 / andromeda / in mcmxciv"` | Done |

See [docs/PHASE1_UNPACKING.md](docs/PHASE1_UNPACKING.md) for the complete binary layout, LHA `-lh5-` unpacking map, and master music sync timeline.

## Requirements

- **Zig** `0.17.x` (tested with `0.17.1`)
- **Python 3** (standard library only, for `tools/extract_nexus7.py`)
- **SDL3** (for macOS/desktop interactive display & audio; e.g. `brew install sdl3`)
- The original 1994 Amiga `nexus7.exe` binary (801,420 bytes, unpacked from `nexus7.lha`, available from Pouët / Demozoo / Aminet). Original copyrighted assets are **not** redistributed in this repository.

## Quick Start (macOS)

1. Place the original Amiga executable at `artifact/nexus7.exe`.
2. Extract all lookup tables, palettes, bitmaps, 3D meshes, voxel terrain, and `nexus7.mod` directly from `artifact/nexus7.exe`:
   ```bash
   python3 tools/extract_nexus7.py
   ```
3. Run tests, build, and launch live with audio:
   ```bash
   zig build test
   zig build -Doptimize=ReleaseFast
   ./zig-out/bin/nexus7
   ```

### Command-Line Options

```bash
./zig-out/bin/nexus7 --part=1       # Start at Part 1: Intro ($00:00, default)
./zig-out/bin/nexus7 --glitch       # Start at Part 2: Glitch Collapse ($04:3A)
./zig-out/bin/nexus7 --voxel        # Start at Part 2: Voxel Landscape ($05:00)
./zig-out/bin/nexus7 --title        # Start at Part 3: Title Shatter ($07:0A)
./zig-out/bin/nexus7 --sphere       # Start at Part 4: Hollow Sphere ($08:00)
./zig-out/bin/nexus7 --gouraud      # Start at Part 5: Gouraud Pulse ($0A:00)
./zig-out/bin/nexus7 --crack        # Start at Part 6: Jagged Crack ($0C:22)
./zig-out/bin/nexus7 --beams        # Start at Part 7: Volumetric Beams ($0C:3C)
./zig-out/bin/nexus7 --void         # Start at Part 8: 3D Random-Walk Void ($0F:00)
./zig-out/bin/nexus7 --warper       # Start at Part 9: Bicubic Motion-Blur Warper ($13:16)
./zig-out/bin/nexus7 --flash        # Start at Part 10: 3-Beat Title Reveal ($18:00)
./zig-out/bin/nexus7 --morph        # Start at Part 11: 3D Morphing Quads + Sphere ($18:0C)
./zig-out/bin/nexus7 --plasma       # Start at Part 12: Neon Plasma Zoomer ($20:00)
./zig-out/bin/nexus7 --scroller     # Start at 16/18: Raytraced Scroller ($24:00)
./zig-out/bin/nexus7 --fly          # Start at 17/18: Flying 3D Triangle ($27:2E)
./zig-out/bin/nexus7 --end          # Start at 18/18: End Screen + looping drone ($27:3F)
./zig-out/bin/nexus7 --headless --frames=250  # Headless throughput benchmark
./zig-out/bin/nexus7 --no-audio     # Disable audio output
```

### Interactive Controls (SDL3)

- `1`–`0` (`01`–`10`): Intro (`1`), Glitch (`2`), Voxel (`3`), Title (`4`), Sphere (`5`), Gouraud (`6`), Crack (`7`), Beams (`8`), Shade Cluster (`9`), Perception (`0`)
- `Q`–`I` (`11`–`18`): Bicubic Warper (`Q`), Flash Card (`W`), Natural Motion (`E`), Celtic Swirl Ball (`R`), Plasma Zoom (`T`), Raytraced Scroller (`Y`), Flying 3D Triangle (`U`), End Screen (`I`)
- `Left` / `Right`: Seek `-1` / `+1` song position
- `F`: Toggle fullscreen (4:3 letterboxed)
- `Space`: Pause / Resume
- `M`: Mute / Unmute audio
- `Esc`: Quit

## Zero-Sysroot NetBSD/earmv7hf Cross-Compilation (iPad 2 / Apple A5)

Cross-compile a native `arm-netbsd-eabihf` ELF targeting Cortex-A9 + NEON directly from macOS/Linux with no external NetBSD sysroot:

```bash
zig build netbsd
# Output: zig-out/bin/nexus7-netbsd-earmv7hf
```

On the iPad 2 running NetBSD (`wscons` 32-bit framebuffer on `/dev/ttyE0`):

```sh
./nexus7-netbsd-earmv7hf --fb=/dev/ttyE0
```

## Pure-JS Browser Port (`web/` → Single-File Bundle)

A zero-dependency browser port lives in `web/js/` (pixel-exact `0` differing pixels across all 18 stages vs Native Zig in 4:3 mode, plus optional `16:10`/`16:9`/`19.5:9`/`21:9` widescreen mode with seamless extended side wings) and bundles into a single self-contained ES5 file with all 56 gzip-9 assets embedded at the top:

```bash
python3 tools/build_web_bundle.py     # Emits work/nexus7-demo.js + work/nexus7-demo.html
node tools/verify_web_parity.mjs      # Verifies 18/18 stages: Modular ES == Bundle == iOS 7.1.2 ES5 Sandbox == Native Zig
```

Verified on real hardware across **Desktop** (macOS, Windows 11 Edge & Firefox at locked 60 fps), **iPhone** (landscape `19.5:9` + 4:3 `captureStream` fullscreen), **iPad 5** (iPadOS 16.7 Home Screen PWA, locked 60 fps), **LG CX 65" OLED TV** (webOS 5.0 Chrome 79 — zero sound drops via lookahead audio scheduler + 55-second fresh `uMediaServer` HTTP(S) MP4 pulse defeating the 2-minute OLED screensaver), **2011 iPad 2** (non-jailbroken iOS 7.1.2 Safari — pure ES5 + `25.6–45.7 fps` across all 18 stages), and big-endian PowerPC Canvas2D pixel packing. See [docs/WEB_PORT_HARDWARE_NOTES.md](docs/WEB_PORT_HARDWARE_NOTES.md) for the complete engineering breakdown.

## Credits, Copyright & License

- **Original Demo:** ***Nexus 7*** (December 29, 1994 — 1st place Amiga Demo at *The Party 1994*) by **Andromeda**:
  - **Code:** Dr. Jekyll, Mr. Hyde, View
  - **Graphics:** Archmage
  - **Music:** Interphace (*"Nexus Seven"*)
- **Copyright Notice:** All original artwork, 3D geometry, animations, music, and design of ***Nexus 7*** remain the copyright of **Andromeda** and their respective authors. This repository is a non-commercial, educational, and historical preservation / clean-room reverse-engineering tribute — no original copyrighted binaries or extracted assets are redistributed in this repository.
- **License (Clean-Room Code Only):** This clean-room Zig/JavaScript engine implementation and extraction tooling are released into the public domain under the [Unlicense](LICENSE). If any original author has concerns or requests regarding this tribute, please open an issue or reach out and we will promptly comply.
