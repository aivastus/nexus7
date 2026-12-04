/**
 * ============================================================================
 * Nexus 7 — Part 04: Golden-Ring Hollow 3D Sphere
 * (`09_part_08a38c.bin` + `06_part_07fea0.bin`, sync `$08:00` – `$09:3F`)
 * ============================================================================
 *
 * CODER FOLKLORE — ANALYTIC RAY-TRACED RINGS & QUAD-BUFFERED COPPER TRICKS
 * ----------------------------------------------------------------------------
 * At first glance this looks like a pre-rendered animation of a hollow golden
 * sphere bouncing across a starry space nebula. It's NOT pre-rendered — the
 * 68EC020 evaluates the 3D sphere rotation LIVE every frame using a sneaky
 * pre-lit Phong trick:
 *
 *   1. **Pre-Baked 208×200 Sphere Shading Mask (`part04_sphere_shade.bin`)**:
 *      Because a sphere's screen-space silhouette and directional Phong shading
 *      NEVER change when the sphere rotates around its own center, Andromeda
 *      pre-baked the exact 4-bit Phong luminance of every `(x, y)` pixel inside
 *      radius 100 (`SPH_R2 = 10000`). At runtime the CPU only needs to compute
 *      one dot-product per pixel (`h = dot(normal, rotatedAxis)`) to test whether
 *      `(x, y)` lies inside one of the 5 hollow latitude rings (`inRingBand`),
 *      showing bright gold on the front hemisphere (`z > 0`) and dark bronze
 *      through the hollow gaps on the back hemisphere (`z < 0`)!
 *   2. **Zero-Multiply 3×3 Axis Rotation (`0d82..0ea4`)**:
 *      The sphere's symmetry axis is rotated by the classic prosthaphaeresis
 *      trig-sum matrix (zero `muls` instructions), while the Copper glides the
 *      entire sphere bitplane around the screen via `BPLxPTH/L` + `BPLCON1`.
 *   3. **Three Hardware Quirks Uncovered During Porting**:
 *      - **`SPH_CX = 100` (not `104`!)**: Even though the bitplane stride is
 *        208px (`26` bytes), the pre-baked shading disk sits in `x = [0..199]`,
 *        centered at `100`! Centering at `104` shifts the rings 4px off the
 *        shading highlight.
 *      - **2-Frame `xRaw` Shift Register (`0x072e`) + 4-Buffer Axis Ring (`0x07a8`)**:
 *        The 68020 runs a quad-buffered async render queue ahead of the Copper
 *        beam, introducing an exact 2-VBL horizontal lag (`$06ea/$06ec`) and
 *        4-buffer rotation pipeline delay!
 *      - **Clean Off-Screen Hold (`bounceT === 0x28`)**: Near `$09:3F` the sphere
 *        drops cleanly off the bottom edge and MUST hold at `0x28` — wrapping it
 *        causes a 4-frame ghost flash right before Part 5 starts!
 */

import {
  sinQ8, cosQ8, packAbgr, xrgbToAbgr, divTrunc, isqrt, readU32LE,
} from './fixed.js';
import { getWideBg, resolveWideTarget } from './wide_bg_wings.js';

export const SRC_W = 320;
export const SRC_H = 256;
const SPH_W = 208;
const SPH_H = 200;
const SPH_CX = 100;
const SPH_CY = 100;
const SPH_R2 = 10000;

export class Part04Sphere {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.bgPixels = assets['part04_bg.bin'];
    this.sphereShade = assets['part04_sphere_shade.bin'];

    const palBytes = assets['part04_palette.bin'];
    this.frontPal = new Uint32Array(16);
    for (let i = 0; i < 16; i++) {
      this.frontPal[i] = xrgbToAbgr(readU32LE(palBytes, i * 4));
    }
    this.backRingCol = xrgbToAbgr(readU32LE(palBytes, 16 * 4));
    this.frontPal[0] = this.backRingCol;
    this.ringBandLut = new Uint8Array(512);
    for (let h = -256; h < 256; h++) {
      const a = h < 0 ? -h : h;
      if (a >= 85 || (a >= 48 && a <= 63) || (a >= 11 && a <= 26)) {
        this.ringBandLut[h + 256] = 1;
      }
    }
    this.bgTargetRgb = new Uint32Array(4);
    for (let i = 0; i < 4; i++) {
      this.bgTargetRgb[i] = readU32LE(palBytes, (17 + i) * 4);
    }

