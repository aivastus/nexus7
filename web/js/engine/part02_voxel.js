/**
 * ============================================================================
 * Nexus 7 — Part 02: Glitch Collapse & Voxel Landscape + Andromeda Logo
 * (`03_part_045ca8.bin`, sync `$04:3A` – `$07:09`)
 * ============================================================================
 *
 * CODER FOLKLORE — COPPER HIJACKING & 1-BITPLANE STOCHASTIC HIRES VOXELS
 * ----------------------------------------------------------------------------
 * Part 2 packs TWO unforgettable 1994 Amiga 1200 stunts into one executable:
 *
 *   1. **Glitch Collapse (`$04:3A` – `$04:3F`, 17 VBLs)**:
 *      Rather than drawing a transition graphic, Andromeda's Copper list simply
 *      *hijacks Part 1's still-resident 4-bitplane vortex frame in Chip RAM*!
 *      Every VBL it shrinks an aperture window (`GLITCH_WINDOWS`) and rewrites
 *      Copper bitplane pointers mid-screen to jump to random scanlines with a
 *      `0`/`2`-byte horizontal fetch jitter and black dropout gaps — giving that
 *      iconic CRT horizontal-hold collapse for practically zero CPU cost!
 *   2. **HIRES Stochastic-Dithered Voxel Raycaster (`$05:00` – `$07:09`)**:
 *      Rendering a Comanche-style voxel terrain in 704×256 HIRES on a 14 MHz
 *      68EC020 without chunky video RAM required brutal ingenuity:
 *        - **Zero-divide projection LUT**: All `32 × 40 × 64` `(elevation, depth,
 *          height)` screen-Y projections are precomputed into `projTable` so the
 *          inner raymarcher never executes a single `divs` instruction!
 *        - **1-bitplane 8-level stochastic popcount dithering (`ditherTable`)**:
 *          Instead of plotting 8-bit chunky pixels and running a costly c2p pass,
 *          each of the `88` horizontal columns writes ONE 8-pixel byte directly
 *          into a single HIRES bitplane (`voxelPlane`), picking a random 8-bit
 *          mask with exact popcount `1..8` (`513` masks per density) from a 4-word
 *          PRNG — turning 1-bit monochrome into velvety shaded indigo hills!
 *        - **Why `#222244` instead of 24-bit smooth gradients?**:
 *          In `03_part @ 0x1f4c`, Andromeda wrote `BPLCON3 = $0020` (LOCT=0 only,
 *          classic OCS/ECS 12-bit RGB quantization!), clamping each channel to
 *          `nibble * 0x11`. Emulating that exact 12-bit quantization was crucial
 *          to match the real A1200's deep indigo terrain color!
 *        - **Exact AGA Overscan Crop & Logo Placement**:
 *          The raycaster renders 88 bytes (`704 px`), while the PAL Copper fetch
 *          window crops the active 640px display to `x = 64..703` (`ACTIVE_X0=64`)
 *          and stamps the 176×74 5-bitplane Andromeda logo at `adda.w #$42`
 *          (`LOGO_X_BYTE = 66` -> active X `464`), running at authentic stock
 *          A1200 3-VBL (~16.7 fps) raycast cadence!
 */

import {
  packAbgr, clamp, divTrunc,
  readU16LE, readU32LE, readI32LE,
} from './fixed.js';
import { PART01_SRC_H } from './part01_intro.js';
import { resolveWideTarget } from './wide_bg_wings.js';

export const SRC_W = 704;
export const ACTIVE_X0 = 64;
export const ACTIVE_W = 640;
export const SRC_H = 256;
const COLS = 88;
const DEPTH_STEPS = 40;
const ELEV_LEVELS = 32;
const HEIGHT_LEVELS = 64;

const LOGO_W_BYTES = 22;
const LOGO_W = LOGO_W_BYTES * 8; // 176 HIRES px
const LOGO_H = 74;
const LOGO_X_BYTE = 66; // Exact verbatim `adda.w #$42` (`66*8 - 64 = 464`, flush top-right in 4:3)

const BLACK_ABGR = packAbgr(0, 0, 0);
const WHITE_ABGR = packAbgr(255, 255, 255);

const GLITCH_WINDOWS = [
  [0x20, 0x120], [0x20, 0x120], [0x20, 0x120], [0x20, 0x120],
  [0x20, 0x120], [0x20, 0x120], [0x20, 0x120], [0x20, 0x120],
  [0x20, 0x120], [0x28, 0x118], [0x30, 0x110], [0x38, 0x108],
  [0x40, 0x100], [0x60, 0x0F0], [0x80, 0x0E0], [0x90, 0x0D0],
  [0xA0, 0x0C0],
];

