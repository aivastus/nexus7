/**
 * ============================================================================
 * Nexus 7 — Part 05: "GOURAUD PULSE" (Dual-Mesh 3D Gouraud + Negative Flash)
 * (`07_part_08645e.bin`, sync `$0A:00` – `$0C:21`)
 * ============================================================================
 *
 * CODER FOLKLORE — 1994 REAL-TIME GOURAUD SHADING ON A PLANAR AMIGA 1200
 * ----------------------------------------------------------------------------
 * Real-time Gouraud shading was the holy grail of 1994 Amiga 1200 demos —
 * Amiga's AGA chipset had NO chunky framebuffer mode, so every smooth-shaded
 * triangle had to be rasterized into a chunky buffer in Fast/Chip RAM and then
 * converted into 6–8 planar bitplanes via a chunky-to-planar (c2p) routine!
 *
 * Hardware & Porting Tricks:
 *   1. **Two Distinct 3D Meshes Choreographed on Cubic Hermite Splines**:
 *      - **Mesh 1 (`0x3c28 / 0x3ef8`)**: 120-vertex, 240-triangle torus.
 *      - **Mesh 2 (`0x2bd4 / 0x314a`)**: 233-vertex, 463-triangle sculpted organic
 *        form that swoops in after Mesh 1 exits downward along `POS_SPLINE` (`5a76`).
 *   2. **Dual Orbiting Point Lights + Negative-Luminance Pulse (`0284`)**:
 *      Vertex brightness combines two orbiting light sources travelling along
 *      `LIGHT_SPLINE` (`0418`). Periodically, Andromeda snaps the 24-bit AGA
 *      palette into an inverted high-contrast negative flash and smoothly eases
 *      it back over the exact 26-step recovery table `PULSE_CURVE` (`5c78`) —
 *      all done by rewriting palette registers in Copper RAM, ZERO pixel redraw!
 *   3. **HIRES AGA Hardware Sprite Overlay (`"GOURAUD PULSE"`)**:
 *      Notice the razor-sharp `192×32` 640px-resolution `"GOURAUD PULSE"` title
 *      floating above a 320px-resolution LoRes 3D screen! AGA allowed 64-bit
 *      HIRES hardware sprites (`SPRxPOS/CTL`) to composite at 2× horizontal
 *      resolution directly over a LoRes playfield for free.
 *   4. **Porting Gotcha — Banishing the 1-Frame Center Blip at `$0A:00`**:
 *      Initializing `objCx = 30, objCy = -128` places Mesh 1 cleanly above the
 *      top border on VBL 0 before `POS_SPLINE` enters — paired with `DemoEngine`
 *      rendering `prevStage`, this eliminated a sneaky 1-frame live-playback
 *      center flash right at the `$0A:00` music handoff!
 */

import {
  sinQ8, cosQ8, packAbgr, clamp, divTrunc, readI16LE, readU16LE, readU32LE,
} from './fixed.js';
import { getWideBg, resolveWideTarget } from './wide_bg_wings.js';

export const SRC_W = 320;
export const HIRES_W = 640;
export const SRC_H = 256;
const SPR_W = 192;
const SPR_H = 32;

const PULSE_CURVE = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
]);

const LIGHT_SPLINE = [
  [[188, 128], [188, 108], [68, 108], [68, 128]],
  [[68, 128], [68, 148], [188, 148], [188, 128]],
];

const POS_SPLINE = [
  // Mesh 1 (Gouraud Torus)
  [[0, 0], [0, 0], [110, 356], [130, 256]],
  [[130, 256], [150, 156], [130, 256], [130, 256]],
  [[130, 256], [130, 256], [130, 256], [130, 256]],
  [[130, 256], [130, 256], [190, 300], [240, 600]],
  // Mesh 2 (233-vert sculpted object)
  [[0, 600], [40, 156], [200, 300], [130, 256]],
  [[130, 256], [60, 212], [130, 256], [130, 256]],
  [[130, 256], [130, 256], [130, 256], [130, 256]],
  [[130, 256], [130, 256], [130, 40], [130, 0]],
  [[130, 0], [130, 400], [130, 900], [130, 1000]],
];

function loadVerts(bytes, count) {
  const out = new Int16Array(count * 3);
  for (let i = 0; i < count * 3; i++) {
    out[i] = readI16LE(bytes, i * 2);
  }
  return out;
}

