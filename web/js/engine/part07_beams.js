/**
 * ============================================================================
 * Nexus 7 — Part 07: Volumetric Light-Beam Sphere
 * (`12_part_0a1f34.bin`, sync `$0C:3C` – `$0E:3F`)
 * ============================================================================
 *
 * CODER FOLKLORE — 6-EMITTER VOLUMETRIC CONES, BITPLANE REUSE, & LENS FLARE
 * ----------------------------------------------------------------------------
 * Emerging out of Part 6's whiteout, a metallic sphere throbs to the kick drum
 * while firing 6 volumetric searchlight cones from its ±X, ±Y, ±Z poles —
 * blinding the screen whenever an emitter sweeps past the camera!
 *
 * Hardware & Porting Tricks:
 *   1. **Zero-Extra-RAM Background Reuse (`BG_REMAP = [3, 1, 0, 2]`)**:
 *      Look at `this.bgPixels = assets['part04_bg.bin']`! Andromeda didn't ship
 *      a second nebula backdrop for Part 7 — `12_part @ 0x1206` simply points
 *      its Copper bitplane registers at Part 4's still-resident Chip RAM bitmap
 *      with swapped bitplane pointers (`[3, 1, 0, 2]`) and a fresh AGA palette!
 *   2. **Parabolic 28-VBL Heartbeat & Lissajous Orbit (`0x03f4..0x0474`)**:
 *      Every 28 VBLs the sphere radius (`(160 * scale) >> 8`, `scale = 80..135`)
 *      snaps outward on a crisp quadratic kick-drum pulse while orbiting across
 *      the screen. All 6 emitters (`±150` along each axis) rotate via the
 *      zero-multiply 3×3 trig-sum matrix (`0d34..0e9a`) through a 4-phase angular
 *      velocity schedule (`ROT_VELS @ 0x0ce4`).
 *   3. **Geometric Cone Flare (`$8a / 128`) & Dynamic Camera Glare**:
 *      Each visible pole renders a foreshortened circular portal ellipse plus a
 *      projected trapezoidal light cone widening by `138 / 128` (`$8a`), XOR-
 *      filled onto additive beam bitplanes. Whenever any emitter points almost
 *      straight at the viewer (`ez < -140`), the entire 24-bit AGA palette
 *      blooms toward blinding white — a silky camera lens flare with zero
 *      extra overdraw!
 */

import { sinQ8, cosQ8, packAbgr, clamp, divTrunc, readU32LE } from './fixed.js';
import { getWideBg, resolveWideTarget } from './wide_bg_wings.js';

export const SRC_W = 320;
export const SRC_H = 256;

const INIT_CX = 100;
const INIT_CY = 128;
const INIT_SCALE = 130;

const EMITTERS = [
  [0, 0, -150], [0, 0, 150],
  [-150, 0, 0], [150, 0, 0],
  [0, -150, 0], [0, 150, 0],
];

const ROT_VELS = [
  [14, 4, 84],
  [69, 16, 32],
  [23, 32, 71],
  [-15, -34, 23],
];

// Exact `12_part @ 0x1206` background bitplane remap relative to `part04_bg.bin`
const BG_REMAP = new Uint8Array([3, 1, 0, 2]);

export class Part07Beams {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.bgPixels = assets['part04_bg.bin'];
    // Pre-remap 2-bit backdrop once into shifted palette high bits (`bg << 4`)
    this.bgShifted = new Uint8Array(SRC_W * SRC_H);
    for (let i = 0; i < SRC_W * SRC_H; i++) {
      this.bgShifted[i] = BG_REMAP[this.bgPixels[i] & 3] << 4;
    }

    const palBytes = assets['part07_palette.bin'];
    this.targetPalRgb = new Uint32Array(64);
    for (let i = 0; i < 64; i++) {
      this.targetPalRgb[i] = readU32LE(palBytes, i * 4);
    }