function popcount8(b) {
  let c = 0, v = b & 0xFF;
  while (v) { v &= v - 1; c++; }
  return c;
}

export class Part02Voxel {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    const mapBytes = assets['part02_voxel_map.bin'];
    this.voxelMap = new Uint16Array(262144);
    for (let i = 0; i < 262144; i++) {
      this.voxelMap[i] = readU16LE(mapBytes, i * 2);
    }

    const sinBytes = assets['part02_sin4k.bin'];
    this.sin4k = new Int32Array(5120);
    for (let i = 0; i < 5120; i++) {
      this.sin4k[i] = readI32LE(sinBytes, i * 4);
    }

    // Exact 12-bit quantized AGA palette (`BPLCON3=$0020` in 03_part @ 0x1f4c)
    const palBytes = assets['part02_palette.bin'];
    this.targetPalRgb = new Uint32Array(32);
    for (let i = 0; i < 32; i++) {
      const raw = readU32LE(palBytes, i * 4);
      const r4 = (raw >>> 20) & 0xF;
      const g4 = (raw >>> 12) & 0xF;
      const b4 = (raw >>> 4) & 0xF;
      this.targetPalRgb[i] = ((r4 * 0x11) << 16) | ((g4 * 0x11) << 8) | (b4 * 0x11);
    }

    this.ditherTable = new Uint8Array(4608);
    this.projTable = new Uint16Array(ELEV_LEVELS * DEPTH_STEPS * HEIGHT_LEVELS);
    this.logoPixels = new Uint8Array(LOGO_W * LOGO_H);
    this.voxelPlane = new Uint8Array(COLS * SRC_H);
    this.wideLoW = 0;
    this.wideCols = 0;
    this.widePlane = null;
    this.logoTopY = 0; // Optional vertical logo shift (`9` in browser presentation clears iPad status bar)
    this.lineRgb = new Uint32Array(SRC_W);
    this.livePal = new Uint32Array(32);
    this.rayDx = new Int32Array(COLS);
    this.rayDy = new Int32Array(COLS);
    this.wideRayDx = null;
    this.wideRayDy = null;
    this.prng = new Uint16Array([0xFDF6, 0x7EFF, 0xE803, 0xFE20]);

