/**
 * ============================================================================
 * Nexus 7 — Part 06: Jagged Crack Shutter + 18 Volumetric Light Beams
 * (`11_part_0a16c6.bin`, sync `$0C:22` – `$0C:3B`)
 * ============================================================================
 *
 * CODER FOLKLORE — BITPLANE-STACKED VOLUMETRIC LIGHT WITH BLITTER XOR FILL
 * ----------------------------------------------------------------------------
 * Lasting just 26 tracker rows (`~2.5 seconds`), this transition rips the space
 * nebula open down a jagged lightning-like crack while blazing volumetric rays
 * erupt out of the fissure into a pure whiteout — using one of the Amiga
 * Blitter's coolest built-in hardware superpowers:
 *
 *   1. **Hardware Blitter Area Fill (`BLTCON1 = $0012` Exclusive-OR Fill)**:
 *      On an Amiga, you don't scan-convert convex polygons with the CPU! You
 *      draw ONLY single-pixel outlines using the Blitter's hardware line-drawer
 *      (one pixel per scanline per edge), then trigger a single descending
 *      Blitter DMA pass with Exclusive-OR fill enabled. The Blitter sweeps right-
 *      to-left across the bitplane flipping a carry bit every time it hits an
 *      edge pixel, filling arbitrary polygons at DMA speed!
 *   2. **Zero-Alpha-Blend Volumetric Overlap (`3` Independent Light Bitplanes)**:
 *      Each of the `18` shooting beams (9 left, 9 right) is projected from
 *      `(160, 128)` out to the `336×256` overscan border (`BUF_W = 336`, cropped
 *      by `BUF_X_OFF = 16`!) and XOR-filled into ONE of 3 light bitplanes
 *      (`bit 2, 3, or 4`). Whenever two or three beams overlap on different
 *      bitplanes, their binary bitmask automatically indexes a brighter tier of
 *      the 32-color AGA palette — giving lush additive volumetric light shafts
 *      with ZERO per-pixel blending math!
 *   3. **Strobing Width Table (`0x0450`)**:
 *      Look closely at `BEAM_WIDTH_LUT[20..35]`: alternating `[0, 0]` zero-width
 *      gaps right in the middle of each beam's lifespan make the rays crackle and
 *      flicker like an unstable plasma rift before fading the whole 32-color
 *      palette to pure `#FFFFFF` (`120a..12ea`)!
 */

import { packAbgr, clamp, divTrunc, readU32LE } from './fixed.js';

export const SRC_W = 320;
export const SRC_H = 256;
const BUF_W = 336;
const BUF_X_OFF = 16;
const WIDE_LO_W = 424;
const WIDE_HIRES_W = 848;
const WIDE_PAD_LO = 52;
const WIDE_BUF_W = 440; // 16 overscan + 424 active 16:9 width
const WIDE_MAX_X = WIDE_BUF_W - 1;

const CRACK_PTS = [
  [160, 0], [190, 32], [158, 64], [147, 96], [166, 128],
  [180, 160], [146, 192], [139, 224], [158, 256],
];

const BEAM_WIDTH_LUT = [
  [0, 0], [-2, 2], [-4, 4], [-6, 6], [-8, 8], [-10, 10], [-12, 12], [-14, 14],
  [-15, 15], [-16, 16], [-16, 17], [-17, 18], [-17, 18], [-17, 18], [-16, 17], [-15, 16],
  [-14, 15], [-12, 13], [-10, 12], [-8, 10], [0, 0], [0, 0], [0, 0], [-10, 10],
  [0, 0], [0, 0], [0, 0], [-12, 12], [0, 0], [0, 0], [0, 0], [-14, 14],
  [0, 0], [0, 0], [0, 0], [-16, 16], [-18, 18], [-23, 23], [-24, 24], [-25, 25],
  [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25],
  [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25],
  [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25], [-25, 25],
];

