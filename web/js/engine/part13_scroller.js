/**
 * ============================================================================
 * Nexus 7 — Part 13: The Legendary Raytraced 3D Extruded Scroller
 * (`14_part_0a3562.bin`, sync `$24:00` – `$27:3E`)
 * ============================================================================
 *
 * CODER FOLKLORE — FAKING REAL-TIME 3D RAYTRACED EXTRUSION WITH BLITTER `$B8`
 * ----------------------------------------------------------------------------
 * Ask any Amiga scener what their jaw-drop moment in *Nexus 7* was, and half of
 * them will immediately say: *"that impossible raytraced 3D metallic scroller!"*
 * Towering chrome letters seem to emerge from a liquid-metal ribbon and plunge
 * straight down off the bottom of the screen at a locked 50 Hz. How on earth
 * did a 1994 Amiga 1200 pull that off?! Four interlocking hardware miracles:
 *
 *   1. **Just 16 Pre-Raytraced Ribbon Frames (`352×96×4bpp`)**:
 *      Andromeda didn't raytrace the letters — they pre-raytraced ONLY 16
 *      looping frames of a tilted, undulating metallic wave ribbon (`framesRaw`).
 *   2. **3D Vector Glyphs + Blitter XOR Fill into Bitplane 5 (`0x0282`)**:
 *      All 30 characters (`a..z . , - !`) are tiny 2D vector outlines pre-rotated
 *      once at init by the zero-multiply 3×3 matrix (`0x053a`), including entry
 *      0 `(-164, 46)` which magically transforms into the exact 3D scroll velocity
 *      `(-264, -980, +136)`! Every VBL, up to 16 active glyphs advance by `vel`,
 *      project onto `352×96`, and Blitter-XOR-fill onto **Bitplane 5** (`mask`).
 *   3. **Single-Pass Blitter Minterm `$B8` Vertical Extrusion (`0x0110`)**:
 *      Here is the genius stroke! One 4-channel Amiga Blitter cookie-cut pass
 *      with `BLTCON0 = $0FB8` runs top-to-bottom executing:
 *        `D[y, x] = mask[y, x] ? tex[y, x] : D[y - 1, x]`
 *      Wherever Bitplane 5 (`mask`) is `1`, it stamps the gleaming metallic
 *      ribbon texel (`pal[16..31]`, bright silver-white top face); wherever
 *      `mask` is `0`, it drags the texel straight down from row `y - 1` into
 *      `pal[0..15]` (cooler silver-blue vertical extruded walls)!
 *   4. **Free Infinite Bottom Walls via Copper `BPLxMOD = -56` (`$eb`)**:
 *      Scanlines `0..95` are pure black (`DIWSTRT = $8c71`); `96..191` display
 *      the 5-bitplane extruded ribbon; and at scanline `192` (`$eb`), the Copper
 *      drops Bitplane 5 (`BPLCON0 = $4201`) and sets **`BPLxMOD = -56`** (negative
 *      line width!) so the Amiga DMA simply re-fetches scanline 95 forever down
 *      to scanline 255 — extruding the 3D pillars to the bottom edge for ZERO
 *      CPU or Blitter cycles!
 *
 * Porting gotchas: Notice `frameIdx = 2` on reset (exact 2-VBL triple-buffered
 * mask ring `$fd0 -> $fd8 -> $fd4`), `fx = 16 + ...` (cropping the 352px `$71..$d1`
 * overscan buffer to the active 320px PAL viewport), and the 4-VBL decrunch
 * lead-in matching stock 14 MHz A1200 timing past `$24:00`!
 */

import { sinQ8, cosQ8, packAbgr, divTrunc, readU16LE, readI16LE, readAbgrPalette } from './fixed.js';

const FRAME_W = 352;
const FRAME_H = 96;
const NUM_FRAMES = 16;
const MAX_GLYPHS = 30;
const MAX_CONTOURS = 4;
const MAX_PTS = 24;
const MAX_SLOTS = 16;
const BLACK_ABGR = packAbgr(0, 0, 0);

function sByte(byteOff) {
  return sinQ8((byteOff & 0x0FFF) >> 1);
}

function cByte(byteOff) {
  return cosQ8((byteOff & 0x0FFF) >> 1);
}

function charToGlyph(ch) {
  if (ch >= 97 && ch <= 122) return ch - 97; // 'a'..'z'
  if (ch === 46) return 26; // '.'
  if (ch === 44) return 27; // ','
  if (ch === 45) return 28; // '-'
  if (ch === 33) return 29; // '!'
  return -1;
}

function cloneContours(srcContours, numContours) {
  const out = new Array(numContours);
  for (let i = 0; i < numContours; i++) {
    const c = srcContours[i];
    out[i] = {
      z: new Int32Array(c.z),
      x: new Int32Array(c.x),
      y: new Int32Array(c.y),
      count: c.count,
    };
  }
  return out;
}