function loadFaces(bytes, count) {
  const out = new Uint16Array(count * 3);
  for (let i = 0; i < count * 3; i++) {
    out[i] = readU16LE(bytes, i * 2);
  }
  return out;
}

function evalHermite1D(p0, p1, p2, p3, step) {
  const u = step / 128.0;
  const m0 = (p1 - p0) * 4.0;
  const m1 = (p3 - p2) * 4.0;
  const c3 = 2.0 * (p0 - p3) + m0 + m1;
  const c2 = 3.0 * (p3 - p0) - 2.0 * m0 - m1;
  return Math.round(((c3 * u + c2) * u + m0) * u + p0) | 0;
}

export class Part05Gouraud {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.bgPixels = assets['part04_bg.bin'];
    this.spritePixels = assets['part05_sprites.bin'];

    this.m1Verts = loadVerts(assets['part05_mesh1_verts.bin'], 120);
    this.m1Faces = loadFaces(assets['part05_mesh1_faces.bin'], 240);
    this.m2Verts = loadVerts(assets['part05_mesh2_verts.bin'], 233);
    this.m2Faces = loadFaces(assets['part05_mesh2_faces.bin'], 463);

    const palBytes = assets['part05_palette.bin'];
    this.targetPalRgb = new Uint32Array(38);
    this.pulseFlashRgb = new Uint32Array(38);
    for (let i = 0; i < 38; i++) {
      const c = readU32LE(palBytes, i * 4);
      this.targetPalRgb[i] = c;
      const r = (c >>> 16) & 0xFF;
      const g = (c >>> 8) & 0xFF;
      const b = c & 0xFF;
      const luma = divTrunc(r * 60, 100) + divTrunc(g * 30, 100) + divTrunc(b * 10, 100);
      const inv = clamp(256 - luma, 0, 255);
      this.pulseFlashRgb[i] = (inv << 16) | (inv << 8) | inv;
    }

    this.canvas = new Uint32Array(SRC_W * SRC_H);
    this.bgCache = new Uint32Array(SRC_W * SRC_H);
    this.cachedBgT = -1;
    this.wideLoW = 0;
    this.wideBufW = 0;
    this.wideBgPixels = null;
    this.wideBgCache = null;
    this.wideCanvas = null;
    this.cachedWideBgT = -1;
    this.livePal = new Uint32Array(38);

    // Pre-allocated scratch buffers (zero GC per frame)
    this.projSx = new Int32Array(233);
    this.projSy = new Int32Array(233);
    this.projZ = new Int32Array(233);
    this.projShade = new Int32Array(233);
    this.visIdx = new Uint16Array(463);
    this.visZ = new Int32Array(463);
    this.sortOrder = new Int32Array(463);
    this.prng = new Uint16Array(5);

