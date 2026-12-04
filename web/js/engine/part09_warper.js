/**
 * ============================================================================
 * Nexus 7 — Part 09: "MOTION BLUR" — 16-Frame Motion-Blurred Bicubic Warper
 * (`10a_part_08b166.bin`, sync `$13:16` – `$17:3F`)
 * ============================================================================
 *
 * CODER FOLKLORE — 16-FRAME TEMPORAL BOX BLUR OVER A 64×128 COPPER CHUNKY GRID
 * ----------------------------------------------------------------------------
 * Real-time motion blur on a 1994 Amiga 1200?! Andromeda pulled off one of the
 * slickest illusions of the entire AGA era by combining THREE distinct tricks:
 *
 *   1. **Copper-Chunky `64 × 128` True-Color Grid (Zero Bitplanes!)**:
 *      Instead of fighting planar bitplanes and c2p, the Copper writes 64
 *      consecutive `COLOR00` registers across each 2-scanline row (`4×2` LoRes
 *      chunky blocks) inside a centered `256×256` window (`DIWSTRT = $2ca1`,
 *      leaving crisp 32px black pillarbox borders on left & right!).
 *   2. **Zero-Multiply Bicubic Hermite Forward Differences (`0x0242..0x058c`)**:
 *      A 12-control-point bicubic surface patch (`INIT_CTRL`, animated across
 *      8 velocity phases `PHASE_VELS`) sounds insanely expensive — evaluating
 *      `u(x,y)` and `v(x,y)` cubics per pixel would crush a 68EC020. Instead,
 *      Andromeda converts the cubic polynomial along each scanline into 3rd-order
 *      **finite forward differences** (`p += dp; dp += ddp; ddp += dddp`),
 *      computing smooth curved texture warps using ONLY 3 integer additions per
 *      texel!
 *   3. **O(1) 16-Frame Rolling Box Filter (`RING_LEN = 16`)**:
 *      Summing 16 frames per pixel would take 16 reads per texel. Instead,
 *      Andromeda keeps a 16-slot ring buffer + running RGB sum per cell: each
 *      new frame (rendered every 4 VBLs = 12.5 Hz stock A1200 speed) simply does
 *      `sum += newTexel - oldestTexel`, then shifts `sum >> 4` directly into
 *      12-bit AGA Copper `COLOR00` words! Meanwhile, the `"MOTION / BLUR"`
 *      HIRES 128×32 hardware sprite floats crisply over the chunky grid at
 *      `d1 = $02a8 -> hx = 84`.
 */

import { sinQ8, cosQ8, packAbgr, readU32LE } from './fixed.js';
import { resolveWideTarget } from './wide_bg_wings.js';

export const GRID_W = 64;
export const GRID_H = 128;
const GRID_N = GRID_W * GRID_H;
const RING_LEN = 16;

const SPR_W = 128;
const SPR_H = 32;
const SPR_Y0 = 214;

const BLACK_ABGR = packAbgr(0, 0, 0);
const SPR_PAL = new Uint32Array([
  0,
  packAbgr(0xEB, 0xEB, 0xEB),
  packAbgr(0x8F, 0x8F, 0x8F),
  packAbgr(0x00, 0x00, 0x00),
]);

const PHASE_VELS = [
  [-5, -2, 4, -3, -2, 1, -3, 2],
  [8, 13, 8, 5, 5, 9, 4, 12],
  [8, 13, 8, 5, 5, 9, 4, 12],
  [6, 7, -2, 5, -10, 8, 4, -9],
  [10, 2, -4, 8, -2, 2, -5, -8],
  [4, -3, 2, 12, -9, 9, -12, 2],
  [4, -3, 2, 12, -9, 9, -12, 2],
  [0, 0, 0, 0, 0, 0, 0, 0],
];

const INIT_CTRL = [
  [128, -128], [-128, -128], [-128, 128],
  [128, 127], [-128, 127], [-128, 383],
  [383, 127], [127, 127], [127, 383],
  [383, -128], [127, -128], [127, 128],
];

