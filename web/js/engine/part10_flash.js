/**
 * ============================================================================
 * Nexus 7 — Part 10: 3-Beat Synchronized Title Card Reveal
 * (`10b_part_093c72.bin`, sync `$18:00` – `$18:0B`)
 * ============================================================================
 *
 * CODER FOLKLORE — MIXING LORES 5-BITPLANE & HIRES 2-BITPLANE IN ONE PAL FRAME
 * ----------------------------------------------------------------------------
 * One of Amiga's superpowers that PC VGA cards could only dream of in 1994 was
 * **mid-frame Copper resolution switching** (`BPLCON0`):
 *
 *   - Scanlines `27..45`   (`$18:04` beat): **640px HIRES, 2 bitplanes** (4 colors)
 *     for crisp top banner typography.
 *   - Scanlines `73..179`  (`$18:00` beat): **320px LoRes, 5 bitplanes** (32 colors)
 *     for rich full-color center artwork over deep `#000033` midnight blue.
 *   - Scanlines `209..227` (`$18:07` beat): **640px HIRES, 2 bitplanes** again
 *     for the bottom banner.
 *
 * All three bands coexist on the exact same 50 Hz PAL frame because the Copper
 * rewrites `BPLCON0`, `BPLxPTH/L`, and `COLOR00..31` on the fly during horizontal
 * blanking! Rendering our browser canvas natively at `640 × 256` lets those
 * razor-sharp 640px HIRES banners shine cleanly alongside the 320px center logo.
 */

import { readAbgrPalette } from './fixed.js';
import { resolveWideTarget } from './wide_bg_wings.js';

export class Part10Flash {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.centerPix = assets['part10_center.bin'];
    this.topPix = assets['part10_top.bin'];
    this.botPix = assets['part10_bot.bin'];
    const palRaw = assets['part10_palettes.bin'];
    this.centerPal = readAbgrPalette(palRaw, 32, 0);
    this.bannerPal = readAbgrPalette(palRaw, 4, 32 * 4);
    this.reset();
  }

  reset() {
    this.showTop = false;
    this.showBot = false;
  }

  stepVbl(syncWord) {
    if (syncWord >= 0x1804) this.showTop = true;
    if (syncWord >= 0x1807) this.showBot = true;
  }

  render(outFb, width, height) {
    const bg = this.bannerPal[0];
    const cPal = this.centerPal;
    const bPal = this.bannerPal;
    const cPix = this.centerPix;
    const tPix = this.topPix;
    const botPix = this.botPix;

    // Native arbitrary-aspect widescreen: extend `#000033` midnight-blue Copper backdrop edge-to-edge,
    // and extend the `#000000` black band (`cPal[0]`) cleanly screen-wide behind the framed preview (`sy = 73..179`)!
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const hires = wt.hires;
      const padH = hires ? (wt.padLo << 1) : wt.padLo;
      const bandBg = cPal[0];
      for (let sy = 0; sy < 256; sy++) {
        const dstBase = sy * width;
        if (sy >= 73 && sy < 180) {
          outFb.fill(bandBg, dstBase, dstBase + width);
          const row = (sy - 73) * 320;
          if (hires) {
            for (let cx = 0, d = dstBase + padH; cx < 320; cx++, d += 2) {
              const c = cPal[cPix[row + cx] & 31];
              outFb[d] = c; outFb[d + 1] = c;
            }
          } else {
            for (let cx = 0; cx < 320; cx++) outFb[dstBase + padH + cx] = cPal[cPix[row + cx] & 31];
          }
          continue;
        }
        outFb.fill(bg, dstBase, dstBase + width);
        if (sy >= 27 && sy < 46 && this.showTop) {
          const row = (sy - 27) * 640;
          if (hires) {
            for (let tx = 0; tx < 640; tx++) outFb[dstBase + padH + tx] = bPal[tPix[row + tx] & 3];
          } else {
            for (let dx = 0; dx < 320; dx++) outFb[dstBase + padH + dx] = bPal[tPix[row + (dx << 1)] & 3];
          }
        } else if (sy >= 209 && sy < 228 && this.showBot) {
          const row = (sy - 209) * 640;
          if (hires) {
            for (let bx = 0; bx < 640; bx++) outFb[dstBase + padH + bx] = bPal[botPix[row + bx] & 3];
          } else {
            for (let dx = 0; dx < 320; dx++) outFb[dstBase + padH + dx] = bPal[botPix[row + (dx << 1)] & 3];
          }
        }
      }
      return;
    }

    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * 256) / height) | 0;
      const dstBase = dy * width;

      if (sy >= 27 && sy < 46) {
        if (!this.showTop) {
          outFb.fill(bg, dstBase, dstBase + width);
        } else {
          const row = (sy - 27) * 640;
          for (let dx = 0; dx < width; dx++) {
            const tx = ((dx * 640) / width) | 0;
            outFb[dstBase + dx] = bPal[tPix[row + tx] & 3];
          }
        }
      } else if (sy >= 73 && sy < 180) {
        const row = (sy - 73) * 320;
        for (let dx = 0; dx < width; dx++) {
          const cx = ((dx * 320) / width) | 0;
          outFb[dstBase + dx] = cPal[cPix[row + cx] & 31];
        }
      } else if (sy >= 209 && sy < 228) {
        if (!this.showBot) {
          outFb.fill(bg, dstBase, dstBase + width);
        } else {
          const row = (sy - 209) * 640;
          for (let dx = 0; dx < width; dx++) {
            const bx = ((dx * 640) / width) | 0;
            outFb[dstBase + dx] = bPal[botPix[row + bx] & 3];
          }
        }
      } else {
        outFb.fill(bg, dstBase, dstBase + width);
      }
    }
  }
}