function castRayToBorder(px, py) {
  const ox = 160, oy = 128;
  const dx = px - ox, dy = py - oy;
  let qx, qy;

  if (dy === 0) {
    qy = oy;
    qx = dx < 0 ? 0 : (dx > 0 ? 0x14F : ox);
    return [qx, qy];
  } else if (dy < 0) {
    qx = ox + divTrunc(dx * oy, -dy);
    qy = 0;
  } else {
    qx = ox + divTrunc(dx * (255 - oy), dy);
    qy = 255;
  }

  if (qx < 0) {
    qy = oy + divTrunc((qy - oy) * ox, -(qx - ox));
    qx = 0;
  } else if (qx > 0x14F) {
    qy = oy + divTrunc((qy - oy) * (0x14F - ox), qx - ox);
    qx = 0x14F;
  }
  return [clamp(qx, 0, 0x14F), clamp(qy, 0, 255)];
}

function castRayToWideBorder(px, py) {
  const ox = 160 + WIDE_PAD_LO, oy = 128;
  const dx = px - ox, dy = py - oy;
  let qx, qy;

  if (dy === 0) {
    qy = oy;
    qx = dx < 0 ? 0 : (dx > 0 ? WIDE_MAX_X : ox);
    return [qx, qy];
  } else if (dy < 0) {
    qx = ox + divTrunc(dx * oy, -dy);
    qy = 0;
  } else {
    qx = ox + divTrunc(dx * (255 - oy), dy);
    qy = 255;
  }

  if (qx < 0) {
    qy = oy + divTrunc((qy - oy) * ox, -(qx - ox));
    qx = 0;
  } else if (qx > WIDE_MAX_X) {
    qy = oy + divTrunc((qy - oy) * (WIDE_MAX_X - ox), qx - ox);
    qx = WIDE_MAX_X;
  }
  return [clamp(qx, 0, WIDE_MAX_X), clamp(qy, 0, 255)];
}

export class Part06Crack {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.bgPixels = assets['part04_bg.bin'];

    const palBytes = assets['part06_palette.bin'];
    this.targetPalRgb = new Uint32Array(32);
    for (let i = 0; i < 32; i++) {
      this.targetPalRgb[i] = readU32LE(palBytes, i * 4);
    }

    this.crackX = new Int32Array(SRC_H);
    for (let seg = 0; seg < 8; seg++) {
      const p0 = CRACK_PTS[seg];
      const p1 = CRACK_PTS[seg + 1];
      const x0 = p0[0], y0 = p0[1];
      const x1 = p1[0], y1 = p1[1];
      const dy = y1 - y0;
      for (let k = 0; k < dy; k++) {
        const y = y0 + k;
        if (y < SRC_H) {
          this.crackX[y] = x0 + divTrunc((x1 - x0) * k, dy);
        }
      }
    }

    // Single packed 3-plane XOR edge buffer (bits 0..2 = planes 0..2) replaces
    // 3 separate 86 KB edge arrays & sweeps — 7× less work, 100% bit-identical!
    this.edgeBits = new Uint8Array(SRC_H * BUF_W);
    this.beamMask = new Uint8Array(SRC_W * SRC_H);
    this.canvas = new Uint32Array(SRC_W * SRC_H);
    this.livePal = new Uint32Array(32);
    this.wingBgCol = packAbgr(0, 0, 0);
    this.wideEnabled = false;
    this.wideEdgeBits = null;
    this.wideBeamMask = null;
    this.prng = new Uint16Array(4);
    this.beams = [];
    for (let bi = 0; bi < 18; bi++) {
      this.beams.push({ life: 0, plane: 0, segIdx: 0, phase: 0, age: 0 });
    }