const CORNER_IDX = [1, 4, 7, 10];
const CORNER_BASE = [
  [-128 + 50, -128 + 50],
  [-128 + 50, 127 - 50],
  [127 - 50, 127 - 50],
  [127 - 50, -128 + 50],
];

function initCubic64(d0, d1, d2, d4) {
  const sum = (d0 + d1 + d2) | 0;
  const a = (sum - Math.imul(3, d4)) | 0;
  const b = (-(d1 + sum - Math.imul(4, d4))) | 0;
  const c = (d1 - d0) | 0;
  const aS = a << 6;
  const bS = b << 12;
  const cS = c << 18;
  const d3f = Math.imul(aS, 6);
  return {
    f: d0 << 24,
    df: (cS + bS + aS) | 0,
    d2f: ((bS << 1) + d3f) | 0,
    d3f: d3f,
  };
}

function initCubic128(d0, d1, d2, d4) {
  const sum = (d0 + d1 + d2) | 0;
  const a = (sum - Math.imul(3, d4)) | 0;
  const b = (-(d1 + sum - Math.imul(4, d4))) | 0;
  const c = (d1 - d0) | 0;
  const aS = a << 3;
  const bS = b << 10;
  const cS = c << 17;
  const d3f = Math.imul(aS, 6);
  return {
    f: d0 << 24,
    df: (cS + bS + aS) | 0,
    d2f: ((bS << 1) + d3f) | 0,
    d3f: d3f,
  };
}

function stepCubic(c) {
  c.f = (c.f + c.df) | 0;
  c.df = (c.df + c.d2f) | 0;
  c.d2f = (c.d2f + c.d3f) | 0;
}

function evalCubicF(d0, d1, d2, d4, t) {
  const sum = d0 + d1 + d2;
  const a = sum - 3 * d4;
  const b = -(d1 + sum - 4 * d4);
  const c = d1 - d0;
  return (((a * t + b) * t + c) * t + d0);
}

export class Part09Warper {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.texRaw = assets['part09_texture.bin'];
    this.spriteData = assets['part09_sprites.bin'];
    this.suppressSprite = false;

    this.texR = new Uint8Array(65536);
    this.texG = new Uint8Array(65536);
    this.texB = new Uint8Array(65536);

    this.ringR = [];
    this.ringG = [];
    this.ringB = [];
    for (let ri = 0; ri < RING_LEN; ri++) {
      this.ringR.push(new Uint8Array(GRID_N));
      this.ringG.push(new Uint8Array(GRID_N));
      this.ringB.push(new Uint8Array(GRID_N));
    }
    this.sumR = new Uint16Array(GRID_N);
    this.sumG = new Uint16Array(GRID_N);
    this.sumB = new Uint16Array(GRID_N);
    this.frameRgb = new Uint32Array(GRID_N);
    this.phases = new Int16Array(8);
    this.ctrlX = new Int32Array(12);
    this.ctrlY = new Int32Array(12);
    this.qX = new Int32Array(12);
    this.qY = new Int32Array(12);

    // Lazy arbitrary-aspect widescreen wing ring buffers
    this.wideEnabled = false;
    this.wideLoW = 0;
    this.widePadG = 0;
    this.wingCols = 0;
    this.wingRingR = null;
    this.wingRingG = null;
    this.wingRingB = null;
    this.wingSumR = null;
    this.wingSumG = null;
    this.wingSumB = null;
    this.wingFrameRgb = null;

