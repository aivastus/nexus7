/**
 * ============================================================================
 * Nexus 7 — Part 11: "NATURAL MOTION" (Hopping 3D Lamp) & Celtic Swirl Sphere
 * (`10c_part_095700.bin` + `10d_decrunched.bin`, sync `$18:0C` – `$1F:3F`)
 * ============================================================================
 *
 * CODER FOLKLORE — A 6-OPCODE INVERSE-KINEMATICS LAMP VM & DUAL-MAP SPHERE
 * ----------------------------------------------------------------------------
 * Part 11 contains TWO beloved Amiga legends back-to-back:
 *
 *   A. **"NATURAL MOTION" (`10c_part`, `$18:0C` – `$1C:3B`) — Pixar Luxo Jr. on A1200!**
 *      Instead of baking hundreds of kilobytes of 3D keyframes, Andromeda wrote
 *      a **6-opcode articulated character-animation VM** (`0x2a32..0x3028`) in
 *      68020 assembly that animates a 40-vertex, 5-cuboid desk lamp LIVE:
 *        - **Op 0 (`0x2f9e`)**: Evaluates 21 cubic Bézier spline chains using a
 *          precomputed Bernstein weight LUT (`0x8a5a`) to drive foot/head targets.
 *        - **Op 1 (`0x2ed4`)**: Solves exact **2-bone analytical circle-intersection
 *          elbow IK** (`L1 = 74, L2 = 66`) in integer math so the articulated arm
 *          bends naturally as the lamp squashes and leaps!
 *        - **Op 2 & Op 4 (`0x2ade`, `0x2cb2`)**: Construct orthonormal 3D bone
 *          frames via cross-products and transform all 40 lamp vertices into
 *          world space over the static Gouraud checkerboard staircase/rooms.
 *      **Hardware & Porting Discoveries**:
 *        - Why `cxScr = 165 + dxOff` (not `160`)? Buffer center `176` (`0x05ae`)
 *          plus Copper `DDFSTRT = $30` (`-16` LoRes px vs `$38`) plus `BPLCON1 =
 *          $55` (`+5` LoRes px) equals `176 - 16 + 5 = 165`!
 *        - Why the brief black pauses (20 / 45 / 44 VBLs) between scenes? On a
 *          real 14 MHz 68EC020, pre-rendering each static Gouraud checkerboard
 *          room takes ~0.4–0.9 s! And when Scene 3 finishes, the lamp exits
 *          cleanly to black until `$1C:3C` (never looping back to Scene 1!).
 *
 *   B. **Celtic Swirl Phong Sphere (`10d_decrunched`, `$1C:3C` – `$1F:3F`)**:
 *      A glossy 256-color bouncing sphere that starts monochrome silver over
 *      pure black, then blooms at VBL `226..258` (`$e2..$102`) into swirling
 *      terracotta/purple Celtic knots over a burgundy nebula:
 *        - **Quadrant-Mirrored `104×104` Q8.8 UV Map (`0xd518`)** + **90°-Rotated
 *          Texture (`tex90 @ 0x0692`)** so Z-axis roll (`0..127`) always samples
 *          cache-friendly contiguous spans!
 *        - **Bit-4 World-Locked Glossy Environment Reflection (`0xa080..0xd518`)**:
 *          Bitplane 4 adds a glossy specular reflection of the burgundy nebula
 *          that stays upright in world space even when `flip180` flips the knot
 *          texture upside down!
 *        - **Asymmetric 50 Hz Copper / 25 Hz CPU Pipeline (`0x0044..0x0088`)**:
 *          Hardware Copper glides the sphere's parabolic bounce `(cx, cy)` at a
 *          silky 50 Hz while the 68EC020 double-buffers the 5-bitplane rotated
 *          surface every 2 VBLs — AND `DIWSTRT = $2b81` sits 1 scanline higher
 *          than standard PAL `$2c`!
 */

import {
  sinQ8,
  cosQ8,
  packAbgr,
  abgrR,
  abgrG,
  abgrB,
  divTrunc,
  clamp,
  isqrt,
  readI16LE,
  readU16BE,
  readI16BE,
  readU32BE,
  readAbgrPalette,
} from './fixed.js';
import { getWideBg, resolveWideTarget } from './wide_bg_wings.js';

const SRC_W = 320;
const SRC_H = 256;
const MAX_ROOM_VERTS = 256;
const MAX_ROOM_QUADS = 256;
const MAX_NODES_WORDS = 256; // 512 bytes covers all lamp nodes + 40 verts
const BLACK_ABGR = packAbgr(0, 0, 0);

/** Exact 3 scenes from `10c_part @ 0x034e`, `0x039e`, and `0x0422`. */
const SCENES = [
  {
    rigTable: 0x28D4,
    rx: 0x00F0, ry: 0x0000, rz: 0x0000,
    focal: 0x02BC, // 700
    dxOff: -2, dyOff: 0,
    meshAV: 0x40B0, meshAF: 0x533E,
    meshBV: -1, meshBF: -1,
    extraDx: 0, extraDy: 0, extraDz: 0,
  },
  {
    rigTable: 0x2946,
    rx: 0x0140, ry: 0x00F0, rz: 0x0000,
    focal: 0x0258, // 600
    dxOff: 0, dyOff: 30,
    meshAV: 0x4ED8, meshAF: 0x63B2,
    meshBV: 0x460C, meshBF: 0x59E2,
    // Cumulative translation after 0x422 (-150,0,-500) + 0x39e (+200,-100,+1000)
    extraDx: 50, extraDy: -100, extraDz: 500,
  },
  {
    rigTable: 0x29B8,
    rx: 0x00F0, ry: 0x0890, rz: 0x0000,
    focal: 0x02BC, // 700
    dxOff: -24, dyOff: 0,
    meshAV: 0x4ED8, meshAF: 0x63B2,
    meshBV: 0x4A00, meshBF: 0x5E5E,
    extraDx: -150, extraDy: 0, extraDz: -500,
  },
];

/** Exact 18-entry 3-word floor-impact spin table from `10d @ 0x0e4c`: `[du, dv, dRoll]`. */
const SPIN_TBL = [
  [5, -3, 0],   [5, -6, 1],  [5, -6, 1],  [10, 3, 1],
  [10, 3, 1],   [10, 3, 1],  [8, 6, -1],  [8, 6, -1],
  [-4, 2, -1],  [-5, -3, 1], [5, -5, 1],  [5, -9, -1],
  [3, 4, -1],   [-3, 4, 0],  [-8, -6, -1], [-6, 4, 1],
  [5, 11, -1],  [6, -7, 1],
];

function agaHiLoToAbgr(hi, lo) {
  const r = (((hi >>> 8) & 0xF) << 4) | ((lo >>> 8) & 0xF);
  const g = (((hi >>> 4) & 0xF) << 4) | ((lo >>> 4) & 0xF);
  const b = ((hi & 0xF) << 4) | (lo & 0xF);
  return packAbgr(r, g, b);
}

/** Exact verbatim 68020 zero-multiply 3×3 rotation matrix from `10c_part @ 0x3b44..0x3c50`. */
function buildCameraMat(rxIn, ryIn, rzIn) {
  let d0 = (rxIn >> 1) & 0x7FF;
  let d1 = (ryIn >> 1) & 0x7FF;
  let d2 = (rzIn >> 1) & 0x7FF;

  let d3 = (d0 - d1) & 0x7FF;
  let d4 = (d0 + d2) & 0x7FF;
  let d5 = (d0 - d2) & 0x7FF;

  const a3 = d3;
  const a4 = d4;
  const a5 = d5;

  const d6 = (d3 - d2) & 0x7FF;
  d3 = (d3 + d2) & 0x7FF;
  d4 = (d4 + d1) & 0x7FF;
  d5 = (d5 + d1) & 0x7FF;
  d0 = (d0 + d1) & 0x7FF;
  const a6 = d1;
  d1 = (d1 - d2) & 0x7FF;
  d2 = (d2 + a6) & 0x7FF;

  const r00 = (cosQ8(d2) + cosQ8(d1)) >> 1;
  const r01 = (sinQ8(d1) - sinQ8(d2)) >> 1;
  const r02 = -sinQ8(a6);

  const r10 = (((cosQ8(d4) + cosQ8(d5) - cosQ8(d3) - cosQ8(d6)) >> 1) + sinQ8(a4) - sinQ8(a5)) >> 1;
  const r11 = (((sinQ8(d5) + sinQ8(d3) - sinQ8(d4) - sinQ8(d6)) >> 1) + cosQ8(a4) + cosQ8(a5)) >> 1;
  const r12 = (-sinQ8(d0) - sinQ8(a3)) >> 1;

  const r20 = (((sinQ8(d4) + sinQ8(d5) - sinQ8(d3) - sinQ8(d6)) >> 1) + cosQ8(a5) - cosQ8(a4)) >> 1;
  const r21 = (((cosQ8(d4) - cosQ8(d5) - cosQ8(d3) + cosQ8(d6)) >> 1) + sinQ8(a4) + sinQ8(a5)) >> 1;
  const r22 = (cosQ8(d0) + cosQ8(a3)) >> 1;

  return [r00, r01, r02, r10, r11, r12, r20, r21, r22];
}

function lerpAbgr(c0, c1, t) {
  const inv = 128 - t;
  const r = (abgrR(c0) * inv + abgrR(c1) * t) >>> 7;
  const g = (abgrG(c0) * inv + abgrG(c1) * t) >>> 7;
  const b = (abgrB(c0) * inv + abgrB(c1) * t) >>> 7;
  return packAbgr(r, g, b);
}

export class Part11Morph {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.data11a = assets['part11a_data.bin'];
    this.tex11b = assets['part11b_texture.bin'];
    this.bg11b = assets['part11b_bg.bin'];
    this.sph11b = assets['part11b_sphere.bin'];

    this.pal11a = readAbgrPalette(assets['part11a_palette.bin'], 32, 0);

    // Extract exact 32-shade warm brown-to-cream Luxo lamp palette from `10c_part @ 0x94e8`
    this.lampPal = new Uint32Array(32);
    for (let i = 0; i < 32; i++) {
      const w = readU32BE(this.data11a, 0x94E8 + i * 4);
      this.lampPal[i] = agaHiLoToAbgr((w >>> 16) & 0xFFFF, w & 0xFFFF);
    }

    // Load exact 10d initial silver palette, target Celtic swirl palette, and burgundy bg
    const pal11bRaw = assets['part11b_palettes.bin'];
    this.pal11bSilver = readAbgrPalette(pal11bRaw, 32, 0);
    this.pal11bColor = readAbgrPalette(pal11bRaw, 32, 32 * 4);
    this.bg11bPal = readAbgrPalette(pal11bRaw, 4, 64 * 4);