    this.reset();
  }

  reset() {
    this.progress = 0;
    this.prng[0] = 0x20F6;
    this.prng[1] = 0xFEFF;
    this.prng[2] = 0x8903;
    this.prng[3] = 0xFE23;
    for (let i = 0; i < 18; i++) {
      const b = this.beams[i];
      b.life = 0; b.plane = 0; b.segIdx = 0; b.phase = 0; b.age = 0;
    }
    this.edgeBits.fill(0);
    this.beamMask.fill(0);
    if (this.wideEdgeBits) this.wideEdgeBits.fill(0);
    if (this.wideBeamMask) this.wideBeamMask.fill(0);
    this.canvas.fill(packAbgr(0, 0, 0));
    this._updatePalette();
  }

  _plotWideXorEdge(plane, x0In, y0In, x1In, y1In) {
    let x0 = clamp(x0In, 0, WIDE_MAX_X);
    let y0 = clamp(y0In, 0, SRC_H - 1);
    let x1 = clamp(x1In, 0, WIDE_MAX_X);
    let y1 = clamp(y1In, 0, SRC_H - 1);
    if (y0 > y1) {
      let t = x0; x0 = x1; x1 = t;
      t = y0; y0 = y1; y1 = t;
    }
    const dy = y1 - y0;
    if (dy <= 0) return;

    const bit = 1 << plane;
    const buf = this.wideEdgeBits;
    const stepFp = divTrunc((x1 - x0) << 16, dy);
    let xFp = x0 << 16;
    for (let y = y0; y < y1; y++) {
      xFp = (xFp + stepFp) | 0;
      const xi = clamp(xFp >> 16, 0, WIDE_MAX_X);
      buf[y * WIDE_BUF_W + xi] ^= bit;
    }
  }

  _plotWideRightBorderEdge(plane, y0In, y1In) {
    let y0 = clamp(y0In, 0, SRC_H - 1);
    let y1 = clamp(y1In, 0, SRC_H - 1);
    if (y0 > y1) { const t = y0; y0 = y1; y1 = t; }
    const bit = 1 << plane;
    const buf = this.wideEdgeBits;
    for (let y = y0; y < y1; y++) {
      buf[y * WIDE_BUF_W + WIDE_MAX_X] ^= bit;
    }
  }

  _nextRand() {
    const p = this.prng;
    let d0 = p[0], d1 = p[1], d2 = p[2], d3 = p[3];
    let s = d1 + d0; d1 = s & 0xFFFF; let x = s >>> 16;
    s = d2 + d1 + x; d2 = s & 0xFFFF; x = s >>> 16;
    s = d3 + d2 + x; d3 = s & 0xFFFF; x = s >>> 16;
    s = d0 + d3 + x; d0 = s & 0xFFFF;
    p[0] = d0; p[1] = d1; p[2] = d2; p[3] = d3;
    return d0;
  }

  _plotXorEdge(plane, x0In, y0In, x1In, y1In) {
    let x0 = clamp(x0In, 0, BUF_W - 1);
    let y0 = clamp(y0In, 0, SRC_H - 1);
    let x1 = clamp(x1In, 0, BUF_W - 1);
    let y1 = clamp(y1In, 0, SRC_H - 1);
    if (y0 > y1) {
      let t = x0; x0 = x1; x1 = t;
      t = y0; y0 = y1; y1 = t;
    }
    const dy = y1 - y0;
    if (dy <= 0) return;

    const bit = 1 << plane;
    const buf = this.edgeBits;
    const stepFp = divTrunc((x1 - x0) << 16, dy);
    let xFp = x0 << 16;
    for (let y = y0; y < y1; y++) {
      xFp = (xFp + stepFp) | 0;
      const xi = clamp(xFp >> 16, 0, BUF_W - 1);
      buf[y * BUF_W + xi] ^= bit;
    }
  }

  _plotRightBorderEdge(plane, y0In, y1In) {
    let y0 = clamp(y0In, 0, SRC_H - 1);
    let y1 = clamp(y1In, 0, SRC_H - 1);
    if (y0 > y1) { const t = y0; y0 = y1; y1 = t; }
    const bit = 1 << plane;
    const buf = this.edgeBits;
    for (let y = y0; y < y1; y++) {
      buf[y * BUF_W + (BUF_W - 1)] ^= bit;
    }
  }

  _stepBeams() {
    const leftOff = -(this.progress >> 3) + 15;
    const rightOff = (this.progress >> 3) + 17;

    for (let idx = 0; idx < 18; idx++) {
      const bm = this.beams[idx];
      const xOff = idx < 9 ? leftOff : rightOff;

      bm.life--;
      if (bm.life < 0) {
        bm.life = (this._nextRand() & 0xFF) + 1;
        let p = 0;
        while (p === 0) p = this._nextRand() & 3;
        bm.plane = p - 1;
        bm.segIdx = this._nextRand() & 7;
        bm.phase = this._nextRand() & 0x7F;
        bm.age = 0;
      }

      const p0 = CRACK_PTS[bm.segIdx];
      const p1 = CRACK_PTS[bm.segIdx + 1];
      const lut = BEAM_WIDTH_LUT[bm.age < 63 ? bm.age : 63];
      const tHi = bm.phase + lut[1];
      const tLo = bm.phase + lut[0];

      if (tHi < 0 || tHi >= 128 || tLo < 0 || tLo >= 128) {
        bm.life = 0;
        continue;
      }

      if (tHi !== tLo) {
        const segDx = p1[0] - p0[0];
        const segDy = p1[1] - p0[1];
        const pHiX = p0[0] + ((segDx * tHi) >> 7) + xOff;
        const pHiY = p0[1] + ((segDy * tHi) >> 7);
        const pLoX = p0[0] + ((segDx * tLo) >> 7) + xOff;
        const pLoY = p0[1] + ((segDy * tLo) >> 7);

        const qHi = castRayToBorder(pHiX, pHiY);
        const qLo = castRayToBorder(pLoX, pLoY);

        const pl = bm.plane;
        this._plotXorEdge(pl, pLoX, pLoY, pHiX, pHiY);
        this._plotXorEdge(pl, pHiX, pHiY, qHi[0], qHi[1]);
        this._plotXorEdge(pl, qLo[0], qLo[1], pLoX, pLoY);
        if (qLo[0] === 0x14F || qHi[0] === 0x14F) {
          this._plotRightBorderEdge(pl, qLo[1], qHi[1]);
        }

        if (this.wideEnabled) {
          if (!this.wideEdgeBits) {
            this.wideEdgeBits = new Uint8Array(SRC_H * WIDE_BUF_W);
            this.wideBeamMask = new Uint8Array(WIDE_LO_W * SRC_H);
          }
          const wpHiX = pHiX + WIDE_PAD_LO;
          const wpLoX = pLoX + WIDE_PAD_LO;
          const wqHi = castRayToWideBorder(wpHiX, pHiY);
          const wqLo = castRayToWideBorder(wpLoX, pLoY);
          this._plotWideXorEdge(pl, wpLoX, pLoY, wpHiX, pHiY);
          this._plotWideXorEdge(pl, wpHiX, pHiY, wqHi[0], wqHi[1]);
          this._plotWideXorEdge(pl, wqLo[0], wqLo[1], wpLoX, pLoY);
          if (wqLo[0] === WIDE_MAX_X || wqHi[0] === WIDE_MAX_X) {
            this._plotWideRightBorderEdge(pl, wqLo[1], wqHi[1]);
          }
        }
      }

      bm.phase += 2;
      bm.age++;
    }

    // Single-pass 3-plane Blitter descending exclusive XOR fill (`BLTCON1 = $0012`),
    // clearing `edgeBits` on the fly so zero `.fill(0)` passes are needed!
    const mask = this.beamMask;
    const eBuf = this.edgeBits;
    for (let y = 0; y < SRC_H; y++) {
      const eBase = y * BUF_W;
      const mBase = y * SRC_W;
      let fill = 0;
      for (let x = BUF_W - 1; x >= BUF_X_OFF; x--) {
        const e = eBuf[eBase + x];
        mask[mBase + (x - BUF_X_OFF)] = fill;
        if (e !== 0) {
          fill ^= e;
          eBuf[eBase + x] = 0;
        }
      }
      for (let x = BUF_X_OFF - 1; x >= 0; x--) {
        if (eBuf[eBase + x] !== 0) eBuf[eBase + x] = 0;
      }
    }

    if (this.wideEnabled && this.wideEdgeBits) {
      const wMask = this.wideBeamMask;
      const wBuf = this.wideEdgeBits;
      for (let y = 0; y < SRC_H; y++) {
        const eBase = y * WIDE_BUF_W;
        const mBase = y * WIDE_LO_W;
        let fill = 0;
        for (let x = WIDE_BUF_W - 1; x >= BUF_X_OFF; x--) {
          const e = wBuf[eBase + x];
          wMask[mBase + (x - BUF_X_OFF)] = fill;
          if (e !== 0) {
            fill ^= e;
            wBuf[eBase + x] = 0;
          }
        }
        for (let x = BUF_X_OFF - 1; x >= 0; x--) {
          if (wBuf[eBase + x] !== 0) wBuf[eBase + x] = 0;
        }
      }
    }
  }

  stepVbl() {
    this._stepBeams();
    this._updatePalette();
    if (this.progress < 0x1FE) {
      this.progress = Math.min(0x1FE, this.progress + 3);
    }
  }

  _updatePalette() {
    let t = divTrunc(this.progress * 0x9E, 0x1FE) - 0x1E;
    if (t < 0) t = 0;
    const d0 = 128 - (t < 128 ? t : 128);
    const target = this.targetPalRgb;
    const live = this.livePal;

    for (let i = 0; i < 32; i++) {
      const c = target[i];
      const cr = (c >>> 16) & 0xFF;
      const cg = (c >>> 8) & 0xFF;
      const cb = c & 0xFF;
      const r = clamp((((cr - 255) * d0) >> 7) + 255, 0, 255);
      const g = clamp((((cg - 255) * d0) >> 7) + 255, 0, 255);
      const b = clamp((((cb - 255) * d0) >> 7) + 255, 0, 255);
      live[i] = packAbgr(r, g, b);
    }
    const w0 = clamp(((-255 * d0) >> 7) + 255, 0, 255);
    this.wingBgCol = packAbgr(w0, w0, w0);
  }

  render(outFb, width, height) {
    const sep = this.progress >> 3;
    const crackX = this.crackX;
    const bgPx = this.bgPixels;
    const beamMask = this.beamMask;
    const pal = this.livePal;

    // Native 16:9 widescreen (`848×256` HIRES / `424×256` LoRes):
    // Keeps `part04_bg.bin` centered in 4:3 while casting all 18 volumetric rays and
    // the final `#FFFFFF` whiteout seamlessly across the entire 16:9 screen into Part 7!
    if (height === SRC_H && (width === WIDE_HIRES_W || width === WIDE_LO_W)) {
      this.wideEnabled = true;
      const wMask = this.wideBeamMask;
      const wingBg = this.wingBgCol;
      const hires = width === WIDE_HIRES_W;

      for (let y = 0; y < SRC_H; y++) {
        const cx = crackX[y];
        const leftEdge = cx - sep;
        const rightEdge = cx + sep;
        const rowBase = y * SRC_W;
        const wRowBase = y * WIDE_LO_W;
        const dstBase = y * width;
        const leftEnd = leftEdge < 0 ? 0 : (leftEdge > SRC_W ? SRC_W : leftEdge);
        const midEnd = rightEdge + 1 < leftEnd ? leftEnd : (rightEdge + 1 > SRC_W ? SRC_W : rightEdge + 1);

        // Left wing (`wx = 0..51`)
        for (let wx = 0; wx < WIDE_PAD_LO; wx++) {
          const bm = wMask ? wMask[wRowBase + wx] : 0;
          const c = bm === 0 ? wingBg : pal[((bm >>> 1) << 3) + (bm & 1) * 3];
          if (hires) { const o = dstBase + (wx << 1); outFb[o] = c; outFb[o + 1] = c; }
          else outFb[dstBase + wx] = c;
        }
        // Center 320px (`wx = 52..371`, bit-exact 4:3)
        for (let x = 0; x < leftEnd; x++) {
          const bm = beamMask[rowBase + x];
          const sx = x + sep;
          const bg = sx < SRC_W ? bgPx[rowBase + sx] : 2;
          const slot = (bg >= 1 && bg <= 3) ? bg - 1 : 1;
          const c = pal[((bm >>> 1) << 3) + (bm & 1) * 3 + slot];
          const wx = WIDE_PAD_LO + x;
          if (hires) { const o = dstBase + (wx << 1); outFb[o] = c; outFb[o + 1] = c; }
          else outFb[dstBase + wx] = c;
        }
        for (let x = leftEnd; x < midEnd; x++) {
          const bm = beamMask[rowBase + x];
          const c = pal[((bm >>> 1) << 3) + 6 + (bm & 1)];
          const wx = WIDE_PAD_LO + x;
          if (hires) { const o = dstBase + (wx << 1); outFb[o] = c; outFb[o + 1] = c; }
          else outFb[dstBase + wx] = c;
        }
        for (let x = midEnd; x < SRC_W; x++) {
          const bm = beamMask[rowBase + x];
          const sx = x - sep;
          const bg = sx >= 0 ? bgPx[rowBase + sx] : 2;
          const slot = (bg >= 1 && bg <= 3) ? bg - 1 : 1;
          const c = pal[((bm >>> 1) << 3) + (bm & 1) * 3 + slot];
          const wx = WIDE_PAD_LO + x;
          if (hires) { const o = dstBase + (wx << 1); outFb[o] = c; outFb[o + 1] = c; }
          else outFb[dstBase + wx] = c;
        }
        // Right wing (`wx = 372..423`)
        for (let wx = WIDE_PAD_LO + SRC_W; wx < WIDE_LO_W; wx++) {
          const bm = wMask ? wMask[wRowBase + wx] : 0;
          const c = bm === 0 ? wingBg : pal[((bm >>> 1) << 3) + (bm & 1) * 3];
          if (hires) { const o = dstBase + (wx << 1); outFb[o] = c; outFb[o + 1] = c; }
          else outFb[dstBase + wx] = c;
        }
      }
      return;
    }

    const canvas = this.canvas;

    for (let y = 0; y < SRC_H; y++) {
      const cx = crackX[y];
      const leftEdge = cx - sep;
      const rightEdge = cx + sep;
      const rowBase = y * SRC_W;
      const leftEnd = leftEdge < 0 ? 0 : (leftEdge > SRC_W ? SRC_W : leftEdge);
      const midEnd = rightEdge + 1 < leftEnd ? leftEnd : (rightEdge + 1 > SRC_W ? SRC_W : rightEdge + 1);

      for (let x = 0; x < leftEnd; x++) {
        const bm = beamMask[rowBase + x];
        const sx = x + sep;
        const bg = sx < SRC_W ? bgPx[rowBase + sx] : 2;
        const slot = (bg >= 1 && bg <= 3) ? bg - 1 : 1;
        canvas[rowBase + x] = pal[((bm >>> 1) << 3) + (bm & 1) * 3 + slot];
      }
      for (let x = leftEnd; x < midEnd; x++) {
        const bm = beamMask[rowBase + x];
        canvas[rowBase + x] = pal[((bm >>> 1) << 3) + 6 + (bm & 1)];
      }
      for (let x = midEnd; x < SRC_W; x++) {
        const bm = beamMask[rowBase + x];
        const sx = x - sep;
        const bg = sx >= 0 ? bgPx[rowBase + sx] : 2;
        const slot = (bg >= 1 && bg <= 3) ? bg - 1 : 1;
        canvas[rowBase + x] = pal[((bm >>> 1) << 3) + (bm & 1) * 3 + slot];
      }
    }

    if (width === SRC_W && height === SRC_H) {
      outFb.set(canvas);
    } else if (width === 640 && height === SRC_H) {
      for (let y = 0; y < SRC_H; y++) {
        const srcBase = y * SRC_W;
        const dstBase = y * 640;
        for (let sx = 0; sx < SRC_W; sx++) {
          const c = canvas[srcBase + sx];
          outFb[dstBase + sx * 2] = c;
          outFb[dstBase + sx * 2 + 1] = c;
        }
      }
    } else {
      const stepX = ((SRC_W << 16) / (width || 1)) >>> 0;
      for (let dy = 0; dy < height; dy++) {
        const sy = ((dy * SRC_H) / height) | 0;
        const srcBase = sy * SRC_W;
        const dstBase = dy * width;
        let sxFp = 0;
        for (let dx = 0; dx < width; dx++) {
          outFb[dstBase + dx] = canvas[srcBase + (sxFp >>> 16)];
          sxFp = (sxFp + stepX) >>> 0;
        }
      }
    }
  }
}