    this.reset();
  }

  _ensureWideBuffers(loW) {
    const targetLoW = loW > 320 ? loW : (this.wideLoW > 320 ? this.wideLoW : 424);
    const padG = ((targetLoW >>> 2) - GRID_W) >>> 1;
    const wCols = padG * 2;
    if (this.wingFrameRgb && this.wingCols === wCols) return;
    this.widePadG = padG;
    this.wingCols = wCols;
    const wN = wCols * GRID_H;
    this.wingRingR = [];
    this.wingRingG = [];
    this.wingRingB = [];
    for (let ri = 0; ri < RING_LEN; ri++) {
      this.wingRingR.push(new Uint8Array(wN));
      this.wingRingG.push(new Uint8Array(wN));
      this.wingRingB.push(new Uint8Array(wN));
    }
    this.wingSumR = new Uint16Array(wN);
    this.wingSumG = new Uint16Array(wN);
    this.wingSumB = new Uint16Array(wN);
    this.wingFrameRgb = new Uint32Array(wN);
    this.wingFrameRgb.fill(BLACK_ABGR);
  }

  reset() {
    const raw = this.texRaw;
    for (let i = 0; i < 65536; i++) {
      const w = readU32LE(raw, i * 4);
      this.texR[i] = (w >>> 20) & 0x0F;
      this.texB[i] = (w >>> 12) & 0x0F;
      this.texG[i] = w & 0x0F;
    }
    for (let s = 0; s < RING_LEN; s++) {
      this.ringR[s].fill(0);
      this.ringG[s].fill(0);
      this.ringB[s].fill(0);
    }
    this.sumR.fill(0);
    this.sumG.fill(0);
    this.sumB.fill(0);
    this.frameRgb.fill(BLACK_ABGR);
    if (this.wingFrameRgb) {
      for (let s = 0; s < RING_LEN; s++) {
        this.wingRingR[s].fill(0);
        this.wingRingG[s].fill(0);
        this.wingRingB[s].fill(0);
      }
      this.wingSumR.fill(0);
      this.wingSumG.fill(0);
      this.wingSumB.fill(0);
      this.wingFrameRgb.fill(BLACK_ABGR);
    }

    this.ringSlot = 0;
    this.vbl = 0;
    this.vRem = 0x716;
    this.phases.set([-1024, -1024, -1024, 1024, 1024, 1024, 1024, -1024]);
    this.rotAngle = 0;
    this.scale = 256;
    this.dissolveRow = 256;
    this.displayOn = false;
    this.sprVisible = false;
    this.sprHx = -512;
  }

  _renderWarperFrame() {
    const cx = this.ctrlX, cy = this.ctrlY;
    for (let i = 0; i < 12; i++) {
      cx[i] = INIT_CTRL[i][0];
      cy[i] = INIT_CTRL[i][1];
    }

    const amp = 50;
    for (let ci = 0; ci < 4; ci++) {
      const p0 = ((this.phases[ci * 2] & 0xFFFF) >>> 1) & 0x7FF;
      const p1 = ((this.phases[ci * 2 + 1] & 0xFFFF) >>> 1) & 0x7FF;
      cx[CORNER_IDX[ci]] = CORNER_BASE[ci][0] + ((sinQ8(p0) * amp) >> 8);
      cy[CORNER_IDX[ci]] = CORNER_BASE[ci][1] + ((sinQ8(p1) * amp) >> 8);
    }

    const ra = (this.rotAngle >> 1) & 0x7FF;
    const sinR = sinQ8(ra);
    const cosR = cosQ8(ra);
    const sc = this.scale;
    const qX = this.qX, qY = this.qY;
    for (let i = 0; i < 12; i++) {
      const rx = (cx[i] * cosR - cy[i] * sinR) >> 8;
      const ry = (cx[i] * sinR + cy[i] * cosR) >> 8;
      qX[i] = ((rx * sc) >> 8) + 128;
      qY[i] = (ry * sc) >> 8;
    }

    const vTop = initCubic64(qX[1], qX[0], qX[9], qX[10]);
    let vTopTanV = (qX[2] - qX[1]) << 16;
    const vTopTanS = ((qX[11] - qX[10] - (qX[2] - qX[1])) << 16) >> 6;
    let vBotTanV = (qX[5] - qX[4]) << 16;
    const vBotTanS = ((qX[8] - qX[7] - (qX[5] - qX[4])) << 16) >> 6;
    const vBot = initCubic64(qX[4], qX[3], qX[6], qX[7]);

    const uTop = initCubic64(qY[1], qY[0], qY[9], qY[10]);
    let uTopTanV = (qY[2] - qY[1]) << 16;
    const uTopTanS = ((qY[11] - qY[10] - (qY[2] - qY[1])) << 16) >> 6;
    let uBotTanV = (qY[5] - qY[4]) << 16;
    const uBotTanS = ((qY[8] - qY[7] - (qY[5] - qY[4])) << 16) >> 6;
    const uBot = initCubic64(qY[4], qY[3], qY[6], qY[7]);

    const slot = this.ringSlot;
    this.ringSlot = (this.ringSlot + 1) & 15;
    const rr = this.ringR[slot], rg = this.ringG[slot], rb = this.ringB[slot];
    const sr = this.sumR, sg = this.sumG, sb = this.sumB;
    const tr = this.texR, tg = this.texG, tb = this.texB;
    const frameRgb = this.frameRgb;

    for (let gx = 0; gx < GRID_W; gx++) {
      const vp0 = (vTop.f >>> 24) & 0xFF;
      stepCubic(vTop);
      const vt0 = ((vTopTanV >> 16) << 16) >> 16;
      vTopTanV = (vTopTanV + vTopTanS) | 0;
      const vt1 = ((vBotTanV >> 16) << 16) >> 16;
      vBotTanV = (vBotTanV + vBotTanS) | 0;
      const vp3 = (vBot.f >>> 24) & 0xFF;
      stepCubic(vBot);
      const vCol = initCubic128(vp0, vp0 + vt0, vt1 + vp3, vp3);

      const up0 = v8Signed((uTop.f >>> 24) & 0xFF);
      stepCubic(uTop);
      const ut0 = ((uTopTanV >> 16) << 16) >> 16;
      uTopTanV = (uTopTanV + uTopTanS) | 0;
      const ut1 = ((uBotTanV >> 16) << 16) >> 16;
      uBotTanV = (uBotTanV + uBotTanS) | 0;
      const up3 = v8Signed((uBot.f >>> 24) & 0xFF);
      stepCubic(uBot);
      const uCol = initCubic128(up0, up0 + ut0, ut1 + up3, up3);

      for (let gy = 0; gy < GRID_H; gy++) {
        const uRow = ((uCol.f >>> 24) & 0xFF) ^ 0x80;
        const vPx = (vCol.f >>> 24) & 0xFF;
        const tidx = (uRow << 8) | vPx;
        stepCubic(uCol);
        stepCubic(vCol);

        const nr = tr[tidx], ng = tg[tidx], nb = tb[tidx];
        const p = gy * GRID_W + gx;
        sr[p] = sr[p] - rr[p] + nr;
        sg[p] = sg[p] - rg[p] + ng;
        sb[p] = sb[p] - rb[p] + nb;
        rr[p] = nr; rg[p] = ng; rb[p] = nb;

        const r4 = (sr[p] >>> 4) & 0x0F;
        const g4 = (sg[p] >>> 4) & 0x0F;
        const b4 = (sb[p] >>> 4) & 0x0F;
        frameRgb[p] = packAbgr(r4 * 17, g4 * 17, b4 * 17);
      }
    }

    // Native arbitrary-aspect wings: extrapolate the exact unwrapped bicubic Hermite surface
    // into the seamlessly-tiling 256×256 texture with the same 16-frame rolling box motion blur!
    if (this.wideEnabled || this.wideLoW > 320) {
      this._ensureWideBuffers(this.wideLoW);
      const padG = this.widePadG;
      const wCols = this.wingCols;
      const wrr = this.wingRingR[slot], wrg = this.wingRingG[slot], wrb = this.wingRingB[slot];
      const wsr = this.wingSumR, wsg = this.wingSumG, wsb = this.wingSumB;
      const wFrame = this.wingFrameRgb;
      const vTopTan0 = qX[2] - qX[1];
      const vTopTanD = (qX[11] - qX[10]) - vTopTan0;
      const vBotTan0 = qX[5] - qX[4];
      const vBotTanD = (qX[8] - qX[7]) - vBotTan0;
      const uTopTan0 = qY[2] - qY[1];
      const uTopTanD = (qY[11] - qY[10]) - uTopTan0;
      const uBotTan0 = qY[5] - qY[4];
      const uBotTanD = (qY[8] - qY[7]) - uBotTan0;

      for (let wi = 0; wi < wCols; wi++) {
        const gx = wi < padG ? (wi - padG) : (GRID_W + (wi - padG));
        const t = gx * 0.015625; // gx / 64
        const vp0 = Math.floor(evalCubicF(qX[1], qX[0], qX[9], qX[10], t));
        const vt0 = (vTopTan0 + t * vTopTanD) | 0;
        const vt1 = (vBotTan0 + t * vBotTanD) | 0;
        const vp3 = Math.floor(evalCubicF(qX[4], qX[3], qX[6], qX[7], t));
        const vCol = initCubic128(vp0, vp0 + vt0, vt1 + vp3, vp3);

        const up0 = Math.floor(evalCubicF(qY[1], qY[0], qY[9], qY[10], t));
        const ut0 = (uTopTan0 + t * uTopTanD) | 0;
        const ut1 = (uBotTan0 + t * uBotTanD) | 0;
        const up3 = Math.floor(evalCubicF(qY[4], qY[3], qY[6], qY[7], t));
        const uCol = initCubic128(up0, up0 + ut0, ut1 + up3, up3);

        for (let gy = 0; gy < GRID_H; gy++) {
          const uRow = ((uCol.f >>> 24) & 0xFF) ^ 0x80;
          const vPx = (vCol.f >>> 24) & 0xFF;
          const tidx = (uRow << 8) | vPx;
          stepCubic(uCol);
          stepCubic(vCol);

          const nr = tr[tidx], ng = tg[tidx], nb = tb[tidx];
          const p = gy * wCols + wi;
          wsr[p] = wsr[p] - wrr[p] + nr;
          wsg[p] = wsg[p] - wrg[p] + ng;
          wsb[p] = wsb[p] - wrb[p] + nb;
          wrr[p] = nr; wrg[p] = ng; wrb[p] = nb;

          const r4 = (wsr[p] >>> 4) & 0x0F;
          const g4 = (wsg[p] >>> 4) & 0x0F;
          const b4 = (wsb[p] >>> 4) & 0x0F;
          wFrame[p] = packAbgr(r4 * 17, g4 * 17, b4 * 17);
        }
      }
    }
  }

  _updateSprite() {
    let d0 = this.vRem - 0x36B;
    if (d0 < 0) d0 = -d0;
    if (d0 >= 0x2A3) return;
    d0 -= 0x23F;
    if (d0 < 0) {
      this.sprVisible = true;
      this.sprHx = 84; // exact `d1 = $02a8 -> (680 >> 1) - 256 = 84`
      return;
    }
    const d1 = 0x2A8 - ((d0 * d0) >> 3);
    if (d1 < 0) {
      this.sprVisible = false;
      return;
    }
    this.sprVisible = true;
    this.sprHx = (d1 >> 1) - 256;
  }

  stepVbl(syncWord) {
    this.vRem--;
    if (syncWord >= 0x1400) this.displayOn = true;
    this._updateSprite();

    this.vbl++;
    if (this.vbl >= 0x5B0) {
      if (this.scale > 0xB0) {
        this.scale--;
      } else {
        this.rotAngle += 8;
        if (this.dissolveRow > 0) {
          this.dissolveRow--;
          const base = this.dissolveRow * 256;
          this.texR.fill(0, base, base + 256);
          this.texG.fill(0, base, base + 256);
          this.texB.fill(3, base, base + 256);
        }
      }
    }

    const seg = Math.min(7, this.vbl >>> 8);
    const vels = PHASE_VELS[seg];
    for (let i = 0; i < 8; i++) {
      this.phases[i] = (this.phases[i] + vels[i]) | 0;
    }

    if ((this.vbl & 3) === 1) {
      this._renderWarperFrame();
    }
  }

  render(outFb, width, height) {
    if (!this.displayOn) {
      outFb.fill(BLACK_ABGR, 0, width * height);
      return;
    }

    const frameRgb = this.frameRgb;
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      this.wideEnabled = true;
      this.wideLoW = loW;
      this._ensureWideBuffers(loW);
      const padG = this.widePadG;
      const wCols = this.wingCols;
      const wFrame = this.wingFrameRgb;
      const hires = wt.hires;
      const hiresW = loW << 1;
      for (let gy = 0; gy < GRID_H; gy++) {
        const gRow = gy * GRID_W;
        const wRow = gy * wCols;
        const row0 = (gy * 2) * width;
        if (hires) {
          for (let wi = 0; wi < padG; wi++) {
            const c = wFrame[wRow + wi];
            const p = row0 + (wi << 3);
            outFb[p] = c; outFb[p + 1] = c; outFb[p + 2] = c; outFb[p + 3] = c;
            outFb[p + 4] = c; outFb[p + 5] = c; outFb[p + 6] = c; outFb[p + 7] = c;
          }
          for (let gx = 0; gx < GRID_W; gx++) {
            const c = frameRgb[gRow + gx];
            const p = row0 + ((padG + gx) << 3);
            outFb[p] = c; outFb[p + 1] = c; outFb[p + 2] = c; outFb[p + 3] = c;
            outFb[p + 4] = c; outFb[p + 5] = c; outFb[p + 6] = c; outFb[p + 7] = c;
          }
          for (let wi = 0; wi < padG; wi++) {
            const c = wFrame[wRow + padG + wi];
            const p = row0 + ((padG + GRID_W + wi) << 3);
            outFb[p] = c; outFb[p + 1] = c; outFb[p + 2] = c; outFb[p + 3] = c;
            outFb[p + 4] = c; outFb[p + 5] = c; outFb[p + 6] = c; outFb[p + 7] = c;
          }
        } else {
          for (let wi = 0; wi < padG; wi++) {
            const c = wFrame[wRow + wi];
            const p = row0 + (wi << 2);
            outFb[p] = c; outFb[p + 1] = c; outFb[p + 2] = c; outFb[p + 3] = c;
          }
          for (let gx = 0; gx < GRID_W; gx++) {
            const c = frameRgb[gRow + gx];
            const p = row0 + ((padG + gx) << 2);
            outFb[p] = c; outFb[p + 1] = c; outFb[p + 2] = c; outFb[p + 3] = c;
          }
          for (let wi = 0; wi < padG; wi++) {
            const c = wFrame[wRow + padG + wi];
            const p = row0 + ((padG + GRID_W + wi) << 2);
            outFb[p] = c; outFb[p + 1] = c; outFb[p + 2] = c; outFb[p + 3] = c;
          }
        }
        outFb.set(outFb.subarray(row0, row0 + width), row0 + width);
      }

      // Stamp `"MOTION BLUR"` HIRES sprite cleanly in the bottom-left corner (`hx = sprHx - 52` -> rests at `32`!)
      if (this.sprVisible && !this.suppressSprite) {
        const spr = this.spriteData;
        const sprHx = this.sprHx - 52;
        if (sprHx < hiresW && sprHx + SPR_W > 0) {
          for (let sy = SPR_Y0; sy < SPR_Y0 + SPR_H; sy++) {
            const sprRow = (sy - SPR_Y0) * SPR_W;
            const dstBase = sy * width;
            if (hires) {
              const x0 = sprHx > 0 ? sprHx : 0;
              const x1 = sprHx + SPR_W < hiresW ? sprHx + SPR_W : hiresW;
              for (let hx = x0; hx < x1; hx++) {
                const c = spr[sprRow + (hx - sprHx)];
                if (c !== 0) outFb[dstBase + hx] = SPR_PAL[c];
              }
            } else {
              const x0 = sprHx > 0 ? ((sprHx + 1) >> 1) : 0;
              const x1 = Math.min(loW - 1, (sprHx + SPR_W - 1) >> 1);
              for (let dx = x0; dx <= x1; dx++) {
                const rx = (dx << 1) - sprHx;
                if (rx >= 0 && rx < SPR_W) {
                  const c = spr[sprRow + rx];
                  if (c !== 0) outFb[dstBase + dx] = SPR_PAL[c];
                }
              }
            }
          }
        }
      }
      return;
    }

    if (width === 320 && height === 256) {
      for (let gy = 0; gy < GRID_H; gy++) {
        const gRow = gy * GRID_W;
        const row0 = (gy * 2) * 320;
        outFb.fill(BLACK_ABGR, row0, row0 + 32);
        for (let gx = 0; gx < GRID_W; gx++) {
          const c = frameRgb[gRow + gx];
          const p = row0 + 32 + (gx << 2);
          outFb[p] = c; outFb[p + 1] = c; outFb[p + 2] = c; outFb[p + 3] = c;
        }
        outFb.fill(BLACK_ABGR, row0 + 288, row0 + 320);
        outFb.set(outFb.subarray(row0, row0 + 320), row0 + 320);
      }
    } else if (width === 640 && height === 256) {
      for (let gy = 0; gy < GRID_H; gy++) {
        const gRow = gy * GRID_W;
        const row0 = (gy * 2) * 640;
        outFb.fill(BLACK_ABGR, row0, row0 + 64);
        for (let gx = 0; gx < GRID_W; gx++) {
          const c = frameRgb[gRow + gx];
          const p = row0 + 64 + (gx << 3);
          outFb[p] = c; outFb[p + 1] = c; outFb[p + 2] = c; outFb[p + 3] = c;
          outFb[p + 4] = c; outFb[p + 5] = c; outFb[p + 6] = c; outFb[p + 7] = c;
        }
        outFb.fill(BLACK_ABGR, row0 + 576, row0 + 640);
        outFb.set(outFb.subarray(row0, row0 + 640), row0 + 640);
      }
    } else {
      for (let dy = 0; dy < height; dy++) {
        const sy = ((dy * 256) / height) | 0;
        const gRow = (sy >>> 1) * GRID_W;
        const dstBase = dy * width;
        for (let dx = 0; dx < width; dx++) {
          const sx = ((dx * 320) / width) | 0;
          outFb[dstBase + dx] = (sx < 32 || sx >= 288)
            ? BLACK_ABGR
            : frameRgb[gRow + ((sx - 32) >>> 2)];
        }
      }
    }

    if (this.sprVisible && !this.suppressSprite) {
      const spr = this.spriteData;
      const sprHx = this.sprHx;
      if (sprHx < 640 && sprHx + SPR_W > 0) {
        const dyStart = ((SPR_Y0 * height) / 256) | 0;
        const dyEnd = Math.min(height, (((SPR_Y0 + SPR_H) * height + 255) / 256) | 0);
        const dxStart = Math.max(0, ((sprHx * width) / 640) | 0);
        const dxEnd = Math.min(width, (((sprHx + SPR_W) * width + 639) / 640) | 0);
        for (let dy = dyStart; dy < dyEnd; dy++) {
          const sy = ((dy * 256) / height) | 0;
          if (sy < SPR_Y0 || sy >= SPR_Y0 + SPR_H) continue;
          const sprRow = (sy - SPR_Y0) * SPR_W;
          const dstBase = dy * width;
          for (let dx = dxStart; dx < dxEnd; dx++) {
            const hx = ((dx * 640) / width) | 0;
            const rx = hx - sprHx;
            if (rx >= 0 && rx < SPR_W) {
              const c = spr[sprRow + rx];
              if (c !== 0) outFb[dstBase + dx] = SPR_PAL[c];
            }
          }
        }
      }
    }
  }

  /** Returns active HIRES 128×32 hardware sprite descriptor for GPU overlay compositing. */
  getHardwareSprite() {
    if (!this.displayOn || !this.sprVisible) return null;
    const hx = this.wideEnabled ? (this.sprHx - 52) : this.sprHx;
    const maxW = this.wideLoW > 320 ? (this.wideLoW << 1) : (this.wideEnabled ? 848 : 640);
    if (hx >= maxW || hx + SPR_W <= 0) return null;
    return {
      pixels: this.spriteData,
      pal: SPR_PAL,
      w: SPR_W,
      h: SPR_H,
      hx: hx,
      y: SPR_Y0,
    };
  }
}

function v8Signed(u8) {
  return u8 & 0x80 ? u8 - 256 : u8;
}
