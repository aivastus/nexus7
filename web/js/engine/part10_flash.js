/**
 * Nexus 7 — Part 10: 3-Beat Synchronized Title Card Reveal
 * (`10b_part_093c72.bin`, sync `$18:00` – `$18:0B`)
 *
 * Exact port of `src/engine/part10_flash.zig`:
 *   - `$18:00`: 320×107×5bpp center artwork over deep midnight blue (`#000033`).
 *   - `$18:04`: Flashes in the 640×19×2bpp HIRES top text banner (Y = 27..45).
 *   - `$18:07`: Flashes in the 640×19×2bpp HIRES bottom text banner (Y = 209..227).
 */

import { readAbgrPalette } from './fixed.js';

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