export class Part13Scroller {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.pal = readAbgrPalette(assets['part13_palette.bin'], 32, 0);
    this.framesRaw = assets['part13_frames.bin'];
    this.scrolltext = assets['part13_scrolltext.bin'];

    const vfontRaw = assets['part13_vfont.bin'];
    const widthsRaw = assets['part13_widths.bin'];

    // Verbatim 68020 3×3 Q8 rotation matrix (`14_part @ 0x053a..0x0648`)
    let d0 = 0x0D30;
    let d1 = 0x0000;
    let d2 = 0x0F40;
    const d7 = 0x0FFF;

    let d3 = (d0 - d1) & d7;
    let d4 = (d0 + d2) & d7;
    let d5 = (d0 - d2) & d7;
    const a4 = d4;
    const a5 = d5;
    const d6 = (d3 - d2) & d7;
    d3 = (d3 + d2) & d7;
    d4 = (d4 + d1) & d7;
    d5 = (d5 + d1) & d7;
    d0 = (d0 + d1) & d7;
    const a6 = d1;
    d1 = (d1 - d2) & d7;
    d2 = (d2 + a6) & d7;

    const m0 = (cByte(d2) + cByte(d1)) >> 1; // 245
    const m1 = (sByte(d1) - sByte(d2)) >> 1; // 74
    const m3 = (((cByte(d4) + cByte(d5) - cByte(d3) - cByte(d6)) >> 1) + sByte(a4) - sByte(a5)) >> 1; // -34
    const m4 = (((sByte(d5) + sByte(d3) - sByte(d4) - sByte(d6)) >> 1) + cByte(a4) + cByte(a5)) >> 1; // 110
    const m6 = (((sByte(d4) + sByte(d5) - sByte(d3) - sByte(d6)) >> 1) + cByte(a5) - cByte(a4)) >> 1; // 66
    const m7 = (((cByte(d4) - cByte(d5) - cByte(d3) + cByte(d6)) >> 1) + sByte(a4) + sByte(a5)) >> 1; // -219

    this.glyphs = new Array(MAX_GLYPHS);
    for (let g = 0; g < MAX_GLYPHS; g++) {
      this.glyphs[g] = {
        contours: [],
        numContours: 0,
        widthVbls: readU16LE(widthsRaw, g * 2),
      };
    }

    this.velZ = 0;
    this.velX = 0;
    this.velY = 0;

    // Verbatim `0x0656..0x06ac` parser & 3D pre-transformer
    const totalWords = vfontRaw.byteLength >>> 1;
    let wi = 0;
    let entryIdx = 0;
    if (wi < totalWords) {
      let xRaw = readI16LE(vfontRaw, wi * 2);
      wi++;
      while (true) {
        const contoursTmp = [];
        let nc = 0;
        while (true) {
          const cz = [];
          const cx = [];
          const cy = [];
          while (true) {
            if (wi >= totalWords) break;
            const yRaw = readI16LE(vfontRaw, wi * 2);
            wi++;

            const pxW = xRaw + 160;
            const pyW = yRaw - 46;
            const pz = m6 * pxW + m7 * pyW;
            const px = m0 * pxW + m1 * pyW;
            const py = m3 * pxW + m4 * pyW;

            if (cz.length < MAX_PTS) {
              cz.push(pz);
              cx.push(px);
              cy.push(py);
            }

            if (wi >= totalWords) break;
            xRaw = readI16LE(vfontRaw, wi * 2);
            wi++;
            if (xRaw < 0) break;
          }
          if (cz.length > 0 && nc < MAX_CONTOURS) {
            contoursTmp.push({
              z: new Int32Array(cz),
              x: new Int32Array(cx),
              y: new Int32Array(cy),
              count: cz.length,
            });
            nc++;
          }
          if (wi >= totalWords) break;
          xRaw = readI16LE(vfontRaw, wi * 2);
          wi++;
          if (xRaw < 0) break;
        }

        if (entryIdx === 0) {
          if (nc > 0 && contoursTmp[0].count > 0) {
            this.velZ = contoursTmp[0].z[0];
            this.velX = contoursTmp[0].x[0];
            this.velY = contoursTmp[0].y[0];
          }
        } else if (entryIdx - 1 < MAX_GLYPHS) {
          this.glyphs[entryIdx - 1].contours = contoursTmp;
          this.glyphs[entryIdx - 1].numContours = nc;
        }
        entryIdx++;

        if (wi >= totalWords) break;
        xRaw = readI16LE(vfontRaw, wi * 2);
        wi++;
        if (xRaw < 0) break;
      }
    }

