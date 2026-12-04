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

    // Lazy arbitrary-aspect widescreen wing ring buffers & single-skull seamless 768×768 backdrop
    this.wideEnabled = false;
    this.fullWidth43 = false; // Optional full-width 320px/640px wing extension in browser 4:3 (iPad)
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
    this.wideBaseR = null;
    this.wideBaseG = null;
    this.wideBaseB = null;
    this.wideTexR = null;
    this.wideTexG = null;
    this.wideTexB = null;
    this._wideBuilder = null;

    this.reset();
  }

  /**
   * Advances lazy `768×768` Part 09 wide texture generation by one tiny slice (~3–8 ms).
   * Returns `true` once `this.wideBaseR/G/B` is complete.
   */
  stepWideTexBuild() {
    if (this.wideBaseR) return true;
    if (!this._wideBuilder) {
      this._wideBuilder = createSingleSkullWideBuilder(this.texRaw);
    }
    if (this._wideBuilder.step()) {
      const built = this._wideBuilder.result();
      this.wideBaseR = built[0];
      this.wideBaseG = built[1];
      this.wideBaseB = built[2];
      this._wideBuilder = null;
      return true;
    }
    return false;
  }

  /**
   * Populates `wideBaseR/G/B` from precomputed off-thread Worker buffers.
   * @param {ArrayBuffer} rBuf
   * @param {ArrayBuffer} gBuf
   * @param {ArrayBuffer} bBuf
   */
  setWideTexBuffers(rBuf, gBuf, bBuf) {
    if (this.wideBaseR) return;
    this.wideBaseR = new Uint8Array(rBuf);
    this.wideBaseG = new Uint8Array(gBuf);
    this.wideBaseB = new Uint8Array(bBuf);
    this._wideBuilder = null;
  }

  _ensureWideTex() {
    if (this.wideTexR) return;
    if (!this.wideBaseR) {
      while (!this.stepWideTexBuild()) {}
    }
    this.wideTexR = new Uint8Array(this.wideBaseR);
    this.wideTexG = new Uint8Array(this.wideBaseG);
    this.wideTexB = new Uint8Array(this.wideBaseB);
    if (this.dissolveRow < 256) {
      const startRow = this.dissolveRow * 3;
      const off = startRow * WIDE_TEX_W;
      this.wideTexR.fill(0, off);
      this.wideTexG.fill(0, off);
      this.wideTexB.fill(3, off);
    }
  }

  _ensureWideBuffers(loW) {
    this._ensureWideTex();
    const targetLoW = (loW && loW >= 320) ? loW : (this.wideLoW > 320 ? this.wideLoW : (this.fullWidth43 ? 320 : 424));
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
    if (this.wideBaseR && this.wideTexR) {
      this.wideTexR.set(this.wideBaseR);
      this.wideTexG.set(this.wideBaseG);
      this.wideTexB.set(this.wideBaseB);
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
    this.prevSprVisible = false;
    this.prevSprHx = -512;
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

    const isWide = this.wideEnabled || this.wideLoW > 320 || this.fullWidth43;
    if (!isWide) {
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
      return;
    }

    // Native arbitrary-aspect widescreen: sample ONE single-skull 768×768 seamless extended canvas
    // across BOTH center and outer wings (`v, u` unwrapped -> cosmic tendrils & lightning voids,
    // never duplicating adjacent skulls) with identical 16-frame rolling motion blur!
    this._ensureWideBuffers(this.wideLoW);
    const slot = this.ringSlot;
    this.ringSlot = (this.ringSlot + 1) & 15;

    const padG = this.widePadG;
    const wCols = this.wingCols;
    const totalCols = GRID_W + wCols;
    const rr = this.ringR[slot], rg = this.ringG[slot], rb = this.ringB[slot];
    const sr = this.sumR, sg = this.sumG, sb = this.sumB;
    const frameRgb = this.frameRgb;
    const wrr = this.wingRingR[slot], wrg = this.wingRingG[slot], wrb = this.wingRingB[slot];
    const wsr = this.wingSumR, wsg = this.wingSumG, wsb = this.wingSumB;
    const wFrame = this.wingFrameRgb;
    const wtr = this.wideTexR, wtg = this.wideTexG, wtb = this.wideTexB;

    const vTopTan0 = qX[2] - qX[1];
    const vTopTanD = (qX[11] - qX[10]) - vTopTan0;
    const vBotTan0 = qX[5] - qX[4];
    const vBotTanD = (qX[8] - qX[7]) - vBotTan0;
    const uTopTan0 = qY[2] - qY[1];
    const uTopTanD = (qY[11] - qY[10]) - uTopTan0;
    const uBotTan0 = qY[5] - qY[4];
    const uBotTanD = (qY[8] - qY[7]) - uBotTan0;

    for (let cxIdx = 0; cxIdx < totalCols; cxIdx++) {
      const gx = cxIdx - padG;
      const t = gx * 0.015625;
      const vp0 = evalCubicF(qX[1], qX[0], qX[9], qX[10], t);
      const vt0 = vTopTan0 + t * vTopTanD;
      const vt1 = vBotTan0 + t * vBotTanD;
      const vp3 = evalCubicF(qX[4], qX[3], qX[6], qX[7], t);

      const up0 = evalCubicF(qY[1], qY[0], qY[9], qY[10], t);
      const ut0 = uTopTan0 + t * uTopTanD;
      const ut1 = uBotTan0 + t * uBotTanD;
      const up3 = evalCubicF(qY[4], qY[3], qY[6], qY[7], t);

      const inCenter = gx >= 0 && gx < GRID_W;
      const cRr = inCenter ? rr : wrr, cRg = inCenter ? rg : wrg, cRb = inCenter ? rb : wrb;
      const cSr = inCenter ? sr : wsr, cSg = inCenter ? sg : wsg, cSb = inCenter ? sb : wsb;
      const cOut = inCenter ? frameRgb : wFrame;
      const cStride = inCenter ? GRID_W : wCols;
      const cCol = inCenter ? gx : (cxIdx < padG ? cxIdx : (cxIdx - GRID_W));

      // Forward-difference cubic over gy = 0..127 in float (exact 53-bit, zero 8.24 overflow!)
      const vcSum = vp0 + (vp0 + vt0) + (vt1 + vp3);
      const vA = (vcSum - 3 * vp3) / 2097152.0; // / 128^3
      const vB = (-(vp0 + vt0 + vcSum - 4 * vp3)) / 16384.0; // / 128^2
      const vC = vt0 / 128.0;
      let vf = vp0;
      let vdf = vA + vB + vC;
      let vd2f = 2 * vB + 6 * vA;
      const vd3f = 6 * vA;

      const ucSum = up0 + (up0 + ut0) + (ut1 + up3);
      const uA = (ucSum - 3 * up3) / 2097152.0;
      const uB = (-(up0 + ut0 + ucSum - 4 * up3)) / 16384.0;
      const uC = ut0 / 128.0;
      let uf = up0;
      let udf = uA + uB + uC;
      let ud2f = 2 * uB + 6 * uA;
      const ud3f = 6 * uA;

      for (let gy = 0; gy < GRID_H; gy++) {
        const wx = mapWideCoord(Math.floor(vf));
        const wy = mapWideCoord(Math.floor(uf) + 128);
        vf += vdf; vdf += vd2f; vd2f += vd3f;
        uf += udf; udf += ud2f; ud2f += ud3f;

        const tidx = wy * WIDE_TEX_W + wx;
        const nr = wtr[tidx], ng = wtg[tidx], nb = wtb[tidx];
        const p = gy * cStride + cCol;
        cSr[p] = cSr[p] - cRr[p] + nr;
        cSg[p] = cSg[p] - cRg[p] + ng;
        cSb[p] = cSb[p] - cRb[p] + nb;
        cRr[p] = nr; cRg[p] = ng; cRb[p] = nb;

        const r4 = (cSr[p] >>> 4) & 0x0F;
        const g4 = (cSg[p] >>> 4) & 0x0F;
        const b4 = (cSb[p] >>> 4) & 0x0F;
        cOut[p] = packAbgr(r4 * 17, g4 * 17, b4 * 17);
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
    this.prevSprVisible = this.sprVisible;
    this.prevSprHx = this.sprHx;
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
          if (this.wideTexR) {
            const wBase = (this.dissolveRow * 3) * WIDE_TEX_W;
            this.wideTexR.fill(0, wBase, wBase + WIDE_TEX_W * 3);
            this.wideTexG.fill(0, wBase, wBase + WIDE_TEX_W * 3);
            this.wideTexB.fill(3, wBase, wBase + WIDE_TEX_W * 3);
          }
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

  _interpSprHx(alpha) {
    if (alpha > 0 && alpha < 1 && this.prevSprVisible && this.sprVisible) {
      return Math.round(this.prevSprHx + (this.sprHx - this.prevSprHx) * alpha);
    }
    return this.sprHx;
  }

  render(outFb, width, height, alpha = 0) {
    if (!this.displayOn) {
      outFb.fill(BLACK_ABGR, 0, width * height);
      return;
    }

    const frameRgb = this.frameRgb;
    const wt = resolveWideTarget(width, height, this.wideLoW);
    const full43 = !wt && this.fullWidth43 && (width === 320 || width === 640) && height === 256;
    if (wt || full43) {
      const loW = wt ? wt.loW : 320;
      const isWideMode = !!wt;
      if (isWideMode) {
        this.wideEnabled = true;
        this.wideLoW = loW;
      }
      this._ensureWideBuffers(loW);
      const padG = this.widePadG;
      const wCols = this.wingCols;
      const wFrame = this.wingFrameRgb;
      const hires = wt ? wt.hires : (width === 640);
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

      // Stamp `"MOTION BLUR"` HIRES sprite cleanly in the bottom-left corner
      // (`hx = sprHx - 52` -> rests at `32`, aligned with `"PLASMA ZOOM"`, whenever edge-to-edge!)
      if (this.sprVisible && !this.suppressSprite) {
        const spr = this.spriteData;
        const sprHx = this._interpSprHx(alpha) - 52;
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
      const sprHx = this._interpSprHx(alpha);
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
  getHardwareSprite(alpha = 0) {
    if (!this.displayOn || !this.sprVisible) return null;
    const baseHx = this._interpSprHx(alpha);
    const hx = (this.wideEnabled || this.fullWidth43) ? (baseHx - 52) : baseHx;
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

const WIDE_TEX_W = 768;

/** Maps unwrapped texel coordinate `c` onto the single-skull 768×768 canvas without repeating the head. */
function mapWideCoord(c) {
  c = c | 0;
  if (c >= 0 && c < 256) return 256 + c;
  if (c < 0) {
    let d = (-1 - c) % 512;
    if (d >= 256) d = 511 - d;
    return 255 - d;
  }
  let d = (c - 256) % 512;
  if (d >= 256) d = 511 - d;
  return 512 + d;
}

function isEdgeBgSample(r, g, b) {
  const lum = r + g + b;
  if (lum <= 3) return false;
  if (r >= 11 && g >= 8 && b >= 8) return false;
  if (lum >= 26 && g >= 8 && b >= 8) return false;
  return true;
}

function buildCleanEdgeProfile(samples, tendrilMask) {
  const n = samples.length;
  const ok = new Uint8Array(n);
  const outR = new Float32Array(n), outG = new Float32Array(n), outB = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const rgb = samples[i];
    const m = tendrilMask ? tendrilMask(i) : 1;
    ok[i] = (m === 0) ? 0 : (m === 2 ? 1 : (isEdgeBgSample(rgb[0], rgb[1], rgb[2]) ? 1 : 0));
    outR[i] = rgb[0]; outG[i] = rgb[1]; outB[i] = rgb[2];
  }
  for (let i = 0; i < n; i++) {
    if (ok[i]) continue;
    let p = i - 1; while (p >= 0 && !ok[p]) p--;
    let q = i + 1; while (q < n && !ok[q]) q++;
    if (p < 0 && q >= n) continue;
    if (p < 0) { outR[i] = outR[q]; outG[i] = outG[q]; outB[i] = outB[q]; }
    else if (q >= n) { outR[i] = outR[p]; outG[i] = outG[p]; outB[i] = outB[p]; }
    else {
      const t = (i - p) / (q - p);
      outR[i] = outR[p] + (outR[q] - outR[p]) * t;
      outG[i] = outG[p] + (outG[q] - outG[p]) * t;
      outB[i] = outB[p] + (outB[q] - outB[p]) * t;
    }
  }
  return [outR, outG, outB];
}

function hash2Noise(ix, iy) {
  let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function fbmNoise(x, y) {
  let acc = 0, amp = 0.55, freq = 1.0, ox = 0.0, oy = 0.0;
  for (let o = 0; o < 3; o++) {
    const px = x * freq + ox, py = y * freq + oy;
    const ix = Math.floor(px), iy = Math.floor(py);
    const fx = px - ix, fy = py - iy;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = hash2Noise(ix, iy), b = hash2Noise(ix + 1, iy);
    const c = hash2Noise(ix, iy + 1), d = hash2Noise(ix + 1, iy + 1);
    acc += (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * amp;
    freq *= 2.02; amp *= 0.54; ox += 17.3; oy += 9.1;
  }
  return acc;
}

function sampleHermitePts(p0, t0, p1, t1, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n, s2 = s * s, s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s;
    const h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
    pts.push([
      h00 * p0[0] + h10 * t0[0] + h01 * p1[0] + h11 * t1[0],
      h00 * p0[1] + h10 * t0[1] + h01 * p1[1] + h11 * t1[1],
    ]);
  }
  return pts;
}

/** Creates a time-sliced builder for the 768×768 extended skull texture (~3–8 ms per step). */
function createSingleSkullWideBuilder(raw) {
  const CW = 96;
  const W = WIDE_TEX_W;
  const N = W * W;
  let phase = 0;
  let iter = 0;
  let nebBand = 0;
  let nebGrid = null;
  let tendrilIdx = 0;
  let srcR, srcG, srcB, eL, eR, eT, eB, cR, cG, cB, ctR, ctG, ctB, cFix, cPull;
  let bgRf, bgGf, bgBf, tmpR, tmpG, tmpB, tendrilJobs, extR, extG, extB;

  function initCoarse() {
    srcR = new Uint8Array(65536);
    srcG = new Uint8Array(65536);
    srcB = new Uint8Array(65536);
    for (let i = 0; i < 65536; i++) {
      const w = readU32LE(raw, i * 4);
      srcR[i] = (w >>> 20) & 0x0F;
      srcB[i] = (w >>> 12) & 0x0F;
      srcG[i] = w & 0x0F;
    }
    const col0 = [], col255 = [], row0 = [], row255 = [];
    for (let i = 0; i < 256; i++) {
      col0.push([srcR[i * 256], srcG[i * 256], srcB[i * 256]]);
      col255.push([srcR[i * 256 + 255], srcG[i * 256 + 255], srcB[i * 256 + 255]]);
      row0.push([srcR[i], srcG[i], srcB[i]]);
      row255.push([srcR[255 * 256 + i], srcG[255 * 256 + i], srcB[255 * 256 + i]]);
    }
    eL = buildCleanEdgeProfile(col0, function (y) {
      return (y >= 37 && y <= 57) || (y >= 95 && y <= 108) || (y >= 198 && y <= 217) || (y >= 192 && y <= 194) ? 0 : (y >= 184 && y <= 197 ? 2 : 1);
    });
    eR = buildCleanEdgeProfile(col255, function (y) {
      return (y >= 39 && y <= 60) || (y >= 127 && y <= 141) || (y >= 193 && y <= 223) ? 0 : (y >= 184 && y <= 192 ? 2 : 1);
    });
    eT = buildCleanEdgeProfile(row0, function (x) {
      return (x >= 134 && x <= 146) || (x >= 205 && x <= 220) ? 0 : 1;
    });
    eB = buildCleanEdgeProfile(row255, function () { return 2; });

    cR = new Float32Array(CW * CW);
    cG = new Float32Array(CW * CW);
    cB = new Float32Array(CW * CW);
    ctR = new Float32Array(CW * CW);
    ctG = new Float32Array(CW * CW);
    ctB = new Float32Array(CW * CW);
    cFix = new Uint8Array(CW * CW);
    cPull = new Float32Array(CW * CW);
    for (let cy = 0; cy < CW; cy++) {
      for (let cx = 0; cx < CW; cx++) {
        const i = cy * CW + cx;
        if (cx >= 32 && cx < 64 && cy >= 32 && cy < 64) {
          cFix[i] = 1;
          const vx = Math.min(255, (cx - 32) * 8 + 4), uy = Math.min(255, (cy - 32) * 8 + 4);
          if (cx === 32) { cR[i] = eL[0][uy]; cG[i] = eL[1][uy]; cB[i] = eL[2][uy]; }
          else if (cx === 63) { cR[i] = eR[0][uy]; cG[i] = eR[1][uy]; cB[i] = eR[2][uy]; }
          else if (cy === 32) { cR[i] = eT[0][vx]; cG[i] = eT[1][vx]; cB[i] = eT[2][vx]; }
          else if (cy === 63) { cR[i] = eB[0][vx]; cG[i] = eB[1][vx]; cB[i] = eB[2][vx]; }
          else { const si = uy * 256 + vx; cR[i] = srcR[si]; cG[i] = srcG[si]; cB[i] = srcB[si]; }
        } else {
          cR[i] = 1.8; cG[i] = 0.8; cB[i] = 4.5;
          const dx = (cx < 32 ? 32 - cx : (cx > 63 ? cx - 63 : 0));
          const dy = (cy < 32 ? 32 - cy : (cy > 63 ? cy - 63 : 0));
          const cdist = Math.sqrt(dx * dx + dy * dy);
          cPull[i] = cdist > 5 ? 0.006 * Math.min(1, (cdist - 5) / 22) : 0;
        }
      }
    }
    iter = 0;
    phase = 1;
  }

  function stepCoarse(count) {
    const end = Math.min(220, iter + count);
    for (; iter < end; iter++) {
      for (let cy = 0; cy < CW; cy++) {
        const ym = cy > 0 ? cy - 1 : 0, yp = cy < CW - 1 ? cy + 1 : CW - 1;
        const row = cy * CW, rM = ym * CW, rP = yp * CW;
        for (let cx = 0; cx < CW; cx++) {
          const i = row + cx;
          if (cFix[i]) { ctR[i] = cR[i]; ctG[i] = cG[i]; ctB[i] = cB[i]; continue; }
          const xm = cx > 0 ? cx - 1 : 0, xp = cx < CW - 1 ? cx + 1 : CW - 1;
          const pull = cPull[i];
          const oneMinus = 1 - pull;
          const sr = (cR[row + xm] + cR[row + xp] + cR[rM + cx] + cR[rP + cx]) * 0.25;
          const sg = (cG[row + xm] + cG[row + xp] + cG[rM + cx] + cG[rP + cx]) * 0.25;
          const sb = (cB[row + xm] + cB[row + xp] + cB[rM + cx] + cB[rP + cx]) * 0.25;
          ctR[i] = sr * oneMinus + 1.8 * pull;
          ctG[i] = sg * oneMinus + 0.8 * pull;
          ctB[i] = sb * oneMinus + 4.4 * pull;
        }
      }
      cR.set(ctR); cG.set(ctG); cB.set(ctB);
    }
    if (iter >= 220) phase = 2;
  }

  function upsampleFine() {
    bgRf = new Float32Array(N); bgGf = new Float32Array(N); bgBf = new Float32Array(N);
    tmpR = new Float32Array(N); tmpG = new Float32Array(N); tmpB = new Float32Array(N);
    for (let wy = 0; wy < W; wy++) {
      const uy = wy - 256, gy = (wy - 3.5) / 8.0;
      const iy0 = Math.max(0, Math.min(CW - 1, Math.floor(gy))), iy1 = Math.min(CW - 1, iy0 + 1);
      const fy = Math.max(0, Math.min(1, gy - iy0));
      for (let wx = 0; wx < W; wx++) {
        const vx = wx - 256, idx = wy * W + wx;
        if (vx >= 0 && vx < 256 && uy >= 0 && uy < 256) {
          if (vx === 0) { bgRf[idx] = eL[0][uy]; bgGf[idx] = eL[1][uy]; bgBf[idx] = eL[2][uy]; }
          else if (vx === 255) { bgRf[idx] = eR[0][uy]; bgGf[idx] = eR[1][uy]; bgBf[idx] = eR[2][uy]; }
          else if (uy === 0) { bgRf[idx] = eT[0][vx]; bgGf[idx] = eT[1][vx]; bgBf[idx] = eT[2][vx]; }
          else if (uy === 255) { bgRf[idx] = eB[0][vx]; bgGf[idx] = eB[1][vx]; bgBf[idx] = eB[2][vx]; }
          else { const si = uy * 256 + vx; bgRf[idx] = srcR[si]; bgGf[idx] = srcG[si]; bgBf[idx] = srcB[si]; }
          continue;
        }
        const gx = (wx - 3.5) / 8.0;
        const ix0 = Math.max(0, Math.min(CW - 1, Math.floor(gx))), ix1 = Math.min(CW - 1, ix0 + 1);
        const fx = Math.max(0, Math.min(1, gx - ix0));
        const i00 = iy0 * CW + ix0, i10 = iy0 * CW + ix1, i01 = iy1 * CW + ix0, i11 = iy1 * CW + ix1;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        bgRf[idx] = cR[i00] * w00 + cR[i10] * w10 + cR[i01] * w01 + cR[i11] * w11;
        bgGf[idx] = cG[i00] * w00 + cG[i10] * w10 + cG[i01] * w01 + cG[i11] * w11;
        bgBf[idx] = cB[i00] * w00 + cB[i10] * w10 + cB[i01] * w01 + cB[i11] * w11;
      }
    }
    iter = 0;
    phase = 3;
  }

  function stepFine(count) {
    const end = Math.min(36, iter + count);
    for (; iter < end; iter++) {
      for (let wy = 192; wy < 576; wy++) {
        const uy = wy - 256, inY = (uy >= 0 && uy < 256);
        const row = wy * W;
        for (let wx = 192; wx < 576; wx++) {
          const vx = wx - 256;
          if (inY && vx >= 0 && vx < 256) continue;
          const idx = row + wx;
          tmpR[idx] = (bgRf[idx - 1] + bgRf[idx + 1] + bgRf[idx - W] + bgRf[idx + W]) * 0.25;
          tmpG[idx] = (bgGf[idx - 1] + bgGf[idx + 1] + bgGf[idx - W] + bgGf[idx + W]) * 0.25;
          tmpB[idx] = (bgBf[idx - 1] + bgBf[idx + 1] + bgBf[idx - W] + bgBf[idx + W]) * 0.25;
        }
      }
      for (let wy = 192; wy < 576; wy++) {
        const off = wy * W + 192;
        if (wy >= 256 && wy < 512) {
          bgRf.set(tmpR.subarray(off, off + 64), off);
          bgRf.set(tmpR.subarray(off + 320, off + 384), off + 320);
          bgGf.set(tmpG.subarray(off, off + 64), off);
          bgGf.set(tmpG.subarray(off + 320, off + 384), off + 320);
          bgBf.set(tmpB.subarray(off, off + 64), off);
          bgBf.set(tmpB.subarray(off + 320, off + 384), off + 320);
        } else {
          bgRf.set(tmpR.subarray(off, off + 384), off);
          bgGf.set(tmpG.subarray(off, off + 384), off);
          bgBf.set(tmpB.subarray(off, off + 384), off);
        }
      }
    }
    if (iter >= 36) {
      tmpR = null; tmpG = null; tmpB = null;
      for (let uy = 0; uy < 256; uy++) {
        for (let vx = 0; vx < 256; vx++) {
          const si = uy * 256 + vx, di = (uy + 256) * W + (vx + 256);
          bgRf[di] = srcR[si]; bgGf[di] = srcG[si]; bgBf[di] = srcB[si];
        }
      }
      phase = 4;
    }
  }

  function addLightning(x0, y0, angle0, steps, lenStep, dr, dg, db, seed) {
    let x = x0, y = y0, ang = angle0, rng = seed | 0;
    function nextR() { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng / 4294967296; }
    for (let s = 0; s < steps; s++) {
      const fade = 1 - s / steps;
      ang += (nextR() - 0.5) * 1.4;
      const nx = x + Math.cos(ang) * lenStep, ny = y + Math.sin(ang) * lenStep;
      const nSeg = Math.ceil(lenStep) + 1;
      for (let k = 0; k <= nSeg; k++) {
        const px = Math.round(x + (nx - x) * (k / nSeg)), py = Math.round(y + (ny - y) * (k / nSeg));
        if (px >= 0 && px < W && py >= 0 && py < W) {
          const vx = px - 256, uy = py - 256;
          if (vx < 0 || vx >= 256 || uy < 0 || uy >= 256) {
            const i = py * W + px;
            bgRf[i] = Math.min(15, bgRf[i] + dr * fade);
            bgGf[i] = Math.min(15, bgGf[i] + dg * fade);
            bgBf[i] = Math.min(15, bgBf[i] + db * fade);
          }
        }
      }
      if (s > 3 && nextR() < 0.25 && steps > 8) {
        addLightning(nx, ny, ang + (nextR() < 0.5 ? 0.65 : -0.65), (steps - s) >> 1, lenStep * 0.85, dr * 0.72, dg * 0.72, db * 0.72, rng ^ 0x9E37);
      }
      x = nx; y = ny;
    }
  }

  function paintTendril(pts, rStart, rEnd, taperTip) {
    const maxR = Math.max(rStart, rEnd);
    const pad = Math.ceil(maxR + 6);
    let minX = W, maxX = 0, minY = W, maxY = 0;
    const segAx = [], segAy = [], segAbx = [], segAby = [], segInvL2 = [], segNx = [], segNy = [], segProg = [];
    const segBound = maxR + 6;
    const nSeg = pts.length - 1;
    const invNSeg = nSeg > 0 ? (1 / nSeg) : 0;
    for (let i = 0; i < pts.length; i++) {
      const px = pts[i][0], py = pts[i][1];
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (py < minY) minY = py; if (py > maxY) maxY = py;
      if (i < nSeg) {
        const ax = px, ay = py;
        const abx = pts[i + 1][0] - ax, aby = pts[i + 1][1] - ay;
        const len2 = abx * abx + aby * aby;
        if (len2 >= 1e-6) {
          const invL = 1 / Math.sqrt(len2);
          let nx = -aby * invL, ny = abx * invL;
          if (nx * (-0.5) + ny * (-0.866) < 0) { nx = -nx; ny = -ny; }
          segAx.push(ax); segAy.push(ay);
          segAbx.push(abx); segAby.push(aby);
          segInvL2.push(1 / len2);
          segNx.push(nx); segNy.push(ny);
          segProg.push(i);
        }
      }
    }
    const sc = segAx.length;
    const x0 = Math.max(0, Math.floor(minX - pad)), x1 = Math.min(W - 1, Math.ceil(maxX + pad));
    const y0 = Math.max(0, Math.floor(minY - pad)), y1 = Math.min(W - 1, Math.ceil(maxY + pad));
    const maxHitR2 = (maxR + 3.0) * (maxR + 3.0);
    for (let wy = y0; wy <= y1; wy++) {
      const uy = wy - 256;
      for (let wx = x0; wx <= x1; wx++) {
        const vx = wx - 256;
        if (vx >= 0 && vx < 256 && uy >= 0 && uy < 256) continue;
        let bestD2 = maxHitR2, bestIdx = -1, bestT = 0;
        for (let i = 0; i < sc; i++) {
          const dy0 = wy - segAy[i];
          const aby = segAby[i];
          if ((dy0 < -segBound && dy0 < aby - segBound) || (dy0 > segBound && dy0 > aby + segBound)) continue;
          const dx0 = wx - segAx[i];
          const abx = segAbx[i];
          let t = (dx0 * abx + dy0 * aby) * segInvL2[i];
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const dx = dx0 - abx * t, dy = dy0 - aby * t, d2 = dx * dx + dy * dy;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = i;
            bestT = t;
          }
        }
        if (bestIdx < 0) continue;
        const dxBest = (wx - segAx[bestIdx]) - segAbx[bestIdx] * bestT;
        const dyBest = (wy - segAy[bestIdx]) - segAby[bestIdx] * bestT;
        const bestNorm = dxBest * segNx[bestIdx] + dyBest * segNy[bestIdx];
        const bestProg = (segProg[bestIdx] + bestT) * invNSeg;
        const d = Math.sqrt(bestD2);
        let localR = rStart + (rEnd - rStart) * bestProg;
        if (taperTip && bestProg > 0.65) {
          const tf = (bestProg - 0.65) / 0.35;
          localR *= Math.max(0, 1 - tf * tf * 0.92);
        }
        const borderW = 2.6;
        if (d <= localR + borderW) {
          const idx = wy * W + wx;
          if (d > localR) {
            const cov = Math.min(1, (localR + borderW - d) / 0.7);
            bgRf[idx] *= (1 - cov); bgGf[idx] *= (1 - cov); bgBf[idx] *= (1 - cov);
          } else {
            const uCoord = Math.max(-1, Math.min(1, bestNorm / Math.max(0.5, localR)));
            const hi = Math.max(0, uCoord), sh = Math.max(0, -uCoord);
            const shim = 0.5 + 0.5 * Math.sin(bestProg * 14.0 + rStart);
            let cr = 13.0 + hi * (2.0 * shim) - sh * 2.2;
            let cg = 9.5 + hi * (2.2 * shim) - sh * 2.5;
            let cb = 10.5 + hi * (2.5 * shim) - sh * 1.8;
            if (hi > 0.75 && shim > 0.72) { cr = 15; cg = 14; cb = 14; }
            bgRf[idx] = Math.max(0, Math.min(15, cr));
            bgGf[idx] = Math.max(0, Math.min(15, cg));
            bgBf[idx] = Math.max(0, Math.min(15, cb));
          }
        }
      }
    }
  }

  function stepNebulaBand() {
    const NW = (W >> 2) + 2;
    if (nebBand === 0) {
      nebGrid = new Float32Array(NW * NW);
      for (let ny = 0; ny < NW; ny++) {
        const sy = ((ny << 2) + 80) * 0.015;
        for (let nx = 0; nx < NW; nx++) {
          nebGrid[ny * NW + nx] = (fbmNoise(((nx << 2) + 120) * 0.015, sy) - 0.5) * 3.0;
        }
      }
    }
    const y0 = nebBand * 256;
    const y1 = Math.min(W, y0 + 256);
    for (let wy = y0; wy < y1; wy++) {
      const uy = wy - 256;
      const ny0 = wy >> 2, nfy = (wy & 3) * 0.25, n1y = 1 - nfy;
      const nRow0 = ny0 * NW, nRow1 = nRow0 + NW;
      const cyDist = uy < 0 ? -uy : (uy > 255 ? uy - 255 : 0);
      for (let wx = 0; wx < W; wx++) {
        const vx = wx - 256;
        if (vx >= 0 && vx < 256 && uy >= 0 && uy < 256) continue;
        const cxDist = vx < 0 ? -vx : (vx > 255 ? vx - 255 : 0);
        const dist = Math.sqrt(cxDist * cxDist + cyDist * cyDist);
        const env = dist < 28.0 ? dist / 28.0 : 1.0;
        const nx0 = wx >> 2, nfx = (wx & 3) * 0.25;
        const nebVal = ((nebGrid[nRow0 + nx0] * (1 - nfx) + nebGrid[nRow0 + nx0 + 1] * nfx) * n1y +
          (nebGrid[nRow1 + nx0] * (1 - nfx) + nebGrid[nRow1 + nx0 + 1] * nfx) * nfy) * env;
        const grainEnv = dist < 8.0 ? dist * 0.0625 : 0.5;
        let n = (Math.imul(wx, 374761393) + Math.imul(wy, 668265263)) | 0;
        n = Math.imul(n ^ (n >>> 13), 1274126177);
        const grain = ((((n ^ (n >>> 16)) >>> 0) / 4294967296) - 0.5) * grainEnv;
        const idx = wy * W + wx;
        const rV = bgRf[idx] + nebVal * 0.75 + grain;
        const gV = bgGf[idx] + nebVal * 0.45 + grain;
        const bV = bgBf[idx] + nebVal * 1.15 + grain;
        bgRf[idx] = rV < 0 ? 0 : (rV > 15 ? 15 : rV);
        bgGf[idx] = gV < 0 ? 0 : (gV > 15 ? 15 : gV);
        bgBf[idx] = bV < 0 ? 0 : (bV > 15 ? 15 : bV);
      }
    }
    nebBand++;
    if (nebBand < 3) return;
    nebGrid = null;
    addLightning(255, 76 + 256, Math.PI + 0.12, 13, 5.2, 4.5, 5.8, 6.2, 101);
    addLightning(255, 16 + 256, Math.PI - 0.3, 24, 6.5, 3.8, 3.2, 6.0, 202);
    addLightning(255, 155 + 256, Math.PI + 0.08, 24, 6.5, 4.2, 2.8, 5.5, 303);
    addLightning(512, 90 + 256, 0.05, 17, 5.5, 6.8, 1.4, 1.4, 404);
    addLightning(512, 22 + 256, -0.25, 24, 6.5, 4.0, 4.0, 5.8, 505);
    addLightning(512, 165 + 256, 0.08, 24, 6.5, 4.5, 3.0, 5.8, 606);
    addLightning(256 + 175, 255, -Math.PI * 0.5, 8, 4.2, 4.0, 5.2, 5.6, 707);
    addLightning(256 + 65, 255, -Math.PI * 0.65, 20, 6.5, 3.8, 3.0, 6.0, 808);
    addLightning(256 + 18, 512, Math.PI * 0.72, 18, 6.5, 5.5, 2.2, 1.0, 909);
    addLightning(256 + 225, 512, Math.PI * 0.28, 18, 6.5, 3.2, 3.0, 6.2, 919);

    tendrilJobs = [
      [sampleHermitePts([256 + 139.8, 256 + 0.5], [34, -105], [256 + 213.0, 256 + 0.5], [45, 105], 48), 4.1, 4.6, false],
      [sampleHermitePts([256 - 0.5, 256 + 45.0], [-115, -32], [256 - 92, 256 + 68], [-25, 120], 48).concat(
        sampleHermitePts([256 - 92, 256 + 68], [25, 120], [256 - 0.5, 256 + 102.5], [115, 45], 48)), 4.8, 3.0, false],
      [sampleHermitePts([256 - 0.5, 256 + 209.5], [-145, 75], [256 - 135, 256 + 188], [-60, -90], 60), 5.2, 4.0, true],
      [sampleHermitePts([256 + 255.5, 256 + 49.5], [140, -65], [256 + 365, 256 + 92], [-5, 135], 50).concat(
        sampleHermitePts([256 + 365, 256 + 92], [-5, 135], [256 + 255.5, 256 + 134.0], [-145, -18], 50)), 4.6, 3.2, false],
      [sampleHermitePts([256 + 255.0, 256 + 211.5], [125, 95], [256 + 375, 256 + 225], [60, -85], 60), 6.2, 4.2, true],
    ];
    tendrilIdx = 0;
    phase = 5;
  }

  function finishQuantize() {
    extR = new Uint8Array(N); extG = new Uint8Array(N); extB = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      let r = (bgRf[i] + 0.5) | 0; if (r < 0) r = 0; else if (r > 15) r = 15;
      let g = (bgGf[i] + 0.5) | 0; if (g < 0) g = 0; else if (g > 15) g = 15;
      let b = (bgBf[i] + 0.5) | 0; if (b < 0) b = 0; else if (b > 15) b = 15;
      extR[i] = r;
      extG[i] = g;
      extB[i] = b;
    }
    for (let uy = 192; uy <= 198; uy++) {
      const wy = uy + 256;
      extR[wy * W + 511] = extR[wy * W + 512];
      extG[wy * W + 511] = extG[wy * W + 512];
      extB[wy * W + 511] = extB[wy * W + 512];
      extR[wy * W + 510] = (extR[wy * W + 510] + extR[wy * W + 512] + 1) >> 1;
      extG[wy * W + 510] = (extG[wy * W + 510] + extG[wy * W + 512] + 1) >> 1;
      extB[wy * W + 510] = (extB[wy * W + 510] + extB[wy * W + 512] + 1) >> 1;
    }
    for (let uy = 192; uy <= 194; uy++) {
      const wy = uy + 256;
      extR[wy * W + 256] = extR[wy * W + 255];
      extG[wy * W + 256] = extG[wy * W + 255];
      extB[wy * W + 256] = extB[wy * W + 255];
    }
    phase = 6;
  }

  return {
    step: function () {
      if (phase === 0) { initCoarse(); return false; }
      if (phase === 1) { stepCoarse(8); return false; }
      if (phase === 2) { upsampleFine(); return false; }
      if (phase === 3) { stepFine(1); return false; }
      if (phase === 4) { stepNebulaBand(); return false; }
      if (phase === 5) {
        if (tendrilIdx < tendrilJobs.length) {
          const j = tendrilJobs[tendrilIdx++];
          paintTendril(j[0], j[1], j[2], j[3]);
          return false;
        }
        finishQuantize();
        return true;
      }
      return true;
    },
    result: function () { return [extR, extG, extB]; },
  };
}

/** Synthesizes the single-skull 768×768 AGA extended canvas using multigrid Laplace + continuous tendrils & lightning. */
function buildSingleSkullWideTex(raw) {
  const b = createSingleSkullWideBuilder(raw);
  while (!b.step()) {}
  return b.result();
}

/**
 * Generates self-contained source code for an off-thread `Worker` that synthesizes
 * Part 09's 768×768 extended skull texture without blocking main-thread animations.
 * @returns {string}
 */
export function buildPart09WideWorkerCode() {
  function workerReadU32LE(buf, off) {
    return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
  }
  return [
    "'use strict';",
    'if (!Math.imul) { Math.imul = function (a, b) { return (((a & 0xffff) * b) + ((((a >>> 16) * b) & 0xffff) << 16)) | 0; }; }',
    'var WIDE_TEX_W = ' + WIDE_TEX_W + ';',
    'var readU32LE = ' + workerReadU32LE.toString() + ';',
    isEdgeBgSample.toString(),
    buildCleanEdgeProfile.toString(),
    hash2Noise.toString(),
    fbmNoise.toString(),
    sampleHermitePts.toString(),
    createSingleSkullWideBuilder.toString(),
    'self.onmessage = function (ev) {',
    '  var raw = new Uint8Array(ev.data);',
    '  var b = createSingleSkullWideBuilder(raw);',
    '  function tick() {',
    '    if (!b.step()) { setTimeout(tick, 10); return; }',
    '    var res = b.result();',
    '    var rBuf = res[0].buffer, gBuf = res[1].buffer, bBuf = res[2].buffer;',
    '    self.postMessage({ rBuf: rBuf, gBuf: gBuf, bBuf: bBuf }, [rBuf, gBuf, bBuf]);',
    '  }',
    '  tick();',
    '};',
  ].join('\n');
}
