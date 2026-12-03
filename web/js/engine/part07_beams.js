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

    this.beamCount = new Uint8Array(SRC_W * SRC_H);
    this.portalMask = new Uint8Array(SRC_W * SRC_H);
    this.canvas = new Uint32Array(SRC_W * SRC_H);
    this.livePal64 = new Uint32Array(64);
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
    this.beamCount.fill(0);
    this.portalMask.fill(0);
    this.canvas.fill(packAbgr(255, 255, 255));
    this._updateRotation();
    this._updatePalette();
  }

  stepVbl() {
    this.drawCx = this.sphCx;
    this.drawCy = this.sphCy;
    this.drawScale = this.sphScale;

    const phase = ((this.phaseTick / 0xE1) | 0) % 4;
    const vel = ROT_VELS[phase];
    this.angX = (this.angX + vel[0]) & 0xFFFF;
    this.angY = (this.angY + vel[1]) & 0xFFFF;
    this.angZ = (this.angZ + vel[2]) & 0xFFFF;
    this.phaseTick = (this.phaseTick + 1) % (0xE1 * 4);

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

    this.sphCx = 160 + ((sinQ8((this.posXAng & 0xFFE) >>> 1) * 0x41) >> 8);
    this.sphCy = 128 + ((sinQ8((this.posYAng & 0xFFE) >>> 1) * 0x23) >> 8);
    this.posXAng = (this.posXAng + 0x10) & 0xFFFF;
    this.posYAng = (this.posYAng + 0x22) & 0xFFFF;

    this.vblTick = (this.vblTick + 1) >>> 0;
  }

  _updateRotation() {
    const a = (this.angX & 0xFFE) >>> 1;
    const b = (this.angY & 0xFFE) >>> 1;
    const c = (this.angZ & 0xFFE) >>> 1;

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
  }

  render(outFb, width, height) {
    this.beamCount.fill(0);
    this.portalMask.fill(0);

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

      for (let y = iy0; y <= iy1; y++) {
        const ry = y - py;
        const rowBase = y * SRC_W;
        for (let x = ix0; x <= ix1; x++) {
          const rx = x - px;
          const along = rx * ux + ry * uy;
          const perp = -rx * uy + ry * ux;
          if (along * along * invMin2 + perp * perp * invMaj2 <= 1.0) {
            portalMask[rowBase + x] = 1;
          }
        }
      }
    }

    // 3. Compose exact 6-bitplane AGA palette index per pixel
    // Precompute exact integer sphere chord `[sx0, sx1]` per row instead of testing
    // `dx*dx + dy2 <= sphR2` 81,920 times, and write directly into `outFb` at 320×256!
    const bgShifted = this.bgShifted;
    const beamCnt = this.beamCount;
    const pal64 = this.livePal64;
    const direct320 = width === SRC_W && height === SRC_H;
    const dstBuf = direct320 ? outFb : this.canvas;

    for (let y = 0; y < SRC_H; y++) {
      const dy = y - cyB;
      const rem = sphR2 - dy * dy;
      const rowBase = y * SRC_W;

      if (rem < 0) {
        for (let x = 0; x < SRC_W; x++) {
          const idx = rowBase + x;
          const bc = beamCnt[idx];
          dstBuf[idx] = pal64[bgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | portalMask[idx]];
        }
      } else {
        const half = Math.floor(Math.sqrt(rem));
        const sx0 = cxB - half > 0 ? cxB - half : 0;
        const sx1 = cxB + half < SRC_W - 1 ? cxB + half : SRC_W - 1;
        for (let x = 0; x < sx0; x++) {
          const idx = rowBase + x;
          const bc = beamCnt[idx];
          dstBuf[idx] = pal64[bgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | portalMask[idx]];
        }
        for (let x = sx0; x <= sx1; x++) {
          const idx = rowBase + x;
          const bc = beamCnt[idx];
          dstBuf[idx] = pal64[bgShifted[idx] | 8 | ((bc < 3 ? bc : 3) << 1) | portalMask[idx]];
        }
        for (let x = sx1 + 1; x < SRC_W; x++) {
          const idx = rowBase + x;
          const bc = beamCnt[idx];
          dstBuf[idx] = pal64[bgShifted[idx] | ((bc < 3 ? bc : 3) << 1) | portalMask[idx]];
        }
      }
    }

    if (direct320) return;
    const canvas = this.canvas;
    if (width === 640 && height === SRC_H) {
      for (let i = 0, d = 0; i < SRC_W * SRC_H; i++, d += 2) {
        const px = canvas[i];
        outFb[d] = px;
        outFb[d + 1] = px;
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

    const beamCnt = this.beamCount;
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

      const rowBase = y * SRC_W;
      for (let x = ix0; x <= ix1; x++) {
        if (beamCnt[rowBase + x] < 255) beamCnt[rowBase + x]++;
      }
    }
  }
}