    this.reset();
  }

  reset() {
    this.vblTick = 0;
    this.cachedBgT = -1;
    this.cachedWideBgT = -1;
    this.ang0 = 0;
    this.ang1 = 0;
    this.lightX = 0;
    this.lightY = 0;
    // Exact POS_SPLINE[0][0] off-screen entry (30, -128) — avoids 1-frame center blip
    this.objCx = 30;
    this.objCy = -128;
    this.useMesh2 = false;
    this.hasPrevGouraud = false;
    this.prevAng0 = 0;
    this.prevAng1 = 0;
    this.prevLightX = 0;
    this.prevLightY = 0;
    this.prevObjCx = 30;
    this.prevObjCy = -128;
    this.prevUseMesh2 = false;
    this.pulseTimer = 150;
    this.pulseIdx = PULSE_CURVE.length - 1;
    this.prng[0] = 0x1029;
    this.prng[1] = 0xFEFF;
    this.prng[2] = 0xE8E3;
    this.prng[3] = 0xF286;
    this.prng[4] = 0xFFFF;
    this.canvas.fill(packAbgr(0, 0, 0));
    this._updatePalette();
  }

  _nextRand() {
    const p = this.prng;
    let r0 = p[0], r1 = p[1], r2 = p[2], r3 = p[3], r4 = p[4];
    let s = r1 + r0; r1 = s & 0xFFFF; let x = s >>> 16;
    s = r2 + r1 + x; r2 = s & 0xFFFF; x = s >>> 16;
    s = r3 + r2 + x; r3 = s & 0xFFFF; x = s >>> 16;
    s = r4 + r3 + x; r4 = s & 0xFFFF; x = s >>> 16;
    s = r0 + r4 + x; r0 = s & 0xFFFF;
    p[0] = r0; p[1] = r1; p[2] = r2; p[3] = r3; p[4] = r4;
    return r0;
  }

  stepVbl() {
    const oldAng0 = this.ang0;
    const oldAng1 = this.ang1;
    const oldLightX = this.lightX;
    const oldLightY = this.lightY;
    const oldObjCx = this.objCx;
    const oldObjCy = this.objCy;
    const oldUseMesh2 = this.useMesh2;

    // 1. Exact split 50Hz VBL (+12/+6) + main-loop (+9/+15) rotation cadence
    this.ang0 = (this.ang0 + 12) & 0xFFFF;
    this.ang1 = (this.ang1 + 6) & 0xFFFF;
    const mainCadence = this.useMesh2 ? 8 : 5;
    if ((this.vblTick % mainCadence) === 0) {
      this.ang0 = (this.ang0 + 9) & 0xFFFF;
      this.ang1 = (this.ang1 + 15) & 0xFFFF;
    }

    // 2. Orbiting point-light Hermite spline (`02f4..03f4`)
    const lSeg = LIGHT_SPLINE[((this.vblTick >>> 7) % LIGHT_SPLINE.length)];
    const lStep = this.vblTick & 127;
    this.lightX = evalHermite1D(lSeg[0][0], lSeg[1][0], lSeg[2][0], lSeg[3][0], lStep) - 128;
    this.lightY = evalHermite1D(lSeg[0][1], lSeg[1][1], lSeg[2][1], lSeg[3][1], lStep) - 128;

    // 3. Object flight spline + automatic Mesh 1 -> Mesh 2 swap (`5966..5a74`)
    const pTick = this.vblTick % (POS_SPLINE.length * 128);
    const pSegIdx = pTick >>> 7;
    const pStep = pTick & 127;
    this.useMesh2 = pSegIdx >= 4;
    const pSeg = POS_SPLINE[pSegIdx];
    this.objCx = (evalHermite1D(pSeg[0][0], pSeg[1][0], pSeg[2][0], pSeg[3][0], pStep) - 130) + 160;
    this.objCy = (evalHermite1D(pSeg[0][1], pSeg[1][1], pSeg[2][1], pSeg[3][1], pStep) - 256) + 128;

    if (!this.hasPrevGouraud || this.useMesh2 !== oldUseMesh2) {
      this.prevAng0 = this.ang0;
      this.prevAng1 = this.ang1;
      this.prevLightX = this.lightX;
      this.prevLightY = this.lightY;
      this.prevObjCx = this.objCx;
      this.prevObjCy = this.objCy;
      this.prevUseMesh2 = this.useMesh2;
      this.hasPrevGouraud = true;
    } else {
      this.prevAng0 = oldAng0;
      this.prevAng1 = oldAng1;
      this.prevLightX = oldLightX;
      this.prevLightY = oldLightY;
      this.prevObjCx = oldObjCx;
      this.prevObjCy = oldObjCy;
      this.prevUseMesh2 = oldUseMesh2;
    }

    // 4. Periodic negative-luminance pulse strobe (`5f3c..5f5c` + `5cb0`)
    if (this.pulseTimer > 0) {
      this.pulseTimer--;
      if (this.pulseTimer === 0) {
        this.pulseTimer = 250 + (this._nextRand() & 0xFF);
        this.pulseIdx = 0;
      }
    }
    this._updatePalette();
    if (this.pulseIdx + 1 < PULSE_CURVE.length) {
      this.pulseIdx++;
    }

    this.vblTick = (this.vblTick + 1) >>> 0;
  }

  _updatePalette() {
    const t = PULSE_CURVE[this.pulseIdx];
    const dst = this.targetPalRgb;
    const src = this.pulseFlashRgb;
    const live = this.livePal;
    for (let i = 0; i < 38; i++) {
      const d = dst[i], s = src[i];
      const dr = (d >>> 16) & 0xFF, dg = (d >>> 8) & 0xFF, db = d & 0xFF;
      const sr = (s >>> 16) & 0xFF, sg = (s >>> 8) & 0xFF, sb = s & 0xFF;
      const r = clamp((((dr - sr) * t) >> 4) + sr, 0, 255);
      const g = clamp((((dg - sg) * t) >> 4) + sg, 0, 255);
      const b = clamp((((db - sb) * t) >> 4) + sb, 0, 255);
      live[i] = packAbgr(r, g, b);
    }
  }

  /** Pre-allocates wide backdrop buffers and JIT-warms both meshes without mutating state. */
  warmup(loW, scratchFb) {
    const dstW = loW > SRC_W ? loW : SRC_W;
    if (loW > SRC_W && (!this.wideCanvas || this.wideBufW !== loW)) {
      this.wideBufW = loW;
      this.wideBgPixels = getWideBg(this.bgPixels, 'part04', loW);
      this.wideBgCache = new Uint32Array(loW * SRC_H);
      this.wideCanvas = new Uint32Array(loW * SRC_H);
      this.cachedWideBgT = -1;
    }
    if (scratchFb) {
      this.useMesh2 = false;
      this.objCy = 128;
      this.render(scratchFb, dstW, SRC_H, 0.5);
      this.useMesh2 = true;
      this.render(scratchFb, dstW, SRC_H, 0.5);
    }
    this.reset();
  }

  render(outFb, width, height, alpha = 0) {
    const a = (alpha > 0 && alpha < 1 && this.hasPrevGouraud) ? alpha : 0;
    const pal = this.livePal;
    const curT = PULSE_CURVE[this.pulseIdx];
    const wt = resolveWideTarget(width, height, this.wideLoW);

    let dstCanvas;
    let dstW;
    let cxOff;
    if (wt) {
      const loW = wt.loW;
      if (this.wideBufW !== loW || !this.wideCanvas) {
        this.wideBufW = loW;
        this.wideBgPixels = getWideBg(this.bgPixels, 'part04', loW);
        this.wideBgCache = new Uint32Array(loW * SRC_H);
        this.wideCanvas = new Uint32Array(loW * SRC_H);
        this.cachedWideBgT = -1;
      }
      if (curT !== this.cachedWideBgT) {
        const wBg = this.wideBgPixels;
        const wCache = this.wideBgCache;
        for (let i = 0; i < loW * SRC_H; i++) {
          wCache[i] = pal[wBg[i]];
        }
        this.cachedWideBgT = curT;
      }
      this.wideCanvas.set(this.wideBgCache);
      dstCanvas = this.wideCanvas;
      dstW = loW;
      cxOff = wt.padLo;
    } else {
      if (curT !== this.cachedBgT) {
        const bgPx = this.bgPixels;
        const bgCache = this.bgCache;
        for (let i = 0; i < SRC_W * SRC_H; i++) {
          bgCache[i] = pal[bgPx[i]];
        }
        this.cachedBgT = curT;
      }
      this.canvas.set(this.bgCache);
      dstCanvas = this.canvas;
      dstW = SRC_W;
      cxOff = 0;
    }

    const verts = this.useMesh2 ? this.m2Verts : this.m1Verts;
    const faces = this.useMesh2 ? this.m2Faces : this.m1Faces;
    const nVerts = this.useMesh2 ? 233 : 120;
    const nFaces = this.useMesh2 ? 463 : 240;

    const iAng0 = a > 0
      ? (this.prevAng0 + Math.round((((this.ang0 - this.prevAng0) << 16) >> 16) * a)) & 0xFFFF
      : this.ang0;
    const iAng1 = a > 0
      ? (this.prevAng1 + Math.round((((this.ang1 - this.prevAng1) << 16) >> 16) * a)) & 0xFFFF
      : this.ang1;
    const a0Idx = (iAng0 & 0xFFE) >>> 1;
    const a1Idx = (iAng1 & 0xFFE) >>> 1;
    const s0 = sinQ8(a0Idx), c0 = cosQ8(a0Idx);
    const s1 = sinQ8(a1Idx), c1 = cosQ8(a1Idx);
    const lx = a > 0 ? Math.round(this.prevLightX + (this.lightX - this.prevLightX) * a) : this.lightX;
    const ly = a > 0 ? Math.round(this.prevLightY + (this.lightY - this.prevLightY) * a) : this.lightY;
    const cx = (a > 0 ? Math.round(this.prevObjCx + (this.objCx - this.prevObjCx) * a) : this.objCx) + cxOff;
    const cy = a > 0 ? Math.round(this.prevObjCy + (this.objCy - this.prevObjCy) * a) : this.objCy;

    const pSx = this.projSx, pSy = this.projSy, pZ = this.projZ, pSh = this.projShade;

    for (let i = 0; i < nVerts; i++) {
      const vx = verts[i * 3];
      const vy = verts[i * 3 + 1];
      const vz = verts[i * 3 + 2];

      const rx = (c0 * vx - s0 * vy) >> 8;
      const ty = (s0 * vx + c0 * vy) >> 8;
      const rz = (c1 * vz - s1 * ty) >> 8;
      const ry = (c1 * ty + s1 * vz) >> 8;

      const d1x = rx - lx, d1y = ry - ly, d1z = rz;
      const l1 = Math.max(0, 31 - ((d1x * d1x + d1y * d1y + d1z * d1z) >> 8));
      const d2x = rx, d2y = ry - lx, d2z = rz - ly;
      const l2 = Math.max(0, 31 - ((d2x * d2x + d2y * d2y + d2z * d2z) >> 8));

      const zProj = rz + 400 > 32 ? rz + 400 : 32;
      pSx[i] = divTrunc(rx * 400, zProj) + cx;
      pSy[i] = divTrunc(ry * 400, zProj) + cy;
      pZ[i] = rz;
      pSh[i] = clamp(l1 + l2, 1, 31);
    }

    // Backface cull & gather visible faces
    let visCount = 0;
    const visIdx = this.visIdx;
    const visZ = this.visZ;
    for (let f = 0; f < nFaces; f++) {
      const i0 = faces[f * 3], i1 = faces[f * 3 + 1], i2 = faces[f * 3 + 2];
      const cross = (pSx[i1] - pSx[i0]) * (pSy[i2] - pSy[i0]) - (pSy[i1] - pSy[i0]) * (pSx[i2] - pSx[i0]);
      if (cross <= 0) continue;
      visIdx[visCount] = f;
      visZ[visCount] = (pZ[i0] * 2 + pZ[i1] + pZ[i2]) >> 2;
      visCount++;
    }

    // Insertion sort back-to-front (descending z_key, zero allocation, fast for <= 250 visible tris)
    for (let i = 1; i < visCount; i++) {
      const ki = visIdx[i];
      const kz = visZ[i];
      let j = i - 1;
      while (j >= 0 && visZ[j] < kz) {
        visIdx[j + 1] = visIdx[j];
        visZ[j + 1] = visZ[j];
        j--;
      }
      visIdx[j + 1] = ki;
      visZ[j + 1] = kz;
    }

    for (let i = 0; i < visCount; i++) {
      const f = visIdx[i] * 3;
      const i0 = faces[f], i1 = faces[f + 1], i2 = faces[f + 2];
      this._rasterizeTri(
        dstCanvas, dstW,
        pSx[i0], pSy[i0], pSh[i0],
        pSx[i1], pSy[i1], pSh[i1],
        pSx[i2], pSy[i2], pSh[i2]
      );
    }

    // Scale LoRes -> output framebuffer
    if (wt) {
      if (!wt.hires) {
        outFb.set(dstCanvas);
      } else {
        const loW = wt.loW;
        for (let i = 0, d = 0; i < loW * SRC_H; i++, d += 2) {
          const px = dstCanvas[i];
          outFb[d] = px;
          outFb[d + 1] = px;
        }
      }
    } else if (width === SRC_W && height === SRC_H) {
      outFb.set(dstCanvas);
    } else if (width === HIRES_W && height === SRC_H) {
      for (let y = 0; y < SRC_H; y++) {
        const srcBase = y * SRC_W;
        const dstBase = y * HIRES_W;
        for (let sx = 0; sx < SRC_W; sx++) {
          const c = dstCanvas[srcBase + sx];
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
          outFb[dstBase + dx] = dstCanvas[srcBase + (sxFp >>> 16)];
          sxFp = (sxFp + stepX) >>> 0;
        }
      }
    }

    // Native HIRES "GOURAUD PULSE" sprite overlay (`0x0230..0x0282`, bottom-right corner)
    const v = this.vblTick % 1100;
    const dist = Math.abs(v - 0x226);
    if (dist < 0x1C2) {
      let slideDx = 0;
      if (dist >= 0x17C) {
        const d = dist - 0x17C;
        slideDx = (d * d) >> 4;
      }
      const hiresSpan = wt ? (wt.loW << 1) : HIRES_W;
      const sprHx = (wt ? (hiresSpan - 172) : 468) + slideDx;
      if (sprHx < hiresSpan) {
        const sprY = 214;
        const sprPx = this.spritePixels;
        const dyStart = ((sprY * height) / SRC_H) | 0;
        const dyEnd = Math.min(height, (((sprY + SPR_H) * height + SRC_H - 1) / SRC_H) | 0);
        const dxStart = Math.max(0, ((sprHx * width) / hiresSpan) | 0);
        const dxEnd = Math.min(width, (((sprHx + SPR_W) * width + hiresSpan - 1) / hiresSpan) | 0);
        for (let dy = dyStart; dy < dyEnd; dy++) {
          const py = ((dy * SRC_H) / height) | 0;
          if (py < sprY || py >= sprY + SPR_H) continue;
          const sprRow = (py - sprY) * SPR_W;
          const dstBase = dy * width;
          for (let dx = dxStart; dx < dxEnd; dx++) {
            const hx = ((dx * hiresSpan) / width) | 0;
            const rx = hx - sprHx;
            if (rx >= 0 && rx < SPR_W) {
              const c = sprPx[sprRow + rx];
              if (c !== 0) outFb[dstBase + dx] = pal[34 + c];
            }
          }
        }
      }
    }
  }

  _rasterizeTri(canvas, dstW, x0, y0, s0, x1, y1, s1, x2, y2, s2) {
    let t;
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = s0; s0 = s1; s1 = t; }
    if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; t = s1; s1 = s2; s2 = t; }
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = s0; s0 = s1; s1 = t; }

    const totalH = y2 - y0;
    if (totalH <= 0 || y2 < 0 || y0 >= SRC_H) return;

    const dxLong = divTrunc((x2 - x0) << 16, totalH);
    const dsLong = divTrunc((s2 - s0) << 16, totalH);

    const topH = y1 - y0;
    if (topH > 0) {
      const dxShort = divTrunc((x1 - x0) << 16, topH);
      const dsShort = divTrunc((s1 - s0) << 16, topH);
      const yS = y0 > 0 ? y0 : 0;
      const yE = y1 < SRC_H ? y1 : SRC_H;
      for (let y = yS; y < yE; y++) {
        const dy = y - y0;
        this._drawSpan(
          canvas, dstW,
          y,
          ((x0 << 16) + Math.imul(dxLong, dy)) | 0,
          ((s0 << 16) + Math.imul(dsLong, dy)) | 0,
          ((x0 << 16) + Math.imul(dxShort, dy)) | 0,
          ((s0 << 16) + Math.imul(dsShort, dy)) | 0
        );
      }
    }

    const botH = y2 - y1;
    if (botH > 0) {
      const dxShort = divTrunc((x2 - x1) << 16, botH);
      const dsShort = divTrunc((s2 - s1) << 16, botH);
      const yS = y1 > 0 ? y1 : 0;
      const yE = y2 < SRC_H ? y2 : SRC_H;
      for (let y = yS; y < yE; y++) {
        const dyL = y - y0;
        const dyS = y - y1;
        this._drawSpan(
          canvas, dstW,
          y,
          ((x0 << 16) + Math.imul(dxLong, dyL)) | 0,
          ((s0 << 16) + Math.imul(dsLong, dyL)) | 0,
          ((x1 << 16) + Math.imul(dxShort, dyS)) | 0,
          ((s1 << 16) + Math.imul(dsShort, dyS)) | 0
        );
      }
    }
  }

  _drawSpan(canvas, dstW, y, xa, sa, xb, sb) {
    if (xa > xb) {
      let t = xa; xa = xb; xb = t;
      t = sa; sa = sb; sb = t;
    }
    const x0Raw = xa >> 16;
    const x1Raw = xb >> 16;
    const spanW = x1Raw - x0Raw;
    if (x1Raw <= 0 || x0Raw >= dstW || spanW <= 0) return;

    const dsDx = divTrunc(sb - sa, spanW);
    const x0 = x0Raw > 0 ? x0Raw : 0;
    const x1 = x1Raw < dstW ? x1Raw : dstW;
    let s = (sa + Math.imul(dsDx, x0 - x0Raw)) | 0;
    const rowBase = y * dstW;
    const pal = this.livePal;

    for (let x = x0; x < x1; x++) {
      const si = clamp(s >> 16, 1, 31);
      canvas[rowBase + x] = pal[3 + si];
      s = (s + dsDx) | 0;
    }
  }
}