    // Precompute exact 3D face normal magnitudes (`norm_div`) for all 30 lamp faces (`10c_part @ 0x04d4..0x0552`)
    this.lampFaceNorm = new Int32Array(32);
    this.lampFaceNorm.fill(2048);
    let foff = 0x3D00;
    let fidx = 0;
    while (fidx < 32) {
      const grpCnt = readI16BE(this.data11a, foff);
      foff += 2;
      if (grpCnt < 0) break;
      for (let fi = 0; fi <= grpCnt && fidx < 32; fi++) {
        const v0 = readU16BE(this.data11a, foff + 2);
        const v1 = readU16BE(this.data11a, foff + 4);
        const v2 = readU16BE(this.data11a, foff + 6);
        const initDiv = readI16BE(this.data11a, foff + 12);
        foff += 16;

        const p0x = readI16BE(this.data11a, 0x303C + v0 * 6);
        const p0y = readI16BE(this.data11a, 0x303C + v0 * 6 + 2);
        const p0z = readI16BE(this.data11a, 0x303C + v0 * 6 + 4);
        const p1x = readI16BE(this.data11a, 0x303C + v1 * 6);
        const p1y = readI16BE(this.data11a, 0x303C + v1 * 6 + 2);
        const p1z = readI16BE(this.data11a, 0x303C + v1 * 6 + 4);
        const p2x = readI16BE(this.data11a, 0x303C + v2 * 6);
        const p2y = readI16BE(this.data11a, 0x303C + v2 * 6 + 2);
        const p2z = readI16BE(this.data11a, 0x303C + v2 * 6 + 4);

        const e1x = p1x - p0x, e1y = p1y - p0y, e1z = p1z - p0z;
        const e2x = p2x - p0x, e2y = p2y - p0y, e2z = p2z - p0z;
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const area = isqrt(nx * nx + ny * ny + nz * nz);
        this.lampFaceNorm[fidx] = Math.max(1, area + initDiv);
        fidx++;
      }
    }

    // Load exact 104×104 Q8.8 (u, v) sphere UV table (`10d_decrunched @ 0xd518..0xf758`)
    const uvRaw = assets['part11b_uv.bin'];
    this.sphU16 = new Int16Array(104 * 104);
    this.sphV16 = new Int16Array(104 * 104);
    for (let i = 0; i < 104 * 104; i++) {
      this.sphU16[i] = readI16LE(uvRaw, i * 4);
      this.sphV16[i] = readI16LE(uvRaw, i * 4 + 2);
    }

    // Build exact 90°-rotated copy of 128×128 Celtic texture (`10d @ 0x0692..0x06e8`)
    this.tex90 = new Uint8Array(128 * 128);
    for (let v = 0; v < 128; v++) {
      for (let u = 0; u < 128; u++) {
        this.tex90[(v << 7) | u] = this.tex11b[((127 - u) << 7) | ((v + 64) & 127)];
      }
    }

    // Unpack exact 352×306 Bitplane-1 environment reflection map (`10d @ 0x08ac..0x08de`)
    const envRaw = assets['part11b_env.bin'];
    this.envPairs = new Uint8Array(6732 * 8);
    let epIdx = 0;
    for (let wi = 0; wi < 6732; wi++) {
      const w = readU16BE(envRaw, wi * 2);
      for (let k = 0; k < 8; k++) {
        this.envPairs[epIdx++] = (w >>> (14 - k * 2)) & 3;
      }
    }

    this.roomBg = new Uint32Array(SRC_W * SRC_H);
    this.canvas = new Uint32Array(SRC_W * SRC_H);
    this.nodes = new Int16Array(MAX_NODES_WORDS);
    this.rigPtrs = new Int32Array(14);
    this.rigOps = new Uint32Array(14);
    this.splineFrames = new Uint16Array(14);

    // Pre-allocated flat scratch arrays for `renderRoomMesh()` — avoids per-call
    // TypedArray / object allocations & works around an iOS 7.1.2 JSC ARMv7 DFG
    // JIT miscompilation triggered on Scene 3 after ~1,000 Gouraud triangle calls.
    this.rmSx = new Int32Array(MAX_ROOM_VERTS);
    this.rmSy = new Int32Array(MAX_ROOM_VERTS);
    this.rmRx = new Int32Array(MAX_ROOM_VERTS);
    this.rmRy = new Int32Array(MAX_ROOM_VERTS);
    this.rmRz = new Int32Array(MAX_ROOM_VERTS);
    this.rmQ0 = new Uint16Array(MAX_ROOM_QUADS);
    this.rmQ1 = new Uint16Array(MAX_ROOM_QUADS);
    this.rmQ2 = new Uint16Array(MAX_ROOM_QUADS);
    this.rmQ3 = new Uint16Array(MAX_ROOM_QUADS);
    this.rmQz = new Int32Array(MAX_ROOM_QUADS);
    this.rmQChk = new Uint8Array(MAX_ROOM_QUADS);
    this.rmOrder = new Uint16Array(MAX_ROOM_QUADS);
    this.rmVc = new Int32Array(4);

    // Scratch buffers for sphere Phong palette banks (8 × 32) & 2-VBL surface cache
    this.banks = new Uint32Array(8 * 32);
    this.bgLive = new Uint32Array(4);
    this.bg11bCache = new Uint32Array(SRC_W * SRC_H);
    this.cachedColorT = -1;
    this.cachedBg43ColorT = -1;
    this.wideLoW = 0;
    this.wideBufW = 0;
    this.wideBg11b = null;
    this.wideBg11bCache = null;
    this.wideCanvas = null;
    this.wideRoomLoW = 0;
    this.wideRoomSceneIdx = -1;
    this.wideRoomBg = null;
    this.wideRoomCanvas = null;
    this.cachedWideColorT = -1;
    this._lampPx = new Int32Array(40);
    this._lampPy = new Int32Array(40);
    this._lampPz = new Int32Array(40);
    this._lampVx = new Int32Array(40);
    this._lampVy = new Int32Array(40);
    this.lastSphereD5 = 0;
    this.lastSphereCyOff = -33;
    this.lastColorT = 0;
    this.prevColorT = 0;
    this.sphereDroppedOff = false;
    this.prevRawRoll = 0;
    this.curRawRoll = 0;
    this.prevRawU = 0;
    this.curRawU = 0;
    this.prevRawV = 0;
    this.curRawV = 0;
    this.prevLiveEfc = 0x52AC;
    this.curLiveEfc = 0x52AC;
    this.hasPrevLiveSurf = false;
    this._sphLiveColorT = -1;
    this.liveBanks = new Uint32Array(8 * 32);
    this.sphIdxCache = new Uint16Array(208 * 208);
    this.suppressSphereSprite = false;
    this.sphSpritePixels = new Uint32Array(208 * 208);
    this._sphSurfGen = 0;
    this._sphSpriteSurfGen = -1;
    this._sphSpriteColorT = -1;
    this._sphUploadKey = 0;
    this._sphSprObj = {
      key: 0,
      w: 208,
      h: 208,
      x: 0,
      y: 0,
      loW: SRC_W,
      pixels: this.sphSpritePixels,
    };
    this.cachedDispRoll = -1;
    this.cachedDispSu = 99999;
    this.cachedDispSv = 99999;
    this.cachedDispEfc = -999999;

    // Precompute opaque horizontal bounds `[minX, maxX]` per row of the 208×208 Phong sphere mask
    this.sphMinX = new Int16Array(208);
    this.sphMaxX = new Int16Array(208);
    for (let sy = 0; sy < 208; sy++) {
      let mn = 208, mx = -1;
      const srow = sy * 256;
      for (let sx = 0; sx < 208; sx++) {
        if ((this.sph11b[srow + sx] & 7) !== 0) {
          if (sx < mn) mn = sx;
          mx = sx;
        }
      }
      this.sphMinX[sy] = mn;
      this.sphMaxX[sy] = mx;
    }

