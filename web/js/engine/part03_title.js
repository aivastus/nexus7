/**
 * ============================================================================
 * Nexus 7 — Part 03: "NEXUS 7" Archmage Title Picture & Copper Shatter
 * (`05_part_076dd0.bin`, sync `$07:0A` – `$07:3F`)
 * ============================================================================
 *
 * CODER FOLKLORE — 256-COLOR AGA SHOWCASE & ZERO-BLIT `BPLCON1` SHATTER
 * ----------------------------------------------------------------------------
 * After the stark 1-bitplane voxel hills, Andromeda hits you with a blinding
 * white flash that resolves into Archmage's full **256-color (8-bitplane) AGA**
 * title screen — a huge flex in 1994 when OCS/ECS Amigas maxed out at 32 colors!
 *
 * Hardware & Porting Tricks:
 *   1. **24-Bit AGA Palette Fades (`016c` & `0198`)**:
 *      Fading 256 colors in 24-bit RGB without touching a single pixel of the
 *      81,920-byte 8-bitplane bitmap: each VBL interpolates `pal[0..255]` from
 *      `#FFFFFF` down to target over 64 VBLs using `((target - base) * t) >> 6`.
 *   2. **Zero-CPU-Pixel-Copy Horizontal Shatter (`$07:33`)**:
 *      When the snare hits at `$07:33`, the entire 256-color picture appears to
 *      tear into 256 violently jittering horizontal ribbons as it fades to black.
 *      Moving 8 bitplanes per frame with the CPU would crawl; instead, Andromeda
 *      uses a **per-scanline Copper list** rewriting `BPLCON1` (AGA fine scroll)
 *      and `BPLxPTH/L` word-pointer offsets on EVERY scanline `y = 0..255`,
 *      driven by a tiny 3-word 68020 carry-PRNG (`0114..016a`, seeds `$FDEA`,
 *      `$0921`, `$D1A9`) scaled from `±0` to `±32` LoRes pixels!
 */

import { packAbgr, clamp, readU32LE } from './fixed.js';

export const SRC_W = 320;
export const SRC_H = 256;

export class Part03Title {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.pixels = assets['part03_title_pixels.bin'];

    const palBytes = assets['part03_palette.bin'];
    this.targetPalRgb = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      this.targetPalRgb[i] = readU32LE(palBytes, i * 4);
    }

    this.lineShift = new Int16Array(SRC_H);
    this.livePal = new Uint32Array(256);
    this.lineRgb = new Uint32Array(SRC_W);
    this.prng = new Uint16Array(3);
    this.reset();
  }

  reset() {
    this.fadeIn = 0;
    this.fadeOut = 64;
    this.lineShift.fill(0);
    this.prng[0] = 0xFDEA;
    this.prng[1] = 0x0921;
    this.prng[2] = 0xD1A9;
    this._applyFade(0xFF, 0);
  }

  stepVbl(syncWord) {
    if (this.fadeIn <= 64) {
      this._applyFade(0xFF, this.fadeIn);
      this.fadeIn++;
    }
    if (syncWord >= 0x0733 && this.fadeOut >= 0) {
      this._updateShatterLines();
      this._applyFade(0x00, this.fadeOut);
      this.fadeOut--;
    }
  }

  _updateShatterLines() {
    const amp = 64 - this.fadeOut;
    let d0 = this.prng[0];
    let d1 = this.prng[1];
    let d2 = this.prng[2];

    for (let y = 0; y < SRC_H; y++) {
      const raw = (d0 & 0x3F) - 32;
      this.lineShift[y] = (raw * amp) >> 6;

      let s = d1 + d0; d1 = s & 0xFFFF; let x = s >>> 16;
      s = d2 + d1 + x; d2 = s & 0xFFFF; x = s >>> 16;
      s = d0 + d2 + x; d0 = s & 0xFFFF;
    }

    this.prng[0] = d0;
    this.prng[1] = d1;
    this.prng[2] = d2;
  }

  _applyFade(baseChannel, tIn) {
    const t = tIn > 64 ? 64 : tIn;
    const target = this.targetPalRgb;
    const live = this.livePal;
    for (let i = 0; i < 256; i++) {
      const c = target[i];
      const tr = (c >>> 16) & 0xFF;
      const tg = (c >>> 8) & 0xFF;
      const tb = c & 0xFF;
      const r = clamp((((tr - baseChannel) * t) >> 6) + baseChannel, 0, 255);
      const g = clamp((((tg - baseChannel) * t) >> 6) + baseChannel, 0, 255);
      const b = clamp((((tb - baseChannel) * t) >> 6) + baseChannel, 0, 255);
      live[i] = packAbgr(r, g, b);
    }
  }

  render(outFb, width, height) {
    const pixels = this.pixels;
    const pal = this.livePal;
    const bgCol = pal[0];

    // Native 16:9 widescreen (`848×256` HIRES / `424×256` LoRes):
    // Keeps Archmage's 320×256 artwork centered at exact PAL pixel aspect while
    // filling the side wings with live Amiga `COLOR00` (`pal[0]`, so the white flash
    // from Part 2 Voxel fills the entire 16:9 screen and cools smoothly to black!)
    // and letting the `$07:33` horizontal shatter ribbons tear naturally into the wings.
    if (height === SRC_H && (width === 848 || width === 424)) {
      const hires = width === 848;
      const padLo = 52; // (424 - 320) / 2 = 52 LoRes px (104 HIRES px)
      for (let sy = 0; sy < SRC_H; sy++) {
        const rowOff = sy * SRC_W;
        const dstBase = sy * width;
        const shift = this.lineShift[sy];
        const xStart = padLo + shift;
        const xEnd = xStart + SRC_W;

        if (hires) {
          outFb.fill(bgCol, dstBase, dstBase + width);
          const lo0 = xStart < 0 ? 0 : xStart;
          const lo1 = xEnd > 424 ? 424 : xEnd;
          for (let lx = lo0; lx < lo1; lx++) {
            const c = pal[pixels[rowOff + (lx - xStart)]];
            const dx = dstBase + (lx << 1);
            outFb[dx] = c;
            outFb[dx + 1] = c;
          }
        } else {
          outFb.fill(bgCol, dstBase, dstBase + width);
          const lo0 = xStart < 0 ? 0 : xStart;
          const lo1 = xEnd > 424 ? 424 : xEnd;
          for (let lx = lo0; lx < lo1; lx++) {
            outFb[dstBase + lx] = pal[pixels[rowOff + (lx - xStart)]];
          }
        }
      }
      return;
    }

    const lineRgb = this.lineRgb;
    const stepX = ((SRC_W << 16) / (width || 1)) >>> 0;

    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * SRC_H) / height) | 0;
      const rowOff = sy * SRC_W;
      const shift = this.lineShift[sy];
      for (let sx = 0; sx < SRC_W; sx++) {
        const srcX = sx - shift;
        lineRgb[sx] = (srcX >= 0 && srcX < SRC_W) ? pal[pixels[rowOff + srcX]] : bgCol;
      }
      const dstBase = dy * width;
      let sxFp = 0;
      for (let dx = 0; dx < width; dx++) {
        outFb[dstBase + dx] = lineRgb[sxFp >>> 16];
        sxFp = (sxFp + stepX) >>> 0;
      }
    }
  }
}
