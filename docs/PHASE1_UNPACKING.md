# Phase 1: Binary Unpacking & Reverse-Engineering Map (*Nexus 7*, Andromeda 1994)

All findings below were verified directly against `artifact/nexus7.exe` (801,420 bytes, unpacked from `artifact/nexus7.lha`).

---

## 1. Automated Asset Extraction

Run the deterministic extractor to unpack all 18 compressed parts + nested data and generate the `assets/` files embedded by `build.zig`:

```bash
python3 tools/extract_nexus7.py
```

This produces:
- `work/unpacked/*.bin` — All 18 decrunched LHA (`-lh5-`) parts + nested `10d_decrunched.bin`
- `assets/nexus7.mod` — Bit-exact 4-channel ProTracker `M.K.` module converted from the original **The Player 6.0A (`P60A`)** blob (`02_part_021ef4.bin`)
- `assets/sin_lut.bin` — Exact 2,560-entry signed `i16` (`[-256..+256]`) shared sine/cosine LUT decoded from `00_player.bin+0xfb0`
- `assets/part01_*.bin` — Exact Part 1 initial `704×136×4bpp` double-buffered planar frames, 16-frame dual-stream `DLTA` animation, `39`-glyph `32×38×2bpp` credits font, 129-step fade curve, and 24-bit AGA palettes

---

## 2. Exact `artifact/nexus7.exe` Structure

`artifact/nexus7.exe` is a 2-hunk Amiga executable (`HUNK_HEADER 0x3F3`):
- **Hunk 0 (`HUNK_CODE`, CHIP, 801,228 bytes):**
  - `0x000000..0x00071b` (1,820 bytes): Master loader, MC68020/AGA check, VBL interrupt handler (`$578`), and master sequencer (`$15a..$484`).
  - `0x00071c..0x0c33a9`: 18 embedded **LHA `-lh5-`** compressed blobs (each prefixed with a 4-byte big-endian uncompressed length) + 1 nested `-lh5-` blob (`10d`).
  - `0x0c33aa..0x0c39cc` (1,570 bytes): Built-in 68020 LHA `-lh5-` decruncher (`a0=scratch`, `a1=dst`, `a2=src`).
- **Hunk 1 (`HUNK_BSS`, ANY, 754,312 bytes):** Runtime workspace holding the music replayer (`+$b5bd8`), shared sine LUT (`+$b6b88`), and active demo parts.

### Master Parameter Block (`a0` passed to every part)

| Offset | Address | Meaning |
|---|---|---|
| `$00(a0)` | `$6ec` | Active Chip RAM workspace base |
| `$04(a0)` | `$6f0` | Active Fast RAM workspace base |
| `$08(a0)` | `$6f4` | Current part's VBL callback pointer (invoked from `$578`) |
| `$0c(a0)` | `$6f8` | **Music sync word**: `(song_pos << 8) \| row` |
| `$10(a0)` | `$6fc` | Decruncher entry pointer (`$408`) |
| `$14(a0)` | `$700` | Shared 2,560-entry Q8.8 sine LUT (`hunk1 + $b6b88`) |

---

## 3. Exact Music-Synchronized Part Map (`$00:00` – `$27:3F`)

| Part | Sync (`pos:row`) | Unpacked Binary | Size | Notes / Status |
|---|---|---|---|---|
| Audio | Always running | `00_player.bin` + `02_part_021ef4.bin` | 9 KB + 215 KB | **Ported in Zig** (`src/engine/mod_player.zig` + `assets/nexus7.mod`, P60A 39 patterns / 40 positions / 25 delta samples) |
| **Part 1** | `0x00:00` – `0x04:1E` | `04_part_0728e6.bin` + `01_part_000faa.bin` | 113 KB + 182 KB | **Ported in Zig** (`src/engine/part01_intro.zig`): 704×136 HIRES 16-frame dual-stream `DLTA` anim + 6 flying credits (`andromeda`, `dr.jekyll`, `mr.hyde`, `interphace`, `archmage`, `view`) |
| Part 2 | `0x04:1F` – `0x07:09` | `03_part_045ca8.bin` | 563 KB | Delta-decoded 512 KB table + AGA 24-bit Copperlists |
| Part 3 | `0x07:0A` – `0x07:3F` | `05_part_076dd0.bin` | 105 KB | 8-bitplane 256-color AGA (`BPLCON0=$0211`) |
| Part 4 | `0x08:00` – `0x09:3F` | `09_part_08a38c.bin` + `06_part_07fea0.bin` | 9.5 KB + 82 KB | Real-time effect |
| Part 5 | `0x0A:00` – `0x0C:21` | `07_part_08645e.bin` | 25 KB | Real-time vector/3D effect |
| Part 6 | `0x0C:22` – `0x0C:3B` | `11_part_0a16c6.bin` | 6.3 KB | Short transition / effect |
| Part 7 | `0x0C:3C` – `0x0E:3F` | `12_part_0a1f34.bin` | 11.8 KB | 6-bitplane real-time effect |
| Part 8 | `0x0F:00` – `0x13:15` | `08_part_08842c.bin` | 33 KB | *"use your / perception / to penetrate / the void"* |
| Part 9 | `0x13:16` – `0x17:3F` | `10a_part_08b166.bin` | 265 KB | 6-bitplane part (`$1316`, `$1400`) |
| Part 10 | `0x18:00` – `0x18:0B` | `10b_part_093c72.bin` | 29 KB | Beat-synced flash cut (`$1800`, `$1804`, `$1807`) |
| Part 11 | `0x18:0C` – `0x1F:3F` | `10c_part_095700.bin` + `10d_decrunched.bin` | 39 KB + 129 KB | 5-bitplane 32-shade 24-bit AGA (`#090e26`..`#ffffff`) 3D morphing quad engine |
| Part 12 | `0x20:00` – `0x23:3F` | `13_part_0a2c8e.bin` | 4.0 KB | 7-bitplane real-time effect |
| Part 13 | `0x24:00` – `0x27:3E` | `14_part_0a3562.bin` | 288 KB | Raytraced scroller (*"raytraced scrollers are forever..."*) |
| Part 14 | `0x27:3F` | `15_part_0c1e06.bin` | 23 KB | End screen (*"nexus 7 / andromeda / in mcmxciv"*) |