    this.reset();
  }

  reset() {
    this.vbl = 0;
    this.sphereVbl = 0;
    this.isSpherePhase = false;
    this.sphereU = 0;
    this.sphereV = 0;
    this.sphereDu = 5;
    this.sphereDv = -3;
    this.sphereRoll = 0;
    this.sphereDroll = 0;
    this.sphereYOff = 0;
    this.sphereYPer = 112;
    this.sphereSpinIdx = 0;
    this.pendRoll = 0;
    this.pendSu = 0;
    this.pendSv = 0;
    this.pendEfc = 0x52AC;
    this.dispRoll = 0;
    this.dispSu = 0;
    this.dispSv = 0;
    this.dispEfc = 0x52AC;
    this.cachedColorT = -1;
    this.cachedBg43ColorT = -1;
    this.cachedWideColorT = -1;
    this.wideRoomSceneIdx = -1;
    this.lastSphereD5 = 0;
    this.lastSphereCxOff = -32;
    this.lastSphereCyOff = -33;
    this.prevSphereD5 = 0;
    this.prevSphereCxOff = -32;
    this.prevSphereCyOff = -33;
    this.hasPrevSpherePos = false;
    this.sphereDroppedOff = false;
    this.lastColorT = 0;
    this.prevColorT = 0;
    this.prevRawRoll = 0;
    this.curRawRoll = 0;
    this.prevRawU = 0;
    this.curRawU = 0;
    this.prevRawV = 0;
    this.curRawV = 0;
    this.prevLiveEfc = 0x52AC;
    this.curLiveEfc = 0x52AC;
    this.hasPrevLiveSurf = false;
    this._sphLiveColorT = -1;
    this.cachedDispRoll = -1;
    this._sphSpriteSurfGen = -1;
    this._sphSpriteColorT = -1;
    this.allScenesDone = false;
    this.sceneBlackVbls = 20; // ~0.4s black while 68EC020 renders Scene 1 Gouraud staircase
    this.loadScene(0);
  }

  loadScene(idx) {
    this.sceneIdx = idx % 3;
    const sc = SCENES[this.sceneIdx];
    this.camMat = buildCameraMat(sc.rx, sc.ry, sc.rz);
    this.sceneDone = false;
    this.nodes.fill(0);
    this.lastOp4Cross = [0, 128, 0];

    for (let k = 0; k < 14; k++) {
      this.rigPtrs[k] = readU32BE(this.data11a, sc.rigTable + k * 8);
      this.rigOps[k] = readU32BE(this.data11a, sc.rigTable + k * 8 + 4);
      this.splineFrames[k] = 0;
    }

    // Render static Gouraud checkerboard 3D room/staircase backdrop once for this scene
    this.roomBg.fill(this.pal11a[0]);
    this.renderRoomMesh(sc, false);
    if (sc.meshBV >= 0 && sc.meshBF >= 0) {
      this.renderRoomMesh(sc, true);
    }
    this.canvas.set(this.roomBg);
    this.wideRoomSceneIdx = -1;
  }

  _drawGouraudTriBuf(dst, dstW, dstH, x0, y0, c0, x1, y1, c1, x2, y2, c2) {
    let t;
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = c0; c0 = c1; c1 = t; }
    if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; t = c1; c1 = c2; c2 = t; }
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = c0; c0 = c1; c1 = t; }
    if (y0 === y2) return;

    const yStart = y0 > 0 ? y0 : 0;
    const yEnd = y2 < dstH - 1 ? y2 : dstH - 1;
    const dy02 = y2 - y0;
    const dy01 = y1 - y0;
    const dy12 = y2 - y1;
    const pal = this.pal11a;

    for (let y = yStart; y <= yEnd; y++) {
      const xa = x0 + divTrunc((x2 - x0) * (y - y0), dy02);
      const ca = c0 + divTrunc((c2 - c0) * (y - y0), dy02);

      let xb, cb;
      if (y < y1 && dy01 > 0) {
        xb = x0 + divTrunc((x1 - x0) * (y - y0), dy01);
        cb = c0 + divTrunc((c1 - c0) * (y - y0), dy01);
      } else if (dy12 > 0) {
        xb = x1 + divTrunc((x2 - x1) * (y - y1), dy12);
        cb = c1 + divTrunc((c2 - c1) * (y - y1), dy12);
      } else {
        xb = x1;
        cb = c1;
      }

      let lx = xa, rx = xb, lc = ca, rc = cb;
      if (lx > rx) { t = lx; lx = rx; rx = t; t = lc; lc = rc; rc = t; }
      if (rx < 0 || lx >= dstW) continue;

      const span = rx - lx > 1 ? rx - lx : 1;
      const cx0 = lx > 0 ? lx : 0;
      const cx1 = rx < dstW - 1 ? rx : dstW - 1;
      const rowBase = y * dstW;

      for (let x = cx0; x <= cx1; x++) {
        const ci = clamp(lc + divTrunc((rc - lc) * (x - lx), span), 1, 31);
        dst[rowBase + x] = pal[ci];
      }
    }
  }

  _drawFlatTriBuf(dst, dstW, dstH, x0, y0, x1, y1, x2, y2, col) {
    let t;
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
    if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; }
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
    if (y0 === y2) return;

    const yStart = Math.max(0, y0);
    const yEnd = Math.min(dstH - 1, y2);
    const dy02 = y2 - y0;
    const dy01 = y1 - y0;
    const dy12 = y2 - y1;

    for (let y = yStart; y <= yEnd; y++) {
      const xa = x0 + divTrunc((x2 - x0) * (y - y0), dy02);
      let xb;
      if (y < y1 && dy01 > 0) {
        xb = x0 + divTrunc((x1 - x0) * (y - y0), dy01);
      } else if (dy12 > 0) {
        xb = x1 + divTrunc((x2 - x1) * (y - y1), dy12);
      } else {
        xb = x1;
      }
      const lx = Math.max(0, Math.min(xa, xb));
      const rx = Math.min(dstW - 1, Math.max(xa, xb));
      if (lx <= rx) {
        const rowBase = y * dstW;
        dst.fill(col, rowBase + lx, rowBase + rx + 1);
      }
    }
  }

  /**
   * Builds the full-screen `loW × 256` 3D Gouraud checkerboard room backdrop for the current scene,
   * preserving the exact camera & lighting while extending the 50-unit checkerboard walls/floor
   * around the original mesh so zero black margins ever appear at any aspect ratio!
   */
  _ensureWideRoomBg(loW, padLo) {
    if (this.wideRoomBg && this.wideRoomLoW === loW && this.wideRoomSceneIdx === this.sceneIdx) {
      return;
    }
    this.wideRoomLoW = loW;
    this.wideRoomSceneIdx = this.sceneIdx;
    if (!this.wideRoomBg || this.wideRoomBg.length !== loW * SRC_H) {
      this.wideRoomBg = new Uint32Array(loW * SRC_H);
      this.wideRoomCanvas = new Uint32Array(loW * SRC_H);
    }
    const dst = this.wideRoomBg;
    dst.fill(this.pal11a[0]);

    const sc = SCENES[this.sceneIdx];
    const data = this.data11a;
    const m = this.camMat;
    // Scale camera focal & center by `loW / 320` so the original 320×192 Amiga frustum
    // fills the full widescreen width (hiding all off-screen spawns, exits, and Scene 1's
    // f=438->441 right-edge turnaround cleanly off-screen even on 19.5:9 iPhone landscape!).
    const wideScale = loW / SRC_W;
    const wideFocal = Math.round(sc.focal * wideScale);
    const cxScr = Math.round(loW * 0.5 + (5 + sc.dxOff) * wideScale);
    const cyScr = Math.round(128 + (32 + sc.dyOff) * wideScale);
    const self = this;

    function projectRawVert(rawX, rawY, rawZ, tx, ty, tz) {
      const x0 = ((rawX * 0x164) >> 8) + tx;
      const y0 = ((rawY * 0x164) >> 8) + 0x46 + ty;
      const z0 = ((rawZ * 0x164) >> 8) + tz;
      const xr = (x0 * m[0] + y0 * m[1] + z0 * m[2]) >> 8;
      const yr = (x0 * m[3] + y0 * m[4] + z0 * m[5]) >> 8;
      const zr = (x0 * m[6] + y0 * m[7] + z0 * m[8]) >> 8;
      const denom = Math.max(64, zr + 0x5DC);
      return {
        xr: xr, yr: yr, zr: zr,
        sx: cxScr + divTrunc(xr * wideFocal, denom),
        sy: cyScr + divTrunc(yr * wideFocal, denom),
      };
    }

    function renderMeshWithExt(isMeshB) {
      const voff = isMeshB ? sc.meshBV : sc.meshAV;
      const foff = isMeshB ? sc.meshBF : sc.meshAF;
      if (voff < 0 || foff < 0) return;
      const tx = isMeshB ? 0 : sc.extraDx;
      const ty = isMeshB ? 0 : sc.extraDy;
      const tz = isMeshB ? 0 : sc.extraDz;

      const nvRaw = (readU32BE(data, voff) | 0) + 1;
      const nv = nvRaw > MAX_ROOM_VERTS ? MAX_ROOM_VERTS : nvRaw;
      const nfRaw = (readU32BE(data, foff) | 0) + 1;
      const nq = Math.min(MAX_ROOM_QUADS, nfRaw >> 1);

      const verts = [];
      for (let i = 0; i < nv; i++) {
        const offV = voff + 4 + i * 6;
        verts.push(projectRawVert(
          readI16BE(data, offV),
          readI16BE(data, offV + 2),
          readI16BE(data, offV + 4),
          tx, ty, tz
        ));
      }

      const quads = [];
      for (let qi = 0; qi < nq; qi++) {
        const offF = foff + 4 + qi * 8;
        const v0 = verts[readU16BE(data, offF)];
        const v1 = verts[readU16BE(data, offF + 2)];
        const v2 = verts[readU16BE(data, offF + 4)];
        const v3 = verts[readU16BE(data, offF + 6)];
        quads.push({
          v0: v0, v1: v1, v2: v2, v3: v3,
          z: (v0.zr + v1.zr + v2.zr + v3.zr) >> 2,
          chk: (qi & 1) !== 0 ? 4 : 0,
        });
      }

      // Append outer 50-unit 3D checkerboard extension tiles seamlessly across any aspect ratio!
      function pushExtQuad(p0, p1, p2, p3, isDark) {
        const v0 = projectRawVert(p0[0], p0[1], p0[2], tx, ty, tz);
        const v1 = projectRawVert(p1[0], p1[1], p1[2], tx, ty, tz);
        const v2 = projectRawVert(p2[0], p2[1], p2[2], tx, ty, tz);
        const v3 = projectRawVert(p3[0], p3[1], p3[2], tx, ty, tz);
        quads.push({
          v0: v0, v1: v1, v2: v2, v3: v3,
          z: (v0.zr + v1.zr + v2.zr + v3.zr) >> 2,
          chk: isDark ? 0 : 4,
        });
      }

      if (!isMeshB) {
        if (self.sceneIdx === 0) {
          // Scene 1 Floor (`y = 0`, original `x in [-325..325], z in [-125..225]`)
          // Exact parity: ix = (x+325)/50, iz = (z+125)/50 -> chk=1 iff ((ix+iz)&1)!
          for (let z = -375; z < 225; z += 50) {
            const iz = Math.round((z + 125) / 50);
            for (let x = -725; x < 725; x += 50) {
              if (x >= -325 && x < 325 && z >= -125 && z < 225) continue;
              const ix = Math.round((x + 325) / 50);
              const parity = (ix + iz) & 1;
              pushExtQuad([x, 0, z], [x + 50, 0, z], [x + 50, 0, z + 50], [x, 0, z + 50], parity === 0);
            }
          }
          // Scene 1 Back Wall (`z = 225`, original `x in [-325..325], y in [-250..0]`)
          for (let y = -450; y < 0; y += 50) {
            const iy = Math.round((y + 250) / 50);
            for (let x = -725; x < 725; x += 50) {
              if (x >= -325 && x < 325 && y >= -250 && y < 0) continue;
              const ix = Math.round((x + 325) / 50);
              const parity = (ix + iy) & 1;
              pushExtQuad([x, y, 225], [x + 50, y, 225], [x + 50, y + 50, 225], [x, y + 50, 225], parity === 0);
            }
          }
        } else {
          // Scenes 2 & 3 Back Wall (`Wall_4ED8` at `z = 0`, original `x in [-380..420], y in [-250..250]`)
          for (let y = -400; y < 400; y += 50) {
            const iy = y >= 200 ? 8 : Math.round((y + 250) / 50);
            for (let x = -830; x < 870; x += 50) {
              if (x >= -380 && x < 420 && y >= -250 && y < 250) continue;
              const ix = Math.round((x + 180) / 50);
              const parity = (ix + iy) & 1;
              pushExtQuad([x, y, 0], [x + 50, y, 0], [x + 50, y + 50, 0], [x, y + 50, 0], parity === 0);
            }
          }
        }
      } else if (self.sceneIdx === 1) {
        // Scene 2 Foreground Bench: extend right side (`x = 555..1105`) seamlessly off-screen right!
        for (let x = 555; x < 1105; x += 50) {
          const ix = Math.round((x - 505) / 50);
          for (let y = -200; y < 50; y += 50) {
            const iy = Math.round((y + 200) / 50);
            const parity = (ix + iy + 1) & 1;
            pushExtQuad([x, y, -200], [x + 50, y, -200], [x + 50, y + 50, -200], [x, y + 50, -200], parity === 0);
          }
          for (let z = -200; z < -50; z += 50) {
            const iz = Math.round((z + 200) / 50);
            const parity = (ix + iz) & 1;
            pushExtQuad([x, -200, z], [x, -200, z + 50], [x + 50, -200, z + 50], [x + 50, -200, z], parity === 0);
          }
        }
      } else if (self.sceneIdx === 2) {
        // Scene 3 Tall Left Block (`x = 236..836`, camera rotated 192 deg -> projects off left edge!)
        for (let x = 236; x < 836; x += 50) {
          const ix = Math.round((x - 186) / 50);
          for (let y = -96; y < 354; y += 50) {
            const iy = Math.round((y + 96) / 50);
            const parity = (ix + iy) & 1;
            pushExtQuad([x + 50, y, 75], [x, y, 75], [x, y + 50, 75], [x + 50, y + 50, 75], parity === 0);
          }
          for (let z = -75; z < 75; z += 50) {
            const iz = Math.round((z + 75) / 50);
            const parity = (ix + iz + 1) & 1;
            pushExtQuad([x + 50, -96, z], [x, -96, z], [x, -96, z + 50], [x + 50, -96, z + 50], parity === 0);
          }
        }
        // Scene 3 Lower Right Platform (`x = -1085..-585` -> projects off right edge!)
        for (let x = -1085; x < -585; x += 50) {
          const ix = Math.round((-585 - x) / 50);
          // At x=[-585..-535] (ix=1): z=172 front face y=28..78 is chk=1, y=78..128 is chk=0; top z=-178..-128 (iz=0) is chk=1
          pushExtQuad([x + 50, 28, 172], [x, 28, 172], [x, 78, 172], [x + 50, 78, 172], ((ix + 1) & 1) === 0);
          pushExtQuad([x + 50, 78, 172], [x, 78, 172], [x, 128, 172], [x + 50, 128, 172], (ix & 1) === 0);
          for (let z = -178; z < 172; z += 50) {
            const iz = Math.round((z + 178) / 50);
            const parity = (ix + iz + 1) & 1;
            pushExtQuad([x + 50, 28, z], [x, 28, z], [x, 28, z + 50], [x + 50, 28, z + 50], parity === 0);
          }
        }
      }

      quads.sort(function (a, b) { return b.z - a.z; });
      for (let qi = 0; qi < quads.length; qi++) {
        const q = quads[qi];
        const v0 = q.v0, v1 = q.v1, v2 = q.v2, v3 = q.v3;
        const dx1 = v1.xr - v0.xr, dy1 = v1.yr - v0.yr;
        const dx2 = v3.xr - v0.xr, dy2 = v3.yr - v0.yr;
        const areaAbs = Math.abs(dx1 * dy2 - dy1 * dx2);
        const baseShade = divTrunc(areaAbs * 15, 4450) + 12 + q.chk;

        let r2 = (v0.xr * v0.xr + v0.yr * v0.yr + v0.zr * v0.zr) >> 14;
        const c0 = clamp((baseShade * (r2 < 32 ? 32 - r2 : 0)) >> 5, 1, 31);
        r2 = (v1.xr * v1.xr + v1.yr * v1.yr + v1.zr * v1.zr) >> 14;
        const c1 = clamp((baseShade * (r2 < 32 ? 32 - r2 : 0)) >> 5, 1, 31);
        r2 = (v2.xr * v2.xr + v2.yr * v2.yr + v2.zr * v2.zr) >> 14;
        const c2 = clamp((baseShade * (r2 < 32 ? 32 - r2 : 0)) >> 5, 1, 31);
        r2 = (v3.xr * v3.xr + v3.yr * v3.yr + v3.zr * v3.zr) >> 14;
        const c3 = clamp((baseShade * (r2 < 32 ? 32 - r2 : 0)) >> 5, 1, 31);

        self._drawGouraudTriBuf(dst, loW, SRC_H, v0.sx, v0.sy, c0, v1.sx, v1.sy, c1, v2.sx, v2.sy, c2);
        self._drawGouraudTriBuf(dst, loW, SRC_H, v0.sx, v0.sy, c0, v2.sx, v2.sy, c2, v3.sx, v3.sy, c3);
      }
    }

    renderMeshWithExt(false);
    if (sc.meshBV >= 0 && sc.meshBF >= 0) {
      renderMeshWithExt(true);
    }
  }

  _renderWideLamp(outFb, width, loW, padLo, hires) {
    this._ensureWideRoomBg(loW, padLo);
    const wCanvas = this.wideRoomCanvas;
    wCanvas.set(this.wideRoomBg);

    const data = this.data11a;
    const sc = SCENES[this.sceneIdx];
    const m = this.camMat;
    const wideScale = loW / SRC_W;
    const wideFocal = Math.round(sc.focal * wideScale);
    const cxScr = Math.round(loW * 0.5 + (5 + sc.dxOff) * wideScale);
    const cyScr = Math.round(128 + (32 + sc.dyOff) * wideScale);

    const px = this._lampPx;
    const py = this._lampPy;
    const pz = this._lampPz;
    const vx = this._lampVx;
    const vy = this._lampVy;

    for (let i = 0; i < 40; i++) {
      const p = this.getNode(18 + i * 6);
      const xr = (p[0] * m[0] + p[1] * m[1] + p[2] * m[2]) >> 8;
      const yr = (p[0] * m[3] + p[1] * m[4] + p[2] * m[5]) >> 8;
      const zr = (p[0] * m[6] + p[1] * m[7] + p[2] * m[8]) >> 8;

      vx[i] = xr;
      vy[i] = yr;
      pz[i] = zr;
      const denom = Math.max(64, zr + 0x5DC);
      px[i] = cxScr + divTrunc(xr * wideFocal, denom);
      py[i] = cyScr + divTrunc(yr * wideFocal, denom);
    }

    const drawList = [];
    let foff = 0x3D00;
    let fidx = 0;
    while (drawList.length < 32 && fidx < 32) {
      const grpCnt = readI16BE(data, foff);
      foff += 2;
      if (grpCnt < 0) break;
      for (let fi = 0; fi <= grpCnt && fidx < 32; fi++) {
        const v0 = readU16BE(data, foff + 2);
        const v1 = readU16BE(data, foff + 4);
        const v2 = readU16BE(data, foff + 6);
        const v3 = readU16BE(data, foff + 8);
        const normDiv = this.lampFaceNorm[fidx];
        foff += 16;
        fidx++;

        if (v0 >= 40 || v1 >= 40 || v2 >= 40 || v3 >= 40) continue;
        const crossScr = (px[v1] - px[v0]) * (py[v2] - py[v0]) - (py[v1] - py[v0]) * (px[v2] - px[v0]);
        if (crossScr >= 0) continue;
        const crossV = (vx[v1] - vx[v0]) * (vy[v2] - vy[v0]) - (vy[v1] - vy[v0]) * (vx[v2] - vx[v0]);
        const shade = clamp(divTrunc(-crossV * 31, normDiv), 1, 31);

        drawList.push({
          x0: px[v0], x1: px[v1], x2: px[v2], x3: px[v3],
          y0: py[v0], y1: py[v1], y2: py[v2], y3: py[v3],
          z: (pz[v0] + pz[v1] + pz[v2] + pz[v3]) >> 2,
          col: this.lampPal[shade],
        });
      }
    }

    for (let i = 1; i < drawList.length; i++) {
      const key = drawList[i];
      let j = i;
      while (j > 0 && drawList[j - 1].z < key.z) {
        drawList[j] = drawList[j - 1];
        j--;
      }
      drawList[j] = key;
    }

    for (let i = 0; i < drawList.length; i++) {
      const q = drawList[i];
      this._drawFlatTriBuf(wCanvas, loW, SRC_H, q.x0, q.y0, q.x1, q.y1, q.x2, q.y2, q.col);
      this._drawFlatTriBuf(wCanvas, loW, SRC_H, q.x0, q.y0, q.x2, q.y2, q.x3, q.y3, q.col);
    }

    if (!hires) {
      outFb.set(wCanvas);
    } else {
      for (let i = 0, d = 0; i < loW * SRC_H; i++, d += 2) {
        const pxCol = wCanvas[i];
        outFb[d] = pxCol;
        outFb[d + 1] = pxCol;
      }
    }
  }

  renderRoomMesh(sc, isMeshB) {
    const data = this.data11a;
    const voff = isMeshB ? sc.meshBV : sc.meshAV;
    const foff = isMeshB ? sc.meshBF : sc.meshAF;
    const focal = sc.focal;
    const tx = isMeshB ? 0 : sc.extraDx;
    const ty = isMeshB ? 0 : sc.extraDy;
    const tz = isMeshB ? 0 : sc.extraDz;

    // Avoid `Math.min(const, (readU32BE(...) + 1) >>> 1)` which triggers an
    // iOS 7.1.2 JavaScriptCore ARMv7 DFG JIT miscompilation (`nq` -> 0 after call #4!).
    const nvRaw = (readU32BE(data, voff) | 0) + 1;
    const nv = nvRaw > MAX_ROOM_VERTS ? MAX_ROOM_VERTS : nvRaw;
    const nfRaw = (readU32BE(data, foff) | 0) + 1;
    const nqRaw = nfRaw >> 1;
    const nq = nqRaw > MAX_ROOM_QUADS ? MAX_ROOM_QUADS : nqRaw;

    const sx = this.rmSx;
    const sy = this.rmSy;
    const rxArr = this.rmRx;
    const ryArr = this.rmRy;
    const rzArr = this.rmRz;

    const m = this.camMat;
    // Exact `10c_part` center: `0x05ae` `176` + `DDFSTRT=$30` (-16) + `BPLCON1=$55` (+5) = `165`.
    const cxScr = 165 + sc.dxOff;
    const cyScr = 128 + sc.dyOff;

    for (let i = 0; i < nv; i++) {
      const offV = voff + 4 + i * 6;
      const x0 = ((readI16BE(data, offV) * 0x164) >> 8) + tx;
      const y0 = ((readI16BE(data, offV + 2) * 0x164) >> 8) + 0x46 + ty;
      const z0 = ((readI16BE(data, offV + 4) * 0x164) >> 8) + tz;

      const xr = (x0 * m[0] + y0 * m[1] + z0 * m[2]) >> 8;
      const yr = (x0 * m[3] + y0 * m[4] + z0 * m[5]) >> 8;
      const zr = (x0 * m[6] + y0 * m[7] + z0 * m[8]) >> 8;

      rxArr[i] = xr;
      ryArr[i] = yr;
      rzArr[i] = zr;

      const denom = Math.max(64, zr + 0x5DC);
      sx[i] = cxScr + divTrunc(xr * focal, denom);
      sy[i] = cyScr + divTrunc(yr * focal, denom);
    }

    const q0Arr = this.rmQ0;
    const q1Arr = this.rmQ1;
    const q2Arr = this.rmQ2;
    const q3Arr = this.rmQ3;
    const qzArr = this.rmQz;
    const qChk = this.rmQChk;
    const order = this.rmOrder;
    for (let qi = 0; qi < nq; qi++) {
      const offF = foff + 4 + qi * 8;
      const q0 = readU16BE(data, offF);
      const q1 = readU16BE(data, offF + 2);
      const q2 = readU16BE(data, offF + 4);
      const q3 = readU16BE(data, offF + 6);
      q0Arr[qi] = q0;
      q1Arr[qi] = q1;
      q2Arr[qi] = q2;
      q3Arr[qi] = q3;
      qzArr[qi] = (rzArr[q0] + rzArr[q1] + rzArr[q2] + rzArr[q3]) >> 2;
      qChk[qi] = (qi & 1) !== 0 ? 4 : 0;
      order[qi] = qi;
    }

    // Painter's insertion sort back-to-front (largest Z first, zero object allocations)
    for (let i = 1; i < nq; i++) {
      const ki = order[i];
      const kz = qzArr[ki];
      let j = i;
      while (j > 0 && qzArr[order[j - 1]] < kz) {
        order[j] = order[j - 1];
        j--;
      }
      order[j] = ki;
    }

    const vc = this.rmVc;
    for (let oi = 0; oi < nq; oi++) {
      const qi = order[oi];
      const v0 = q0Arr[qi], v1 = q1Arr[qi], v2 = q2Arr[qi], v3 = q3Arr[qi];
      const dx1 = rxArr[v1] - rxArr[v0];
      const dy1 = ryArr[v1] - ryArr[v0];
      const dx2 = rxArr[v3] - rxArr[v0];
      const dy2 = ryArr[v3] - ryArr[v0];
      const areaAbs = Math.abs(dx1 * dy2 - dy1 * dx2);
      const baseShade = divTrunc(areaAbs * 15, 4450) + 12 + qChk[qi];

      let r2 = (rxArr[v0] * rxArr[v0] + ryArr[v0] * ryArr[v0] + rzArr[v0] * rzArr[v0]) >> 14;
      vc[0] = clamp((baseShade * (r2 < 32 ? 32 - r2 : 0)) >> 5, 1, 31);
      r2 = (rxArr[v1] * rxArr[v1] + ryArr[v1] * ryArr[v1] + rzArr[v1] * rzArr[v1]) >> 14;
      vc[1] = clamp((baseShade * (r2 < 32 ? 32 - r2 : 0)) >> 5, 1, 31);
      r2 = (rxArr[v2] * rxArr[v2] + ryArr[v2] * ryArr[v2] + rzArr[v2] * rzArr[v2]) >> 14;
      vc[2] = clamp((baseShade * (r2 < 32 ? 32 - r2 : 0)) >> 5, 1, 31);
      r2 = (rxArr[v3] * rxArr[v3] + ryArr[v3] * ryArr[v3] + rzArr[v3] * rzArr[v3]) >> 14;
      vc[3] = clamp((baseShade * (r2 < 32 ? 32 - r2 : 0)) >> 5, 1, 31);

      this.drawRoomTri(v0, vc[0], v1, vc[1], v2, vc[2]);
      this.drawRoomTri(v0, vc[0], v2, vc[2], v3, vc[3]);
    }
  }

  getNode(byteOff) {
    const wi = byteOff >>> 1;
    return [this.nodes[wi], this.nodes[wi + 1], this.nodes[wi + 2]];
  }

  setNode(byteOff, v0, v1, v2) {
    const wi = byteOff >>> 1;
    this.nodes[wi] = v0;
    this.nodes[wi + 1] = v1;
    this.nodes[wi + 2] = v2;
  }

  /** Executes the exact 6-opcode Luxo Lamp IK + Cubic Bézier Rig VM (`10c_part @ 0x2a32..0x3028`). */
  stepLampRig() {
    const data = this.data11a;
    for (let k = 0; k < 14; k++) {
      const ptr = this.rigPtrs[k];
      const op = this.rigOps[k];

      if (op === 0) {
        // Exact Cubic Bézier spline evaluation (`0x2f9e..0x3028`)
        let cur = ptr;
        while (true) {
          if (readU16BE(data, cur) === 0x8888) {
            this.sceneDone = true;
            break;
          }
          const dur = readU16BE(data, cur + 2);
          if (this.splineFrames[k] >= dur) {
            cur += 0x1E;
            this.rigPtrs[k] = cur;
            this.splineFrames[k] = 0;
            continue;
          }
          const fr = this.splineFrames[k];
          this.splineFrames[k] = fr + 1;

          const tIdx = Math.min(255, Math.trunc((fr * 256) / Math.max(1, dur)));
          const bOff = 0x8A5A + tIdx * 8;
          const w0 = readI16BE(data, bOff);
          const w1 = readI16BE(data, bOff + 2);
          const w2 = readI16BE(data, bOff + 4);
          const w3 = readI16BE(data, bOff + 6);

          const p0x = readI16BE(data, cur + 6),  p0y = readI16BE(data, cur + 8),  p0z = readI16BE(data, cur + 10);
          const t0x = readI16BE(data, cur + 12), t0y = readI16BE(data, cur + 14), t0z = readI16BE(data, cur + 16);
          const t1x = readI16BE(data, cur + 18), t1y = readI16BE(data, cur + 20), t1z = readI16BE(data, cur + 22);
          const p1x = readI16BE(data, cur + 24), p1y = readI16BE(data, cur + 26), p1z = readI16BE(data, cur + 28);

          const c1x = p0x + t0x, c1y = p0y + t0y, c1z = p0z + t0z;
          const c2x = p1x - t1x, c2y = p1y - t1y, c2z = p1z - t1z;

          const ox = (p0x * w0 + c1x * w1 + c2x * w2 + p1x * w3) >> 15;
          const oy = (p0y * w0 + c1y * w1 + c2y * w2 + p1y * w3) >> 15;
          const oz = (p0z * w0 + c1z * w1 + c2z * w2 + p1z * w3) >> 15;
          this.setNode(readU16BE(data, cur + 4), ox, oy, oz);
          break;
        }
      } else if (op === 1) {
        // Exact 2-bone circle-intersection elbow IK (`0x2ed4..0x2f62`)
        const off0 = readU16BE(data, ptr);
        const off1 = readU16BE(data, ptr + 2);
        const l2Sq = readI16BE(data, ptr + 4);
        const l1Sq = readI16BE(data, ptr + 6);
        const dst = readU16BE(data, ptr + 8);

        const p0 = this.getNode(off0);
        const p1 = this.getNode(off1);
        const dx = p1[0] - p0[0];
        const dy = p1[1] - p0[1];
        const d2 = Math.max(1, dx * dx + dy * dy);
        const d5 = l1Sq - l2Sq + d2;
        const twoD2 = d2 * 2;

        const mx = p0[0] + Math.trunc((dx * d5) / twoD2);
        const my = p0[1] + Math.trunc((dy * d5) / twoD2);
        const dist = Math.max(1, isqrt(d2));
        const h2 = Math.max(0, l1Sq - Math.trunc((d5 * d5) / (twoD2 * 2)));
        const h = isqrt(h2);

        const ex = mx + Math.trunc((dy * h) / dist);
        const ey = my + Math.trunc((-dx * h) / dist);
        this.setNode(dst, ex, ey, p0[2]);
      } else if (op === 2) {
        // Exact orthonormal basis frame + cuboid local-to-world transform (`0x2ade..0x2cb0`)
        const origOff = readU16BE(data, ptr);
        const vOff = readU16BE(data, ptr + 2);
        const vCnt = readU16BE(data, ptr + 4) + 1;
        const uOff = readU16BE(data, ptr + 6);
        const uRef = readI16BE(data, ptr + 8);
        const v1Off = readU16BE(data, ptr + 10);
        const v1Ref = readI16BE(data, ptr + 12);

        let u = this.getNode(uOff);
        if (uRef >= 0) {
          const r = this.getNode(uRef);
          u = [u[0] - r[0], u[1] - r[1], u[2] - r[2]];
        }
        let v1 = this.getNode(v1Off);
        if (v1Ref >= 0) {
          const r = this.getNode(v1Ref);
          v1 = [v1[0] - r[0], v1[1] - r[1], v1[2] - r[2]];
        }

        const uLen = Math.max(1, isqrt(u[0] * u[0] + u[1] * u[1] + u[2] * u[2]));
        u = [divTrunc(u[0] * 128, uLen), divTrunc(u[1] * 128, uLen), divTrunc(u[2] * 128, uLen)];
        this.setNode(uOff, u[0], u[1], u[2]);

        let w = [
          u[1] * v1[2] - u[2] * v1[1],
          u[2] * v1[0] - u[0] * v1[2],
          u[0] * v1[1] - u[1] * v1[0],
        ];
        const wLen = Math.max(1, isqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]));
        w = [divTrunc(w[0] * 128, wLen), divTrunc(w[1] * 128, wLen), divTrunc(w[2] * 128, wLen)];
        this.setNode(v1Off, w[0], w[1], w[2]);

        const t = [
          (u[1] * w[2] - u[2] * w[1]) >> 7,
          (u[2] * w[0] - u[0] * w[2]) >> 7,
          (u[0] * w[1] - u[1] * w[0]) >> 7,
        ];

        const orig = this.getNode(origOff);
        for (let vi = 0; vi < vCnt; vi++) {
          const bo = vOff + vi * 6;
          const lx = readI16BE(data, 0x302A + bo);
          const ly = readI16BE(data, 0x302A + bo + 2);
          const lz = readI16BE(data, 0x302A + bo + 4);
          const wx = orig[0] + ((lx * u[0] + ly * w[0] + lz * t[0]) >> 7);
          const wy = orig[1] + ((lx * u[1] + ly * w[1] + lz * t[1]) >> 7);
          const wz = orig[2] + ((lx * u[2] + ly * w[2] + lz * t[2]) >> 7);
          this.setNode(bo, wx, wy, wz);
        }
      } else if (op === 3) {
        // Exact copy static lamp nodes from `0x302a` (`0x2aac..0x2adc`)
        let p = ptr;
        while (readU16BE(data, p) !== 0x8888) {
          const src = readU16BE(data, p);
          const dstRaw = readU16BE(data, p + 2);
          const dst = dstRaw === 0xFFFF ? src : dstRaw;
          this.setNode(
            dst,
            readI16BE(data, 0x302A + src),
            readI16BE(data, 0x302A + src + 2),
            readI16BE(data, 0x302A + src + 4)
          );
          p += 4;
        }
      } else if (op === 4) {
        // Exact world orientation transform on all 40 lamp vertices (`0x2cb2..0x2eaa`)
        const origOff = readU16BE(data, ptr);
        const uOff = readU16BE(data, ptr + 2);
        const uRef = readI16BE(data, ptr + 4);
        const v1Off = readU16BE(data, ptr + 6);
        const v1Ref = readI16BE(data, ptr + 8);

        let u = this.getNode(uOff);
        if (uRef >= 0) {
          const r = this.getNode(uRef);
          u = [u[0] - r[0], u[1] - r[1], u[2] - r[2]];
        }
        let v1 = this.getNode(v1Off);
        if (v1Ref >= 0) {
          const r = this.getNode(v1Ref);
          v1 = [v1[0] - r[0], v1[1] - r[1], v1[2] - r[2]];
        }

        const uLen = Math.max(1, isqrt(u[0] * u[0] + u[1] * u[1] + u[2] * u[2]));
        u = [divTrunc(u[0] * 128, uLen), divTrunc(u[1] * 128, uLen), divTrunc(u[2] * 128, uLen)];

        let w = [
          u[1] * v1[2] - u[2] * v1[1],
          u[2] * v1[0] - u[0] * v1[2],
          u[0] * v1[1] - u[1] * v1[0],
        ];
        let w2 = w[0] * w[0] + w[1] * w[1] + w[2] * w[2];
        if (w2 === 0) {
          w = this.lastOp4Cross;
          w2 = Math.max(1, w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
        } else {
          this.lastOp4Cross = w;
        }
        const wLen = Math.max(1, isqrt(w2));
        w = [divTrunc(w[0] * 128, wLen), divTrunc(w[1] * 128, wLen), divTrunc(w[2] * 128, wLen)];

        const t = [
          (u[1] * w[2] - u[2] * w[1]) >> 7,
          (u[2] * w[0] - u[0] * w[2]) >> 7,
          (u[0] * w[1] - u[1] * w[0]) >> 7,
        ];

        const orig = this.getNode(origOff);
        for (let vi = 0; vi < 40; vi++) {
          const bo = 18 + vi * 6;
          const p = this.getNode(bo);
          const dx = p[0] - orig[0];
          const dy = p[1] - orig[1];
          const dz = p[2] - orig[2];
          const wx = orig[0] + ((dx * u[0] + dy * t[0] + dz * w[0]) >> 7);
          const wy = orig[1] + ((dx * u[1] + dy * t[1] + dz * w[1]) >> 7);
          const wz = orig[2] + ((dx * u[2] + dy * t[2] + dz * w[2]) >> 7);
          this.setNode(bo, wx, wy, wz);
        }
      } else if (op === 5) {
        // Exact X/Z offset add (`0x2a90..0x2aaa`)
        let p = ptr;
        while (readU16BE(data, p) !== 0x8888) {
          const src = readU16BE(data, p);
          const dst = readU16BE(data, p + 2);
          const s = this.getNode(src);
          const d = this.getNode(dst);
          this.setNode(dst, d[0] + s[0], d[1], d[2] + s[2]);
          p += 4;
        }
      }
    }
  }

  renderLampOverlay() {
    this.canvas.set(this.roomBg);

    const data = this.data11a;
    const sc = SCENES[this.sceneIdx];
    const m = this.camMat;
    const cxScr = 165 + sc.dxOff;
    const cyScr = 128 + sc.dyOff;

    const px = this._lampPx;
    const py = this._lampPy;
    const pz = this._lampPz;
    const vx = this._lampVx;
    const vy = this._lampVy;

    for (let i = 0; i < 40; i++) {
      const p = this.getNode(18 + i * 6);
      const xr = (p[0] * m[0] + p[1] * m[1] + p[2] * m[2]) >> 8;
      const yr = (p[0] * m[3] + p[1] * m[4] + p[2] * m[5]) >> 8;
      const zr = (p[0] * m[6] + p[1] * m[7] + p[2] * m[8]) >> 8;

      vx[i] = xr;
      vy[i] = yr;
      pz[i] = zr;
      const denom = Math.max(64, zr + 0x5DC);
      px[i] = cxScr + divTrunc(xr * sc.focal, denom);
      py[i] = cyScr + divTrunc(yr * sc.focal, denom);
    }

    const drawList = [];
    let foff = 0x3D00;
    let fidx = 0;
    while (drawList.length < 32 && fidx < 32) {
      const grpCnt = readI16BE(data, foff);
      foff += 2;
      if (grpCnt < 0) break;
      for (let fi = 0; fi <= grpCnt && fidx < 32; fi++) {
        const v0 = readU16BE(data, foff + 2);
        const v1 = readU16BE(data, foff + 4);
        const v2 = readU16BE(data, foff + 6);
        const v3 = readU16BE(data, foff + 8);
        const normDiv = this.lampFaceNorm[fidx];
        foff += 16;
        fidx++;

        if (v0 >= 40 || v1 >= 40 || v2 >= 40 || v3 >= 40) continue;

        const crossScr = (px[v1] - px[v0]) * (py[v2] - py[v0]) - (py[v1] - py[v0]) * (px[v2] - px[v0]);
        if (crossScr >= 0) continue;

        const crossV = (vx[v1] - vx[v0]) * (vy[v2] - vy[v0]) - (vy[v1] - vy[v0]) * (vx[v2] - vx[v0]);
        const shade = clamp(divTrunc(-crossV * 31, normDiv), 1, 31);

        drawList.push({
          x0: px[v0], x1: px[v1], x2: px[v2], x3: px[v3],
          y0: py[v0], y1: py[v1], y2: py[v2], y3: py[v3],
          z: (pz[v0] + pz[v1] + pz[v2] + pz[v3]) >> 2,
          col: this.lampPal[shade],
        });
      }
    }

    // Painter's sort back-to-front
    for (let i = 1; i < drawList.length; i++) {
      const key = drawList[i];
      let j = i;
      while (j > 0 && drawList[j - 1].z < key.z) {
        drawList[j] = drawList[j - 1];
        j--;
      }
      drawList[j] = key;
    }

    for (let i = 0; i < drawList.length; i++) {
      const q = drawList[i];
      this.drawFlatTri(q.x0, q.y0, q.x1, q.y1, q.x2, q.y2, q.col);
      this.drawFlatTri(q.x0, q.y0, q.x2, q.y2, q.x3, q.y3, q.col);
    }
  }

  stepVbl(syncWord) {
    this.vbl++;
    this.isSpherePhase = syncWord >= 0x1C3C;

    if (!this.isSpherePhase) {
      if (this.allScenesDone) return;
      if (this.sceneBlackVbls > 0) {
        this.sceneBlackVbls--;
        return;
      }
      this.stepLampRig();
      if (this.sceneDone) {
        if (this.sceneIdx + 1 < SCENES.length) {
          // Authentic 68EC020 static Gouraud room pre-render blackout (~45 VBLs 1->2, ~44 VBLs 2->3)
          this.sceneBlackVbls = this.sceneIdx === 0 ? 45 : 44;
          this.loadScene(this.sceneIdx + 1);
        } else {
          // Scene 3 finished: exit cleanly to black until `$1C:3C`
          this.allScenesDone = true;
        }
        return;
      }
      this.renderLampOverlay();
    } else {
      this._stepSphereVbl();
      this.sphereVbl++;
    }
  }

  drawRoomTri(i0, c0, i1, c1, i2, c2) {
    const sx = this.rmSx;
    const sy = this.rmSy;
    let x0 = sx[i0], y0 = sy[i0];
    let x1 = sx[i1], y1 = sy[i1];
    let x2 = sx[i2], y2 = sy[i2];
    let t;
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = c0; c0 = c1; c1 = t; }
    if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; t = c1; c1 = c2; c2 = t; }
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = c0; c0 = c1; c1 = t; }
    if (y0 === y2) return;

    const dst = this.roomBg;
    const yStart = y0 > 0 ? y0 : 0;
    const yEnd = y2 < SRC_H - 1 ? y2 : SRC_H - 1;
    const dy02 = y2 - y0;
    const dy01 = y1 - y0;
    const dy12 = y2 - y1;
    const pal = this.pal11a;

    for (let y = yStart; y <= yEnd; y++) {
      const xa = x0 + divTrunc((x2 - x0) * (y - y0), dy02);
      const ca = c0 + divTrunc((c2 - c0) * (y - y0), dy02);

      let xb, cb;
      if (y < y1 && dy01 > 0) {
        xb = x0 + divTrunc((x1 - x0) * (y - y0), dy01);
        cb = c0 + divTrunc((c1 - c0) * (y - y0), dy01);
      } else if (dy12 > 0) {
        xb = x1 + divTrunc((x2 - x1) * (y - y1), dy12);
        cb = c1 + divTrunc((c2 - c1) * (y - y1), dy12);
      } else {
        xb = x1;
        cb = c1;
      }

      let lx = xa, rx = xb, lc = ca, rc = cb;
      if (lx > rx) { t = lx; lx = rx; rx = t; t = lc; lc = rc; rc = t; }
      if (rx < 0 || lx >= SRC_W) continue;

      const span = rx - lx > 1 ? rx - lx : 1;
      const cx0 = lx > 0 ? lx : 0;
      const cx1 = rx < SRC_W - 1 ? rx : SRC_W - 1;
      const rowBase = y * SRC_W;

      for (let x = cx0; x <= cx1; x++) {
        const ci = clamp(lc + divTrunc((rc - lc) * (x - lx), span), 1, 31);
        dst[rowBase + x] = pal[ci];
      }
    }
  }

  drawGouraudTri(dst, x0, y0, c0, x1, y1, c1, x2, y2, c2) {
    let t;
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = c0; c0 = c1; c1 = t; }
    if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; t = c1; c1 = c2; c2 = t; }
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; t = c0; c0 = c1; c1 = t; }
    if (y0 === y2) return;

    const yStart = Math.max(0, y0);
    const yEnd = Math.min(SRC_H - 1, y2);
    const dy02 = y2 - y0;
    const dy01 = y1 - y0;
    const dy12 = y2 - y1;
    const pal = this.pal11a;

    for (let y = yStart; y <= yEnd; y++) {
      const xa = x0 + divTrunc((x2 - x0) * (y - y0), dy02);
      const ca = c0 + divTrunc((c2 - c0) * (y - y0), dy02);

      let xb, cb;
      if (y < y1 && dy01 > 0) {
        xb = x0 + divTrunc((x1 - x0) * (y - y0), dy01);
        cb = c0 + divTrunc((c1 - c0) * (y - y0), dy01);
      } else if (dy12 > 0) {
        xb = x1 + divTrunc((x2 - x1) * (y - y1), dy12);
        cb = c1 + divTrunc((c2 - c1) * (y - y1), dy12);
      } else {
        xb = x1;
        cb = c1;
      }

      let lx = xa, rx = xb, lc = ca, rc = cb;
      if (lx > rx) { t = lx; lx = rx; rx = t; t = lc; lc = rc; rc = t; }
      if (rx < 0 || lx >= SRC_W) continue;

      const span = Math.max(1, rx - lx);
      const cx0 = Math.max(0, lx);
      const cx1 = Math.min(SRC_W - 1, rx);
      const rowBase = y * SRC_W;

      for (let x = cx0; x <= cx1; x++) {
        const ci = clamp(lc + divTrunc((rc - lc) * (x - lx), span), 1, 31);
        dst[rowBase + x] = pal[ci];
      }
    }
  }

  drawFlatTri(x0, y0, x1, y1, x2, y2, col) {
    let t;
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
    if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; }
    if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
    if (y0 === y2) return;

    const yStart = Math.max(0, y0);
    const yEnd = Math.min(SRC_H - 1, y2);
    const dy02 = y2 - y0;
    const dy01 = y1 - y0;
    const dy12 = y2 - y1;
    const canvas = this.canvas;

    for (let y = yStart; y <= yEnd; y++) {
      const xa = x0 + divTrunc((x2 - x0) * (y - y0), dy02);
      let xb;
      if (y < y1 && dy01 > 0) {
        xb = x0 + divTrunc((x1 - x0) * (y - y0), dy01);
      } else if (dy12 > 0) {
        xb = x1 + divTrunc((x2 - x1) * (y - y1), dy12);
      } else {
        xb = x1;
      }

      const lx = Math.max(0, Math.min(xa, xb));
      const rx = Math.min(SRC_W - 1, Math.max(xa, xb));
      if (lx <= rx) {
        const rowBase = y * SRC_W;
        canvas.fill(col, rowBase + lx, rowBase + rx + 1);
      }
    }
  }

  _stepSphereVbl() {
    const d5 = this.sphereVbl;
    this.prevColorT = this.lastColorT;
    this.lastColorT = d5 <= 0xE1 ? 0 : (d5 < 0x102 ? (d5 - 0xE1) * 4 : 128);

    const oldD5 = this.lastSphereD5;
    const oldCxOff = this.lastSphereCxOff;
    const oldCyOff = this.lastSphereCyOff;

    // Exact 10d @ 0x0150..0x01b8 snappy ping-pong X + parabolic gravity Y bounce physics
    const xm = (d5 % 176) - 88;
    const xRaw = Math.abs(xm);
    this.lastSphereCxOff = xRaw * 2 - 32;

    const per = this.sphereYPer;
    const halfPer = per >>> 1;
    const ym = ((d5 + this.sphereYOff) % per) - halfPer;
    const ySq = ym * ym;
    if (ySq === 0) {
      if (d5 >= 0x428) {
        this.sphereYOff = 0;
        this.sphereYPer = 112;
      } else {
        this.sphereYOff = 28;
        this.sphereYPer = 56;
      }
    }
    let cyOffRaw = (ySq >> 2) - 32;
    if (this.sphereDroppedOff) {
      cyOffRaw = 0x102;
    } else {
      if (cyOffRaw === 0xA4) {
        const sp = SPIN_TBL[this.sphereSpinIdx % SPIN_TBL.length];
        this.sphereDu = sp[0];
        this.sphereDv = sp[1];
        this.sphereDroll = sp[2];
        this.sphereSpinIdx++;
      }
      if (cyOffRaw >= 0x102) {
        cyOffRaw = 0x102;
        if (d5 >= 0x428 && this.sphereYPer === 112) {
          this.sphereDroppedOff = true;
        }
      }
    }
    this.lastSphereD5 = d5;
    this.lastSphereCyOff = cyOffRaw - 1;
    if (!this.hasPrevSpherePos) {
      this.prevSphereD5 = this.lastSphereD5;
      this.prevSphereCxOff = this.lastSphereCxOff;
      this.prevSphereCyOff = this.lastSphereCyOff;
      this.hasPrevSpherePos = true;
    } else {
      this.prevSphereD5 = oldD5;
      this.prevSphereCxOff = oldCxOff;
      this.prevSphereCyOff = oldCyOff;
    }

    // Exact `10d @ 0x009a..0x01d0` VBL IRQ updates
    const rawRoll = this.sphereRoll;
    const rollVbl = rawRoll & 0x7F;
    this.sphereRoll = (this.sphereRoll + this.sphereDroll) | 0;

    const rawU = this.sphereU;
    const rawV = this.sphereV;
    const uIdx = (rawU & 0xFFE) >> 1;
    const vIdx = (rawV & 0xFFE) >> 1;
    this.sphereU = (this.sphereU + this.sphereDu) | 0;
    this.sphereV = (this.sphereV + this.sphereDv) | 0;

    const sUVbl = sinQ8(uIdx);
    const sVVbl = sinQ8(vIdx);
    const efcVbl = 0x52AC + cyOffRaw * 176 + xRaw;

    if (!this.hasPrevLiveSurf) {
      this.prevRawRoll = rawRoll;
      this.curRawRoll = rawRoll;
      this.prevRawU = rawU;
      this.curRawU = rawU;
      this.prevRawV = rawV;
      this.curRawV = rawV;
      this.prevLiveEfc = efcVbl;
      this.curLiveEfc = efcVbl;
      this.hasPrevLiveSurf = true;
    } else {
      this.prevRawRoll = this.curRawRoll;
      this.curRawRoll = rawRoll;
      this.prevRawU = this.curRawU;
      this.curRawU = rawU;
      this.prevRawV = this.curRawV;
      this.curRawV = rawV;
      this.prevLiveEfc = this.curLiveEfc;
      this.curLiveEfc = efcVbl;
    }

    // 2-VBL double-buffered sphere surface render (`10d @ 0x0044..0x0088`) for 4:3 parity
    if (d5 === 0) {
      this.pendRoll = rollVbl; this.pendSu = sUVbl; this.pendSv = sVVbl; this.pendEfc = efcVbl;
      this.dispRoll = rollVbl; this.dispSu = sUVbl; this.dispSv = sVVbl; this.dispEfc = efcVbl;
    } else if ((d5 & 1) === 1) {
      this.dispRoll = this.pendRoll; this.dispSu = this.pendSu; this.dispSv = this.pendSv; this.dispEfc = this.pendEfc;
      this.pendRoll = rollVbl; this.pendSu = sUVbl; this.pendSv = sVVbl; this.pendEfc = efcVbl;
    }
  }

  _ensureSpherePalette(colorT, needBg43) {
    const banks = this.banks;
    if (colorT !== this.cachedColorT) {
      const bgLive = this.bgLive;
      for (let i = 0; i < 4; i++) {
        bgLive[i] = lerpAbgr(BLACK_ABGR, this.bg11bPal[i], colorT);
      }
      for (let bank = 0; bank < 8; bank++) {
        const bright = bank === 0 ? 0 : (128 - (7 - bank) * 18);
        const bOff = bank * 32;
        for (let c = 0; c < 32; c++) {
          const base = lerpAbgr(this.pal11bSilver[c], this.pal11bColor[c], colorT);
          const r = (abgrR(base) * bright) >>> 7;
          const g = (abgrG(base) * bright) >>> 7;
          const b = (abgrB(base) * bright) >>> 7;
          banks[bOff + c] = packAbgr(r, g, b);
        }
      }
      this.cachedColorT = colorT;
    }
    if (needBg43 && colorT !== this.cachedBg43ColorT) {
      // `10d @ 0x1074`: `DIWSTRT = $2b81` (1 scanline above standard PAL `$2c` -> shift up by 1 row).
      const bgLive = this.bgLive;
      const bgCache = this.bg11bCache;
      const bg11b = this.bg11b;
      for (let sy = 0; sy < SRC_H; sy++) {
        const srcY = sy + 1 < SRC_H ? sy + 1 : SRC_H - 1;
        const dstBase = sy * SRC_W;
        const srcBase = srcY * SRC_W;
        for (let sx = 0; sx < SRC_W; sx++) {
          bgCache[dstBase + sx] = bgLive[bg11b[srcBase + sx] & 3];
        }
      }
      this.cachedBg43ColorT = colorT;
    }
  }

  _ensureSphereSurface() {
    const rollCur = this.dispRoll;
    const sU = this.dispSu;
    const sV = this.dispSv;
    const efc = this.dispEfc;
    if (rollCur === this.cachedDispRoll && sU === this.cachedDispSu &&
        sV === this.cachedDispSv && efc === this.cachedDispEfc) {
      return;
    }
    this.cachedDispRoll = rollCur;
    this.cachedDispSu = sU;
    this.cachedDispSv = sV;
    this.cachedDispEfc = efc;

    const sphIdxCache = this.sphIdxCache;
    const sphMinX = this.sphMinX;
    const sphMaxX = this.sphMaxX;
    const flip180 = (rollCur & 64) === 0;
    const rot90 = (rollCur & 63) < 32;
    const angIdx = (rollCur & 31) * 16;
    const sinA = sinQ8(angIdx);
    const cosA = cosQ8(angIdx);

    const baseTex = rot90 ? 0 : 64 * 128;
    const d2Off = rot90
      ? ((64 - sV) & 127) + (sU << 7)
      : ((64 + sU) & 127) + (sV << 7);
    const texSrc = rot90 ? this.tex90 : this.tex11b;
    const sph11b = this.sph11b;
    const sphU16 = this.sphU16;
    const sphV16 = this.sphV16;
    const envPairs = this.envPairs;
    const envLen = envPairs.length;

    for (let sy = 0; sy < 208; sy++) {
      const xMin = sphMinX[sy];
      const xMax = sphMaxX[sy];
      if (xMin > xMax) continue;
      const srow = sy * 256;
      const cRow = sy * 208;
      const topHalf = sy < 104;
      const byTop = topHalf ? (sy >> 1) : (103 - (sy >> 1));
      const uvRow = byTop * 104;
      const useNeg = (!topHalf) !== flip180;

      for (let sx = xMin; sx <= xMax; sx++) {
        const shade = sph11b[srow + sx] & 7;
        if (shade === 0) {
          sphIdxCache[cRow + sx] = 0;
          continue;
        }
        const bxTop = topHalf ? (sx >> 1) : (103 - (sx >> 1));
        const uvU = sphU16[uvRow + bxTop];
        let tv = 0;
        let eb = 0;
        if (uvU !== -32768) {
          const uvV = sphV16[uvRow + bxTop];
          const uRot = (uvU * cosA - uvV * sinA) >> 16;
          const vRot = (uvU * sinA + uvV * cosA) >> 16;
          const uvLin = (vRot << 7) + uRot;
          const tidxI = useNeg
            ? baseTex + d2Off - 129 - uvLin
            : baseTex + d2Off + uvLin;
          tv = texSrc[tidxI & 16383] & 15;

          const eoff = (uvV >> 8) * 176 + (uvU >> 9);
          const eidx = topHalf ? (efc + eoff) : (efc - 177 - eoff);
          if (eidx >= 0 && eidx < envLen) {
            eb = (envPairs[eidx] >>> (1 - (sx & 1))) & 1;
          }
        }
        sphIdxCache[cRow + sx] = (shade << 5) | tv | (eb << 4);
      }
    }
    this._sphSurfGen = (this._sphSurfGen + 1) | 0;
  }

  /** Returns active background cache key `(colorT << 12) | wideLoW` for Part 11B. */
  getSphereBgStateKey() {
    return ((this.lastColorT & 0xFF) << 12) | (this.wideLoW | 0);
  }

  /**
   * Returns whole `208×208` RGBA sprite & smooth sub-pixel `(x, y)` position for
   * GPU overlay rendering during Phase B (`14/18 Celtic Swirl Ball`), or `null` otherwise.
   * @param {number} [alpha=0]
   */
  _renderLiveSpherePixels(rollF, uF, vF, efc, banks) {
    const rMod = ((rollF % 128) + 128) % 128;
    const flip180 = rMod < 64;
    const rot90 = (rMod % 64) < 32;
    const angRad = ((rMod % 32) * Math.PI) / 64;
    const sinA = Math.round(Math.sin(angRad) * 256);
    const cosA = Math.round(Math.cos(angRad) * 256);
    const sU = Math.round(Math.sin((uF * Math.PI) / 2048) * 256);
    const sV = Math.round(Math.sin((vF * Math.PI) / 2048) * 256);

    const baseTex = rot90 ? 0 : 64 * 128;
    const d2Off = rot90
      ? ((64 - sV) & 127) + (sU << 7)
      : ((64 + sU) & 127) + (sV << 7);
    const texSrc = rot90 ? this.tex90 : this.tex11b;
    const sph11b = this.sph11b;
    const sphU16 = this.sphU16;
    const sphV16 = this.sphV16;
    const envPairs = this.envPairs;
    const envLen = envPairs.length;
    const sphMinX = this.sphMinX;
    const sphMaxX = this.sphMaxX;
    const out = this.sphSpritePixels;

    for (let sy = 0; sy < 208; sy++) {
      const xMin = sphMinX[sy];
      const xMax = sphMaxX[sy];
      if (xMin > xMax) continue;
      const srow = sy * 256;
      const cRow = sy * 208;
      const topHalf = sy < 104;
      const byTop = topHalf ? (sy >> 1) : (103 - (sy >> 1));
      const uvRow = byTop * 104;
      const useNeg = (!topHalf) !== flip180;

      for (let sx = xMin; sx <= xMax; sx++) {
        const shade = sph11b[srow + sx] & 7;
        if (shade === 0) {
          out[cRow + sx] = 0;
          continue;
        }
        const bxTop = topHalf ? (sx >> 1) : (103 - (sx >> 1));
        const uvU = sphU16[uvRow + bxTop];
        let tv = 0;
        let eb = 0;
        if (uvU !== -32768) {
          const uvV = sphV16[uvRow + bxTop];
          const uRot = (uvU * cosA - uvV * sinA) >> 16;
          const vRot = (uvU * sinA + uvV * cosA) >> 16;
          const uvLin = (vRot << 7) + uRot;
          const tidxI = useNeg
            ? baseTex + d2Off - 129 - uvLin
            : baseTex + d2Off + uvLin;
          tv = texSrc[tidxI & 16383] & 15;

          const eoff = (uvV >> 8) * 176 + (uvU >> 9);
          const eidx = topHalf ? (efc + eoff) : (efc - 177 - eoff);
          if (eidx >= 0 && eidx < envLen) {
            eb = (envPairs[eidx] >>> (1 - (sx & 1))) & 1;
          }
        }
        out[cRow + sx] = banks[(shade << 5) | tv | (eb << 4)];
      }
    }
  }

  /**
   * Returns whole `208×208` RGBA sprite with true 60/120 Hz surface swirl rotation &
   * smooth sub-pixel `(x, y)` bounce during Phase B (`14/18 Celtic Swirl Ball`), or `null` otherwise.
   * @param {number} [alpha=0]
   */
  getSphereSprite(alpha = 0) {
    if (!this.isSpherePhase) return null;
    if (this.sphereDroppedOff && this.lastSphereCyOff >= 256 && (!this.hasPrevSpherePos || this.prevSphereCyOff >= 256)) {
      return null;
    }
    const a = (alpha > 0 && alpha < 1 && this.hasPrevSpherePos) ? alpha : 0;

    if (a > 0 && this.hasPrevLiveSurf) {
      const colorTF = Math.round(this.prevColorT + (this.lastColorT - this.prevColorT) * a);
      const banks = this.liveBanks;
      if (colorTF !== this._sphLiveColorT) {
        this._sphLiveColorT = colorTF;
        for (let bank = 0; bank < 8; bank++) {
          const bright = bank === 0 ? 0 : (128 - (7 - bank) * 18);
          const bOff = bank * 32;
          for (let c = 0; c < 32; c++) {
            const base = lerpAbgr(this.pal11bSilver[c], this.pal11bColor[c], colorTF);
            const r = (abgrR(base) * bright) >>> 7;
            const g = (abgrG(base) * bright) >>> 7;
            const b = (abgrB(base) * bright) >>> 7;
            banks[bOff + c] = packAbgr(r, g, b);
          }
        }
      }
      const rollF = this.prevRawRoll + (this.curRawRoll - this.prevRawRoll) * a;
      const uF = this.prevRawU + (this.curRawU - this.prevRawU) * a;
      const vF = this.prevRawV + (this.curRawV - this.prevRawV) * a;
      this._renderLiveSpherePixels(rollF, uF, vF, this.curLiveEfc, banks);
      this._sphUploadKey = (this._sphUploadKey + 1) | 0;
    } else if (this.hasPrevLiveSurf) {
      this._ensureSpherePalette(this.lastColorT, false);
      this._renderLiveSpherePixels(this.curRawRoll, this.curRawU, this.curRawV, this.curLiveEfc, this.banks);
      this._sphUploadKey = (this._sphUploadKey + 1) | 0;
    } else {
      this._ensureSpherePalette(this.lastColorT, false);
      this._ensureSphereSurface();
      if (this._sphSpriteSurfGen !== this._sphSurfGen || this._sphSpriteColorT !== this.lastColorT) {
        const sphMinX = this.sphMinX;
        const sphMaxX = this.sphMaxX;
        const sphIdxCache = this.sphIdxCache;
        const banks = this.banks;
        const out = this.sphSpritePixels;
        for (let sy = 0; sy < 208; sy++) {
          const x0 = sphMinX[sy];
          const x1 = sphMaxX[sy];
          if (x0 > x1) continue;
          const cRow = sy * 208;
          for (let sx = x0; sx <= x1; sx++) {
            const idx = sphIdxCache[cRow + sx];
            out[cRow + sx] = idx !== 0 ? banks[idx] : 0;
          }
        }
        this._sphSpriteSurfGen = this._sphSurfGen;
        this._sphSpriteColorT = this.lastColorT;
        this._sphUploadKey = (this._sphUploadKey + 1) | 0;
      }
    }

    const isWide = this.wideLoW > SRC_W;
    const loW = isWide ? this.wideLoW : SRC_W;
    let cx = this.lastSphereCxOff;
    if (isWide) {
      const halfSpan = (loW - 144) >>> 1;
      const curCxW = Math.abs((this.lastSphereD5 % (halfSpan * 2)) - halfSpan) * 2 - 32;
      cx = curCxW;
      if (a > 0) {
        const prevCxW = Math.abs((this.prevSphereD5 % (halfSpan * 2)) - halfSpan) * 2 - 32;
        cx = prevCxW + (curCxW - prevCxW) * a;
      }
    } else if (a > 0) {
      cx = this.prevSphereCxOff + (this.lastSphereCxOff - this.prevSphereCxOff) * a;
    }
    const cy = a > 0
      ? this.prevSphereCyOff + (this.lastSphereCyOff - this.prevSphereCyOff) * a
      : this.lastSphereCyOff;

    const spr = this._sphSprObj;
    spr.key = this._sphUploadKey;
    spr.x = cx;
    spr.y = cy;
    spr.loW = loW;
    return spr;
  }

  _stampSphereToBuf(dst, dstW, cxOff, cyOff) {
    const syStart = cyOff < 0 ? -cyOff : 0;
    const syEnd = cyOff + 208 > SRC_H ? SRC_H - cyOff : 208;
    const sphMinX = this.sphMinX;
    const sphMaxX = this.sphMaxX;
    const sphIdxCache = this.sphIdxCache;
    const banks = this.banks;
    for (let sy = syStart; sy < syEnd; sy++) {
      let x0 = sphMinX[sy];
      let x1 = sphMaxX[sy];
      if (x0 > x1) continue;
      if (x0 + cxOff < 0) x0 = -cxOff;
      if (x1 + cxOff >= dstW) x1 = dstW - 1 - cxOff;
      if (x0 > x1) continue;
      const dstBase = (sy + cyOff) * dstW + cxOff;
      const cRow = sy * 208;
      for (let sx = x0; sx <= x1; sx++) {
        const idx = sphIdxCache[cRow + sx];
        if (idx !== 0) dst[dstBase + sx] = banks[idx];
      }
    }
  }

  /** Pre-warms Part 11A room + Part 11B Celtic Swirl sphere (`tex90` and `tex11b` branches) without mutating playback state. */
  warmup(loW, padLo, scratchFb) {
    const isWide = loW > SRC_W;
    const dstW = isWide ? loW : SRC_W;
    if (isWide) {
      this._ensureWideRoomBg(loW, padLo);
      if (this.wideBufW !== loW || !this.wideCanvas) {
        this.wideBufW = loW;
        this.wideBg11b = getWideBg(this.bg11b, 'part11b', loW);
        this.wideBg11bCache = new Uint32Array(loW * SRC_H);
        this.wideCanvas = new Uint32Array(loW * SRC_H);
        this.cachedWideColorT = -1;
      }
    }
    this._ensureSpherePalette(0.5, !isWide);
    this.dispRoll = 0;
    this._ensureSphereSurface();
    this.dispRoll = 32;
    this._ensureSphereSurface();
    if (scratchFb && scratchFb.length >= dstW * SRC_H) {
      this.isSpherePhase = false;
      this.render(scratchFb, dstW, SRC_H, 0.5);
      this.isSpherePhase = true;
      this.render(scratchFb, dstW, SRC_H, 0.5);
      this.getSphereSprite(0.5);
    }
    this.reset();
  }

  render(outFb, width, height, alpha = 0) {
    const canvas = this.canvas;
    if (!this.isSpherePhase) {
      if (this.allScenesDone || this.sceneBlackVbls > 0) {
        outFb.fill(BLACK_ABGR, 0, width * height);
        return;
      }
      const wtLamp = resolveWideTarget(width, height, this.wideLoW);
      if (wtLamp) {
        this._renderWideLamp(outFb, width, wtLamp.loW, wtLamp.padLo, wtLamp.hires);
        return;
      }
      if (width === SRC_W && height === SRC_H) {
        outFb.fill(BLACK_ABGR, 0, 32 * SRC_W);
        outFb.set(canvas.subarray(0, 192 * SRC_W), 32 * SRC_W);
        outFb.fill(BLACK_ABGR, 224 * SRC_W, SRC_H * SRC_W);
        return;
      }
      // Exact 10c_part Copper window: 192-row viewport with 32px pure black letterbox top & bottom
      for (let dy = 0; dy < height; dy++) {
        const sy = ((dy * SRC_H) / height) | 0;
        const dstBase = dy * width;
        if (sy < 32 || sy >= 224) {
          outFb.fill(BLACK_ABGR, dstBase, dstBase + width);
          continue;
        }
        const srcBase = (sy - 32) * SRC_W;
        for (let dx = 0; dx < width; dx++) {
          const sx = ((dx * SRC_W) / width) | 0;
          outFb[dstBase + dx] = canvas[srcBase + sx];
        }
      }
      return;
    }

    const wt = resolveWideTarget(width, height, this.wideLoW);
    this._ensureSpherePalette(this.lastColorT, !wt);
    this._ensureSphereSurface();

    // Native arbitrary-aspect widescreen (`loW * 2 × 256` HIRES / `loW × 256` LoRes) for Part 11B:
    // Full loW×256 AI-outpainted burgundy spiral nebula + sphere bouncing cleanly off both edges!
    if (wt) {
      const loW = wt.loW;
      if (this.wideBufW !== loW || !this.wideCanvas) {
        this.wideBufW = loW;
        this.wideBg11b = getWideBg(this.bg11b, 'part11b', loW);
        this.wideBg11bCache = new Uint32Array(loW * SRC_H);
        this.wideCanvas = new Uint32Array(loW * SRC_H);
        this.cachedWideColorT = -1;
      }
      if (this.lastColorT !== this.cachedWideColorT) {
        const bgLive = this.bgLive;
        const wCache = this.wideBg11bCache;
        const wBg = this.wideBg11b;
        for (let sy = 0; sy < SRC_H; sy++) {
          const srcY = sy + 1 < SRC_H ? sy + 1 : SRC_H - 1;
          const dstBase = sy * loW;
          const srcBase = srcY * loW;
          for (let sx = 0; sx < loW; sx++) {
            wCache[dstBase + sx] = bgLive[wBg[srcBase + sx] & 3];
          }
        }
        this.cachedWideColorT = this.lastColorT;
      }

      // Exact arbitrary-width ping-pong bounce (`disk [32..176]` hits x=0 and x=loW at 2 px/VBL!)
      const halfSpan = (loW - 144) >>> 1;
      const a = (alpha > 0 && alpha < 1 && this.hasPrevSpherePos) ? alpha : 0;
      const curCxW = Math.abs((this.lastSphereD5 % (halfSpan * 2)) - halfSpan) * 2 - 32;
      let cxOffW = curCxW;
      let cyOff = this.lastSphereCyOff;
      if (a > 0) {
        const prevCxW = Math.abs((this.prevSphereD5 % (halfSpan * 2)) - halfSpan) * 2 - 32;
        cxOffW = Math.round(prevCxW + (curCxW - prevCxW) * a);
        cyOff = Math.round(this.prevSphereCyOff + (this.lastSphereCyOff - this.prevSphereCyOff) * a);
      }

      if (!wt.hires) {
        outFb.set(this.wideBg11bCache);
        if (!this.suppressSphereSprite) {
          this._stampSphereToBuf(outFb, loW, cxOffW, cyOff);
        }
      } else {
        const wCanvas = this.wideCanvas;
        wCanvas.set(this.wideBg11bCache);
        if (!this.suppressSphereSprite) {
          this._stampSphereToBuf(wCanvas, loW, cxOffW, cyOff);
        }
        for (let i = 0, d = 0; i < loW * SRC_H; i++, d += 2) {
          const px = wCanvas[i];
          outFb[d] = px;
          outFb[d + 1] = px;
        }
      }
      return;
    }

    const a = (alpha > 0 && alpha < 1 && this.hasPrevSpherePos) ? alpha : 0;
    const cxOff43 = a > 0
      ? Math.round(this.prevSphereCxOff + (this.lastSphereCxOff - this.prevSphereCxOff) * a)
      : this.lastSphereCxOff;
    const cyOff43 = a > 0
      ? Math.round(this.prevSphereCyOff + (this.lastSphereCyOff - this.prevSphereCyOff) * a)
      : this.lastSphereCyOff;

    if (width === SRC_W && height === SRC_H) {
      outFb.set(this.bg11bCache);
      if (!this.suppressSphereSprite) {
        this._stampSphereToBuf(outFb, SRC_W, cxOff43, cyOff43);
      }
      return;
    }

    canvas.set(this.bg11bCache);
    if (!this.suppressSphereSprite) {
      this._stampSphereToBuf(canvas, SRC_W, cxOff43, cyOff43);
    }

    if (width === 640 && height === SRC_H) {
      for (let y = 0; y < SRC_H; y++) {
        const srcBase = y * SRC_W;
        const dstBase = y * 640;
        for (let sx = 0; sx < SRC_W; sx++) {
          const c = canvas[srcBase + sx];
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
        outFb[dstBase + dx] = canvas[srcBase + sx];
      }
    }
  }
}
