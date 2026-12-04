/**
 * ============================================================================
 * Nexus 7 — Part 14: Flying 3D Andromeda Triangle & End Screen
 * (`15_part_0c1e06.bin`, sync `$27:2E` – `$27:3F`)
 * ============================================================================
 *
 * CODER FOLKLORE — 5-BITPLANE INTERLEAVED LIGHT-SHAFTS & INVISIBLE STARBURST
 * ----------------------------------------------------------------------------
 * The grand finale of *Nexus 7* pairs a crisp 77-VBL 3D logo fly-in with one
 * of the most atmospheric Amiga end screens ever coded (`"nexus 7 / andromeda /
 * in mcmxciv"`):
 *
 *   1. **Stage 17 (`$27:2E` – `$27:3E`) — 77-VBL Flying 3D Andromeda Triangle**:
 *      A 12-vertex, 9-face beveled 3D Andromeda logo tumbles forward from deep
 *      Z (`0x0078`) with angular increments `(+5, +7, +3)` and `z += $28` so it
 *      lands cleanly at exact pose `(0, 0, 0, z = 3200)` right on the `$27:3F`
 *      finale flash! Each visible bevel computes its screen-space cross-product
 *      area divided by a per-face normal divisor (`shadeDiv`) to index a lush
 *      75-entry electric-blue flat-shading ramp (`flyRamp`), updating just 7
 *      Copper color slots per frame!
 *   2. **Stage 18 (`$27:3F`) — Bitplane-Interleaving Wizardry (`0x5984`)**:
 *      Every pixel's 5-bit palette index `(0..31)` is assembled directly by
 *      hardware DMA from THREE completely independent bitplane layers — zero
 *      compositing math by the CPU:
 *        - **Bit 4 (`triMask`, static Bitplane 3)**: The inverted Andromeda
 *          triangle silhouette! Instead of drawing a solid color, setting bit 4
 *          selects `pal[16..31]` — a **50%-dimmed shadow copy** of `pal[0..15]`,
 *          turning the triangle into a translucent smoked-glass prism casting a
 *          subtle shadow across every beam that passes behind it! (Note the
 *          subtle 68k quirk at `0x007e..0x0082`: vertices 3 & 4 are nudged `+1`
 *          in X *after* rasterizing `triMask` so emitted beams align seamlessly!)
 *        - **Bits 3..1 (`beamLayer`, real-time Bitplanes 0..2)**: 15 shooting
 *          volumetric rays emitted from edges `0, 1, 3, 4, 5, 7` of the triangle
 *          and Blitter XOR-filled onto 3 bitplanes for 8 additive blue levels.
 *        - **Bit 0 (`starburst`, cycling 8-frame Bitplane 4)**: 8 precomputed
 *          radial starburst frames (`240` wedges each from the exact 4-word carry
 *          PRNG `$fdf6, $feff, $e803, $fe23`) cycled backwards `7..0` every VBL.
 *          And here's the slickest trick: **`pal[0] == pal[1] == #000000`!**
 *          Because both index 0 and index 1 are pure black, the spinning starburst
 *          is completely *invisible over empty background* and ONLY reveals itself
 *          as crackling radial light streaks inside the glowing blue beams!
 *   3. **8-Sprite HIRES (`640×256`) Typography & 12-VBL White Fade-In**:
 *      `"nexus 7"`, `"andromeda"`, and `"in mcmxciv"` float above the LoRes
 *      beams at double horizontal resolution using AGA hardware sprites while
 *      the entire palette cools from `#FFFFFF` white over `FADE_STEPS` (`0..10`).
 */

import {
  sinQ8,
  cosQ8,
  packAbgr,
  abgrR,
  abgrG,
  abgrB,
  divTrunc,
  readU16LE,
  readI16LE,
  readAbgrPalette,
} from './fixed.js';
import { resolveWideTarget } from './wide_bg_wings.js';

const SRC_W = 320;
const HIRES_W = 640;
const SRC_H = 256;
const BLACK_ABGR = packAbgr(0, 0, 0);
const ALPHA = 'abcdefghijklmnopqrstuvwxyz.7';

const ROMAN_TABLE = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'],
  [100, 'c'],  [90, 'xc'],  [50, 'l'],  [40, 'xl'],
  [10, 'x'],   [9, 'ix'],   [5, 'v'],   [4, 'iv'],
  [1, 'i'],
];