    this.mask = new Uint8Array(FRAME_W * FRAME_H);
    this.fb96 = new Uint8Array(FRAME_W * FRAME_H);
    this.colVal = new Uint8Array(FRAME_W);
    this.row95Abgr320 = new Uint32Array(320);
    this.row95Abgr640 = new Uint32Array(640);
    this.nodesScratch = new Int32Array(MAX_PTS);
    this.sxScratch = new Int32Array(MAX_PTS);
    this.syScratch = new Int32Array(MAX_PTS);
    this.dirty = true;

    this.reset();
  }

  reset() {
    this.vbl = 0;
    // Exact triple-buffered mask ring (`$fd0 -> $fd8 -> $fd4`) +2 frame phase
    this.frameIdx = 2;
    this.slots = [];
    for (let si = 0; si < MAX_SLOTS; si++) {
      this.slots.push({ contours: [], numContours: 0, timer: 0 });
    }
    this.head = 0;
    this.tail = 1;
    this.slots[0].numContours = 0;
    this.slots[0].timer = 1;
    this.textPos = 0;
    this.finished = false;
    this.mask.fill(0);
    this.fb96.fill(0);
    this.dirty = false;
  }

  drawFilledPoly(ptsX, ptsY, n) {
    if (n < 3) return;
    let minY = FRAME_H;
    let maxY = -1;
    for (let i = 0; i < n; i++) {
      const py = ptsY[i];
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    minY = Math.max(0, minY);
    maxY = Math.min(FRAME_H - 1, maxY);
    if (minY > maxY) return;

    const nodes = this.nodesScratch;
    const mask = this.mask;

    for (let y = minY; y <= maxY; y++) {
      let nc = 0;
      let j = n - 1;
      for (let i = 0; i < n; i++) {
        const yi = ptsY[i];
        const yj = ptsY[j];
        if ((yi < y && yj >= y) || (yj < y && yi >= y)) {
          if (nc < MAX_PTS) {
            nodes[nc++] = ptsX[i] + divTrunc((y - yi) * (ptsX[j] - ptsX[i]), yj - yi);
          }
        }
        j = i;
      }
      for (let a = 1; a < nc; a++) {
        const key = nodes[a];
        let b = a;
        while (b > 0 && nodes[b - 1] > key) {
          nodes[b] = nodes[b - 1];
          b--;
        }
        nodes[b] = key;
      }
      const rowBase = y * FRAME_W;
      for (let k = 0; k + 1 < nc; k += 2) {
        const x0 = Math.max(0, nodes[k]);
        const x1 = Math.min(FRAME_W - 1, nodes[k + 1]);
        for (let x = x0; x <= x1; x++) {
          mask[rowBase + x] ^= 1;
        }
      }
    }
  }

  stepVbl() {
    this.vbl++;
    // Authentic stock 14 MHz A1200 decrunch lead-in (4 VBLs past `$24:00`)
    if (this.vbl <= 4) return;

    // 1. Exact 16-frame loop of the pre-raytraced metallic ribbon
    this.frameIdx = (this.frameIdx + 1) & (NUM_FRAMES - 1);

    // 2. Step all active 3D characters & spawn/retire
    let slotIdx = this.head;
    while (slotIdx !== this.tail) {
      const slot = this.slots[slotIdx];
      for (let ci = 0; ci < slot.numContours; ci++) {
        const c = slot.contours[ci];
        for (let pi = 0; pi < c.count; pi++) {
          c.z[pi] += this.velZ;
          c.x[pi] += this.velX;
          c.y[pi] += this.velY;
        }
      }

      slot.timer--;
      if (slot.timer === 0) {
        const nextSlot = this.tail;
        if (this.textPos < this.scrolltext.length) {
          const ch = this.scrolltext[this.textPos++];
          const gi = charToGlyph(ch);
          if (gi >= 0) {
            const g = this.glyphs[gi];
            this.slots[nextSlot] = {
              contours: cloneContours(g.contours, g.numContours),
              numContours: g.numContours,
              timer: g.widthVbls,
            };
          } else {
            this.slots[nextSlot] = { contours: [], numContours: 0, timer: 11 };
          }
        } else {
          this.finished = true;
          this.textPos = 0;
          this.slots[nextSlot] = { contours: [], numContours: 0, timer: 11 };
        }
        this.tail = (this.tail + 1) & (MAX_SLOTS - 1);
      }

      if (slot.timer === -65) {
        this.head = (this.head + 1) & (MAX_SLOTS - 1);
      }

      slotIdx = (slotIdx + 1) & (MAX_SLOTS - 1);
    }

    // Mark raster dirty so `render()` builds `mask` & `fb96` ONCE per drawn frame
    // instead of repeating 33,792-pixel extrusion on every catch-up VBL!
    this.dirty = true;
  }

  _rebuildFrame() {
    this.dirty = false;
    // 3. Project & XOR-fill all active 3D contours onto 352×96 bitplane 5
    this.mask.fill(0);
    const sx = this.sxScratch;
    const sy = this.syScratch;
    let slotIdx = this.head;
    while (slotIdx !== this.tail) {
      const slot = this.slots[slotIdx];
      for (let ci = 0; ci < slot.numContours; ci++) {
        const c = slot.contours[ci];
        if (c.count < 3) continue;
        let ok = true;
        for (let pi = 0; pi < c.count; pi++) {
          const denom = (c.z[pi] >> 8) + 128;
          if (denom <= 1) {
            ok = false;
            break;
          }
          sx[pi] = divTrunc(c.x[pi], denom) + 176;
          sy[pi] = divTrunc(c.y[pi], denom) + 48;
        }
        if (ok) {
          this.drawFilledPoly(sx, sy, c.count);
        }
      }
      slotIdx = (slotIdx + 1) & (MAX_SLOTS - 1);
    }

    // 4. Exact Amiga Blitter minterm `$B8` vertical extrusion
    const fbase = this.frameIdx * FRAME_H * 176;
    const framesRaw = this.framesRaw;
    const mask = this.mask;
    const fb96 = this.fb96;
    const colVal = this.colVal;
    colVal.fill(0);

    for (let y = 0; y < FRAME_H; y++) {
      const mrow = y * FRAME_W;
      const trow = fbase + y * 176;
      for (let x = 0; x < FRAME_W; x++) {
        if (mask[mrow + x] !== 0) {
          const packedB = framesRaw[trow + (x >>> 1)];
          const texV = (x & 1) === 0 ? (packedB >>> 4) : (packedB & 0x0F);
          colVal[x] = texV;
          fb96[mrow + x] = 16 | texV; // Bitplane 5 = 1: lit top face
        } else {
          fb96[mrow + x] = colVal[x]; // Bitplane 5 = 0: extruded vertical wall
        }
      }
    }
  }

  render(outFb, width, height) {
    if (this.dirty) this._rebuildFrame();
    const pal = this.pal;
    const fb96 = this.fb96;
    const lastRow = (FRAME_H - 1) * FRAME_W;

    if (width === 320 && height === 256) {
      outFb.fill(BLACK_ABGR, 0, 96 * 320);
      for (let sy = 0; sy < 96; sy++) {
        const rowOff = sy * FRAME_W + 16;
        const dstBase = (sy + 96) * 320;
        for (let dx = 0; dx < 320; dx++) {
          outFb[dstBase + dx] = pal[fb96[rowOff + dx]];
        }
      }
      const r95 = this.row95Abgr320;
      const lastOff = lastRow + 16;
      for (let dx = 0; dx < 320; dx++) {
        r95[dx] = pal[fb96[lastOff + dx] & 0x0F];
      }
      for (let sy = 192; sy < 256; sy++) {
        outFb.set(r95, sy * 320);
      }
      return;
    }

    if (width === 640 && height === 256) {
      outFb.fill(BLACK_ABGR, 0, 96 * 640);
      for (let sy = 0; sy < 96; sy++) {
        const rowOff = sy * FRAME_W + 16;
        const dstBase = (sy + 96) * 640;
        for (let sx = 0, d = dstBase; sx < 320; sx++, d += 2) {
          const c = pal[fb96[rowOff + sx]];
          outFb[d] = c;
          outFb[d + 1] = c;
        }
      }
      const r95 = this.row95Abgr640;
      const lastOff = lastRow + 16;
      for (let sx = 0, d = 0; sx < 320; sx++, d += 2) {
        const c = pal[fb96[lastOff + sx] & 0x0F];
        r95[d] = c;
        r95[d + 1] = c;
      }
      for (let sy = 192; sy < 256; sy++) {
        outFb.set(r95, sy * 640);
      }
      return;
    }

    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * 256) / height) | 0;
      const dstBase = dy * width;

      if (sy < 96) {
        outFb.fill(BLACK_ABGR, dstBase, dstBase + width);
        continue;
      }

      if (sy < 192) {
        const rowOff = (sy - 96) * FRAME_W;
        for (let dx = 0; dx < width; dx++) {
          const fx = 16 + (((dx * 320) / width) | 0);
          outFb[dstBase + dx] = pal[fb96[rowOff + fx]];
        }
      } else {
        // Copper wait `$eb`: `BPLxMOD = -56` repeats row 95 in 4-bitplane wall palette
        for (let dx = 0; dx < width; dx++) {
          const fx = 16 + (((dx * 320) / width) | 0);
          outFb[dstBase + dx] = pal[fb96[lastRow + fx] & 0x0F];
        }
      }
    }
  }
}