    // Scanline differential buffer (`SRC_W + 1` stride) replaces 180k per-pixel
    // `beamCount++` writes + 82k `.fill(0)` with 2 writes per triangle scanline!
    this.beamDelta = new Int8Array(SRC_H * (SRC_W + 1));
    this.portalMask = new Uint8Array(SRC_W * SRC_H);
    this.canvas = new Uint32Array(SRC_W * SRC_H);
    this.livePal64 = new Uint32Array(64);
    this.wingPal4 = new Uint32Array(4); // Wing beam palette (kept for compatibility)
    this.wideLoW = 0;
    this.wideBufW = 0;
    this.wideBgShifted = null;
    this.wideBeamDelta = null;
    this.widePortalMask = null;
    this.wideCanvas = null;
    this.emittersRot = [];
    for (let ei = 0; ei < 6; ei++) {
      this.emittersRot.push({ x: 0, y: 0, z: 1 });
    }
    this.reset();
  }

  reset() {
    this.vblTick = 0;
    this.phaseTick = 0;
    this.angX = 0;
    this.angY = 0;
    this.angZ = 0;
    this.beatCtr = 0;
    this.posXAng = 0;
    this.posYAng = 0;
    this.sphCx = INIT_CX;
    this.sphCy = INIT_CY;
    this.sphScale = INIT_SCALE;
    this.drawCx = INIT_CX;
    this.drawCy = INIT_CY;
    this.drawScale = INIT_SCALE;
    const wPad = this.wideLoW > SRC_W ? ((this.wideLoW - SRC_W) >>> 1) : 52;
    this.wideSphCx = INIT_CX + wPad;
    this.drawWideCx = INIT_CX + wPad;
    this.prevAngX = 0;
    this.prevAngY = 0;
    this.prevAngZ = 0;
    this.prevDrawCx = INIT_CX;
    this.prevDrawWideCx = this.drawWideCx;
    this.prevDrawCy = INIT_CY;
    this.prevDrawScale = INIT_SCALE;
    this.hasPrevBeams = false;
    this.rotInterpDirty = false;
    this.beamDelta.fill(0);
    this.portalMask.fill(0);
    this.canvas.fill(packAbgr(255, 255, 255));
    this._updateRotation();
    this._updatePalette();
  }

  stepVbl() {
    const oldDrawCx = this.drawCx;
    const oldDrawWideCx = this.drawWideCx;
    const oldDrawCy = this.drawCy;
    const oldDrawScale = this.drawScale;
    const oldAngX = this.angX;
    const oldAngY = this.angY;
    const oldAngZ = this.angZ;

    this.drawCx = this.sphCx;
    this.drawWideCx = this.wideSphCx;
    this.drawCy = this.sphCy;
    this.drawScale = this.sphScale;

    const phase = ((this.phaseTick / 0xE1) | 0) % 4;
    const vel = ROT_VELS[phase];
    this.angX = (this.angX + vel[0]) & 0xFFFF;
    this.angY = (this.angY + vel[1]) & 0xFFFF;
    this.angZ = (this.angZ + vel[2]) & 0xFFFF;
    this.phaseTick = (this.phaseTick + 1) % (0xE1 * 4);

    if (!this.hasPrevBeams) {
      this.prevDrawCx = this.drawCx;
      this.prevDrawWideCx = this.drawWideCx;
      this.prevDrawCy = this.drawCy;
      this.prevDrawScale = this.drawScale;
      this.prevAngX = this.angX;
      this.prevAngY = this.angY;
      this.prevAngZ = this.angZ;
      this.hasPrevBeams = true;
    } else {
      this.prevDrawCx = oldDrawCx;
      this.prevDrawWideCx = oldDrawWideCx;
      this.prevDrawCy = oldDrawCy;
      this.prevDrawScale = oldDrawScale;
      this.prevAngX = oldAngX;
      this.prevAngY = oldAngY;
      this.prevAngZ = oldAngZ;
    }

    this.rotInterpDirty = false;
    this._updateRotation();
    this._updatePalette();

    // Exact 28-VBL parabolic heartbeat scale (80..135) + Lissajous orbit (`03f4..046c`)
    let t = this.beatCtr - 14;
    if (t === 14) {
      this.beatCtr = 0;
      t = -14;
    }
    this.sphScale = divTrunc(t * t * 0x37, 0xC4) + 0x50;
    this.beatCtr++;

    const sinX = sinQ8((this.posXAng & 0xFFE) >>> 1);
    this.sphCx = 160 + ((sinX * 0x41) >> 8);
    const ww = this.wideLoW > SRC_W ? this.wideLoW : 424;
    const wHalf = ww >>> 1;
    const wAmp = Math.max(0x41, wHalf - 98);
    this.wideSphCx = wHalf + ((sinX * wAmp) >> 8);
    this.sphCy = 128 + ((sinQ8((this.posYAng & 0xFFE) >>> 1) * 0x23) >> 8);
    this.posXAng = (this.posXAng + 0x10) & 0xFFFF;
    this.posYAng = (this.posYAng + 0x22) & 0xFFFF;

    this.vblTick = (this.vblTick + 1) >>> 0;
  }

  _updateRotation(angX = this.angX, angY = this.angY, angZ = this.angZ) {
    const a = (angX & 0xFFE) >>> 1;
    const b = (angY & 0xFFE) >>> 1;
    const c = (angZ & 0xFFE) >>> 1;

    const a3 = a - b, a4 = a + c, a5 = a - c;
    const d0 = a + b, d1 = b - c, d2 = b + c;
    const d3 = a - b + c, d4 = a + b + c, d5 = a + b - c, d6 = a - b - c;

    const m0 = (cosQ8(d2) + cosQ8(d1)) >> 1;
    const m1 = (sinQ8(d1) - sinQ8(d2)) >> 1;
    const m2 = -sinQ8(b);

    const m3 = (((cosQ8(d4) + cosQ8(d5) - cosQ8(d3) - cosQ8(d6)) >> 1) + sinQ8(a4) - sinQ8(a5)) >> 1;
    const m4 = (((sinQ8(d5) + sinQ8(d3) - sinQ8(d4) - sinQ8(d6)) >> 1) + cosQ8(a4) + cosQ8(a5)) >> 1;
    const m5 = (-sinQ8(d0) - sinQ8(a3)) >> 1;

    const m6 = (((sinQ8(d4) + sinQ8(d5) - sinQ8(d3) - sinQ8(d6)) >> 1) + cosQ8(a5) - cosQ8(a4)) >> 1;
    const m7 = (((cosQ8(d4) - cosQ8(d5) - cosQ8(d3) + cosQ8(d6)) >> 1) + sinQ8(a4) + sinQ8(a5)) >> 1;
    const m8 = (cosQ8(d0) + cosQ8(a3)) >> 1;

    for (let i = 0; i < 6; i++) {
      const em = EMITTERS[i];
      const ex0 = em[0], ey0 = em[1], ez0 = em[2];
      const er = this.emittersRot[i];
      er.x = (m0 * ex0 + m1 * ey0 + m2 * ez0) >> 8;
      er.y = (m3 * ex0 + m4 * ey0 + m5 * ez0) >> 8;
      let ez = (m6 * ex0 + m7 * ey0 + m8 * ez0) >> 8;
      if (ez === 0) ez = 1;
      er.z = ez;
    }
  }

  _updatePalette() {
    let minZ = -140;
    for (let i = 0; i < 6; i++) {
      if (this.emittersRot[i].z <= -140) {
        minZ = this.emittersRot[i].z;
        break;
      }
    }
    const d0 = clamp(150 + minZ, 0, 10);
    const target = this.targetPalRgb;
    const live = this.livePal64;

    for (let i = 0; i < 64; i++) {
      const c = target[i];
      const cr = (c >>> 16) & 0xFF;
      const cg = (c >>> 8) & 0xFF;
      const cb = c & 0xFF;
      const r = clamp(255 + divTrunc((cr - 255) * d0, 10), 0, 255);
      const g = clamp(255 + divTrunc((cg - 255) * d0, 10), 0, 255);
      const b = clamp(255 + divTrunc((cb - 255) * d0, 10), 0, 255);
      live[i] = packAbgr(r, g, b);
    }

    // 16:9 side-wing palette: bc=0 is pure black (`#000000`) when idle and blooms to `#FFFFFF`
    // in exact lockstep with camera glare `d0`; bc=1..3 match the glowing beam tiers `live[2, 4, 6]`!
    const w0 = clamp(255 + divTrunc(-255 * d0, 10), 0, 255);
    this.wingPal4[0] = packAbgr(w0, w0, w0);
    this.wingPal4[1] = live[2];
    this.wingPal4[2] = live[4];
    this.wingPal4[3] = live[6];
  }

  render(outFb, width, height, alpha = 0) {
    const a = (alpha > 0 && alpha < 1 && this.hasPrevBeams) ? alpha : 0;
    const origDrawCx = this.drawCx;
    const origDrawWideCx = this.drawWideCx;
    const origDrawCy = this.drawCy;
    const origDrawScale = this.drawScale;

    if (a > 0) {
      const dax = ((this.angX - this.prevAngX) << 16) >> 16;
      const day = ((this.angY - this.prevAngY) << 16) >> 16;
      const daz = ((this.angZ - this.prevAngZ) << 16) >> 16;
      this._updateRotation(
        (this.prevAngX + Math.round(dax * a)) & 0xFFFF,
        (this.prevAngY + Math.round(day * a)) & 0xFFFF,
        (this.prevAngZ + Math.round(daz * a)) & 0xFFFF
      );
      this.drawCx = Math.round(this.prevDrawCx + (this.drawCx - this.prevDrawCx) * a);
      this.drawWideCx = Math.round(this.prevDrawWideCx + (this.drawWideCx - this.prevDrawWideCx) * a);
      this.drawCy = Math.round(this.prevDrawCy + (this.drawCy - this.prevDrawCy) * a);
      this.drawScale = Math.round(this.prevDrawScale + (this.drawScale - this.prevDrawScale) * a);
      this.rotInterpDirty = true;
    } else if (this.rotInterpDirty) {
      this.rotInterpDirty = false;
      this._updateRotation();
    }

    // Native arbitrary-aspect widescreen (`loW * 2 × 256` HIRES / `loW × 256` LoRes):
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      this._renderWide(outFb, width, wt.loW, wt.hires);
      if (a > 0) {
        this.drawCx = origDrawCx; this.drawWideCx = origDrawWideCx;
        this.drawCy = origDrawCy; this.drawScale = origDrawScale;
      }
      return;
    }

    // Note: `beamDelta` and `portalMask` are cleared on-the-fly during Step 3!
    const cxB = this.drawCx;
    const cyB = this.drawCy;
    const scB = this.drawScale;
    const sphR = (160 * scB) >> 8;
    const sphR2 = sphR * sphR;

    // 1. Volumetric light-beam cones for all 6 emitters (`04c6..065c`)
    for (let i = 0; i < 6; i++) {
      const e = this.emittersRot[i];
      const dxF = (e.x * scB) >> 8;
      const dyF = (e.y * scB) >> 8;
      const lenXy = Math.sqrt(dxF * dxF + dyF * dyF);
      if (lenXy < 2.0) continue;

      const px = cxB + dxF;
      const py = cyB + dyF;
      const rPortal = (180.0 * scB) / (e.z + 800);

      const ux = dxF / lenXy;
      const uy = dyF / lenXy;
      const tx = -uy * rPortal;
      const ty = ux * rPortal;

      const bx0 = px + tx, by0 = py + ty;
      const bx1 = px - tx, by1 = py - ty;

      // Exact `$8a / 128` cone flare (`12_part @ 0x0554..0x05ba`)
      const q0x = bx0 + dxF, q0y = by0 + dyF;
      const q1x = bx1 + dxF, q1y = by1 + dyF;
      const flare = 138.0 / 128.0;
      const q0xW = q1x + (q0x - q1x) * flare;
      const q0yW = q1y + (q0y - q1y) * flare;
      const q1xW = q0x + (q1x - q0x) * flare;
      const q1yW = q0y + (q1y - q0y) * flare;

      const r0x = q0xW - bx0, r0y = q0yW - by0;
      const r0Len = Math.max(1.0, Math.sqrt(r0x * r0x + r0y * r0y));
      const r1x = q1xW - bx1, r1y = q1yW - by1;
      const r1Len = Math.max(1.0, Math.sqrt(r1x * r1x + r1y * r1y));

      const farDist = 520.0;
      const fx0 = bx0 + (r0x / r0Len) * farDist;
      const fy0 = by0 + (r0y / r0Len) * farDist;
      const fx1 = bx1 + (r1x / r1Len) * farDist;
      const fy1 = by1 + (r1y / r1Len) * farDist;

      this._fillBeamTri(bx0, by0, bx1, by1, fx1, fy1);
      this._fillBeamTri(bx0, by0, fx1, fy1, fx0, fy0);
    }

    // 2. Front-facing glowing portal ellipses (`0ac4..0be0`, `e.z < 0`)
    const portalMask = this.portalMask;
    for (let i = 0; i < 6; i++) {
      const e = this.emittersRot[i];
      if (e.z >= 0) continue;
      const dxF = (e.x * scB) >> 8;
      const dyF = (e.y * scB) >> 8;
      const px = cxB + dxF;
      const py = cyB + dyF;
      const rMaj = (180.0 * scB) / (e.z + 800);
      const cosTilt = Math.max(0.12, -e.z / 150.0);
      const rMin = rMaj * cosTilt;

      const lenXy = Math.sqrt(dxF * dxF + dyF * dyF);
      const ux = lenXy > 0.001 ? dxF / lenXy : 1.0;
      const uy = lenXy > 0.001 ? dyF / lenXy : 0.0;

      const bound = Math.ceil(rMaj) + 1;
      const ix0 = Math.max(0, Math.floor(px) - bound);
      const ix1 = Math.min(SRC_W - 1, Math.ceil(px) + bound);
      const iy0 = Math.max(0, Math.floor(py) - bound);
      const iy1 = Math.min(SRC_H - 1, Math.ceil(py) + bound);

      const invMaj2 = 1.0 / (rMaj * rMaj);
      const invMin2 = 1.0 / (rMin * rMin);

      // Exact per-row quadratic chord solve (`A*rx^2 + B*rx + C <= 0`) replaces
      // ~43,000 double-precision per-pixel evaluations with O(rows) math!
      const qA = ux * ux * invMin2 + uy * uy * invMaj2;
      const qBk = 2.0 * ux * uy * (invMin2 - invMaj2);
      const qCk = uy * uy * invMin2 + ux * ux * invMaj2;
      const inv2A = 0.5 / qA;

      for (let y = iy0; y <= iy1; y++) {
        const ry = y - py;
        const qB = qBk * ry;
        const qC = qCk * ry * ry - 1.0;
        const disc = qB * qB - 4.0 * qA * qC;
        if (disc < 0) continue;
        const sd = Math.sqrt(disc);
        let x0 = Math.ceil(px + (-qB - sd) * inv2A);
        let x1 = Math.floor(px + (-qB + sd) * inv2A);
        if (x0 < ix0) x0 = ix0;
        if (x1 > ix1) x1 = ix1;
        // Guard exact 1-ULP IEEE-754 boundary parity against `along^2*invMin2 + perp^2*invMaj2 <= 1.0`
        while (x0 > ix0) {
          const rx = (x0 - 1) - px;
          const al = rx * ux + ry * uy;
          const pe = -rx * uy + ry * ux;
          if (al * al * invMin2 + pe * pe * invMaj2 <= 1.0) x0--; else break;
        }
        while (x0 <= x1) {
          const rx = x0 - px;
          const al = rx * ux + ry * uy;
          const pe = -rx * uy + ry * ux;
          if (al * al * invMin2 + pe * pe * invMaj2 <= 1.0) break; else x0++;
        }
        while (x1 < ix1) {
          const rx = (x1 + 1) - px;
          const al = rx * ux + ry * uy;
          const pe = -rx * uy + ry * ux;
          if (al * al * invMin2 + pe * pe * invMaj2 <= 1.0) x1++; else break;
        }
        while (x1 >= x0) {
          const rx = x1 - px;
          const al = rx * ux + ry * uy;
          const pe = -rx * uy + ry * ux;
          if (al * al * invMin2 + pe * pe * invMaj2 <= 1.0) break; else x1--;
        }
        if (x0 <= x1) {
          const rowBase = y * SRC_W;
          portalMask.fill(1, rowBase + x0, rowBase + x1 + 1);
        }
      }
    }

    // 3. Single-pass prefix-sum + 6-bitplane AGA palette compose + on-the-fly clear!
    const bgShifted = this.bgShifted;
    const beamDelta = this.beamDelta;
    const pal64 = this.livePal64;
    const direct320 = width === SRC_W && height === SRC_H;
    const dstBuf = direct320 ? outFb : this.canvas;
    const dStride = SRC_W + 1;

    for (let y = 0; y < SRC_H; y++) {
      const dy = y - cyB;
      const rem = sphR2 - dy * dy;
      const rowBase = y * SRC_W;
      const dRow = y * dStride;
      let bc = 0;

      if (rem < 0) {
        for (let x = 0; x < SRC_W; x++) {
          const d = beamDelta[dRow + x];
          if (d !== 0) { bc += d; beamDelta[dRow + x] = 0; }
          const idx = rowBase + x;
          const p = portalMask[idx];
          if (p !== 0) portalMask[idx] = 0;
          dstBuf[idx] = pal64[bgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
        }
      } else {
        const half = Math.floor(Math.sqrt(rem));
        const sx0 = cxB - half > 0 ? cxB - half : 0;
        const sx1 = cxB + half < SRC_W - 1 ? cxB + half : SRC_W - 1;
        for (let x = 0; x < sx0; x++) {
          const d = beamDelta[dRow + x];
          if (d !== 0) { bc += d; beamDelta[dRow + x] = 0; }
          const idx = rowBase + x;
          const p = portalMask[idx];
          if (p !== 0) portalMask[idx] = 0;
          dstBuf[idx] = pal64[bgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
        }
        for (let x = sx0; x <= sx1; x++) {
          const d = beamDelta[dRow + x];
          if (d !== 0) { bc += d; beamDelta[dRow + x] = 0; }
          const idx = rowBase + x;
          const p = portalMask[idx];
          if (p !== 0) portalMask[idx] = 0;
          dstBuf[idx] = pal64[bgShifted[idx] | 8 | ((bc < 3 ? bc : 3) << 1) | p];
        }
        for (let x = sx1 + 1; x < SRC_W; x++) {
          const d = beamDelta[dRow + x];
          if (d !== 0) { bc += d; beamDelta[dRow + x] = 0; }
          const idx = rowBase + x;
          const p = portalMask[idx];
          if (p !== 0) portalMask[idx] = 0;
          dstBuf[idx] = pal64[bgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
        }
      }
      beamDelta[dRow + SRC_W] = 0;
    }

    if (direct320) {
      if (a > 0) {
        this.drawCx = origDrawCx; this.drawWideCx = origDrawWideCx;
        this.drawCy = origDrawCy; this.drawScale = origDrawScale;
      }
      return;
    }
    const canvas = this.canvas;
    if (width === 640 && height === SRC_H) {
      for (let i = 0, d = 0; i < SRC_W * SRC_H; i++, d += 2) {
        const px = canvas[i];
        outFb[d] = px;
        outFb[d + 1] = px;
      }
      if (a > 0) {
        this.drawCx = origDrawCx; this.drawWideCx = origDrawWideCx;
        this.drawCy = origDrawCy; this.drawScale = origDrawScale;
      }
      return;
    }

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
    if (a > 0) {
      this.drawCx = origDrawCx; this.drawWideCx = origDrawWideCx;
      this.drawCy = origDrawCy; this.drawScale = origDrawScale;
    }
  }

  _fillBeamTri(x0, y0, x1, y1, x2, y2) {
    let t;
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
    if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; }
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }

    const totalH = y2 - y0;
    if (totalH < 0.5) return;

    const iyStart = Math.max(0, Math.ceil(y0));
    const iyEnd = Math.min(SRC_H - 1, Math.floor(y2));
    if (iyStart > iyEnd) return;

    const beamDelta = this.beamDelta;
    const dStride = SRC_W + 1;
    for (let y = iyStart; y <= iyEnd; y++) {
      const xa = x0 + (x2 - x0) * ((y - y0) / totalH);
      let xb;
      if (y < y1 && (y1 - y0) >= 0.5) {
        xb = x0 + (x1 - x0) * ((y - y0) / (y1 - y0));
      } else if ((y2 - y1) >= 0.5) {
        xb = x1 + (x2 - x1) * ((y - y1) / (y2 - y1));
      } else {
        xb = x1;
      }
      const ix0 = Math.max(0, Math.ceil(xa < xb ? xa : xb));
      const ix1 = Math.min(SRC_W - 1, Math.floor(xa > xb ? xa : xb));
      if (ix0 > ix1) continue;

      const dRow = y * dStride;
      beamDelta[dRow + ix0]++;
      beamDelta[dRow + ix1 + 1]--;
    }
  }

  _fillBeamTriW(beamDelta, dStride, maxW, x0, y0, x1, y1, x2, y2) {
    let t;
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
    if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; }
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }

    const totalH = y2 - y0;
    if (totalH < 0.5) return;

    const iyStart = Math.max(0, Math.ceil(y0));
    const iyEnd = Math.min(SRC_H - 1, Math.floor(y2));
    if (iyStart > iyEnd) return;

    for (let y = iyStart; y <= iyEnd; y++) {
      const xa = x0 + (x2 - x0) * ((y - y0) / totalH);
      let xb;
      if (y < y1 && (y1 - y0) >= 0.5) {
        xb = x0 + (x1 - x0) * ((y - y0) / (y1 - y0));
      } else if ((y2 - y1) >= 0.5) {
        xb = x1 + (x2 - x1) * ((y - y1) / (y2 - y1));
      } else {
        xb = x1;
      }
      const ix0 = Math.max(0, Math.ceil(xa < xb ? xa : xb));
      const ix1 = Math.min(maxW - 1, Math.floor(xa > xb ? xa : xb));
      if (ix0 > ix1) continue;

      const dRow = y * dStride;
      beamDelta[dRow + ix0]++;
      beamDelta[dRow + ix1 + 1]--;
    }
  }

  /** Pre-allocates wide beam/portal buffers, `part04` background wings, and warms JIT cleanly. */
  warmup(loW, scratchFb) {
    const isWide = loW > SRC_W;
    if (isWide) {
      const dStride = loW + 1;
      if (this.wideBufW !== loW || !this.wideBeamDelta) {
        this.wideBufW = loW;
        this.wideBeamDelta = new Int8Array(SRC_H * dStride);
        this.widePortalMask = new Uint8Array(loW * SRC_H);
        this.wideCanvas = new Uint32Array(loW * SRC_H);
        const wideBg = getWideBg(this.bgPixels, 'part04', loW);
        this.wideBgShifted = new Uint8Array(loW * SRC_H);
        for (let i = 0; i < loW * SRC_H; i++) {
          this.wideBgShifted[i] = BG_REMAP[wideBg[i] & 3] << 4;
        }
      }
    }
    const dstW = isWide ? loW : SRC_W;
    if (scratchFb && scratchFb.length >= dstW * SRC_H) {
      this.stepVbl(0x0D00);
      this.render(scratchFb, dstW, SRC_H, 0.5);
    }
    this.reset();
  }

  _renderWide(outFb, width, loW, hires) {
    const dStride = loW + 1;
    if (this.wideBufW !== loW || !this.wideBeamDelta) {
      this.wideBufW = loW;
      this.wideBeamDelta = new Int8Array(SRC_H * dStride);
      this.widePortalMask = new Uint8Array(loW * SRC_H);
      this.wideCanvas = new Uint32Array(loW * SRC_H);
      const wideBg = getWideBg(this.bgPixels, 'part04', loW);
      this.wideBgShifted = new Uint8Array(loW * SRC_H);
      for (let i = 0; i < loW * SRC_H; i++) {
        this.wideBgShifted[i] = BG_REMAP[wideBg[i] & 3] << 4;
      }
    }
    const wDelta = this.wideBeamDelta;
    const cxB = this.drawWideCx;
    const cyB = this.drawCy;
    const scB = this.drawScale;
    const sphR = (160 * scB) >> 8;
    const sphR2 = sphR * sphR;
    const farDist = loW + 220.0;

    // 1. Cast all 6 volumetric searchlight cones across full loW-wide canvas
    for (let i = 0; i < 6; i++) {
      const e = this.emittersRot[i];
      const dxF = (e.x * scB) >> 8;
      const dyF = (e.y * scB) >> 8;
      const lenXy = Math.sqrt(dxF * dxF + dyF * dyF);
      if (lenXy < 2.0) continue;

      const px = cxB + dxF;
      const py = cyB + dyF;
      const rPortal = (180.0 * scB) / (e.z + 800);

      const ux = dxF / lenXy;
      const uy = dyF / lenXy;
      const tx = -uy * rPortal;
      const ty = ux * rPortal;

      const bx0 = px + tx, by0 = py + ty;
      const bx1 = px - tx, by1 = py - ty;

      const q0x = bx0 + dxF, q0y = by0 + dyF;
      const q1x = bx1 + dxF, q1y = by1 + dyF;
      const flare = 138.0 / 128.0;
      const q0xW = q1x + (q0x - q1x) * flare;
      const q0yW = q1y + (q0y - q1y) * flare;
      const q1xW = q0x + (q1x - q0x) * flare;
      const q1yW = q0y + (q1y - q0y) * flare;

      const r0x = q0xW - bx0, r0y = q0yW - by0;
      const r0Len = Math.max(1.0, Math.sqrt(r0x * r0x + r0y * r0y));
      const r1x = q1xW - bx1, r1y = q1yW - by1;
      const r1Len = Math.max(1.0, Math.sqrt(r1x * r1x + r1y * r1y));

      const fx0 = bx0 + (r0x / r0Len) * farDist;
      const fy0 = by0 + (r0y / r0Len) * farDist;
      const fx1 = bx1 + (r1x / r1Len) * farDist;
      const fy1 = by1 + (r1y / r1Len) * farDist;

      this._fillBeamTriW(wDelta, dStride, loW, bx0, by0, bx1, by1, fx1, fy1);
      this._fillBeamTriW(wDelta, dStride, loW, bx0, by0, fx1, fy1, fx0, fy0);
    }

    // 2. Front-facing glowing portal ellipses across full loW×256 canvas
    const portalMask = this.widePortalMask;
    for (let i = 0; i < 6; i++) {
      const e = this.emittersRot[i];
      if (e.z >= 0) continue;
      const dxF = (e.x * scB) >> 8;
      const dyF = (e.y * scB) >> 8;
      const px = cxB + dxF;
      const py = cyB + dyF;
      const rMaj = (180.0 * scB) / (e.z + 800);
      const cosTilt = Math.max(0.12, -e.z / 150.0);
      const rMin = rMaj * cosTilt;

      const lenXy = Math.sqrt(dxF * dxF + dyF * dyF);
      const ux = lenXy > 0.001 ? dxF / lenXy : 1.0;
      const uy = lenXy > 0.001 ? dyF / lenXy : 0.0;

      const bound = Math.ceil(rMaj) + 1;
      const ix0 = Math.max(0, Math.floor(px) - bound);
      const ix1 = Math.min(loW - 1, Math.ceil(px) + bound);
      const iy0 = Math.max(0, Math.floor(py) - bound);
      const iy1 = Math.min(SRC_H - 1, Math.ceil(py) + bound);

      const invMaj2 = 1.0 / (rMaj * rMaj);
      const invMin2 = 1.0 / (rMin * rMin);
      const qA = ux * ux * invMin2 + uy * uy * invMaj2;
      const qBk = 2.0 * ux * uy * (invMin2 - invMaj2);
      const qCk = uy * uy * invMin2 + ux * ux * invMaj2;
      const inv2A = 0.5 / qA;

      for (let y = iy0; y <= iy1; y++) {
        const ry = y - py;
        const qB = qBk * ry;
        const qC = qCk * ry * ry - 1.0;
        const disc = qB * qB - 4.0 * qA * qC;
        if (disc < 0) continue;
        const sd = Math.sqrt(disc);
        let x0 = Math.ceil(px + (-qB - sd) * inv2A);
        let x1 = Math.floor(px + (-qB + sd) * inv2A);
        if (x0 < ix0) x0 = ix0;
        if (x1 > ix1) x1 = ix1;
        while (x0 > ix0) {
          const rx = (x0 - 1) - px;
          const al = rx * ux + ry * uy;
          const pe = -rx * uy + ry * ux;
          if (al * al * invMin2 + pe * pe * invMaj2 <= 1.0) x0--; else break;
        }
        while (x0 <= x1) {
          const rx = x0 - px;
          const al = rx * ux + ry * uy;
          const pe = -rx * uy + ry * ux;
          if (al * al * invMin2 + pe * pe * invMaj2 <= 1.0) break; else x0++;
        }
        while (x1 < ix1) {
          const rx = (x1 + 1) - px;
          const al = rx * ux + ry * uy;
          const pe = -rx * uy + ry * ux;
          if (al * al * invMin2 + pe * pe * invMaj2 <= 1.0) x1++; else break;
        }
        while (x1 >= x0) {
          const rx = x1 - px;
          const al = rx * ux + ry * uy;
          const pe = -rx * uy + ry * ux;
          if (al * al * invMin2 + pe * pe * invMaj2 <= 1.0) break; else x1--;
        }
        if (x0 <= x1) {
          const rowBase = y * loW;
          portalMask.fill(1, rowBase + x0, rowBase + x1 + 1);
        }
      }
    }

    // 3. Compose full loW×256 AI-outpainted nebula + sphere + beams + portals + full-screen glare
    const wBgShifted = this.wideBgShifted;
    const pal64 = this.livePal64;

    if (!hires) {
      for (let y = 0; y < SRC_H; y++) {
        const dy = y - cyB;
        const rem = sphR2 - dy * dy;
        const rowBase = y * loW;
        const dRow = y * dStride;
        let bc = 0;

        if (rem < 0) {
          for (let wx = 0; wx < loW; wx++) {
            const d = wDelta[dRow + wx];
            if (d !== 0) { bc += d; wDelta[dRow + wx] = 0; }
            const idx = rowBase + wx;
            const p = portalMask[idx];
            if (p !== 0) portalMask[idx] = 0;
            outFb[idx] = pal64[wBgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
          }
        } else {
          const half = Math.floor(Math.sqrt(rem));
          const sx0 = cxB - half > 0 ? cxB - half : 0;
          const sx1 = cxB + half < loW - 1 ? cxB + half : loW - 1;
          for (let wx = 0; wx < sx0; wx++) {
            const d = wDelta[dRow + wx];
            if (d !== 0) { bc += d; wDelta[dRow + wx] = 0; }
            const idx = rowBase + wx;
            const p = portalMask[idx];
            if (p !== 0) portalMask[idx] = 0;
            outFb[idx] = pal64[wBgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
          }
          for (let wx = sx0; wx <= sx1; wx++) {
            const d = wDelta[dRow + wx];
            if (d !== 0) { bc += d; wDelta[dRow + wx] = 0; }
            const idx = rowBase + wx;
            const p = portalMask[idx];
            if (p !== 0) portalMask[idx] = 0;
            outFb[idx] = pal64[wBgShifted[idx] | 8 | ((bc < 3 ? bc : 3) << 1) | p];
          }
          for (let wx = sx1 + 1; wx < loW; wx++) {
            const d = wDelta[dRow + wx];
            if (d !== 0) { bc += d; wDelta[dRow + wx] = 0; }
            const idx = rowBase + wx;
            const p = portalMask[idx];
            if (p !== 0) portalMask[idx] = 0;
            outFb[idx] = pal64[wBgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
          }
        }
        wDelta[dRow + loW] = 0;
      }
    } else {
      for (let y = 0; y < SRC_H; y++) {
        const dy = y - cyB;
        const rem = sphR2 - dy * dy;
        const rowBase = y * loW;
        const dRow = y * dStride;
        const dstBase = y * width;
        let bc = 0;

        if (rem < 0) {
          for (let wx = 0; wx < loW; wx++) {
            const d = wDelta[dRow + wx];
            if (d !== 0) { bc += d; wDelta[dRow + wx] = 0; }
            const idx = rowBase + wx;
            const p = portalMask[idx];
            if (p !== 0) portalMask[idx] = 0;
            const c = pal64[wBgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
            const o = dstBase + (wx << 1);
            outFb[o] = c; outFb[o + 1] = c;
          }
        } else {
          const half = Math.floor(Math.sqrt(rem));
          const sx0 = cxB - half > 0 ? cxB - half : 0;
          const sx1 = cxB + half < loW - 1 ? cxB + half : loW - 1;
          for (let wx = 0; wx < sx0; wx++) {
            const d = wDelta[dRow + wx];
            if (d !== 0) { bc += d; wDelta[dRow + wx] = 0; }
            const idx = rowBase + wx;
            const p = portalMask[idx];
            if (p !== 0) portalMask[idx] = 0;
            const c = pal64[wBgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
            const o = dstBase + (wx << 1);
            outFb[o] = c; outFb[o + 1] = c;
          }
          for (let wx = sx0; wx <= sx1; wx++) {
            const d = wDelta[dRow + wx];
            if (d !== 0) { bc += d; wDelta[dRow + wx] = 0; }
            const idx = rowBase + wx;
            const p = portalMask[idx];
            if (p !== 0) portalMask[idx] = 0;
            const c = pal64[wBgShifted[idx] | 8 | ((bc < 3 ? bc : 3) << 1) | p];
            const o = dstBase + (wx << 1);
            outFb[o] = c; outFb[o + 1] = c;
          }
          for (let wx = sx1 + 1; wx < loW; wx++) {
            const d = wDelta[dRow + wx];
            if (d !== 0) { bc += d; wDelta[dRow + wx] = 0; }
            const idx = rowBase + wx;
            const p = portalMask[idx];
            if (p !== 0) portalMask[idx] = 0;
            const c = pal64[wBgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | p];
            const o = dstBase + (wx << 1);
            outFb[o] = c; outFb[o + 1] = c;
          }
        }
        wDelta[dRow + loW] = 0;
      }
    }
  }
}