function toRomanLower(year) {
  let n = Math.max(1, Math.min(3999, year | 0));
  let out = '';
  for (let i = 0; i < ROMAN_TABLE.length; i++) {
    const val = ROMAN_TABLE[i][0];
    const sym = ROMAN_TABLE[i][1];
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out;
}

/** Exact edge selection table from `15_part @ 0x02b0..0x02df`. */
const EDGE_TABLE = [
  0, 0, 0, 0, 1, 1, 1, 1, 3, 3, 3, 3,
  4, 4, 4, 4, 5, 5, 5, 5, 7, 7, 7, 7,
];

/** Exact 64-entry beam half-width `[lo, hi]` table from `15_part @ 0x02e0..0x03df`. */
const WIDTH_TABLE = [
  [0, 0],     [-2, 2],    [-4, 4],    [-6, 6],
  [-8, 8],    [-10, 10],  [-12, 12],  [-14, 14],
  [-15, 15],  [-16, 16],  [-16, 17],  [-17, 18],
  [-17, 18],  [-17, 18],  [-16, 17],  [-15, 16],
  [-14, 15],  [-12, 13],  [-10, 12],  [-8, 10],
  [0, 0],     [0, 0],     [0, 0],     [-10, 10],
  [0, 0],     [0, 0],     [0, 0],     [-12, 12],
  [0, 0],     [0, 0],     [0, 0],     [-14, 14],
  [0, 0],     [0, 0],     [0, 0],     [-16, 16],
  [-18, 18],  [-23, 23],  [-24, 24],  [-25, 25],
  [-25, 25],  [-25, 25],  [-25, 25],  [-25, 25],
  [-25, 25],  [-25, 25],  [-25, 25],  [-25, 25],
  [-25, 25],  [-25, 25],  [-25, 25],  [-25, 25],
  [-25, 25],  [-25, 25],  [-25, 25],  [-25, 25],
  [-25, 25],  [-25, 25],  [-25, 25],  [-25, 25],
  [-25, 25],  [-25, 25],  [-25, 25],  [-25, 25],
];

/** Exact fade-from-white ramp (`15_part @ 0x00ae..0x00c6`). */
const FADE_STEPS = [0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/** Exact 9 beveled 3D Andromeda triangle faces (`15_part @ 0x4508..0x45c4`). */
const FLY_FACES = [
  { verts: [0, 1, 8, 9], col: 1, shadeDiv: 480, colSlot: 1 },
  { verts: [9, 8, 4, 5], col: 2, shadeDiv: 480, colSlot: 2 },
  { verts: [4, 8, 10, 3], col: 3, shadeDiv: 480, colSlot: 3 },
  { verts: [8, 1, 2, 10], col: 4, shadeDiv: 480, colSlot: 4 },
  { verts: [7, 11, 6], col: 4, shadeDiv: -1, colSlot: 0 },
  { verts: [9, 11, 7, 0], col: 5, shadeDiv: 240, colSlot: 5 },
  { verts: [3, 10, 2], col: 5, shadeDiv: -1, colSlot: 0 },
  { verts: [11, 9, 5, 6], col: 6, shadeDiv: 272, colSlot: 6 },
  { verts: [1, 0, 7, 6, 5, 4, 3, 2], col: 7, shadeDiv: 560, colSlot: 7 },
];

function sByte(byteOff) {
  return sinQ8((byteOff & 0x0FFE) >> 1);
}

function cByte(byteOff) {
  return cosQ8((byteOff & 0x0FFE) >> 1);
}

/** Exact 68020 4-word carry PRNG (`15_part @ 0x06ba..0x06dc`). */
function nextRand16(state) {
  let d0 = state[0];
  let d1 = state[1];
  let d2 = state[2];
  let d3 = state[3];

  d1 += d0;
  const c1 = d1 >>> 16;
  d1 &= 0xFFFF;

  d2 += d1 + c1;
  const c2 = d2 >>> 16;
  d2 &= 0xFFFF;

  d3 += d2 + c2;
  const c3 = d3 >>> 16;
  d3 &= 0xFFFF;

  d0 += d3 + c3;
  d0 &= 0xFFFF;

  state[0] = d0;
  state[1] = d1;
  state[2] = d2;
  state[3] = d3;
  return d0;
}

const POLY_NODES = new Int32Array(16);

function fillPolyXorW(dst, strideW, ptsX, ptsY, n, maskBit) {
  if (n < 3) return;
  let minY = SRC_H;
  let maxY = -1;
  for (let i = 0; i < n; i++) {
    const py = ptsY[i];
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  minY = Math.max(0, minY);
  maxY = Math.min(SRC_H - 1, maxY);
  if (minY > maxY) return;

  const nodes = POLY_NODES;
  for (let y = minY; y <= maxY; y++) {
    let nc = 0;
    let j = n - 1;
    for (let i = 0; i < n; i++) {
      const yi = ptsY[i];
      const yj = ptsY[j];
      if ((yi < y && yj >= y) || (yj < y && yi >= y)) {
        if (nc < 16) {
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
    const rowBase = y * strideW;
    for (let k = 0; k + 1 < nc; k += 2) {
      const x0 = Math.max(0, nodes[k]);
      const x1 = Math.min(strideW - 1, nodes[k + 1]);
      for (let x = x0; x <= x1; x++) {
        dst[rowBase + x] ^= maskBit;
      }
    }
  }
}

function fillPolyXor(dst, ptsX, ptsY, n, maskBit) {
  fillPolyXorW(dst, SRC_W, ptsX, ptsY, n, maskBit);
}

const BEAM_EDGE_STRIDE = 324; // >= SRC_W + 1 and multiple of 4 for fast Uint32Array zero-fill

/** Scanline XOR-edge differential fill (2 byte writes per scanline vs ~150 pixel XORs!). */
function fillPolyXorEdgeW(edgeBuf, strideW, maxW, ptsX, ptsY, n, maskBit) {
  if (n < 3) return;
  let minY = SRC_H;
  let maxY = -1;
  for (let i = 0; i < n; i++) {
    const py = ptsY[i];
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  if (minY < 0) minY = 0;
  if (maxY > SRC_H - 1) maxY = SRC_H - 1;
  if (minY > maxY) return;

  const nodes = POLY_NODES;
  for (let y = minY; y <= maxY; y++) {
    let nc = 0;
    let j = n - 1;
    for (let i = 0; i < n; i++) {
      const yi = ptsY[i];
      const yj = ptsY[j];
      if ((yi < y && yj >= y) || (yj < y && yi >= y)) {
        if (nc < 16) {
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
    const eRow = y * strideW;
    for (let k = 0; k + 1 < nc; k += 2) {
      const x0 = nodes[k] > 0 ? nodes[k] : 0;
      const x1 = nodes[k + 1] < maxW - 1 ? nodes[k + 1] : maxW - 1;
      if (x0 <= x1) {
        edgeBuf[eRow + x0] ^= maskBit;
        edgeBuf[eRow + x1 + 1] ^= maskBit;
      }
    }
  }
}

function fillPolyXorEdge(edgeBuf, ptsX, ptsY, n, maskBit) {
  fillPolyXorEdgeW(edgeBuf, BEAM_EDGE_STRIDE, SRC_W, ptsX, ptsY, n, maskBit);
}

function fillPolyColorW(dst, strideW, ptsX, ptsY, n, color) {
  if (n < 3) return;
  let minY = SRC_H;
  let maxY = -1;
  for (let i = 0; i < n; i++) {
    const py = ptsY[i];
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  minY = Math.max(0, minY);
  maxY = Math.min(SRC_H - 1, maxY);
  if (minY > maxY) return;

  const nodes = POLY_NODES;
  for (let y = minY; y <= maxY; y++) {
    let nc = 0;
    let j = n - 1;
    for (let i = 0; i < n; i++) {
      const yi = ptsY[i];
      const yj = ptsY[j];
      if ((yi < y && yj >= y) || (yj < y && yi >= y)) {
        if (nc < 16) {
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
    const rowBase = y * strideW;
    for (let k = 0; k + 1 < nc; k += 2) {
      const x0 = Math.max(0, nodes[k]);
      const x1 = Math.min(strideW - 1, nodes[k + 1]);
      if (x0 <= x1) {
        dst.fill(color, rowBase + x0, rowBase + x1 + 1);
      }
    }
  }
}

function fillPolyColor(dst, ptsX, ptsY, n, color) {
  fillPolyColorW(dst, SRC_W, ptsX, ptsY, n, color);
}

function fadeFromWhiteAbgr(target, step) {
  if (step >= 10) return target;
  const r = divTrunc((abgrR(target) - 255) * step, 10) + 255;
  const g = divTrunc((abgrG(target) - 255) * step, 10) + 255;
  const b = divTrunc((abgrB(target) - 255) * step, 10) + 255;
  return packAbgr(r, g, b);
}

export class Part14End {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.fontRaw = assets['part14_font.bin'];
    const widthsRaw = assets['part14_widths.bin'];
    const palRaw = assets['part14_palette.bin'];
    const triRaw = assets['part14_triangle.bin'];
    const flyRampRaw = assets['part14_fly_ramp.bin'];
    const flyVertsRaw = assets['part14_fly_verts.bin'];

    this.beamPal = readAbgrPalette(palRaw, 32, 0);
    this.textPal = readAbgrPalette(palRaw, 4, 32 * 4);
    this.flyRamp = readAbgrPalette(flyRampRaw, 75, 0);

    this.flyVerts = new Array(12);
    for (let i = 0; i < 12; i++) {
      this.flyVerts[i] = [
        readI16LE(flyVertsRaw, i * 6),
        readI16LE(flyVertsRaw, i * 6 + 2),
        readI16LE(flyVertsRaw, i * 6 + 4),
      ];
    }

    this.widths = new Uint16Array(28);
    for (let i = 0; i < 28; i++) {
      this.widths[i] = readU16LE(widthsRaw, i * 2);
    }

    this.triX = new Int32Array(9);
    this.triY = new Int32Array(9);
    for (let i = 0; i < 8; i++) {
      this.triX[i] = readI16LE(triRaw, i * 4);
      this.triY[i] = readI16LE(triRaw, i * 4 + 2);
    }
    this.triX[8] = this.triX[0];
    this.triY[8] = this.triY[0];

    // 1. Precompute exact 8 radial starburst frames (`15_part @ 0x4136..0x4152`)
    this.starburst = [];
    for (let sbi = 0; sbi < 8; sbi++) this.starburst.push(new Uint8Array(SRC_W * SRC_H));
    const initPrng = new Uint16Array([0xFDF6, 0xFEFF, 0xE803, 0xFE23]);
    const px4 = new Int32Array(4);
    const py4 = new Int32Array(4);

    for (let fr = 0; fr < 8; fr++) {
      const dst = this.starburst[fr];
      for (let w = 0; w < 240; w++) {
        const ang0Byte = nextRand16(initPrng) & 0x0FFE;
        const ang0Idx = ang0Byte >> 1;
        const r0 = nextRand16(initPrng) % 200;
        const s0 = sinQ8(ang0Idx);
        const c0 = cosQ8(ang0Idx);

        const x0 = 160 + ((s0 * r0) >> 8);
        const y0 = 128 + ((c0 * r0) >> 8);
        const x1 = 160 + divTrunc(s0 * r0, 136);
        const y1 = 128 + divTrunc(c0 * r0, 136);

        const ang1Idx = ((ang0Byte + 0x24) & 0x0FFE) >> 1;
        const s1 = sinQ8(ang1Idx);
        const c1 = cosQ8(ang1Idx);

        const x2 = 160 + ((s1 * r0) >> 8);
        const y2 = 128 + ((c1 * r0) >> 8);
        const x3 = 160 + divTrunc(s1 * r0, 136);
        const y3 = 128 + divTrunc(c1 * r0, 136);

        px4[0] = x0; px4[1] = x1; px4[2] = x3; px4[3] = x2;
        py4[0] = y0; py4[1] = y1; py4[2] = y3; py4[3] = y2;
        fillPolyXor(dst, px4, py4, 4, 1);
      }
    }

    // 2. Rasterize static inverted Andromeda triangle BEFORE `+1` nudge on v3, v4
    this.triMask = new Uint8Array(SRC_W * SRC_H);
    fillPolyXor(this.triMask, this.triX, this.triY, 8, 1);
    this.triMaskShifted = new Uint8Array(SRC_W * SRC_H);
    for (let i = 0; i < SRC_W * SRC_H; i++) {
      this.triMaskShifted[i] = this.triMask[i] << 4;
    }

    this.triX[3] += 1;
    this.triX[4] += 1;

    // 3. Stamp exact HIRES 640×256 sprite text lines
    this.textLayer = new Uint8Array(HIRES_W * SRC_H);
    this.textRowNonEmpty = new Uint8Array(SRC_H);
    this.yearLabel = 'in mcmxciv';
    this.rebuildTextLayer(this.yearLabel);

    // Scanline XOR-edge differential buffer (non-destructive on render, cleared 4 bytes/op!)
    this.beamXorEdge = new Uint8Array(SRC_H * BEAM_EDGE_STRIDE);
    this.beamXorEdge32 = new Uint32Array(this.beamXorEdge.buffer);
    this.beamRowScratch = new Uint8Array(SRC_W);
    this.flyCanvas = new Uint32Array(SRC_W * SRC_H);
    this.flyPal = new Uint32Array(8);
    this.pal32Scratch = new Uint32Array(32);
    this.tpal4Scratch = new Uint32Array(4);
    this.qxScratch = new Int32Array(4);
    this.qyScratch = new Int32Array(4);
    this.flyPx = new Int32Array(12);
    this.flyPy = new Int32Array(12);
    this.flyPz = new Int32Array(12);
    this.flyFx = new Int32Array(8);
    this.flyFy = new Int32Array(8);
    this.flyVisIdx = new Uint8Array(9);
    this.flyVisZ = new Int32Array(9);
    this.flyVisCount = 0;
    this.flyDirty = false;

    // Deferred beam quad list (stepVbl updates PRNG/state; render rasterizes ONCE!)
    this.abCount = 0;
    this.abQx = new Int32Array(15 * 4);
    this.abQy = new Int32Array(15 * 4);
    this.abBit = new Uint8Array(15);
    this.beamDirty = false;
    this.wideBeamDirty = false;
    this.wideFlyDirty = false;

    // Lazy arbitrary-aspect widescreen buffers — allocated only on widescreen displays
    this.wideLoW = 0;
    this.wBufLoW = 0;
    this.wEdgeStride = 0;
    this.wFlyBufLoW = 0;
    this.wideStarburst = null;
    this.wideTriShifted = null;
    this.wideBeamXorEdge = null;
    this.wideBeamXorEdge32 = null;
    this.wideFlyCanvas = null;

    this.prng = new Uint16Array(initPrng);
    this.reset();
  }

  /** Lazily builds exact arbitrary-aspect starburst (`loW×256`) + centered triangle mask. */
  _ensureWideBuffers(loW) {
    if (this.wideStarburst && this.wBufLoW === loW) return;
    this.wBufLoW = loW;
    const padLo = (loW - SRC_W) >>> 1;
    const edgeStride = (loW + 4) & ~3;
    this.wEdgeStride = edgeStride;

    this.wideStarburst = [];
    for (let sbi = 0; sbi < 8; sbi++) this.wideStarburst.push(new Uint8Array(loW * SRC_H));

    // Exact same PRNG seed (`$fdf6, $feff, $e803, $fe23`) and 240 wedges per frame as 4:3 —
    // original wedges reach radius 376px (covering up to 752 LoRes / 1504 HIRES px!)
    const initPrng = new Uint16Array([0xFDF6, 0xFEFF, 0xE803, 0xFE23]);
    const px4 = new Int32Array(4);
    const py4 = new Int32Array(4);
    const cx = 160 + padLo;

    for (let fr = 0; fr < 8; fr++) {
      const dst = this.wideStarburst[fr];
      for (let w = 0; w < 240; w++) {
        const ang0Byte = nextRand16(initPrng) & 0x0FFE;
        const ang0Idx = ang0Byte >> 1;
        const r0 = nextRand16(initPrng) % 200;
        const s0 = sinQ8(ang0Idx);
        const c0 = cosQ8(ang0Idx);

        const x0 = cx + ((s0 * r0) >> 8);
        const y0 = 128 + ((c0 * r0) >> 8);
        const x1 = cx + divTrunc(s0 * r0, 136);
        const y1 = 128 + divTrunc(c0 * r0, 136);

        const ang1Idx = ((ang0Byte + 0x24) & 0x0FFE) >> 1;
        const s1 = sinQ8(ang1Idx);
        const c1 = cosQ8(ang1Idx);

        const x2 = cx + ((s1 * r0) >> 8);
        const y2 = 128 + ((c1 * r0) >> 8);
        const x3 = cx + divTrunc(s1 * r0, 136);
        const y3 = 128 + divTrunc(c1 * r0, 136);

        px4[0] = x0; px4[1] = x1; px4[2] = x3; px4[3] = x2;
        py4[0] = y0; py4[1] = y1; py4[2] = y3; py4[3] = y2;
        fillPolyXorW(dst, loW, px4, py4, 4, 1);
      }
    }

    this.wideTriShifted = new Uint8Array(loW * SRC_H);
    for (let sy = 0; sy < SRC_H; sy++) {
      const srcOff = sy * SRC_W;
      const dstOff = sy * loW + padLo;
      for (let sx = 0; sx < SRC_W; sx++) {
        this.wideTriShifted[dstOff + sx] = this.triMaskShifted[srcOff + sx];
      }
    }

    this.wideBeamXorEdge = new Uint8Array(SRC_H * edgeStride);
    this.wideBeamXorEdge32 = new Uint32Array(this.wideBeamXorEdge.buffer);
    this.wideBeamDirty = true;
  }

  /** Rebuilds HIRES sprite typography with the given footer line (e.g. `'in mmxxvi'`). */
  rebuildTextLayer(footerLine) {
    this.textLayer.fill(0);
    this.textRowNonEmpty.fill(0);
    this.yearLabel = footerLine;
    this.drawTextLine('nexus 7', 80);
    this.drawTextLine('andromeda', 128);
    this.drawTextLine(footerLine, 152);
    for (let sy = 0; sy < SRC_H; sy++) {
      const hOff = sy * HIRES_W;
      for (let hx = 0; hx < HIRES_W; hx++) {
        if (this.textLayer[hOff + hx] !== 0) {
          this.textRowNonEmpty[sy] = 1;
          break;
        }
      }
    }
  }

  /** Secretly switches `'in mcmxciv'` to `'in <roman year>'` cleanly mid-effect. */
  setEasterEggYear(year) {
    const label = 'in ' + toRomanLower(year || 2026);
    if (this.yearLabel !== label) {
      this.rebuildTextLayer(label);
    }
  }

  drawTextLine(line, baseY) {
    let totalW = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === ' ') {
        totalW += 16;
      } else {
        const ci = ALPHA.indexOf(ch);
        if (ci >= 0) totalW += this.widths[ci] + 4;
      }
    }
    if (totalW >= 4) totalW -= 4;
    let penX = HIRES_W > totalW ? ((HIRES_W - totalW) >>> 1) : 0;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === ' ') {
        penX += 16;
        continue;
      }
      const ci = ALPHA.indexOf(ch);
      if (ci < 0) continue;
      const gw = Math.min(32, this.widths[ci]);
      for (let gy = 0; gy < 15; gy++) {
        const dy = baseY + gy;
        if (dy >= SRC_H) break;
        const dstBase = dy * HIRES_W;
        const gbase = (ci * 15 + gy) * 32;
        for (let gx = 0; gx < gw; gx++) {
          const v = this.fontRaw[gbase + gx];
          if (v !== 0 && penX + gx < HIRES_W) {
            this.textLayer[dstBase + penX + gx] = v;
          }
        }
      }
      penX += gw + 4;
    }
  }

  reset() {
    this.vbl = 0;
    this.starIdx = 0;
    if (this.yearLabel !== 'in mcmxciv') {
      this.rebuildTextLayer('in mcmxciv');
    }
    this.beams = [];
    for (let bi = 0; bi < 15; bi++) {
      this.beams.push({ life: 0, planeBit: 1, edge: 0, t0: 0, age: 0 });
    }
    this.beamXorEdge32.fill(0);
    if (this.wideBeamXorEdge32) this.wideBeamXorEdge32.fill(0);
    this.abCount = 0;
    this.beamDirty = false;
    this.wideBeamDirty = false;
    this.resetFly();
  }

  resetFly() {
    this.flyA0 = -385;
    this.flyA1 = -539;
    this.flyA2 = -231;
    this.flyZ = 0x0078;
    this.prevProjA0 = -385;
    this.prevProjA1 = -539;
    this.prevProjA2 = -231;
    this.prevProjZ = 0x0078;
    this.curProjA0 = -385;
    this.curProjA1 = -539;
    this.curProjA2 = -231;
    this.curProjZ = 0x0078;
    this.hasPrevFly = false;
    this.flyProjDirty = false;
    this.flyPal.fill(BLACK_ABGR);
    for (let i = 1; i < 8; i++) this.flyPal[i] = this.flyRamp[20];
    this.flyCanvas.fill(BLACK_ABGR);
    if (this.wideFlyCanvas) this.wideFlyCanvas.fill(BLACK_ABGR);
    this.flyVisCount = 0;
    this.flyDirty = false;
    this.wideFlyDirty = false;
  }

  stepFlyVbl() {
    if (!this.hasPrevFly) {
      this.prevProjA0 = this.flyA0;
      this.prevProjA1 = this.flyA1;
      this.prevProjA2 = this.flyA2;
      this.prevProjZ = this.flyZ;
      this.hasPrevFly = true;
    } else {
      this.prevProjA0 = this.curProjA0;
      this.prevProjA1 = this.curProjA1;
      this.prevProjA2 = this.curProjA2;
      this.prevProjZ = this.curProjZ;
    }
    this.curProjA0 = this.flyA0;
    this.curProjA1 = this.flyA1;
    this.curProjA2 = this.flyA2;
    this.curProjZ = this.flyZ;
    this.flyProjDirty = false;
    this._projectFly(this.flyA0, this.flyA1, this.flyA2, this.flyZ);

    if (this.flyZ < 0x0C80) {
      this.flyA0 += 5;
      this.flyA1 += 7;
      this.flyA2 += 3;
      this.flyZ += 0x28;
    }
  }

  _projectFly(a0In, a1In, a2In, zIn) {
    let d0 = a0In & 0x0FFE;
    let d1 = a1In & 0x0FFE;
    let d2 = a2In & 0x0FFE;
    const d7 = 0x0FFE;

    let d3 = (d0 - d1) & d7;
    let d4 = (d0 + d2) & d7;
    let d5 = (d0 - d2) & d7;
    const a3 = d3;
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

    const m0 = (cByte(d2) + cByte(d1)) >> 1;
    const m1 = (sByte(d1) - sByte(d2)) >> 1;
    const m2 = -sByte(a6);
    const m3 = (((cByte(d4) + cByte(d5) - cByte(d3) - cByte(d6)) >> 1) + sByte(a4) - sByte(a5)) >> 1;
    const m4 = (((sByte(d5) + sByte(d3) - sByte(d4) - sByte(d6)) >> 1) + cByte(a4) + cByte(a5)) >> 1;
    const m5 = (-sByte(d0) - sByte(a3)) >> 1;
    const m6 = (((sByte(d4) + sByte(d5) - sByte(d3) - sByte(d6)) >> 1) + cByte(a5) - cByte(a4)) >> 1;
    const m7 = (((cByte(d4) - cByte(d5) - cByte(d3) + cByte(d6)) >> 1) + sByte(a4) + sByte(a5)) >> 1;
    const m8 = (cByte(d0) + cByte(a3)) >> 1;

    const px = this.flyPx;
    const py = this.flyPy;
    const pz = this.flyPz;
    for (let i = 0; i < 12; i++) {
      const v = this.flyVerts[i];
      const rz = (m6 * v[0] + m7 * v[1] + m8 * v[2]) >> 8;
      const denom = Math.max(24, rz + zIn);
      const rx = (m0 * v[0] + m1 * v[1] + m2 * v[2]) >> 8;
      const ry = (m3 * v[0] + m4 * v[1] + m5 * v[2]) >> 8;
      pz[i] = rz;
      px[i] = divTrunc(rx * 800, denom) + 160;
      py[i] = divTrunc(ry * 800, denom) + 140;
    }

    const visIdx = this.flyVisIdx;
    const visZ = this.flyVisZ;
    let visCount = 0;
    for (let fi = 0; fi < FLY_FACES.length; fi++) {
      const face = FLY_FACES[fi];
      const v0 = face.verts[0];
      const v1 = face.verts[1];
      const v2 = face.verts[2];
      const cross = (px[v0] - px[v1]) * (py[v2] - py[v1]) - (py[v0] - py[v1]) * (px[v2] - px[v1]);
      if (cross >= 0) continue;

      if (face.shadeDiv > 0 && face.colSlot !== 0) {
        let shadeIdx = divTrunc(-cross, face.shadeDiv);
        if (shadeIdx < 0 || shadeIdx >= 75) shadeIdx = 72;
        this.flyPal[face.colSlot] = this.flyRamp[shadeIdx];
      }

      let zSum = 0;
      for (let k = 0; k < face.verts.length; k++) zSum += pz[face.verts[k]];
      visIdx[visCount] = fi;
      visZ[visCount] = divTrunc(zSum, face.verts.length);
      visCount++;
    }

    // Painter's sort back-to-front (zero allocations)
    for (let i = 1; i < visCount; i++) {
      const ki = visIdx[i];
      const kz = visZ[i];
      let j = i;
      while (j > 0 && visZ[j - 1] < kz) {
        visIdx[j] = visIdx[j - 1];
        visZ[j] = visZ[j - 1];
        j--;
      }
      visIdx[j] = ki;
      visZ[j] = kz;
    }

    // Defer 320×256 polygon rasterization to `renderFly()` so catch-up VBLs cost <0.02 ms!
    this.flyVisCount = visCount;
    this.flyDirty = true;
    this.wideFlyDirty = true;
  }

  renderFly(outFb, width, height, alpha = 0) {
    const a = (alpha > 0 && alpha < 1 && this.hasPrevFly && this.prevProjZ !== this.curProjZ) ? alpha : 0;
    if (a > 0) {
      this._projectFly(
        Math.round(this.prevProjA0 + (this.curProjA0 - this.prevProjA0) * a),
        Math.round(this.prevProjA1 + (this.curProjA1 - this.prevProjA1) * a),
        Math.round(this.prevProjA2 + (this.curProjA2 - this.prevProjA2) * a),
        Math.round(this.prevProjZ + (this.curProjZ - this.prevProjZ) * a)
      );
      this.flyProjDirty = true;
    } else if (this.flyProjDirty) {
      this.flyProjDirty = false;
      this._projectFly(this.curProjA0, this.curProjA1, this.curProjA2, this.curProjZ);
    }
    // Native arbitrary-aspect widescreen — unclipped 3D tumble!
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      const padLo = wt.padLo;
      if (this.wFlyBufLoW !== loW || !this.wideFlyCanvas) {
        this.wFlyBufLoW = loW;
        this.wideFlyCanvas = new Uint32Array(loW * SRC_H);
        this.wideFlyDirty = true;
      }
      if (this.wideFlyDirty) {
        this.wideFlyDirty = false;
        const directLo = !wt.hires;
        const dstBuf = directLo ? outFb : this.wideFlyCanvas;
        dstBuf.fill(BLACK_ABGR);
        const px = this.flyPx;
        const py = this.flyPy;
        const fx = this.flyFx;
        const fy = this.flyFy;
        const visIdx = this.flyVisIdx;
        const visCount = this.flyVisCount;
        for (let i = 0; i < visCount; i++) {
          const face = FLY_FACES[visIdx[i]];
          const n = face.verts.length;
          for (let k = 0; k < n; k++) {
            fx[k] = px[face.verts[k]] + padLo;
            fy[k] = py[face.verts[k]];
          }
          fillPolyColorW(dstBuf, loW, fx, fy, n, this.flyPal[face.col]);
        }
        if (directLo) return;
      }
      const wCanvas = this.wideFlyCanvas;
      if (!wt.hires) {
        outFb.set(wCanvas);
        return;
      }
      for (let y = 0; y < SRC_H; y++) {
        const srcBase = y * loW;
        const dstBase = y * width;
        for (let sx = 0, d = dstBase; sx < loW; sx++, d += 2) {
          const c = wCanvas[srcBase + sx];
          outFb[d] = c;
          outFb[d + 1] = c;
        }
      }
      return;
    }

    if (this.flyDirty) {
      this.flyDirty = false;
      const direct320 = width === SRC_W && height === SRC_H;
      const dstBuf = direct320 ? outFb : this.flyCanvas;
      dstBuf.fill(BLACK_ABGR);
      const px = this.flyPx;
      const py = this.flyPy;
      const fx = this.flyFx;
      const fy = this.flyFy;
      const visIdx = this.flyVisIdx;
      const visCount = this.flyVisCount;
      for (let i = 0; i < visCount; i++) {
        const face = FLY_FACES[visIdx[i]];
        const n = face.verts.length;
        for (let k = 0; k < n; k++) {
          fx[k] = px[face.verts[k]];
          fy[k] = py[face.verts[k]];
        }
        fillPolyColor(dstBuf, fx, fy, n, this.flyPal[face.col]);
      }
      if (direct320) return;
    }
    const flyCanvas = this.flyCanvas;
    if (width === SRC_W && height === SRC_H) {
      outFb.set(flyCanvas);
      return;
    }
    if (width === HIRES_W && height === SRC_H) {
      for (let y = 0; y < SRC_H; y++) {
        const srcBase = y * SRC_W;
        const dstBase = y * HIRES_W;
        for (let sx = 0; sx < SRC_W; sx++) {
          const c = flyCanvas[srcBase + sx];
          outFb[dstBase + sx * 2] = c;
          outFb[dstBase + sx * 2 + 1] = c;
        }
      }
      return;
    }
    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * SRC_H) / height) | 0;
      const srcBase = sy * SRC_W;
      const dstBase = dy * width;
      for (let dx = 0; dx < width; dx++) {
        const sx = ((dx * SRC_W) / width) | 0;
        outFb[dstBase + dx] = flyCanvas[srcBase + sx];
      }
    }
  }

  stepVbl() {
    this.vbl++;
    this.starIdx = this.starIdx === 0 ? 7 : this.starIdx - 1;

    const ox = 160;
    const oy = 123;
    const abQx = this.abQx;
    const abQy = this.abQy;
    const abBit = this.abBit;
    let abCount = 0;

    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      b.life--;
      if (b.life < 0) {
        b.life = (nextRand16(this.prng) & 0xFF) + 1;
        let p = 0;
        while (p === 0) {
          p = nextRand16(this.prng) & 3;
        }
        b.planeBit = 1 << (p - 1);
        const eSlot = (nextRand16(this.prng) % 48) >>> 1;
        b.edge = EDGE_TABLE[eSlot];
        b.t0 = nextRand16(this.prng) & 0x7F;
        b.age = 0;
      }

      if (b.age >= WIDTH_TABLE.length) {
        b.life = 0;
        continue;
      }
      const wp = WIDTH_TABLE[b.age];
      const tHi = wp[1] + b.t0;
      const tLo = wp[0] + b.t0;
      if (tHi < 0 || tHi >= 128 || tLo < 0 || tLo >= 128) {
        b.life = 0;
        continue;
      }

      if (tHi !== tLo) {
        const e = b.edge;
        const vx0 = this.triX[e];
        const vy0 = this.triY[e];
        const dxE = this.triX[e + 1] - vx0;
        const dyE = this.triY[e + 1] - vy0;

        const pxHi = vx0 + ((dxE * tHi) >> 7);
        const pyHi = vy0 + ((dyE * tHi) >> 7);
        const pxLo = vx0 + ((dxE * tLo) >> 7);
        const pyLo = vy0 + ((dyE * tLo) >> 7);

        const qBase = abCount * 4;
        abQx[qBase] = pxLo;
        abQx[qBase + 1] = pxHi;
        abQx[qBase + 2] = ox + (pxHi - ox) * 32;
        abQx[qBase + 3] = ox + (pxLo - ox) * 32;
        abQy[qBase] = pyLo;
        abQy[qBase + 1] = pyHi;
        abQy[qBase + 2] = oy + (pyHi - oy) * 32;
        abQy[qBase + 3] = oy + (pyLo - oy) * 32;
        abBit[abCount] = b.planeBit;
        abCount++;
      }

      b.t0 += 2;
      b.age += 1;
    }

    this.abCount = abCount;
    this.beamDirty = true;
    this.wideBeamDirty = true;
  }

  _rebuildBeamLayer() {
    this.beamDirty = false;
    this.beamXorEdge32.fill(0);
    const edgeBuf = this.beamXorEdge;
    const abQx = this.abQx;
    const abQy = this.abQy;
    const abBit = this.abBit;
    const qx = this.qxScratch;
    const qy = this.qyScratch;
    const count = this.abCount;
    for (let i = 0; i < count; i++) {
      const qBase = i * 4;
      qx[0] = abQx[qBase]; qx[1] = abQx[qBase + 1]; qx[2] = abQx[qBase + 2]; qx[3] = abQx[qBase + 3];
      qy[0] = abQy[qBase]; qy[1] = abQy[qBase + 1]; qy[2] = abQy[qBase + 2]; qy[3] = abQy[qBase + 3];
      fillPolyXorEdge(edgeBuf, qx, qy, 4, abBit[i]);
    }
  }

  _rebuildWideBeamLayer() {
    this.wideBeamDirty = false;
    this.wideBeamXorEdge32.fill(0);
    const loW = this.wBufLoW;
    const padLo = (loW - SRC_W) >>> 1;
    const edgeStride = this.wEdgeStride;
    const edgeBuf = this.wideBeamXorEdge;
    const abQx = this.abQx;
    const abQy = this.abQy;
    const abBit = this.abBit;
    const qx = this.qxScratch;
    const qy = this.qyScratch;
    const count = this.abCount;
    for (let i = 0; i < count; i++) {
      const qBase = i * 4;
      qx[0] = abQx[qBase] + padLo;
      qx[1] = abQx[qBase + 1] + padLo;
      qx[2] = abQx[qBase + 2] + padLo;
      qx[3] = abQx[qBase + 3] + padLo;
      qy[0] = abQy[qBase]; qy[1] = abQy[qBase + 1]; qy[2] = abQy[qBase + 2]; qy[3] = abQy[qBase + 3];
      fillPolyXorEdgeW(edgeBuf, edgeStride, loW, qx, qy, 4, abBit[i]);
    }
  }

  render(outFb, width, height) {
    const fadeStep = this.vbl < FADE_STEPS.length ? FADE_STEPS[this.vbl] : 10;

    const pal32 = this.pal32Scratch;
    for (let i = 0; i < 32; i++) pal32[i] = fadeFromWhiteAbgr(this.beamPal[i], fadeStep);
    const tpal4 = this.tpal4Scratch;
    for (let i = 0; i < 4; i++) tpal4[i] = fadeFromWhiteAbgr(this.textPal[i], fadeStep);

    const textLayer = this.textLayer;
    const textRowNonEmpty = this.textRowNonEmpty;

    // Native arbitrary-aspect widescreen: all 15 volumetric light shafts + 8-frame radial starburst
    // shoot all the way out to the screen edges while center 320×256 & typography stay bit-identical!
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      const padLo = wt.padLo;
      this._ensureWideBuffers(loW);
      if (this.wideBeamDirty) this._rebuildWideBeamLayer();

      const wStar = this.wideStarburst[this.starIdx];
      const wTri = this.wideTriShifted;
      const wEdge = this.wideBeamXorEdge;
      const edgeStride = this.wEdgeStride;

      if (wt.hires) {
        for (let sy = 0; sy < SRC_H; sy++) {
          const rowOff = sy * loW;
          const eRow = sy * edgeStride;
          const dstBase = sy * width;
          let b = 0;
          if (textRowNonEmpty[sy] === 0) {
            for (let sx = 0, d = dstBase; sx < loW; sx++, d += 2) {
              const ev = wEdge[eRow + sx];
              if (ev !== 0) b ^= ev;
              const off = rowOff + sx;
              const c = pal32[wTri[off] | ((b & 7) << 1) | (wStar[off] & 1)];
              outFb[d] = c;
              outFb[d + 1] = c;
            }
          } else {
            const hrowOff = sy * HIRES_W;
            for (let sx = 0, d = dstBase; sx < loW; sx++, d += 2) {
              const ev = wEdge[eRow + sx];
              if (ev !== 0) b ^= ev;
              const off = rowOff + sx;
              const c = pal32[wTri[off] | ((b & 7) << 1) | (wStar[off] & 1)];
              const hx = (sx - padLo) << 1;
              if (hx >= 0 && hx < HIRES_W) {
                const tv0 = textLayer[hrowOff + hx];
                const tv1 = textLayer[hrowOff + hx + 1];
                outFb[d] = tv0 !== 0 ? tpal4[tv0 & 3] : c;
                outFb[d + 1] = tv1 !== 0 ? tpal4[tv1 & 3] : c;
              } else {
                outFb[d] = c;
                outFb[d + 1] = c;
              }
            }
          }
        }
        return;
      }

      // Widescreen LoRes adaptive path
      for (let sy = 0; sy < SRC_H; sy++) {
        const rowOff = sy * loW;
        const eRow = sy * edgeStride;
        let b = 0;
        if (textRowNonEmpty[sy] === 0) {
          for (let sx = 0; sx < loW; sx++) {
            const ev = wEdge[eRow + sx];
            if (ev !== 0) b ^= ev;
            const off = rowOff + sx;
            outFb[off] = pal32[wTri[off] | ((b & 7) << 1) | (wStar[off] & 1)];
          }
        } else {
          const hrowOff = sy * HIRES_W;
          for (let sx = 0; sx < loW; sx++) {
            const ev = wEdge[eRow + sx];
            if (ev !== 0) b ^= ev;
            const off = rowOff + sx;
            const hx = (sx - padLo) << 1;
            const tv = (hx >= 0 && hx < HIRES_W) ? textLayer[hrowOff + hx] : 0;
            outFb[off] = tv !== 0
              ? tpal4[tv & 3]
              : pal32[wTri[off] | ((b & 7) << 1) | (wStar[off] & 1)];
          }
        }
      }
      return;
    }

    if (this.beamDirty) this._rebuildBeamLayer();

    const bgStar = this.starburst[this.starIdx];
    const triShifted = this.triMaskShifted;
    const edgeBuf = this.beamXorEdge;

    if (width === SRC_W && height === SRC_H) {
      for (let sy = 0; sy < SRC_H; sy++) {
        const rowOff = sy * SRC_W;
        const eRow = sy * BEAM_EDGE_STRIDE;
        let b = 0;
        if (textRowNonEmpty[sy] === 0) {
          for (let sx = 0; sx < SRC_W; sx++) {
            const ev = edgeBuf[eRow + sx];
            if (ev !== 0) b ^= ev;
            const off = rowOff + sx;
            outFb[off] = pal32[triShifted[off] | ((b & 7) << 1) | (bgStar[off] & 1)];
          }
        } else {
          const hrowOff = sy * HIRES_W;
          for (let sx = 0; sx < SRC_W; sx++) {
            const ev = edgeBuf[eRow + sx];
            if (ev !== 0) b ^= ev;
            const tv = textLayer[hrowOff + (sx << 1)];
            const off = rowOff + sx;
            outFb[off] = tv !== 0
              ? tpal4[tv & 3]
              : pal32[triShifted[off] | ((b & 7) << 1) | (bgStar[off] & 1)];
          }
        }
      }
      return;
    }

    if (width === HIRES_W && height === SRC_H) {
      for (let sy = 0; sy < SRC_H; sy++) {
        const rowOff = sy * SRC_W;
        const eRow = sy * BEAM_EDGE_STRIDE;
        const dstBase = sy * HIRES_W;
        let b = 0;
        if (textRowNonEmpty[sy] === 0) {
          for (let sx = 0, d = dstBase; sx < SRC_W; sx++, d += 2) {
            const ev = edgeBuf[eRow + sx];
            if (ev !== 0) b ^= ev;
            const off = rowOff + sx;
            const c = pal32[triShifted[off] | ((b & 7) << 1) | (bgStar[off] & 1)];
            outFb[d] = c;
            outFb[d + 1] = c;
          }
        } else {
          for (let sx = 0, d = dstBase; sx < SRC_W; sx++, d += 2) {
            const ev = edgeBuf[eRow + sx];
            if (ev !== 0) b ^= ev;
            const off = rowOff + sx;
            const c = pal32[triShifted[off] | ((b & 7) << 1) | (bgStar[off] & 1)];
            const tv0 = textLayer[d];
            const tv1 = textLayer[d + 1];
            outFb[d] = tv0 !== 0 ? tpal4[tv0 & 3] : c;
            outFb[d + 1] = tv1 !== 0 ? tpal4[tv1 & 3] : c;
          }
        }
      }
      return;
    }

    const rowScratch = this.beamRowScratch;
    let cachedSy = -1;
    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * SRC_H) / height) | 0;
      if (sy !== cachedSy) {
        cachedSy = sy;
        const eRow = sy * BEAM_EDGE_STRIDE;
        let b = 0;
        for (let sx = 0; sx < SRC_W; sx++) {
          b ^= edgeBuf[eRow + sx];
          rowScratch[sx] = b;
        }
      }
      const rowOff = sy * SRC_W;
      const hrowOff = sy * HIRES_W;
      const dstBase = dy * width;

      for (let dx = 0; dx < width; dx++) {
        const hx = ((dx * HIRES_W) / width) | 0;
        const tv = textLayer[hrowOff + hx];
        if (tv !== 0) {
          outFb[dstBase + dx] = tpal4[tv & 3];
          continue;
        }
        const sx = ((dx * SRC_W) / width) | 0;
        const off = rowOff + sx;
        const colIdx = triShifted[off] | ((rowScratch[sx] & 7) << 1) | (bgStar[off] & 1);
        outFb[dstBase + dx] = pal32[colIdx];
      }
    }
  }
}