    this._initDitherTable();
    this._initProjTable();
    this._initLogoPixels(assets['part02_logo.bin']);
    this.reset();
  }

  reset() {
    this.yawAcc = 0;
    this.yawAcc3 = 0;
    this.ang0 = 0;
    this.ang1 = 0;
    this.ang2 = 0;
    this.ang3 = 0;
    this.camX = 0x01000000;
    this.camY = 0x01000000;
    this.dirX = 0;
    this.dirY = 0;
    this.prevCamX = this.camX;
    this.prevCamY = this.camY;
    this.prevYawAcc = 0;
    this.hasPrevVoxel = false;
    this.voxelVbl = 0;
    this.glitchVbl = 0;
    this.flashWhite = false;
    this.voxelDirty = false;
    this.wideDirty = false;
    this.voxelPlane.fill(0);
    if (this.widePlane) this.widePlane.fill(0);
    this._updatePalette();
  }

  _nextRand() {
    const p = this.prng;
    let r0 = p[0], r1 = p[1], r2 = p[2], r3 = p[3];
    let s = r1 + r0; r1 = s & 0xFFFF; let x = s >>> 16;
    s = r2 + r1 + x; r2 = s & 0xFFFF; x = s >>> 16;
    s = r3 + r2 + x; r3 = s & 0xFFFF; x = s >>> 16;
    s = r0 + r3 + x; r0 = s & 0xFFFF;
    p[0] = r0; p[1] = r1; p[2] = r2; p[3] = r3;
    return r0;
  }

  /** Replicates `086a..08a8`: 8 popcount levels × 513 stochastic dither masks. */
  _initDitherTable() {
    this.ditherTable.fill(0xFF);
    let idx = 0;
    for (let targetBits = 1; targetBits <= 8; targetBits++) {
      for (let count = 0; count < 513; count++) {
        let mask = 0;
        while (popcount8(mask) < targetBits) {
          const rot = this._nextRand() & 7;
          // rotr(1, rot) on 8-bit byte
          const bit = ((1 >>> rot) | (1 << ((8 - rot) & 7))) & 0xFF;
          mask |= bit;
        }
        this.ditherTable[idx++] = mask;
      }
    }
  }

  /** Replicates `1aaa..1b0c`: screen-Y projection table for 32 elev × 40 depth × 64 height. */
  _initProjTable() {
    const pt = this.projTable;
    for (let elev = 0; elev < ELEV_LEVELS; elev++) {
      const d3 = 0x5DC + elev * 0x28;
      for (let step = 0; step < DEPTH_STEPS; step++) {
        const d7 = 39 - step;
        const d5 = 5 + step;
        const d0 = (((d7 * 0x82) / 0x27) | 0) + 0x64;
        const d6 = ((d3 / d5) | 0) + 0x6A;
        const base = (elev * DEPTH_STEPS + step) * HEIGHT_LEVELS;
        for (let h = 0; h < HEIGHT_LEVELS; h++) {
          let y = d6 - ((h * d0) >> 6);
          if (y < 0) y = 0;
          if (y > 256) y = 257;
          pt[base + h] = y;
        }
      }
    }
  }

  _initLogoPixels(logoBytes) {
    const planeBytes = LOGO_W_BYTES * LOGO_H;
    for (let y = 0; y < LOGO_H; y++) {
      for (let x = 0; x < LOGO_W; x++) {
        const bx = x >> 3;
        const shift = 7 - (x & 7);
        let col = 0;
        for (let p = 0; p < 5; p++) {
          const bit = (logoBytes[p * planeBytes + y * LOGO_W_BYTES + bx] >>> shift) & 1;
          col |= bit << p;
        }
        this.logoPixels[y * LOGO_W + x] = col;
      }
    }
  }

  stepGlitchVbl() {
    if (this.glitchVbl < GLITCH_WINDOWS.length) {
      this.glitchVbl++;
    }
  }

  /** Advances the voxel landscape flyover by one 50Hz PAL VBL (`$05:00..$07:09`). */
  stepVoxelVbl(syncWord) {
    this.voxelVbl = (this.voxelVbl + 1) >>> 0;

    // Exact 50Hz VBL IRQ angle increments (`03_part @ 0x1c20..0x1c34`)
    this.ang0 = (this.ang0 - 26) & 0xFFFF;
    this.ang1 = (this.ang1 + 41) & 0xFFFF;
    this.ang2 = (this.ang2 - 98) & 0xFFFF;
    this.ang3 = (this.ang3 - 32) & 0xFFFF;

    this.flashWhite = syncWord >= 0x0709;
    this._updatePalette();

    // Smooth 50 Hz camera + voxel flyover (like an accelerated A1200/060) while
    // integrating `yawAcc` at exact 1/3 per-VBL rate so the flight path matches!
    const s0 = this.sin4k[(this.ang0 >>> 2) & 0x0FFF];
    const s1 = this.sin4k[(this.ang1 >>> 2) & 0x0FFF];
    const s2 = this.sin4k[(this.ang2 >>> 2) & 0x0FFF];
    const s3 = this.sin4k[(this.ang3 >>> 2) & 0x0FFF];

    const oldCamX = this.camX;
    const oldCamY = this.camY;
    const oldYawAcc = this.yawAcc;

    this.camX = ((s0 << 7) + 0x01000000) | 0;
    this.camY = ((s1 << 7) + 0x01000000) | 0;
    this.yawAcc3 = (this.yawAcc3 + (((s2 + s3) | 0) >> 8)) | 0;
    this.yawAcc = divTrunc(this.yawAcc3, 3);

    if (!this.hasPrevVoxel) {
      this.prevCamX = this.camX;
      this.prevCamY = this.camY;
      this.prevYawAcc = this.yawAcc;
      this.hasPrevVoxel = true;
    } else {
      this.prevCamX = oldCamX;
      this.prevCamY = oldCamY;
      this.prevYawAcc = oldYawAcc;
    }

    const yawIdx = (this.yawAcc >>> 2) & 0x0FFF;
    this.dirX = this.sin4k[yawIdx];
    this.dirY = this.sin4k[yawIdx + 1024];
    this.voxelDirty = true;
    this.wideDirty = true;
  }

  _updatePalette() {
    if (this.flashWhite) {
      this.livePal.fill(WHITE_ABGR);
      return;
    }
    const t = this.voxelVbl < 32 ? this.voxelVbl : 32;
    for (let i = 0; i < 32; i++) {
      const target = this.targetPalRgb[i];
      const tr = (target >>> 16) & 0xFF;
      const tg = (target >>> 8) & 0xFF;
      const tb = target & 0xFF;
      const r = clamp((((tr - 255) * t) >> 5) + 255, 0, 255);
      const g = clamp((((tg - 255) * t) >> 5) + 255, 0, 255);
      const b = clamp((((tb - 255) * t) >> 5) + 255, 0, 255);
      this.livePal[i] = packAbgr(r, g, b);
    }
  }

  _buildRayFan() {
    const sx = this.dirX >> 6;
    const sy = this.dirY >> 6;
    const rdx = this.rayDx;
    const rdy = this.rayDy;

    let d0 = 0, d1 = 0, d2 = this.dirY, d3 = (-this.dirX) | 0;
    for (let k = 0; k < 44; k++) {
      d0 = (d0 + sx) | 0;
      d1 = (d1 + sy) | 0;
      d2 = (d2 + sx + sx) | 0;
      d3 = (d3 + sy + sy) | 0;
      rdx[44 + k] = ((d2 - d0) << 1) | 0;
      rdy[44 + k] = ((d3 - d1) << 1) | 0;
    }

    d0 = 0; d1 = 0; d2 = this.dirY; d3 = (-this.dirX) | 0;
    for (let k = 0; k < 44; k++) {
      d0 = (d0 - sx) | 0;
      d1 = (d1 - sy) | 0;
      d2 = (d2 - sx - sx) | 0;
      d3 = (d3 - sy - sy) | 0;
      rdx[43 - k] = ((d2 - d0) << 1) | 0;
      rdy[43 - k] = ((d3 - d1) << 1) | 0;
    }
  }

  _raycastVoxelPlane() {
    const plane = this.voxelPlane;
    plane.fill(0);

    const stepX = divTrunc(this.dirX, 3);
    const stepY = divTrunc(this.dirY, 3);
    let originX = (this.camX - Math.imul(this.dirX, 14)) | 0;
    let originY = (this.camY - Math.imul(this.dirY, 14)) | 0;

    const camMx = (originX >>> 16) & 511;
    const camMy = (originY >>> 16) & 511;
    const camH = this.voxelMap[(camMy << 9) | camMx] & 0xFF;
    const elevRaw = camH >> 1;
    const elev = elevRaw > ELEV_LEVELS - 1 ? ELEV_LEVELS - 1 : elevRaw;
    const projBase = elev * DEPTH_STEPS * HEIGHT_LEVELS;

    const vmap = this.voxelMap;
    const pt = this.projTable;
    const dith = this.ditherTable;
    const dithMax = dith.length - 1;
    const rdxArr = this.rayDx;
    const rdyArr = this.rayDy;

    for (let col = 0; col < COLS; col++) {
      let horizonY = SRC_H;
      let rx = originX;
      let ry = originY;
      const rdx = rdxArr[col];
      const rdy = rdyArr[col];

      for (let step = 0; step < DEPTH_STEPS; step++) {
        rx = (rx + rdx) | 0;
        ry = (ry + rdy) | 0;
        const mx = (rx >>> 16) & 511;
        const my = (ry >>> 16) & 511;
        const sample = vmap[(my << 9) | mx];
        const h = sample & 0x3F;
        const sy = pt[projBase + step * HEIGHT_LEVELS + h];

        if (sy === 0) break;
        if (sy < horizonY) {
          let dithIdx = sample < dithMax ? sample : dithMax;
          for (let y = sy; y < horizonY; y++) {
            plane[y * COLS + col] = dith[dithIdx];
            if (dithIdx < dithMax) dithIdx++;
          }
          horizonY = sy;
        }
      }

      originX = (originX + stepX) | 0;
      originY = (originY + stepY) | 0;
    }
  }

  _ensureWideCols(wCols) {
    if (this.wideCols === wCols && this.widePlane) return;
    this.wideCols = wCols;
    this.widePlane = new Uint8Array(wCols * SRC_H);
    this.wideRayDx = new Int32Array(wCols);
    this.wideRayDy = new Int32Array(wCols);
    this.wideDirty = true;
  }

  /** Extended arbitrary-aspect ray fan (`wCols` columns, bit-exact on center `col 8..87`). */
  _buildWideRayFan(wCols) {
    const sx = this.dirX >> 6;
    const sy = this.dirY >> 6;
    const rdx = this.wideRayDx;
    const rdy = this.wideRayDy;
    const colOffset = ((wCols - 80) >>> 1) - 8;
    const mid = 44 + colOffset; // `col = 44`

    let d0 = 0, d1 = 0, d2 = this.dirY, d3 = (-this.dirX) | 0;
    const rightN = wCols - mid;
    for (let k = 0; k < rightN; k++) {
      d0 = (d0 + sx) | 0;
      d1 = (d1 + sy) | 0;
      d2 = (d2 + sx + sx) | 0;
      d3 = (d3 + sy + sy) | 0;
      rdx[mid + k] = ((d2 - d0) << 1) | 0;
      rdy[mid + k] = ((d3 - d1) << 1) | 0;
    }

    d0 = 0; d1 = 0; d2 = this.dirY; d3 = (-this.dirX) | 0;
    for (let k = 0; k < mid; k++) {
      d0 = (d0 - sx) | 0;
      d1 = (d1 - sy) | 0;
      d2 = (d2 - sx - sx) | 0;
      d3 = (d3 - sy - sy) | 0;
      rdx[mid - 1 - k] = ((d2 - d0) << 1) | 0;
      rdy[mid - 1 - k] = ((d3 - d1) << 1) | 0;
    }
  }

  /** Extended arbitrary-aspect raymarch (`wCols * 8 × 256` HIRES, identical camera elevation). */
  _raycastWidePlane(wCols) {
    const plane = this.widePlane;
    plane.fill(0);

    const stepX = divTrunc(this.dirX, 3);
    const stepY = divTrunc(this.dirY, 3);
    const baseOriginX = (this.camX - Math.imul(this.dirX, 14)) | 0;
    const baseOriginY = (this.camY - Math.imul(this.dirY, 14)) | 0;

    // Sample camera elevation at exact original `col = 0` origin so center 640px is bit-identical
    const camMx = (baseOriginX >>> 16) & 511;
    const camMy = (baseOriginY >>> 16) & 511;
    const camH = this.voxelMap[(camMy << 9) | camMx] & 0xFF;
    const elevRaw = camH >> 1;
    const elev = elevRaw > ELEV_LEVELS - 1 ? ELEV_LEVELS - 1 : elevRaw;
    const projBase = elev * DEPTH_STEPS * HEIGHT_LEVELS;

    const colOffset = ((wCols - 80) >>> 1) - 8;
    let originX = (baseOriginX - Math.imul(stepX, colOffset)) | 0;
    let originY = (baseOriginY - Math.imul(stepY, colOffset)) | 0;

    const vmap = this.voxelMap;
    const pt = this.projTable;
    const dith = this.ditherTable;
    const dithMax = dith.length - 1;
    const rdxArr = this.wideRayDx;
    const rdyArr = this.wideRayDy;

    for (let col = 0; col < wCols; col++) {
      let horizonY = SRC_H;
      let rx = originX;
      let ry = originY;
      const rdx = rdxArr[col];
      const rdy = rdyArr[col];

      for (let step = 0; step < DEPTH_STEPS; step++) {
        rx = (rx + rdx) | 0;
        ry = (ry + rdy) | 0;
        const mx = (rx >>> 16) & 511;
        const my = (ry >>> 16) & 511;
        const sample = vmap[(my << 9) | mx];
        const h = sample & 0x3F;
        const sy = pt[projBase + step * HEIGHT_LEVELS + h];

        if (sy === 0) break;
        if (sy < horizonY) {
          let dithIdx = sample < dithMax ? sample : dithMax;
          for (let y = sy; y < horizonY; y++) {
            plane[y * wCols + col] = dith[dithIdx];
            if (dithIdx < dithMax) dithIdx++;
          }
          horizonY = sy;
        }
      }

      originX = (originX + stepX) | 0;
      originY = (originY + stepY) | 0;
    }
  }

  /** Renders the `$04:3A..$04:3F` glitch-collapse transition over Part 1's buffer. */
  renderGlitch(p1, outFb, width, height) {
    outFb.fill(BLACK_ABGR, 0, width * height);
    const winIdx = Math.min(this.glitchVbl, GLITCH_WINDOWS.length - 1);
    const win = GLITCH_WINDOWS[winIdx];
    const winY0 = win[0];
    const winY1 = win[1];

    const front = p1.bgBufs[p1.frontIdx];
    const pal = p1.palette64;
    const lineRgb = this.lineRgb;
    const stepFp = ((SRC_W << 16) / (width || 1)) >>> 0;

    let yPal = winY0;
    while (yPal < winY1) {
      const sliceH = (this._nextRand() & 0x0F) + 1;
      const srcRowBase = this._nextRand() % 0x68;
      const byteJitter = this._nextRand() & 2;

      for (let dyS = 0; dyS < sliceH && yPal + dyS < winY1; dyS++) {
        const palLine = yPal + dyS;
        if (palLine < 0x2C) continue;
        const amY = palLine - 0x2C;
        if (amY >= SRC_H) continue;

        const sy = (srcRowBase + dyS) % PART01_SRC_H;
        const half0Row = sy * 176 + byteJitter;
        const half1Row = 0x5D80 + half0Row;

        let x = 0;
        for (let bx = 0; bx < 88; bx++) {
          const o0 = Math.min(half0Row + bx, 0x5D80 - 89);
          const o1 = Math.min(half1Row + bx, front.length - 89);
          const p0 = front[o0];
          const p1b = front[o0 + 88];
          const p2 = front[o1];
          const p3 = front[o1 + 88];
          for (let shift = 7; shift >= 0; shift--) {
            const idx =
              ((p0 >>> shift) & 1) |
              (((p1b >>> shift) & 1) << 1) |
              (((p2 >>> shift) & 1) << 2) |
              (((p3 >>> shift) & 1) << 3);
            lineRgb[x++] = pal[idx];
          }
        }

        const dstY0 = ((amY * height) / SRC_H) | 0;
        const dstY1 = Math.min(height, Math.max(dstY0 + 1, (((amY + 1) * height) / SRC_H) | 0));
        for (let dy = dstY0; dy < dstY1; dy++) {
          const base = dy * width;
          let sxFp = 0;
          for (let dx = 0; dx < width; dx++) {
            outFb[base + dx] = lineRgb[sxFp >>> 16];
            sxFp = (sxFp + stepFp) >>> 0;
          }
        }
      }

      const gapH = (this._nextRand() & 0x0F) + 1;
      yPal += sliceH + gapH;
    }
  }

  /** Renders the active 640×256 PAL crop (`x = 64..703`) or 16:9 `848×256` (`424×256`) + logo. */
  renderVoxel(outFb, width, height, alpha = 0) {
    const a = (alpha > 0 && alpha < 1 && this.hasPrevVoxel && !this.flashWhite) ? alpha : 0;
    const origCamX = this.camX;
    const origCamY = this.camY;
    const origDirX = this.dirX;
    const origDirY = this.dirY;
    if (a > 0) {
      const interpYaw = (this.prevYawAcc + Math.round((this.yawAcc - this.prevYawAcc) * a)) | 0;
      const yawIdx = (interpYaw >>> 2) & 0x0FFF;
      this.camX = (this.prevCamX + Math.round((this.camX - this.prevCamX) * a)) | 0;
      this.camY = (this.prevCamY + Math.round((this.camY - this.prevCamY) * a)) | 0;
      this.dirX = this.sin4k[yawIdx];
      this.dirY = this.sin4k[yawIdx + 1024];
      this.voxelDirty = true;
      this.wideDirty = true;
    }

    const skyCol = this.livePal[31];
    const voxelCol = this.livePal[0];
    const pal = this.livePal;
    const logo = this.logoPixels;

    // Native arbitrary-aspect widescreen (`loW * 2 × 256` HIRES / `loW × 256` LoRes)
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const wCols = wt.loW >>> 2;
      this._ensureWideCols(wCols);
      if (this.wideDirty) {
        this.wideDirty = false;
        this._buildWideRayFan(wCols);
        this._raycastWidePlane(wCols);
      }
      if (a > 0) {
        this.camX = origCamX; this.camY = origCamY;
        this.dirX = origDirX; this.dirY = origDirY;
        this.voxelDirty = true; this.wideDirty = true;
      }
      const plane = this.widePlane;
      const logoXByte = wCols - LOGO_W_BYTES;

      const logoY = this.logoTopY | 0;
      if (wt.hires) {
        for (let sy = 0; sy < SRC_H; sy++) {
          const planeOff = sy * wCols;
          const dstBase = sy * width;
          const ly = sy - logoY;
          const inLogoY = ly >= 0 && ly < LOGO_H;
          const logoRow = inLogoY ? ly * LOGO_W : 0;

          for (let wx = 0; wx < wCols; wx++) {
            const vbyte = plane[planeOff + wx];
            const dxBase = dstBase + (wx << 3);
            if (inLogoY && wx >= logoXByte && wx < logoXByte + LOGO_W_BYTES) {
              const lOff = logoRow + ((wx - logoXByte) << 3);
              for (let bitI = 0; bitI < 8; bitI++) {
                const lcol = logo[lOff + bitI];
                outFb[dxBase + bitI] = lcol !== 0
                  ? pal[lcol]
                  : (((vbyte >>> (7 - bitI)) & 1) !== 0 ? voxelCol : skyCol);
              }
            } else if (vbyte === 0) {
              outFb[dxBase] = skyCol; outFb[dxBase + 1] = skyCol;
              outFb[dxBase + 2] = skyCol; outFb[dxBase + 3] = skyCol;
              outFb[dxBase + 4] = skyCol; outFb[dxBase + 5] = skyCol;
              outFb[dxBase + 6] = skyCol; outFb[dxBase + 7] = skyCol;
            } else if (vbyte === 0xFF) {
              outFb[dxBase] = voxelCol; outFb[dxBase + 1] = voxelCol;
              outFb[dxBase + 2] = voxelCol; outFb[dxBase + 3] = voxelCol;
              outFb[dxBase + 4] = voxelCol; outFb[dxBase + 5] = voxelCol;
              outFb[dxBase + 6] = voxelCol; outFb[dxBase + 7] = voxelCol;
            } else {
              outFb[dxBase]     = (vbyte & 0x80) !== 0 ? voxelCol : skyCol;
              outFb[dxBase + 1] = (vbyte & 0x40) !== 0 ? voxelCol : skyCol;
              outFb[dxBase + 2] = (vbyte & 0x20) !== 0 ? voxelCol : skyCol;
              outFb[dxBase + 3] = (vbyte & 0x10) !== 0 ? voxelCol : skyCol;
              outFb[dxBase + 4] = (vbyte & 0x08) !== 0 ? voxelCol : skyCol;
              outFb[dxBase + 5] = (vbyte & 0x04) !== 0 ? voxelCol : skyCol;
              outFb[dxBase + 6] = (vbyte & 0x02) !== 0 ? voxelCol : skyCol;
              outFb[dxBase + 7] = (vbyte & 0x01) !== 0 ? voxelCol : skyCol;
            }
          }
        }
        return;
      }

      for (let sy = 0; sy < SRC_H; sy++) {
        const planeOff = sy * wCols;
        const dstBase = sy * width;
        const ly = sy - logoY;
        const inLogoY = ly >= 0 && ly < LOGO_H;
        const logoRow = inLogoY ? ly * LOGO_W : 0;

        for (let wx = 0; wx < wCols; wx++) {
          const vbyte = plane[planeOff + wx];
          const dxBase = dstBase + (wx << 2);
          if (inLogoY && wx >= logoXByte && wx < logoXByte + LOGO_W_BYTES) {
            const lOff = logoRow + ((wx - logoXByte) << 3);
            let l0 = logo[lOff], l1 = logo[lOff + 2], l2 = logo[lOff + 4], l3 = logo[lOff + 6];
            outFb[dxBase]     = l0 !== 0 ? pal[l0] : ((vbyte & 0x80) !== 0 ? voxelCol : skyCol);
            outFb[dxBase + 1] = l1 !== 0 ? pal[l1] : ((vbyte & 0x20) !== 0 ? voxelCol : skyCol);
            outFb[dxBase + 2] = l2 !== 0 ? pal[l2] : ((vbyte & 0x08) !== 0 ? voxelCol : skyCol);
            outFb[dxBase + 3] = l3 !== 0 ? pal[l3] : ((vbyte & 0x02) !== 0 ? voxelCol : skyCol);
          } else if (vbyte === 0) {
            outFb[dxBase] = skyCol; outFb[dxBase + 1] = skyCol;
            outFb[dxBase + 2] = skyCol; outFb[dxBase + 3] = skyCol;
          } else if (vbyte === 0xFF) {
            outFb[dxBase] = voxelCol; outFb[dxBase + 1] = voxelCol;
            outFb[dxBase + 2] = voxelCol; outFb[dxBase + 3] = voxelCol;
          } else {
            outFb[dxBase]     = (vbyte & 0x80) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 1] = (vbyte & 0x20) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 2] = (vbyte & 0x08) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 3] = (vbyte & 0x02) !== 0 ? voxelCol : skyCol;
          }
        }
      }
      return;
    }

    if (this.voxelDirty) {
      this.voxelDirty = false;
      this._buildRayFan();
      this._raycastVoxelPlane();
    }
    if (a > 0) {
      this.camX = origCamX; this.camY = origCamY;
      this.dirX = origDirX; this.dirY = origDirY;
      this.voxelDirty = true; this.wideDirty = true;
    }
    const plane = this.voxelPlane;

    const logoY = this.logoTopY | 0;
    // Fast direct 640×256 path (skips cropped bytes 0..7 + zero lineRgb / sxFp overhead)
    if (width === ACTIVE_W && height === SRC_H) {
      for (let sy = 0; sy < SRC_H; sy++) {
        const planeOff = sy * COLS;
        const dstBase = sy * ACTIVE_W;
        const ly = sy - logoY;
        const inLogoY = ly >= 0 && ly < LOGO_H;
        const logoRow = inLogoY ? ly * LOGO_W : 0;

        for (let bx = 8; bx < COLS; bx++) {
          const vbyte = plane[planeOff + bx];
          const dxBase = dstBase + ((bx - 8) << 3);
          if (inLogoY && bx >= LOGO_X_BYTE && bx < LOGO_X_BYTE + LOGO_W_BYTES) {
            const lOff = logoRow + ((bx - LOGO_X_BYTE) << 3);
            for (let bitI = 0; bitI < 8; bitI++) {
              const lcol = logo[lOff + bitI];
              outFb[dxBase + bitI] = lcol !== 0
                ? pal[lcol]
                : (((vbyte >>> (7 - bitI)) & 1) !== 0 ? voxelCol : skyCol);
            }
          } else if (vbyte === 0) {
            outFb[dxBase] = skyCol; outFb[dxBase + 1] = skyCol;
            outFb[dxBase + 2] = skyCol; outFb[dxBase + 3] = skyCol;
            outFb[dxBase + 4] = skyCol; outFb[dxBase + 5] = skyCol;
            outFb[dxBase + 6] = skyCol; outFb[dxBase + 7] = skyCol;
          } else if (vbyte === 0xFF) {
            outFb[dxBase] = voxelCol; outFb[dxBase + 1] = voxelCol;
            outFb[dxBase + 2] = voxelCol; outFb[dxBase + 3] = voxelCol;
            outFb[dxBase + 4] = voxelCol; outFb[dxBase + 5] = voxelCol;
            outFb[dxBase + 6] = voxelCol; outFb[dxBase + 7] = voxelCol;
          } else {
            outFb[dxBase]     = (vbyte & 0x80) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 1] = (vbyte & 0x40) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 2] = (vbyte & 0x20) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 3] = (vbyte & 0x10) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 4] = (vbyte & 0x08) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 5] = (vbyte & 0x04) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 6] = (vbyte & 0x02) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 7] = (vbyte & 0x01) !== 0 ? voxelCol : skyCol;
          }
        }
      }
      return;
    }

    // Fast direct 320×256 path (samples even HIRES bits 7,5,3,1 directly — 4× faster on iPad 2!)
    if (width === 320 && height === SRC_H) {
      for (let sy = 0; sy < SRC_H; sy++) {
        const planeOff = sy * COLS;
        const dstBase = sy * 320;
        const ly = sy - logoY;
        const inLogoY = ly >= 0 && ly < LOGO_H;
        const logoRow = inLogoY ? ly * LOGO_W : 0;

        for (let bx = 8; bx < COLS; bx++) {
          const vbyte = plane[planeOff + bx];
          const dxBase = dstBase + ((bx - 8) << 2);
          if (inLogoY && bx >= LOGO_X_BYTE && bx < LOGO_X_BYTE + LOGO_W_BYTES) {
            const lOff = logoRow + ((bx - LOGO_X_BYTE) << 3);
            let l0 = logo[lOff], l1 = logo[lOff + 2], l2 = logo[lOff + 4], l3 = logo[lOff + 6];
            outFb[dxBase]     = l0 !== 0 ? pal[l0] : ((vbyte & 0x80) !== 0 ? voxelCol : skyCol);
            outFb[dxBase + 1] = l1 !== 0 ? pal[l1] : ((vbyte & 0x20) !== 0 ? voxelCol : skyCol);
            outFb[dxBase + 2] = l2 !== 0 ? pal[l2] : ((vbyte & 0x08) !== 0 ? voxelCol : skyCol);
            outFb[dxBase + 3] = l3 !== 0 ? pal[l3] : ((vbyte & 0x02) !== 0 ? voxelCol : skyCol);
          } else if (vbyte === 0) {
            outFb[dxBase] = skyCol; outFb[dxBase + 1] = skyCol;
            outFb[dxBase + 2] = skyCol; outFb[dxBase + 3] = skyCol;
          } else if (vbyte === 0xFF) {
            outFb[dxBase] = voxelCol; outFb[dxBase + 1] = voxelCol;
            outFb[dxBase + 2] = voxelCol; outFb[dxBase + 3] = voxelCol;
          } else {
            outFb[dxBase]     = (vbyte & 0x80) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 1] = (vbyte & 0x20) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 2] = (vbyte & 0x08) !== 0 ? voxelCol : skyCol;
            outFb[dxBase + 3] = (vbyte & 0x02) !== 0 ? voxelCol : skyCol;
          }
        }
      }
      return;
    }

    const lineRgb = this.lineRgb;
    const stepFp = ((ACTIVE_W << 16) / (width || 1)) >>> 0;

    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * SRC_H) / height) | 0;
      const planeOff = sy * COLS;
      const ly = sy - logoY;
      const inLogoY = ly >= 0 && ly < LOGO_H;

      let x = 0;
      for (let bx = 0; bx < COLS; bx++) {
        const vbyte = plane[planeOff + bx];
        if (inLogoY && bx >= LOGO_X_BYTE && bx < LOGO_X_BYTE + LOGO_W_BYTES) {
          const lOff = ly * LOGO_W + (bx - LOGO_X_BYTE) * 8;
          for (let bitI = 0; bitI < 8; bitI++) {
            const lcol = logo[lOff + bitI];
            if (lcol !== 0) {
              lineRgb[x++] = pal[lcol];
            } else {
              lineRgb[x++] = ((vbyte >>> (7 - bitI)) & 1) !== 0 ? voxelCol : skyCol;
            }
          }
        } else {
          for (let shift = 7; shift >= 0; shift--) {
            lineRgb[x++] = ((vbyte >>> shift) & 1) !== 0 ? voxelCol : skyCol;
          }
        }
      }

      const dstBase = dy * width;
      let sxFp = (ACTIVE_X0 << 16) >>> 0;
      for (let dx = 0; dx < width; dx++) {
        outFb[dstBase + dx] = lineRgb[sxFp >>> 16];
        sxFp = (sxFp + stepFp) >>> 0;
      }
    }
  }
}
