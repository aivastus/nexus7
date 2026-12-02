# Nexus 7 — Native Reverse-Engineered Zig Port

A faithful, clean-room native **Zig** reverse-engineering of Andromeda's classic 1994 Amiga AGA demo ***Nexus 7*** (music by Interphace), built directly from data extracted from the original Amiga executable (`nexus7.exe`) with zero invented artwork or procedural placeholders.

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
| Parts 8–14 | `$0F:00`–`$27:3F` | Perception/Void, 6bpp scene, flash cut, 3D morphing quads, 7bpp effect, raytraced scroller, end screen | In progress |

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
./zig-out/bin/nexus7 --headless --frames=250  # Headless throughput benchmark
./zig-out/bin/nexus7 --no-audio     # Disable audio output
```

### Interactive Controls (SDL3)

- `1`–`8`: Jump directly to Intro (`1`), Glitch (`2`), Voxel (`3`), Title (`4`), Sphere (`5`), Gouraud Pulse (`6`), Crack (`7`), or Volumetric Beams (`8`)
- `Left` / `Right`: Seek `-1` / `+1` song position
- `Space`: Pause / Resume
- `M`: Mute / Unmute audio
- `Esc` / `Q`: Quit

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

## Credits & License

- Original ***Nexus 7*** (1994) by **Andromeda** (code by Dr. Jekyll & Mr. Hyde, graphics by Archmage & View, music by Interphace).
- This clean-room Zig implementation and extraction tooling are released into the public domain under the [Unlicense](LICENSE).
