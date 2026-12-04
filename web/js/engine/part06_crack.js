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
import { getWideBg, resolveWideTarget } from './wide_bg_wings.js';

export const SRC_W = 320;
export const SRC_H = 256;
const BUF_W = 336;
const BUF_X_OFF = 16;
const MAX_ROW_EDGES = 64;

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

let rayQx = 0;
let rayQy = 0;

const BG_SLOT_LUT = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  BG_SLOT_LUT[i] = (i >= 1 && i <= 3) ? (i - 1) : 1;
}

function castRayToBorder(px, py) {
  const ox = 160, oy = 128;
  const dx = px - ox, dy = py - oy;
  let qx, qy;

  if (dy === 0) {
    rayQx = dx < 0 ? 0 : (dx > 0 ? 0x14F : ox);
    rayQy = oy;
    return;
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
  rayQx = clamp(qx, 0, 0x14F);
  rayQy = clamp(qy, 0, 255);
}

function castRayToWideBorder(px, py, padLo, wideMaxX) {
  const ox = 160 + padLo, oy = 128;
  const dx = px - ox, dy = py - oy;
  let qx, qy;

  if (dy === 0) {
    rayQx = dx < 0 ? 0 : (dx > 0 ? wideMaxX : ox);
    rayQy = oy;
    return;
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
  } else if (qx > wideMaxX) {
    qy = oy + divTrunc((qy - oy) * (wideMaxX - ox), qx - ox);
    qx = wideMaxX;
  }
  rayQx = clamp(qx, 0, wideMaxX);
  rayQy = clamp(qy, 0, 255);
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
    this.crackXHi = new Int32Array(SRC_H);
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
          this.crackXHi[y] = (x0 << 1) + divTrunc(((x1 - x0) << 1) * k, dy);
        }
      }
    }

    // Single packed 3-plane XOR edge buffer (bits 0..2 = planes 0..2) replaces
    // 3 separate 86 KB edge arrays & sweeps — 7× less work, 100% bit-identical!
    this.edgeBits = new Uint8Array(SRC_H * BUF_W);
    this.beamMask = new Uint8Array(SRC_W * SRC_H);
    this.canvas = new Uint32Array(SRC_W * SRC_H);
    this.livePal = new Uint32Array(32);
    this.interpPal = new Uint32Array(32);
    this.wingBgCol = packAbgr(0, 0, 0);
    this.wideEnabled = false;
    this.wideLoW = 0;
    this.wideBufLoW = 0;
    this.wideMaskW = 0;
    this.wideEdgeBits = null;
    this.wideBeamMask = null;
    this.wideBgPixels = null;
    this.wideBgSlots = null;
    this.rowEdgeCount = new Uint8Array(SRC_H);
    this.rowEdgeXor = new Uint8Array(SRC_H);
    this.rowEdgeX = new Int16Array(SRC_H * MAX_ROW_EDGES);
    this.rowEdgeBit = new Uint8Array(SRC_H * MAX_ROW_EDGES);
    this.miniCol0 = new Uint32Array(8);
    this.miniCol1 = new Uint32Array(8);
    this.miniCol2 = new Uint32Array(8);
    this.miniMid = new Uint32Array(8);
    this.lastMaskAlpha = -1;
    this.prng = new Uint16Array(4);
    this.beams = [];
    for (let bi = 0; bi < 18; bi++) {
      this.beams.push({
        life: 0, plane: 0, segIdx: 0, phase: 0, age: 0,
        prevActive: false, prevLoX: 0, prevLoY: 0, prevHiX: 0, prevHiY: 0,
        curActive: false, curPlane: 0, curLoX: 0, curLoY: 0, curHiX: 0, curHiY: 0,
      });
    }
    this.snapCount = 0;
    this.snapPlane = new Uint8Array(18);
    this.snapPLoX = new Int16Array(18);
    this.snapPLoY = new Int16Array(18);
    this.snapPHiX = new Int16Array(18);
    this.snapPHiY = new Int16Array(18);
    this.maskDirty43 = false;
    this.maskDirtyWide = false;
    this.prevProgress = 0;
    this.hasPrevCrack = false;

    this.reset();
  }

  reset() {
    this.progress = 0;
    this.prevProgress = 0;
    this.hasPrevCrack = false;
    this.prng[0] = 0x20F6;
    this.prng[1] = 0xFEFF;
    this.prng[2] = 0x8903;
    this.prng[3] = 0xFE23;
    for (let i = 0; i < 18; i++) {
      const b = this.beams[i];
      b.life = 0; b.plane = 0; b.segIdx = 0; b.phase = 0; b.age = 0;
      b.prevActive = false; b.curActive = false;
    }
    this.snapCount = 0;
    this.maskDirty43 = false;
    this.maskDirtyWide = false;
    this.lastMaskAlpha = -1;
    this.edgeBits.fill(0);
    this.beamMask.fill(0);
    this.rowEdgeCount.fill(0);
    this.rowEdgeXor.fill(0);
    this.canvas.fill(packAbgr(0, 0, 0));
    this._updatePalette();
  }

  _ensureWideBufs(loW, hires = false) {
    const maskW = hires ? (loW << 1) : loW;
    if (this.wideBufLoW === loW && this.wideMaskW === maskW && this.wideBgSlots) return;
    this.wideBufLoW = loW;
    this.wideMaskW = maskW;
    const wideBg = getWideBg(this.bgPixels, 'part04', loW);
    this.wideBgPixels = wideBg;
    const slots = new Uint8Array(loW * SRC_H);
    const slotLut = BG_SLOT_LUT;
    for (let i = 0; i < loW * SRC_H; i++) {
      slots[i] = slotLut[wideBg[i]];
    }
    this.wideBgSlots = slots;
    this.maskDirtyWide = true;
  }

  _plotWideXorEdge(plane, xOff, wideBufW, x0In, y0In, x1In, y1In) {
    const wideMaxX = wideBufW - 1;
    let x0 = clamp(x0In, 0, wideMaxX);
    let y0 = clamp(y0In, 0, SRC_H - 1);
    let x1 = clamp(x1In, 0, wideMaxX);
    let y1 = clamp(y1In, 0, SRC_H - 1);
    if (y0 > y1) {
      let t = x0; x0 = x1; x1 = t;
      t = y0; y0 = y1; y1 = t;
    }
    const dy = y1 - y0;
    if (dy <= 0) return;

    const bit = 1 << plane;
    const cntArr = this.rowEdgeCount;
    const xorArr = this.rowEdgeXor;
    const exArr = this.rowEdgeX;
    const ebArr = this.rowEdgeBit;
    const stepFp = divTrunc((x1 - x0) << 16, dy);
    let xFp = x0 << 16;
    for (let y = y0; y < y1; y++) {
      xFp = (xFp + stepFp) | 0;
      const col = clamp(xFp >> 16, 0, wideMaxX) - xOff;
      if (col > 0) {
        const c = cntArr[y];
        if (c < MAX_ROW_EDGES) {
          const base = y * MAX_ROW_EDGES + c;
          exArr[base] = col;
          ebArr[base] = bit;
          cntArr[y] = c + 1;
          xorArr[y] ^= bit;
        }
      }
    }
  }

  _plotWideRightBorderEdge(plane, xOff, wideBufW, y0In, y1In) {
    let y0 = clamp(y0In, 0, SRC_H - 1);
    let y1 = clamp(y1In, 0, SRC_H - 1);
    if (y0 > y1) { const t = y0; y0 = y1; y1 = t; }
    const col = (wideBufW - 1) - xOff;
    if (col <= 0) return;
    const bit = 1 << plane;
    const cntArr = this.rowEdgeCount;
    const xorArr = this.rowEdgeXor;
    const exArr = this.rowEdgeX;
    const ebArr = this.rowEdgeBit;
    for (let y = y0; y < y1; y++) {
      const c = cntArr[y];
      if (c < MAX_ROW_EDGES) {
        const base = y * MAX_ROW_EDGES + c;
        exArr[base] = col;
        ebArr[base] = bit;
        cntArr[y] = c + 1;
        xorArr[y] ^= bit;
      }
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
    let sc = 0;
    const snapPlane = this.snapPlane;
    const snapPLoX = this.snapPLoX;
    const snapPLoY = this.snapPLoY;
    const snapPHiX = this.snapPHiX;
    const snapPHiY = this.snapPHiY;

    for (let idx = 0; idx < 18; idx++) {
      const bm = this.beams[idx];
      const xOff = idx < 9 ? leftOff : rightOff;
      bm.prevActive = bm.curActive;
      bm.prevLoX = bm.curLoX;
      bm.prevLoY = bm.curLoY;
      bm.prevHiX = bm.curHiX;
      bm.prevHiY = bm.curHiY;
      bm.curActive = false;

      bm.life--;
      if (bm.life < 0) {
        bm.life = (this._nextRand() & 0xFF) + 1;
        let p = 0;
        while (p === 0) p = this._nextRand() & 3;
        bm.plane = p - 1;
        bm.segIdx = this._nextRand() & 7;
        bm.phase = this._nextRand() & 0x7F;
        bm.age = 0;
        bm.prevActive = false;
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
        const hiX = p0[0] + ((segDx * tHi) >> 7) + xOff;
        const hiY = p0[1] + ((segDy * tHi) >> 7);
        const loX = p0[0] + ((segDx * tLo) >> 7) + xOff;
        const loY = p0[1] + ((segDy * tLo) >> 7);
        snapPlane[sc] = bm.plane;
        snapPHiX[sc] = hiX;
        snapPHiY[sc] = hiY;
        snapPLoX[sc] = loX;
        snapPLoY[sc] = loY;
        bm.curActive = true;
        bm.curPlane = bm.plane;
        bm.curLoX = loX; bm.curLoY = loY;
        bm.curHiX = hiX; bm.curHiY = hiY;
        sc++;
      }

      bm.phase += 2;
      bm.age++;
    }

    this.snapCount = sc;
    this.maskDirty43 = true;
    this.maskDirtyWide = true;
  }

  _ensureMask43() {
    if (!this.maskDirty43) return;
    this.maskDirty43 = false;
    const sc = this.snapCount;
    const snapPlane = this.snapPlane;
    const snapPLoX = this.snapPLoX;
    const snapPLoY = this.snapPLoY;
    const snapPHiX = this.snapPHiX;
    const snapPHiY = this.snapPHiY;

    for (let i = 0; i < sc; i++) {
      const pl = snapPlane[i];
      const pLoX = snapPLoX[i], pLoY = snapPLoY[i];
      const pHiX = snapPHiX[i], pHiY = snapPHiY[i];
      castRayToBorder(pHiX, pHiY);
      const qHiX = rayQx, qHiY = rayQy;
      castRayToBorder(pLoX, pLoY);
      const qLoX = rayQx, qLoY = rayQy;

      this._plotXorEdge(pl, pLoX, pLoY, pHiX, pHiY);
      this._plotXorEdge(pl, pHiX, pHiY, qHiX, qHiY);
      this._plotXorEdge(pl, qLoX, qLoY, pLoX, pLoY);
      if (qLoX === 0x14F || qHiX === 0x14F) {
        this._plotRightBorderEdge(pl, qLoY, qHiY);
      }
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
  }

  _buildMaskWide(loW, padLo, hires, alpha) {
    this._ensureWideBufs(loW, hires);
    const maskW = this.wideMaskW;
    const xOff = hires ? (BUF_X_OFF << 1) : BUF_X_OFF;
    const wideBufW = maskW + xOff;
    const wideMaxX = wideBufW - 1;
    const padX = hires ? (padLo << 1) : padLo;
    const ox = (hires ? 320 : 160) + padX;
    const oy = 128;

    const useInterp = alpha > 0 && alpha < 1 && this.hasPrevCrack;
    if (!useInterp && !this.maskDirtyWide && this.lastMaskAlpha === 0) {
      return;
    }

    this.rowEdgeCount.fill(0);
    this.rowEdgeXor.fill(0);

    if (useInterp) {
      const beams = this.beams;
      for (let i = 0; i < 18; i++) {
        const bm = beams[i];
        if (!bm.curActive) continue;
        const pl = bm.curPlane;
        let loX = bm.curLoX, loY = bm.curLoY, hiX = bm.curHiX, hiY = bm.curHiY;
        if (bm.prevActive) {
          loX = bm.prevLoX + (loX - bm.prevLoX) * alpha;
          loY = bm.prevLoY + (loY - bm.prevLoY) * alpha;
          hiX = bm.prevHiX + (hiX - bm.prevHiX) * alpha;
          hiY = bm.prevHiY + (hiY - bm.prevHiY) * alpha;
        }
        const wpLoX = Math.round((hires ? loX * 2 : loX) + padX);
        const pLoY = Math.round(loY);
        const wpHiX = Math.round((hires ? hiX * 2 : hiX) + padX);
        const pHiY = Math.round(hiY);

        this._castRayToWide(wpHiX, pHiY, ox, oy, wideMaxX);
        const wqHiX = rayQx, wqHiY = rayQy;
        this._castRayToWide(wpLoX, pLoY, ox, oy, wideMaxX);
        const wqLoX = rayQx, wqLoY = rayQy;

        this._plotWideXorEdge(pl, xOff, wideBufW, wpLoX, pLoY, wpHiX, pHiY);
        this._plotWideXorEdge(pl, xOff, wideBufW, wpHiX, pHiY, wqHiX, wqHiY);
        this._plotWideXorEdge(pl, xOff, wideBufW, wqLoX, wqLoY, wpLoX, pLoY);
        if (wqLoX === wideMaxX || wqHiX === wideMaxX) {
          this._plotWideRightBorderEdge(pl, xOff, wideBufW, wqLoY, wqHiY);
        }
      }
      this.maskDirtyWide = true;
      this.lastMaskAlpha = alpha;
    } else {
      this.maskDirtyWide = false;
      this.lastMaskAlpha = 0;
      const sc = this.snapCount;
      const snapPlane = this.snapPlane;
      const snapPLoX = this.snapPLoX;
      const snapPLoY = this.snapPLoY;
      const snapPHiX = this.snapPHiX;
      const snapPHiY = this.snapPHiY;

      for (let i = 0; i < sc; i++) {
        const pl = snapPlane[i];
        const wpLoX = (hires ? (snapPLoX[i] << 1) : snapPLoX[i]) + padX;
        const pLoY = snapPLoY[i];
        const wpHiX = (hires ? (snapPHiX[i] << 1) : snapPHiX[i]) + padX;
        const pHiY = snapPHiY[i];
        this._castRayToWide(wpHiX, pHiY, ox, oy, wideMaxX);
        const wqHiX = rayQx, wqHiY = rayQy;
        this._castRayToWide(wpLoX, pLoY, ox, oy, wideMaxX);
        const wqLoX = rayQx, wqLoY = rayQy;

        this._plotWideXorEdge(pl, xOff, wideBufW, wpLoX, pLoY, wpHiX, pHiY);
        this._plotWideXorEdge(pl, xOff, wideBufW, wpHiX, pHiY, wqHiX, wqHiY);
        this._plotWideXorEdge(pl, xOff, wideBufW, wqLoX, wqLoY, wpLoX, pLoY);
        if (wqLoX === wideMaxX || wqHiX === wideMaxX) {
          this._plotWideRightBorderEdge(pl, xOff, wideBufW, wqLoY, wqHiY);
        }
      }
    }

    // Sort each row's sparse edge crossings ascending by X (0..maskW-1)
    const cntArr = this.rowEdgeCount;
    const exArr = this.rowEdgeX;
    const ebArr = this.rowEdgeBit;
    for (let y = 0; y < SRC_H; y++) {
      const n = cntArr[y];
      if (n <= 1) continue;
      const base = y * MAX_ROW_EDGES;
      for (let i = 1; i < n; i++) {
        const kx = exArr[base + i];
        const kb = ebArr[base + i];
        let j = i - 1;
        while (j >= 0 && exArr[base + j] > kx) {
          exArr[base + j + 1] = exArr[base + j];
          ebArr[base + j + 1] = ebArr[base + j];
          j--;
        }
        exArr[base + j + 1] = kx;
        ebArr[base + j + 1] = kb;
      }
    }
  }

  _castRayToWide(px, py, ox, oy, wideMaxX) {
    const dx = px - ox, dy = py - oy;
    let qx, qy;
    if (dy === 0) {
      rayQx = dx < 0 ? 0 : (dx > 0 ? wideMaxX : ox);
      rayQy = oy;
      return;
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
    } else if (qx > wideMaxX) {
      qy = oy + divTrunc((qy - oy) * (wideMaxX - ox), qx - ox);
      qx = wideMaxX;
    }
    rayQx = clamp(qx, 0, wideMaxX);
    rayQy = clamp(qy, 0, 255);
  }

  _ensureMaskWide(loW, padLo, hires = false) {
    this._buildMaskWide(loW, padLo, hires, 0);
  }

  stepVbl() {
    this.prevProgress = this.progress;
    this._stepBeams();
    this._updatePalette();
    if (this.progress < 0x1FE) {
      this.progress = Math.min(0x1FE, this.progress + 3);
    }
    this.hasPrevCrack = true;
  }

  _fillPalette(dst, prog) {
    let t = ((prog * 0x9E) / 0x1FE) - 0x1E;
    if (t < 0) t = 0;
    const d0 = 128 - (t < 128 ? t : 128);
    const target = this.targetPalRgb;

    for (let i = 0; i < 32; i++) {
      const c = target[i];
      const cr = (c >>> 16) & 0xFF;
      const cg = (c >>> 8) & 0xFF;
      const cb = c & 0xFF;
      const r = clamp(Math.round(((cr - 255) * d0) / 128) + 255, 0, 255);
      const g = clamp(Math.round(((cg - 255) * d0) / 128) + 255, 0, 255);
      const b = clamp(Math.round(((cb - 255) * d0) / 128) + 255, 0, 255);
      dst[i] = packAbgr(r, g, b);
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

  /** Pre-warms Part 06 wide mask & HIRES/LoRes scanline compositing JIT loops cleanly. */
  warmup(loW, hires, scratchFb) {
    const isWide = loW > SRC_W;
    const dstW = isWide ? (hires ? (loW << 1) : loW) : (hires ? 640 : SRC_W);
    if (isWide) {
      this.wideEnabled = true;
      this.wideLoW = loW;
      this._ensureMaskWide(loW, (loW - SRC_W) >>> 1, hires);
    } else {
      this._ensureMask43();
    }
    if (scratchFb && scratchFb.length >= dstW * SRC_H) {
      this.progress = 180;
      this.stepVbl();
      this.render(scratchFb, dstW, SRC_H, 0.5);
    }
    this.reset();
  }

  render(outFb, width, height, alpha = 0) {
    const a = (alpha > 0 && alpha < 1 && this.hasPrevCrack) ? alpha : 0;
    const curProg = a > 0
      ? (this.prevProgress + (this.progress - this.prevProgress) * a)
      : this.progress;
    let pal = this.livePal;
    if (a > 0) {
      this._fillPalette(this.interpPal, curProg);
      pal = this.interpPal;
    }
    const slotLut = BG_SLOT_LUT;

    // Native arbitrary-aspect widescreen (`loW * 2 × 256` HIRES / `loW × 256` LoRes):
    // Rips the entire loW×256 AI-outpainted nebula apart down the central jagged fissure
    // while casting all 18 volumetric rays and the final `#FFFFFF` whiteout across the screen!
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      const padLo = wt.padLo;
      this.wideEnabled = true;
      this.wideLoW = loW;
      this._buildMaskWide(loW, padLo, wt.hires, a);
      const wSlots = this.wideBgSlots;
      const cntArr = this.rowEdgeCount;
      const xorArr = this.rowEdgeXor;
      const exArr = this.rowEdgeX;
      const ebArr = this.rowEdgeBit;
      const mCol0 = this.miniCol0;
      const mCol1 = this.miniCol1;
      const mCol2 = this.miniCol2;
      const mMid = this.miniMid;
      for (let m = 0; m < 8; m++) {
        const baseOff = ((m & 6) << 2) + (m & 1) * 3;
        mCol0[m] = pal[baseOff];
        mCol1[m] = pal[baseOff + 1];
        mCol2[m] = pal[baseOff + 2];
        mMid[m] = pal[((m & 6) << 2) + 6 + (m & 1)];
      }

      if (!wt.hires) {
        const sep = Math.round(curProg * 0.125);
        const crackX = this.crackX;
        for (let y = 0; y < SRC_H; y++) {
          const wcx = crackX[y] + padLo;
          const leftEdge = wcx - sep;
          const rightEdge = wcx + sep;
          const wRowBase = y * loW;
          const leftEnd = leftEdge < 0 ? 0 : (leftEdge > loW ? loW : leftEdge);
          const midEnd = rightEdge + 1 < leftEnd ? leftEnd : (rightEdge + 1 > loW ? loW : rightEdge + 1);
          const leftSolidEnd = sep > 0 ? Math.min(leftEnd, loW - sep) : leftEnd;
          const rightBgStart = Math.max(midEnd, sep);

          const nEdge = cntArr[y];
          const eBase = y * MAX_ROW_EDGES;
          let bm = xorArr[y];
          let ei = 0;
          let wx = 0;
          while (wx < loW) {
            const nextEdge = ei < nEdge ? exArr[eBase + ei] : loW;
            const segEnd = nextEdge < loW ? nextEdge : loW;
            if (wx < segEnd) {
              const c0 = mCol0[bm], c1 = mCol1[bm], c2 = mCol2[bm], mc = mMid[bm];
              let x = wx;
              if (x < leftSolidEnd) {
                const end0 = segEnd < leftSolidEnd ? segEnd : leftSolidEnd;
                for (; x < end0; x++) {
                  const s = wSlots[wRowBase + x + sep];
                  outFb[wRowBase + x] = s === 0 ? c0 : (s === 1 ? c1 : c2);
                }
              }
              if (x < leftEnd && x < segEnd) {
                const end1 = segEnd < leftEnd ? segEnd : leftEnd;
                outFb.fill(c1, wRowBase + x, wRowBase + end1);
                x = end1;
              }
              if (x < midEnd && x < segEnd) {
                const end2 = segEnd < midEnd ? segEnd : midEnd;
                outFb.fill(mc, wRowBase + x, wRowBase + end2);
                x = end2;
              }
              if (x < rightBgStart && x < segEnd) {
                const end3 = segEnd < rightBgStart ? segEnd : rightBgStart;
                outFb.fill(c1, wRowBase + x, wRowBase + end3);
                x = end3;
              }
              if (x < segEnd) {
                for (; x < segEnd; x++) {
                  const s = wSlots[wRowBase + x - sep];
                  outFb[wRowBase + x] = s === 0 ? c0 : (s === 1 ? c1 : c2);
                }
              }
            }
            wx = segEnd;
            while (ei < nEdge && exArr[eBase + ei] === wx) {
              bm ^= ebArr[eBase + ei++];
            }
          }
        }
      } else {
        // Native HIRES widescreen (`hiW = loW * 2`): sparse scanline beam spans + 2px-paired wBgSlots
        const hiW = loW << 1;
        const padHi = padLo << 1;
        const sepHi = Math.round(curProg * 0.25);
        const sepMax = hiW - 1;
        const crackXHi = this.crackXHi;
        for (let y = 0; y < SRC_H; y++) {
          const hcx = crackXHi[y] + padHi;
          const leftEdge = hcx - sepHi;
          const rightEdge = hcx + sepHi;
          const rowBase = y * hiW;
          const bgRowBase = y * loW;
          const leftEnd = leftEdge < 0 ? 0 : (leftEdge > hiW ? hiW : leftEdge);
          const midEnd = rightEdge + 2 < leftEnd ? leftEnd : (rightEdge + 2 > hiW ? hiW : rightEdge + 2);
          const leftSolidEnd = sepHi > 0 ? Math.min(leftEnd, hiW - sepHi) : leftEnd;
          const rightBgStart = Math.max(midEnd, sepHi > sepMax ? sepMax : sepHi);

          const nEdge = cntArr[y];
          const eBase = y * MAX_ROW_EDGES;
          let bm = xorArr[y];
          let ei = 0;
          let hx = 0;
          while (hx < hiW) {
            const nextEdge = ei < nEdge ? exArr[eBase + ei] : hiW;
            const segEnd = nextEdge < hiW ? nextEdge : hiW;
            if (hx < segEnd) {
              const c0 = mCol0[bm], c1 = mCol1[bm], c2 = mCol2[bm], mc = mMid[bm];
              let x = hx;
              if (x < leftSolidEnd) {
                const end0 = segEnd < leftSolidEnd ? segEnd : leftSolidEnd;
                if (((x + sepHi) & 1) !== 0 && x < end0) {
                  const s = wSlots[bgRowBase + ((x + sepHi) >>> 1)];
                  outFb[rowBase + x] = s === 0 ? c0 : (s === 1 ? c1 : c2);
                  x++;
                }
                const end0Pair = end0 - 1;
                let bi = bgRowBase + ((x + sepHi) >>> 1);
                for (; x < end0Pair; x += 2, bi++) {
                  const s = wSlots[bi];
                  const col = s === 0 ? c0 : (s === 1 ? c1 : c2);
                  outFb[rowBase + x] = col;
                  outFb[rowBase + x + 1] = col;
                }
                if (x < end0) {
                  const s = wSlots[bi];
                  outFb[rowBase + x] = s === 0 ? c0 : (s === 1 ? c1 : c2);
                  x++;
                }
              }
              if (x < leftEnd && x < segEnd) {
                const end1 = segEnd < leftEnd ? segEnd : leftEnd;
                outFb.fill(c1, rowBase + x, rowBase + end1);
                x = end1;
              }
              if (x < midEnd && x < segEnd) {
                const end2 = segEnd < midEnd ? segEnd : midEnd;
                outFb.fill(mc, rowBase + x, rowBase + end2);
                x = end2;
              }
              if (x < rightBgStart && x < segEnd) {
                const end3 = segEnd < rightBgStart ? segEnd : rightBgStart;
                outFb.fill(c1, rowBase + x, rowBase + end3);
                x = end3;
              }
              if (x < segEnd) {
                if (((x - sepHi) & 1) !== 0 && x < segEnd) {
                  const s = wSlots[bgRowBase + ((x - sepHi) >>> 1)];
                  outFb[rowBase + x] = s === 0 ? c0 : (s === 1 ? c1 : c2);
                  x++;
                }
                const end4Pair = segEnd - 1;
                let bi = bgRowBase + ((x - sepHi) >>> 1);
                for (; x < end4Pair; x += 2, bi++) {
                  const s = wSlots[bi];
                  const col = s === 0 ? c0 : (s === 1 ? c1 : c2);
                  outFb[rowBase + x] = col;
                  outFb[rowBase + x + 1] = col;
                }
                if (x < segEnd) {
                  const s = wSlots[bi];
                  outFb[rowBase + x] = s === 0 ? c0 : (s === 1 ? c1 : c2);
                }
              }
            }
            hx = segEnd;
            while (ei < nEdge && exArr[eBase + ei] === hx) {
              bm ^= ebArr[eBase + ei++];
            }
          }
        }
      }
      return;
    }

    const sep = a > 0 ? Math.round(curProg * 0.125) : (this.progress >> 3);
    const crackX = this.crackX;

    this._ensureMask43();
    const bgPx = this.bgPixels;
    const beamMask = this.beamMask;
    const direct320 = width === SRC_W && height === SRC_H;
    const dst = direct320 ? outFb : this.canvas;

    for (let y = 0; y < SRC_H; y++) {
      const cx = crackX[y];
      const leftEdge = cx - sep;
      const rightEdge = cx + sep;
      const rowBase = y * SRC_W;
      const leftEnd = leftEdge < 0 ? 0 : (leftEdge > SRC_W ? SRC_W : leftEdge);
      const midEnd = rightEdge + 1 < leftEnd ? leftEnd : (rightEdge + 1 > SRC_W ? SRC_W : rightEdge + 1);
      const leftSolidEnd = sep > 0 ? Math.min(leftEnd, SRC_W - sep) : leftEnd;

      let x = 0;
      for (; x < leftSolidEnd; x++) {
        const bm = beamMask[rowBase + x];
        dst[rowBase + x] = pal[((bm & 6) << 2) + (bm & 1) * 3 + slotLut[bgPx[rowBase + x + sep]]];
      }
      for (; x < leftEnd; x++) {
        const bm = beamMask[rowBase + x];
        dst[rowBase + x] = pal[((bm & 6) << 2) + (bm & 1) * 3 + 1];
      }
      for (; x < midEnd; x++) {
        const bm = beamMask[rowBase + x];
        dst[rowBase + x] = pal[((bm & 6) << 2) + 6 + (bm & 1)];
      }
      const rightBgStart = Math.max(midEnd, sep);
      for (; x < rightBgStart && x < SRC_W; x++) {
        const bm = beamMask[rowBase + x];
        dst[rowBase + x] = pal[((bm & 6) << 2) + (bm & 1) * 3 + 1];
      }
      for (; x < SRC_W; x++) {
        const bm = beamMask[rowBase + x];
        dst[rowBase + x] = pal[((bm & 6) << 2) + (bm & 1) * 3 + slotLut[bgPx[rowBase + x - sep]]];
      }
    }

    if (direct320) {
      return;
    } else if (width === 640 && height === SRC_H) {
      for (let y = 0; y < SRC_H; y++) {
        const srcBase = y * SRC_W;
        const dstBase = y * 640;
        for (let sx = 0; sx < SRC_W; sx++) {
          const c = dst[srcBase + sx];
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
          outFb[dstBase + dx] = dst[srcBase + (sxFp >>> 16)];
          sxFp = (sxFp + stepX) >>> 0;
        }
      }
    }
  }
}