    // Precompute exact hemisphere Z table (`-1` outside circle) & tight active chord [minX, maxX] per row
    this.dzLut = new Int8Array(SPH_W * SPH_H);
    this.sphMinX = new Int16Array(SPH_H);
    this.sphMaxX = new Int16Array(SPH_H);
    for (let sy = 0; sy < SPH_H; sy++) {
      const dy = sy - SPH_CY;
      let mn = SPH_W;
      let mx = -1;
      for (let sx = 0; sx < SPH_W; sx++) {
        const dx = sx - SPH_CX;
        const r2 = dx * dx + dy * dy;
        if (r2 <= SPH_R2) {
          this.dzLut[sy * SPH_W + sx] = isqrt(SPH_R2 - r2);
          if (sx < mn) mn = sx;
          mx = sx;
        } else {
          this.dzLut[sy * SPH_W + sx] = -1;
        }
      }
      this.sphMinX[sy] = mn;
      this.sphMaxX[sy] = mx;
    }

    this.canvas = new Uint32Array(SRC_W * SRC_H);
    this.bg43Cache = new Uint32Array(SRC_W * SRC_H);
    this.cachedBg43Fade = -1;
    this.wideLoW = 0;
    this.wideBufW = 0;
    this.wideBgPixels = null;
    this.wideBgCache = null;
    this.cachedWideBgFade = -1;
    this.wideCanvas = null;
    this.bgPal = new Uint32Array(4);
    this.axisRing = [[0, 0, 256], [0, 0, 256], [0, 0, 256], [0, 0, 256]];
    this.reset();
  }

  reset() {
    this.fadeVbl = 0;
    this.vblTick = 0;
    this.bounceT = 0;
    this.bounceAmp = 256;
    this.vx = 3;
    this.bouncePeriod = 30;
    this.xRaw = 0x02E4;
    this.xD1 = 0x02E4;
    this.xD2 = 0x02E4;
    this.yRaw = 0x0164;
    this.dispX = 0x02E4;
    this.dispY = 0x0164;
    // Parallel arbitrary-aspect widescreen bounce state (keeps 4:3 bit-exact)
    const ww = this.wideLoW > SRC_W ? this.wideLoW : 424;
    this.wideVx = Math.max(4, Math.round((3 * ww) / SRC_W));
    this.wideX = 1 + ((ww - SRC_W) >>> 1);
    this.wideXD1 = this.wideX;
    this.wideXD2 = this.wideX;
    this.wideDispX = this.wideX;
    this.angX = 0x0200;
    this.angY = 0x00F1;
    this.angZ = 0x0190;
    this.canvas.fill(packAbgr(0, 0, 0));
    this.cachedBg43Fade = -1;
    this.cachedWideBgFade = -1;
    this._updateBgFade();

    const initAx = this._computeRotationAxis();
    for (let i = 0; i < 4; i++) {
      this.axisRing[i][0] = initAx[0];
      this.axisRing[i][1] = initAx[1];
      this.axisRing[i][2] = initAx[2];
    }
    this.axisWr = 0;
    this.axisX = initAx[0];
    this.axisY = initAx[1];
    this.axisZ = initAx[2];
    this.prevDispX = this.dispX;
    this.prevWideDispX = this.wideDispX;
    this.prevDispY = this.dispY;
    this.prevAxisX = this.axisX;
    this.prevAxisY = this.axisY;
    this.prevAxisZ = this.axisZ;
    this.hasPrevSphere = false;
  }

  stepVbl() {
    const oldDispX = this.dispX;
    const oldWideDispX = this.wideDispX;
    const oldDispY = this.dispY;
    const oldAxisX = this.axisX;
    const oldAxisY = this.axisY;
    const oldAxisZ = this.axisZ;

    // 1. Background 50-VBL fade-in (`0246..0318`)
    if (this.fadeVbl <= 50) {
      this._updateBgFade();
      this.fadeVbl++;
    }

    // 2. Exact `0x00bc..0x00c0` Copper display snapshot
    this.dispX = this.xD2;
    this.wideDispX = this.wideXD2;
    this.dispY = this.yRaw;
    const rdIdx = (this.axisWr + 1) & 3;
    this.axisX = this.axisRing[rdIdx][0];
    this.axisY = this.axisRing[rdIdx][1];
    this.axisZ = this.axisRing[rdIdx][2];

    if (!this.hasPrevSphere || Math.abs(this.dispY - oldDispY) > 64) {
      this.prevDispX = this.dispX;
      this.prevWideDispX = this.wideDispX;
      this.prevDispY = this.dispY;
      this.prevAxisX = this.axisX;
      this.prevAxisY = this.axisY;
      this.prevAxisZ = this.axisZ;
      this.hasPrevSphere = true;
    } else {
      this.prevDispX = oldDispX;
      this.prevWideDispX = oldWideDispX;
      this.prevDispY = oldDispY;
      this.prevAxisX = oldAxisX;
      this.prevAxisY = oldAxisY;
      this.prevAxisZ = oldAxisZ;
    }

    // 3. Exact `0x072e..0x073e` x_raw shift register (`$06e6 -> $06ea -> $06ec`)
    this.xD2 = this.xD1;
    this.xD1 = this.xRaw;
    this.wideXD2 = this.wideXD1;
    this.wideXD1 = this.wideX;

    // 4. Write next rotated axis into 4-buffer ring
    const nextAx = this._computeRotationAxis();
    this.axisRing[this.axisWr][0] = nextAx[0];
    this.axisRing[this.axisWr][1] = nextAx[1];
    this.axisRing[this.axisWr][2] = nextAx[2];
    this.axisWr = (this.axisWr + 1) & 3;
    this.angX = (this.angX + 0x1E) & 0xFFFF;
    this.angY = (this.angY + 0x0A) & 0xFFFF;
    this.angZ = (this.angZ + 0x06) & 0xFFFF;

    // 5. Exact parabolic bounce (`010e..0192`)
    const t = this.bounceT;
    const T = this.bouncePeriod;
    this.yRaw = (((t * t - T * T) * this.bounceAmp) >> 9) + 0x0104;

    this.bounceAmp--;
    if (this.bounceAmp < 0x64) this.bounceAmp = 0x64;

    if (this.vblTick < 0x352) {
      this.bounceT++;
      if (this.bounceT === this.bouncePeriod) {
        this.bouncePeriod = 0x1C;
        this.bounceT = -0x1C;
      }
    } else if (this.bounceT < 0x28) {
      // Exact `09_part @ 0x00ea`: hold off-screen bottom once bounceT reaches 0x28
      this.bounceT++;
    }

    this.xRaw += this.vx;
    if (this.xRaw <= 0x02E4 || this.xRaw >= 0x0357) {
      this.vx = -this.vx;
    }

    const ww = this.wideLoW > SRC_W ? this.wideLoW : 424;
    const wMaxX = ww - 204;
    const wSpd = Math.max(4, Math.round((3 * ww) / SRC_W));
    this.wideX += this.wideVx;
    if (this.wideX <= 1) {
      this.wideX = 1;
      this.wideVx = wSpd;
    } else if (this.wideX >= wMaxX) {
      this.wideX = wMaxX;
      this.wideVx = -wSpd;
    }

    this.vblTick = (this.vblTick + 1) & 0x7FFF;
  }

  _updateBgFade() {
    const t = this.fadeVbl < 50 ? this.fadeVbl : 50;
    for (let i = 0; i < 4; i++) {
      const c = this.bgTargetRgb[i];
      const r = divTrunc(((c >>> 16) & 0xFF) * t, 50);
      const g = divTrunc(((c >>> 8) & 0xFF) * t, 50);
      const b = divTrunc((c & 0xFF) * t, 50);
      this.bgPal[i] = packAbgr(r, g, b);
    }
  }

  _computeRotationAxis() {
    const a = (this.angX & 0xFFE) >>> 1;
    const b = (this.angY & 0xFFE) >>> 1;
    const c = (this.angZ & 0xFFE) >>> 1;

    const a3 = a - b, a4 = a + c, a5 = a - c;
    const d0 = a + b;
    const d3 = a - b + c, d4 = a + b + c, d5 = a + b - c, d6 = a - b - c;

    const ax = (((sinQ8(d4) + sinQ8(d5) - sinQ8(d3) - sinQ8(d6)) >> 1) + cosQ8(a5) - cosQ8(a4)) >> 1;
    const ay = (((cosQ8(d4) - cosQ8(d5) - cosQ8(d3) + cosQ8(d6)) >> 1) + sinQ8(a4) + sinQ8(a5)) >> 1;
    const az = (cosQ8(d0) + cosQ8(a3)) >> 1;
    return [ax, ay, az];
  }

  _ensureWideBg(loW, fillCache = true) {
    if (this.wideBufW !== loW || !this.wideCanvas) {
      this.wideBufW = loW;
      this.wideBgPixels = getWideBg(this.bgPixels, 'part04', loW);
      this.wideBgCache = new Uint32Array(loW * SRC_H);
      this.wideCanvas = new Uint32Array(loW * SRC_H);
      this.cachedWideBgFade = -1;
    }
    if (!fillCache) return;
    const fadeKey = this.fadeVbl < 50 ? this.fadeVbl : 50;
    if (this.cachedWideBgFade !== fadeKey) {
      const wBg = this.wideBgPixels;
      const wCache = this.wideBgCache;
      const bgPal = this.bgPal;
      const n = loW * SRC_H;
      let i = 0;
      for (; i + 3 < n; i += 4) {
        wCache[i] = bgPal[wBg[i]];
        wCache[i + 1] = bgPal[wBg[i + 1]];
        wCache[i + 2] = bgPal[wBg[i + 2]];
        wCache[i + 3] = bgPal[wBg[i + 3]];
      }
      for (; i < n; i++) wCache[i] = bgPal[wBg[i]];
      this.cachedWideBgFade = fadeKey;
    }
  }

  _stampSphereRows(dst, dstW, leftX, topY, ax, ay, az) {
    const syStart = topY < 0 ? Math.min(SPH_H, -topY) : 0;
    const syEnd = topY + SPH_H > SRC_H ? Math.max(0, SRC_H - topY) : SPH_H;
    const dzLut = this.dzLut;
    const sphMinX = this.sphMinX;
    const sphMaxX = this.sphMaxX;
    const shadeArr = this.sphereShade;
    const frontPal = this.frontPal;
    const backCol = this.backRingCol;
    const ringLut = this.ringBandLut;

    for (let sy = syStart; sy < syEnd; sy++) {
      let x0 = sphMinX[sy];
      let x1 = sphMaxX[sy];
      if (x0 > x1) continue;
      if (x0 + leftX < 0) x0 = -leftX;
      if (x1 + leftX >= dstW) x1 = dstW - 1 - leftX;
      if (x0 > x1) continue;

      const dstBase = (topY + sy) * dstW + leftX;
      const yTerm = (sy - SPH_CY) * ay;
      const lutRow = sy * SPH_W;
      let xyDot = (x0 - SPH_CX) * ax + yTerm;
      let idx = lutRow + x0;
      let di = dstBase + x0;
      const endDi = dstBase + x1;

      for (; di <= endDi; idx++, di++, xyDot += ax) {
        const zTerm = dzLut[idx] * az;
        if (ringLut[((xyDot - zTerm) >> 8) + 256]) {
          dst[di] = frontPal[shadeArr[idx]];
        } else if (ringLut[((xyDot + zTerm) >> 8) + 256]) {
          dst[di] = backCol;
        }
      }
    }
  }

  /**
   * Pre-warms Part 04 widescreen/4:3 backdrop caches and JIT-compiles both `_stampSphereRows`
   * and `render` into `scratchFb` without leaving mutated playback state.
   */
  warmup(scratchFb) {
    const ww = this.wideLoW > SRC_W ? this.wideLoW : 0;
    const dstW = ww > SRC_W ? ww : SRC_W;
    if (ww > SRC_W) {
      this._ensureWideBg(ww);
    } else {
      this.wideBgPixels = this.bgPixels;
    }
    const scratch = ww > SRC_W ? this.wideCanvas : this.canvas;
    for (let i = 0; i < 4; i++) {
      this._stampSphereRows(scratch, dstW, (dstW - SPH_W) >> 1, 28, this.axisX, this.axisY, this.axisZ);
    }
    if (scratchFb) {
      this.render(scratchFb, dstW, SRC_H, 0.5);
    }
    this.reset();
  }

  render(outFb, width, height, alpha = 0) {
    const a = (alpha > 0 && alpha < 1 && this.hasPrevSphere && Math.abs(this.dispY - this.prevDispY) <= 64) ? alpha : 0;
    const curDispY = a > 0 ? Math.round(this.prevDispY + (this.dispY - this.prevDispY) * a) : this.dispY;
    const curAxisX = a > 0 ? Math.round(this.prevAxisX + (this.axisX - this.prevAxisX) * a) : this.axisX;
    const curAxisY = a > 0 ? Math.round(this.prevAxisY + (this.axisY - this.prevAxisY) * a) : this.axisY;
    const curAxisZ = a > 0 ? Math.round(this.prevAxisZ + (this.axisZ - this.prevAxisZ) * a) : this.axisZ;

    // Native arbitrary-aspect widescreen (`loW * 2 × 256` HIRES / `loW × 256` LoRes):
    // Full loW×256 nebula backdrop + golden hollow sphere bouncing off both edges!
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      const leftX = a > 0
        ? Math.round(this.prevWideDispX + (this.wideDispX - this.prevWideDispX) * a)
        : this.wideDispX;
      const topY = curDispY - 100;

      if (!wt.hires) {
        if (this.fadeVbl < 50) {
          this._ensureWideBg(loW, false);
          const wBg = this.wideBgPixels;
          const bgPal = this.bgPal;
          const n = loW * SRC_H;
          let i = 0;
          for (; i + 3 < n; i += 4) {
            outFb[i] = bgPal[wBg[i]];
            outFb[i + 1] = bgPal[wBg[i + 1]];
            outFb[i + 2] = bgPal[wBg[i + 2]];
            outFb[i + 3] = bgPal[wBg[i + 3]];
          }
          for (; i < n; i++) outFb[i] = bgPal[wBg[i]];
        } else {
          this._ensureWideBg(loW, true);
          outFb.set(this.wideBgCache);
        }
        this._stampSphereRows(outFb, loW, leftX, topY, curAxisX, curAxisY, curAxisZ);
      } else {
        this._ensureWideBg(loW, true);
        const wCanvas = this.wideCanvas;
        wCanvas.set(this.wideBgCache);
        this._stampSphereRows(wCanvas, loW, leftX, topY, curAxisX, curAxisY, curAxisZ);
        for (let i = 0, d = 0; i < loW * SRC_H; i++, d += 2) {
          const px = wCanvas[i];
          outFb[d] = px;
          outFb[d + 1] = px;
        }
      }
      return;
    }

    const leftX = (a > 0 ? Math.round(this.prevDispX + (this.dispX - this.prevDispX) * a) : this.dispX) - 0x02E3;
    const topY = curDispY - 100;

    if (width === SRC_W && height === SRC_H) {
      if (this.fadeVbl < 50) {
        const bgPx = this.bgPixels;
        const bgPal = this.bgPal;
        for (let i = 0; i < SRC_W * SRC_H; i += 4) {
          outFb[i] = bgPal[bgPx[i]];
          outFb[i + 1] = bgPal[bgPx[i + 1]];
          outFb[i + 2] = bgPal[bgPx[i + 2]];
          outFb[i + 3] = bgPal[bgPx[i + 3]];
        }
      } else {
        if (this.cachedBg43Fade !== 50) {
          const bgPx = this.bgPixels;
          const bgCache = this.bg43Cache;
          const bgPal = this.bgPal;
          for (let i = 0; i < SRC_W * SRC_H; i++) bgCache[i] = bgPal[bgPx[i]];
          this.cachedBg43Fade = 50;
        }
        outFb.set(this.bg43Cache);
      }
      this._stampSphereRows(outFb, SRC_W, leftX, topY, curAxisX, curAxisY, curAxisZ);
      return;
    }

    const fadeKey = this.fadeVbl < 50 ? this.fadeVbl : 50;
    if (this.cachedBg43Fade !== fadeKey) {
      const bgPx = this.bgPixels;
      const bgCache = this.bg43Cache;
      const bgPal = this.bgPal;
      for (let i = 0; i < SRC_W * SRC_H; i++) {
        bgCache[i] = bgPal[bgPx[i]];
      }
      this.cachedBg43Fade = fadeKey;
    }

    const canvas = this.canvas;
    canvas.set(this.bg43Cache);
    this._stampSphereRows(canvas, SRC_W, leftX, topY, curAxisX, curAxisY, curAxisZ);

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
