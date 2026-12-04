/**
 * ============================================================================
 * Nexus 7 — Part 08: "SHADE CLUSTER" + "USE YOUR PERCEPTION"
 * (`08_part_08842c.bin` + `12_part_0a1f34.bin @ 0x0132`, sync `$0F:00` – `$13:15`)
 * ============================================================================
 *
 * CODER FOLKLORE — 3-BIT PACKED 3D RANDOM WALKS & CROSS-PART PRECOMPUTATION
 * ----------------------------------------------------------------------------
 * Part 8 hides one of the neatest data-structure tricks in the entire demo —
 * and a sneaky cross-part memory handoff that almost fooled us during reverse
 * engineering!
 *
 *   1. **Phase A (`$0F:00` – `$12:31` — "SHADE CLUSTER")**:
 *      - **Cross-Part Precomputation (`12_part @ 0x0132`)**: While you were
 *        watching Part 7's volumetric beam sphere, `12_part` was secretly using
 *        a 5-word 68020 `addx` PRNG (seed `0x9881..0x2004`) to generate a
 *        **58,490-step 3D random walk** bounded inside a sphere of radius 45
 *        (`r² < 2025`), packing **10 consecutive 3-bit cardinal steps into every
 *        32-bit longword** (`5,849` longs = only `23 KB` of RAM for 58,490 3D
 *        points!!).
 *      - **Zero-Multiply Incremental 3D Dot Projection (`0x03fe..0x04ec`)**:
 *        Why store 3-bit `±X, ±Y, ±Z` steps instead of `(x, y, z)` coordinates?
 *        Because in orthographic projection, taking ONE step along `+X` literally
 *        adds the precomputed Q16.16 screen vector `(dxX, dyX)` to `(screenX,
 *        screenY)` — **ZERO multiplies per 3D point**, letting a 14 MHz 68EC020
 *        plot up to `7,500` additive glowing shadebob dots per frame into a
 *        `96×96` buffer (displayed 2×2 via Copper scanline doubling + `BPLCON1`)!
 *      - Every 456 VBLs (`0x0a92..0x0b02`) the entire glowing cluster drops
 *        quadratically off the bottom edge and rises anew in the next of 4 lush
 *        32-color AGA palettes.
 *   2. **Phase B (`$12:32` – `$13:15` — "USE YOUR PERCEPTION")**:
 *      Switches into a dramatic midnight interlude: 11 zooming 3D jagged
 *      electric-blue lightning bolts (`0x0eda..0x11f2`) crackle toward the
 *      viewer while 6 lines of razor-sharp proportional HIRES typography
 *      (`08_part + 0x6628`: *"use your perception to penetrate the void of your
 *      mind"*) materialize in lockstep with the beats.
 */

import { packAbgr, abgrR, abgrG, abgrB, divTrunc, readU16LE, readU32LE } from './fixed.js';
import { resolveWideTarget } from './wide_bg_wings.js';

export const SRC_W = 320;
export const HIRES_W = 640;
export const SRC_H = 256;
const CLUSTER_N = 96;
const WALK_WORDS = 5849;
const MAX_ACTIVE_DOTS = 7500;
const SIN4K_LEN = 4096;
const NUM_BOLTS = 11;

const PB_ALPHA = 'acdefhimnoprstuvy';
const PB_LINES = [
  'use your',
  'perception',
  'to penetrate',
  'the void',
  'of your',
  'mind',
];

const PB_BLUE_PAL = new Uint32Array([
  packAbgr(0x00, 0x00, 0x00), packAbgr(0x00, 0x00, 0x11),
  packAbgr(0x00, 0x00, 0x33), packAbgr(0x00, 0x00, 0x55),
  packAbgr(0x00, 0x00, 0x77), packAbgr(0x00, 0x11, 0xAA),
  packAbgr(0x22, 0x33, 0xCC), packAbgr(0x44, 0x55, 0xFF),
]);

const PB_TEXT_PAL = new Uint32Array([
  packAbgr(0x00, 0x00, 0x00), packAbgr(0xEB, 0xEB, 0xEB),
  packAbgr(0x8F, 0x8F, 0x8F), packAbgr(0xFF, 0xFF, 0xFF),
]);

const WHITE_ABGR = packAbgr(255, 255, 255);
const BLACK_ABGR = packAbgr(0, 0, 0);
const CAP_COL1 = packAbgr(0xEB, 0xEB, 0xEB);
const CAP_COL2 = packAbgr(0x8F, 0x8F, 0x8F);

const BOWTIE_PAT = [
  [16, -12,  7,  4],
  [18,  14, 10, -5],
  [14, -22,  9,  6],
  [20,   8,  8, -4],
  [16, -14, 11,  5],
  [18,  18,  7, -6],
  [15, -26, 10,  4],
  [22,   6,  8, -3],
  [16, -16,  9,  5],
  [18,  12,  8, -5],
  [15, -18, 10,  4],
  [20,  10,  7, -4],
  [17, -14,  9,  5],
  [19,  16,  8, -5],
];

function fillMaskTri(mask, w, h, x0, y0, x1, y1, x2, y2) {
  let t;
  if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
  if (y1 > y2) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; }
  if (y0 > y1) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
  if (y2 === y0) return;
  const ys = Math.max(0, Math.ceil(y0));
  const ye = Math.min(h - 1, Math.floor(y2));
  const totalH = y2 - y0;
  for (let y = ys; y <= ye; y++) {
    const xa = x0 + (x2 - x0) * ((y - y0) / totalH);
    let xb;
    if (y < y1 && y1 !== y0) xb = x0 + (x1 - x0) * ((y - y0) / (y1 - y0));
    else if (y2 !== y1) xb = x1 + (x2 - x1) * ((y - y1) / (y2 - y1));
    else xb = x1;
    const lx = Math.max(0, Math.ceil(xa < xb ? xa : xb));
    const rx = Math.min(w - 1, Math.floor(xa > xb ? xa : xb));
    const row = y * w;
    for (let x = lx; x <= rx; x++) mask[row + x] = 1;
  }
}

function drawBowtieRibbon(mask, w, h, ax, ay, bx, by, edges) {
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const nx = e[0], ny = e[1], mx = e[2], my = e[3];
    const r1x = mx - ax, r1y = my - ay;
    const r2x = nx - bx, r2y = ny - by;
    const denom = r1x * r2y - r1y * r2x;
    if (Math.abs(denom) > 1e-6) {
      const t = ((bx - ax) * r2y - (by - ay) * r2x) / denom;
      if (t > 0.05 && t < 0.95) {
        const px = ax + t * r1x;
        const py = ay + t * r1y;
        fillMaskTri(mask, w, h, ax, ay, bx, by, px, py);
        fillMaskTri(mask, w, h, px, py, nx, ny, mx, my);
      } else {
        fillMaskTri(mask, w, h, ax, ay, bx, by, nx, ny);
        fillMaskTri(mask, w, h, bx, by, nx, ny, mx, my);
      }
    }
    ax = nx; ay = ny;
    bx = mx; by = my;
  }
}

function fadeFromWhiteAbgr(targetAbgr, step) {
  if (step >= 16) return targetAbgr;
  const inv = 16 - step;
  const r = (255 * inv + abgrR(targetAbgr) * step) >>> 4;
  const g = (255 * inv + abgrG(targetAbgr) * step) >>> 4;
  const b = (255 * inv + abgrB(targetAbgr) * step) >>> 4;
  return packAbgr(r, g, b);
}

export class Part08Void {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.bgRaw = assets['part08_bg.bin'];
    this.capRaw = assets['part08_caption.bin'];
    this.pbFontRaw = assets['part08_phaseb_font.bin'];

    const palRaw = assets['part08_palettes.bin'];
    this.palettes = [];
    for (let p = 0; p < 4; p++) {
      const arr = new Uint32Array(32);
      for (let i = 0; i < 32; i++) {
        const rgb = readU32LE(palRaw, (p * 32 + i) * 4);
        arr[i] = packAbgr((rgb >>> 16) & 0xFF, (rgb >>> 8) & 0xFF, rgb & 0xFF);
      }
      this.palettes.push(arr);
    }
    this.bgPal = new Uint32Array(4);
    for (let i = 0; i < 4; i++) {
      const rgb = readU32LE(palRaw, (128 + i) * 4);
      this.bgPal[i] = packAbgr((rgb >>> 16) & 0xFF, (rgb >>> 8) & 0xFF, rgb & 0xFF);
    }

    const wRaw = assets['part08_phaseb_widths.bin'];
    this.pbDrawW = new Uint16Array(17);
    this.pbAdvW = new Uint16Array(17);
    for (let i = 0; i < 17; i++) {
      this.pbDrawW[i] = readU16LE(wRaw, i * 4);
      this.pbAdvW[i] = readU16LE(wRaw, i * 4 + 2);
    }

    // Exact 5,120-entry Q16.16 sine/cosine table (`08_part @ 0x1628`)
    this.sin4k = new Int32Array(SIN4K_LEN + 1024);
    for (let i = 0; i < SIN4K_LEN + 1024; i++) {
      const rad = (i + 0.5) * (2.0 * Math.PI / SIN4K_LEN);
      this.sin4k[i] = Math.round(Math.sin(rad) * 65536.0) | 0;
    }

    this.walkPacked = new Uint32Array(WALK_WORDS);
    this._generateExact3DWalk();

    this.density = new Uint8Array(CLUSTER_N * CLUSTER_N);
    this.pbTextLayer = new Uint8Array(HIRES_W * SRC_H);
    this.pbBoltsFb = new Uint8Array(SRC_W * SRC_H);
    this.wideLoW = 0;
    this.wideBgW = 0;
    this.wideBg = null;
    this.wideBoltsW = 0;
    this.wideBoltsFb = null;
    this.bgLive = new Uint32Array(4);
    this.pbPrng = new Uint16Array(3);
    this.bolts = [];
    for (let bi = 0; bi < NUM_BOLTS; bi++) {
      this.bolts.push({ head: 0, z: 0, px: new Int16Array(8), py: new Int16Array(8) });
    }

    for (let li = 0; li < PB_LINES.length; li++) {
      this._stampPhaseBLine(PB_LINES[li], 56 + li * 24);
    }

    this.reset();
  }

  /** Exact `12_part_0a1f34.bin @ 0x0132..0x0258` 5-word addx PRNG 3D random walk. */
  _generateExact3DWalk() {
    let r0 = 0x9881, r1 = 0xDBE2, r2 = 0xABE8, r3 = 0xE063, r4 = 0x2004;
    let x = 0, y = 0, z = 0;
    const wp = this.walkPacked;

    for (let wi = 0; wi < WALK_WORDS; wi++) {
      let packed = 0;
      let stepI = 0;
      while (stepI < 10) {
        let s = r1 + r0; r1 = s & 0xFFFF; let c = s >>> 16;
        s = r2 + r1 + c; r2 = s & 0xFFFF; c = s >>> 16;
        s = r3 + r2 + c; r3 = s & 0xFFFF; c = s >>> 16;
        s = r4 + r3 + c; r4 = s & 0xFFFF; c = s >>> 16;
        s = r0 + r4 + c; r0 = s & 0xFFFF;

        const dir = r4 & 7;
        if (dir > 5) continue;

        let nx = x, ny = y, nz = z;
        if (dir === 0) nx--;
        else if (dir === 1) nx++;
        else if (dir === 2) ny--;
        else if (dir === 3) ny++;
        else if (dir === 4) nz--;
        else nz++;
        if (nx * nx + ny * ny + nz * nz >= 2025) continue;

        x = nx; y = ny; z = nz;
        packed = ((packed << 3) | ((dir + 1) << 1)) >>> 0;
        stepI++;
      }
      wp[wi] = packed >>> 1;
    }
  }

  _stampPhaseBLine(line, baseY) {
    let totalW = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === ' ') totalW += 18;
      else {
        const ci = PB_ALPHA.indexOf(ch);
        if (ci >= 0) totalW += this.pbAdvW[ci] + 4;
      }
    }
    if (totalW >= 4) totalW -= 4;

    let penX = HIRES_W > totalW ? ((HIRES_W - totalW) >> 1) : 0;
    const font = this.pbFontRaw;
    const layer = this.pbTextLayer;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === ' ') { penX += 18; continue; }
      const ci = PB_ALPHA.indexOf(ch);
      if (ci < 0) continue;
      const dw = Math.min(32, this.pbDrawW[ci]);
      for (let gy = 0; gy < 15; gy++) {
        const dy = baseY + gy;
        if (dy >= SRC_H) break;
        const dstBase = dy * HIRES_W;
        const gBase = (ci * 15 + gy) * 32;
        for (let gx = 0; gx < dw; gx++) {
          const v = font[gBase + gx];
          if (v !== 0 && penX + gx < HIRES_W) {
            layer[dstBase + penX + gx] = v;
          }
        }
      }
      penX += this.pbAdvW[ci] + 4;
    }
  }

  _nextPbRand() {
    const p = this.pbPrng;
    let d0 = p[0], d1 = p[1], d2 = p[2];
    d1 += d0; const c1 = d1 >>> 16; d1 &= 0xFFFF;
    d2 += d1 + c1; const c2 = d2 >>> 16; d2 &= 0xFFFF;
    d0 = (d0 + d2 + c2) & 0xFFFF;
    p[0] = d0; p[1] = d1; p[2] = d2;
    return p;
  }

  _initBolts() {
    this.pbPrng[0] = 0x2D81;
    this.pbPrng[1] = 0xF302;
    this.pbPrng[2] = 0xDD82;
    let zInit = 0x40;
    for (let bi = 0; bi < NUM_BOLTS; bi++) {
      const b = this.bolts[bi];
      b.head = 0;
      b.z = zInit--;
      const r0 = this._nextPbRand();
      let x = (r0[0] & 0xFF) - 0x80;
      let y = (r0[1] & 0xFF) - 0x80;
      b.px[0] = x;
      b.py[0] = y;
      for (let k = 1; k < 8; k++) {
        const rk = this._nextPbRand();
        x += (rk[0] & 0x0F) - 8;
        y += (rk[1] & 0x0F) - 8;
        b.px[k] = x;
        b.py[k] = y;
      }
    }
  }

  reset() {
    this.vbl = 0;
    this.angX = 0;
    this.angY = 0;
    this.angZ = 0;
    this.activeDots = 0;
    this.walkWordIdx = 0;
    this.headX = 0;
    this.headY = 0;
    this.headZ = 0;
    this.palIdx = 0;
    this.dropSwapped = false;
    this.clusterY0 = 49;
    this.prevAngX = 0;
    this.prevAngY = 0;
    this.prevAngZ = 0;
    this.prevClusterY0 = 49;
    this.hasPrevVoid = false;
    this.walkInterpActive = false;
    this.inPhaseB = false;
    this.pbRevealedLines = 0;
    this.pbHidden = false;
    this.pbVbl = 0;
    this.density.fill(0);
    this.pbBoltsFb.fill(0);
    this._initBolts();
  }

  _ensureWideBg(loW) {
    if (this.wideBg && this.wideBgW === loW) return;
    this.wideBgW = loW;
    const pad = (loW - SRC_W) >>> 1;
    const raw = this.bgRaw;
    const blue = new Uint8Array(loW * SRC_H);
    for (let y = 0; y < SRC_H; y++) {
      const sRow = y * SRC_W;
      const dRow = y * loW + pad;
      for (let x = 0; x < SRC_W; x++) {
        if (raw[sRow + x] === 1) blue[dRow + x] = 1;
      }
    }

    const rEdges = [];
    const lEdges = [];
    let cx = 0.0, cy = 72.0;
    let idx = 0;
    while (cx < pad + 48) {
      const p = BOWTIE_PAT[idx % BOWTIE_PAT.length];
      cx += p[0];
      cy += p[1] - 2.2;
      const tx = cx + p[3], ty = cy - p[2];
      const bx = cx - p[3], by = cy + p[2];
      rEdges.push([pad + 319 + tx, ty, pad + 319 + bx, by]);
      lEdges.push([pad + 1 - bx, 255 - by + 3, pad + 1 - tx, 255 - ty + 3]);
      idx++;
    }
    drawBowtieRibbon(blue, loW, SRC_H, pad + 319, 66, pad + 319, 78, rEdges);
    drawBowtieRibbon(blue, loW, SRC_H, pad + 1, 180, pad + 1, 192, lEdges);

    // Exact Andromeda (-1, -1) two-bitplane emboss (`!blue && nbr(+1,+1) == blue -> 3`)
    const out = new Uint8Array(loW * SRC_H);
    for (let y = 0; y < SRC_H; y++) {
      const row = y * loW;
      const orow = y * SRC_W;
      for (let x = 0; x < loW; x++) {
        const ox = x - pad;
        if (ox >= 1 && ox < SRC_W) {
          out[row + x] = raw[orow + ox];
        } else if (blue[row + x]) {
          out[row + x] = 1;
        } else if (x + 1 < loW && y + 1 < SRC_H && blue[(y + 1) * loW + (x + 1)]) {
          out[row + x] = 3;
        } else {
          out[row + x] = 2;
        }
      }
    }
    this.wideBg = out;
    if (!this.wideBoltsFb || this.wideBoltsW !== loW) {
      this.wideBoltsW = loW;
      this.wideBoltsFb = new Uint8Array(loW * SRC_H);
    }
  }

  /**
   * Pre-warms Part 08 Phase A ("SHADE CLUSTER") and Phase B ("USE YOUR PERCEPTION")
   * buffers and JIT hot paths cleanly during pre-playback idle time.
   */
  warmup(loW, hires, scratchFb) {
    const isWide = loW > SRC_W;
    const dstW = isWide ? (hires ? (loW << 1) : loW) : (hires ? HIRES_W : SRC_W);
    if (isWide) {
      this.wideLoW = loW;
      this._ensureWideBg(loW);
    }
    if (scratchFb && scratchFb.length >= dstW * SRC_H) {
      this.activeDots = 7500;
      this._projectWalk(0x1234, 0x5678, 0x9ABC);
      this.render(scratchFb, dstW, SRC_H, 0.5);
      this.inPhaseB = true;
      this.pbHidden = false;
      this.pbRevealedLines = 6;
      this.bolts[0].z = 12;
      this._stepPhaseB(0x1301);
      this.render(scratchFb, dstW, SRC_H, 0.5);
      this.pbHidden = true;
      this.pbRevealedLines = 0;
      this.render(scratchFb, dstW, SRC_H, 0.0);
    }
    this.reset();
  }

  _drawBoltLineW(fb, fbW, x0, y0, x1, y1, shade) {
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    const maxSteps = fbW + SRC_H;
    for (let steps = 0; steps < maxSteps; steps++) {
      if (x0 >= 0 && x0 < fbW && y0 >= 0 && y0 < SRC_H) {
        fb[y0 * fbW + x0] |= shade;
      }
      if (x0 === x1 && y0 === y1) break;
      const e2 = err * 2;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  /** Liang-Barsky clips segment `(x0, y0)-(x1, y1)` against `[0..fbW-1] x [0..SRC_H-1]` and rasterizes without heap allocations. */
  _clipDrawBoltW(fb, fbW, x0, y0, x1, y1, shade) {
    const maxX = fbW - 1;
    const maxY = SRC_H - 1;
    const dx = x1 - x0;
    const dy = y1 - y0;
    let t0 = 0;
    let t1 = 1;
    let r;
    if (dx === 0) {
      if (x0 < 0 || maxX - x0 < 0) return;
    } else if (dx > 0) {
      r = -x0 / -dx; if (r > t1) return; if (r > t0) t0 = r;
      r = (maxX - x0) / dx; if (r < t0) return; if (r < t1) t1 = r;
    } else {
      r = -x0 / -dx; if (r < t0) return; if (r < t1) t1 = r;
      r = (maxX - x0) / dx; if (r > t1) return; if (r > t0) t0 = r;
    }
    if (dy === 0) {
      if (y0 < 0 || maxY - y0 < 0) return;
    } else if (dy > 0) {
      r = -y0 / -dy; if (r > t1) return; if (r > t0) t0 = r;
      r = (maxY - y0) / dy; if (r < t0) return; if (r < t1) t1 = r;
    } else {
      r = -y0 / -dy; if (r < t0) return; if (r < t1) t1 = r;
      r = (maxY - y0) / dy; if (r > t1) return; if (r > t0) t0 = r;
    }
    const cx0 = Math.round(x0 + t0 * dx);
    const cy0 = Math.round(y0 + t0 * dy);
    const cx1 = Math.round(x0 + t1 * dx);
    const cy1 = Math.round(y0 + t1 * dy);
    this._drawBoltLineW(fb, fbW, cx0, cy0, cx1, cy1, shade);
  }

  _drawBoltLine(x0, y0, x1, y1, shade) {
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    const fb = this.pbBoltsFb;
    for (let steps = 0; steps < 400; steps++) {
      if (x0 >= 0 && x0 < SRC_W && y0 >= 0 && y0 < SRC_H) {
        fb[y0 * SRC_W + x0] |= shade;
      }
      if (x0 === x1 && y0 === y1) break;
      const e2 = err * 2;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  _advanceWalkHead() {
    let x = this.headX, y = this.headY, z = this.headZ;
    const wp = this.walkPacked;
    for (let k = 0; k < 3; k++) {
      const wi = this.walkWordIdx + k;
      if (wi >= WALK_WORDS) break;
      let w = wp[wi];
      while (true) {
        const step = w & 7;
        if (step === 0) break;
        w >>>= 3;
        if (step === 1) x--;
        else if (step === 2) x++;
        else if (step === 3) y--;
        else if (step === 4) y++;
        else if (step === 5) z--;
        else if (step === 6) z++;
      }
    }
    this.headX = x;
    this.headY = y;
    this.headZ = z;
    if (this.walkWordIdx + 3 < WALK_WORDS) {
      this.walkWordIdx += 3;
    }
  }

  stepVbl(syncWord) {
    if (syncWord >= 0x1232) {
      this.inPhaseB = true;
    }
    if (this.inPhaseB) {
      this._stepPhaseB(syncWord);
      return;
    }

    const oldAngX = this.angX;
    const oldAngY = this.angY;
    const oldAngZ = this.angZ;
    const oldClusterY0 = this.clusterY0;

    this.vbl++;
    this.angX = (this.angX + 0x13) & 0xFFFF;
    this.angY = (this.angY + 0x48) & 0xFFFF;
    this.angZ = (this.angZ + 0x0A) & 0xFFFF;

    this._advanceWalkHead();

    // Exact 456-VBL quadratic drop off bottom (`08_part @ 0x0a92..0x0b02`)
    const localT = this.vbl % 456;
    const dt = localT > 410 ? localT - 410 : 0;
    const drop = ((dt * dt * 0x133) / 0x844) | 0;
    const yStartHw = Math.min(0x12C, 0x5D + drop);
    this.clusterY0 = yStartHw - 0x2C;

    if (!this.hasPrevVoid || this.vbl === 1 || this.clusterY0 < oldClusterY0) {
      this.prevAngX = this.angX;
      this.prevAngY = this.angY;
      this.prevAngZ = this.angZ;
      this.prevClusterY0 = this.clusterY0;
      this.hasPrevVoid = true;
    } else {
      this.prevAngX = oldAngX;
      this.prevAngY = oldAngY;
      this.prevAngZ = oldAngZ;
      this.prevClusterY0 = oldClusterY0;
    }

    if (yStartHw === 0x12C && !this.dropSwapped) {
      this.activeDots = 0;
      this.palIdx = (this.palIdx + 1) & 3;
      this.dropSwapped = true;
    } else if (yStartHw === 0x5D) {
      this.dropSwapped = false;
    }

    if (this.activeDots < MAX_ACTIVE_DOTS) {
      this.activeDots = Math.min(MAX_ACTIVE_DOTS, this.activeDots + 100);
    }

    this.walkInterpActive = false;
    this._projectWalk(this.angX, this.angY, this.angZ);
  }

  _projectWalk(angX, angY, angZ) {
    const density = this.density;
    density.fill(0);

    // Exact zero-multiply trig-identity 3D projection (`08_part @ 0x03fe..0x04ec`)
    const mask = SIN4K_LEN - 1;
    const ax = (angX >>> 2) & mask;
    const ay = (angY >>> 2) & mask;
    const az = (angZ >>> 2) & mask;

    const a3 = (ax - ay) & mask;
    const a4 = (ax + az) & mask;
    const a5 = (ax - az) & mask;
    const d1 = (ay - az) & mask;
    const d2 = (ay + az) & mask;
    const d3 = (a3 + az) & mask;
    const d4 = (a4 + ay) & mask;
    const d5 = (a5 + ay) & mask;
    const d6 = (a3 - az) & mask;

    const s4 = this.sin4k;
    const vxX = (s4[1024 + d2] + s4[1024 + d1]) >> 1;
    const vxY = (s4[d1] - s4[d2]) >> 1;
    const vyX = (((s4[1024 + d4] + s4[1024 + d5] - s4[1024 + d3] - s4[1024 + d6]) >> 1) + s4[a4] - s4[a5]) >> 1;
    const vyY = (((s4[d5] + s4[d3] - s4[d4] - s4[d6]) >> 1) + s4[1024 + a4] + s4[1024 + a5]) >> 1;
    const vzX = (((s4[d4] + s4[d5] - s4[d3] - s4[d6]) >> 1) + s4[1024 + a5] - s4[1024 + a4]) >> 1;
    const vzY = (((s4[1024 + d4] - s4[1024 + d5] - s4[1024 + d3] + s4[1024 + d6]) >> 1) + s4[a4] + s4[a5]) >> 1;

    let pxFp = (Math.imul(this.headX, vxX) + Math.imul(this.headY, vyX) + Math.imul(this.headZ, vzX) + 0x00300000) | 0;
    let pyFp = (Math.imul(this.headX, vxY) + Math.imul(this.headY, vyY) + Math.imul(this.headZ, vzY) + 0x00310000) | 0;

    const nWords = (this.activeDots / 10) | 0;
    const wp = this.walkPacked;
    for (let k = 0; k < nWords; k++) {
      const wi = this.walkWordIdx + k;
      if (wi >= WALK_WORDS) break;
      let w = wp[wi];
      while (true) {
        const step = w & 7;
        if (step === 0) break;
        w >>>= 3;
        if (step === 1) { pxFp = (pxFp - vxX) | 0; pyFp = (pyFp - vxY) | 0; }
        else if (step === 2) { pxFp = (pxFp + vxX) | 0; pyFp = (pyFp + vxY) | 0; }
        else if (step === 3) { pxFp = (pxFp - vyX) | 0; pyFp = (pyFp - vyY) | 0; }
        else if (step === 4) { pxFp = (pxFp + vyX) | 0; pyFp = (pyFp + vyY) | 0; }
        else if (step === 5) { pxFp = (pxFp - vzX) | 0; pyFp = (pyFp - vzY) | 0; }
        else if (step === 6) { pxFp = (pxFp + vzX) | 0; pyFp = (pyFp + vzY) | 0; }
        else continue;

        const gx = pxFp >> 16;
        const gy = pyFp >> 16;
        if (gx >= 0 && gx < CLUSTER_N && gy >= 0 && gy < CLUSTER_N) {
          const off = gy * CLUSTER_N + gx;
          if (density[off] < 255) density[off]++;
        }
      }
    }
  }

  _stepPhaseB(syncWord) {
    this.pbVbl++;
    if (syncWord >= 0x1305) {
      this.pbHidden = true;
      this.pbRevealedLines = 0;
    } else {
      this.pbHidden = false;
      let lines = 0;
      if (syncWord >= 0x1239) lines = 1;
      if (syncWord >= 0x123A) lines = 2;
      if (syncWord >= 0x123C) lines = 3;
      if (syncWord >= 0x123E) lines = 4;
      if (syncWord >= 0x123F) lines = 5;
      if (syncWord >= 0x1301) lines = 6;
      this.pbRevealedLines = lines;
    }

    this.pbBoltsFb.fill(0);
    const isWide = this.wideLoW > SRC_W;
    const clipW = isWide ? this.wideLoW : SRC_W;
    const halfW = clipW >>> 1;
    const maxClipX = isWide ? clipW : 316;
    const maxClipY = isWide ? SRC_H : 255;

    for (let bi = 0; bi < NUM_BOLTS; bi++) {
      const b = this.bolts[bi];
      let idx = b.head;
      const stopIdx = (b.head + 7) & 7;
      let z = b.z;
      let segCol = 0;
      let hitClip = false;

      while (idx !== stopIdx) {
        const xA = b.px[idx], yA = b.py[idx];
        idx = (idx + 1) & 7;
        const xB = b.px[idx], yB = b.py[idx];

        if (z <= 11) { hitClip = true; break; }
        const sx0 = halfW + divTrunc(xA << 6, z);
        const sy0 = 128 + divTrunc(yA << 6, z);
        z -= 11;
        if (z <= 0) { hitClip = true; break; }
        const sx1 = halfW + divTrunc(xB << 6, z);
        const sy1 = 128 + divTrunc(yB << 6, z);

        if (sx0 < 0 || sx0 >= maxClipX || sx1 < 0 || sx1 >= maxClipX ||
            sy0 < 0 || sy0 >= maxClipY || sy1 < 0 || sy1 >= maxClipY) {
          hitClip = true;
          break;
        }
        if (!isWide) {
          segCol++;
          this._drawBoltLine(sx0, sy0, sx1, sy1, segCol < 7 ? segCol : 7);
        }
      }

      if (hitClip && !this.pbHidden) {
        const oldHead = b.head;
        const newHead = (oldHead + 7) & 7;
        b.head = newHead;
        b.z += 11;

        const r = this._nextPbRand();
        const jitter = r[2] & 1;
        let nx = b.px[oldHead] + ((r[0] & 0x3F) - 0x20) + jitter;
        let ny = b.py[oldHead] + ((r[1] & 0x3F) - 0x20) + jitter;
        if (nx < -150) nx += 32;
        if (nx > 150) nx -= 32;
        if (ny < -150) ny += 32;
        if (ny > 150) ny -= 32;
        b.px[newHead] = nx;
        b.py[newHead] = ny;
      }
      b.z -= 3;
    }
  }

  render(outFb, width, height, alpha = 0) {
    if (this.inPhaseB) {
      this._renderPhaseB(outFb, width, height, alpha);
      return;
    }

    const a = (alpha > 0 && alpha < 1 && this.hasPrevVoid) ? alpha : 0;
    if (a > 0) {
      const dax = ((this.angX - this.prevAngX) << 16) >> 16;
      const day = ((this.angY - this.prevAngY) << 16) >> 16;
      const daz = ((this.angZ - this.prevAngZ) << 16) >> 16;
      this._projectWalk(
        (this.prevAngX + Math.round(dax * a)) & 0xFFFF,
        (this.prevAngY + Math.round(day * a)) & 0xFFFF,
        (this.prevAngZ + Math.round(daz * a)) & 0xFFFF
      );
      this.walkInterpActive = true;
    } else if (this.walkInterpActive) {
      this.walkInterpActive = false;
      this._projectWalk(this.angX, this.angY, this.angZ);
    }

    const fadeStep = this.vbl < 16 ? this.vbl : 16;
    const pal = this.palettes[this.palIdx];
    const bgLive = this.bgLive;
    for (let i = 0; i < 4; i++) bgLive[i] = fadeFromWhiteAbgr(this.bgPal[i], fadeStep);

    const vblF = a > 0 && this.vbl > 0 ? (this.vbl - 1 + a) : this.vbl;
    const slideRem = vblF < 350 ? Math.max(0, 350 - vblF) : 0;
    const capXSlide = a > 0
      ? Math.min(344, Math.round((slideRem * slideRem) / 16))
      : Math.min(344, (slideRem * slideRem) >>> 4);
    const clY0 = a > 0
      ? Math.round(this.prevClusterY0 + (this.clusterY0 - this.prevClusterY0) * a)
      : this.clusterY0;
    const capRaw = this.capRaw;
    const density = this.density;

    // Native arbitrary-aspect widescreen (`loW * 2 × 256` HIRES / `loW × 256` LoRes)
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      const padLo = wt.padLo;
      this._ensureWideBg(loW);
      const wBg = this.wideBg;
      const clX0 = 66 + padLo;
      const hires = wt.hires;

      for (let sy = 0; sy < SRC_H; sy++) {
        const rowOff = sy * loW;
        const dstBase = sy * width;
        const inCap = sy >= 13 && sy < 43;
        const capY = inCap ? (sy - 13) * 352 : 0;
        const inClY = sy >= clY0 && sy < clY0 + CLUSTER_N * 2;
        const clRow = inClY ? (((sy - clY0) >> 1) * CLUSTER_N) : 0;

        if (hires) {
          for (let sx = 0, d = dstBase; sx < loW; sx++, d += 2) {
            let col = bgLive[wBg[rowOff + sx] & 3];
            if (inClY && sx >= clX0 && sx < clX0 + CLUSTER_N * 2) {
              const dv = density[clRow + ((sx - clX0) >> 1)];
              if (dv > 0) {
                const rawC = dv >= 32 ? WHITE_ABGR : pal[dv];
                col = fadeStep < 16 ? fadeFromWhiteAbgr(rawC, fadeStep) : rawC;
              }
            }
            outFb[d] = col;
            outFb[d + 1] = col;
          }
          if (inCap) {
            const xEnd = Math.min(width, 352 - capXSlide);
            for (let hx = 0; hx < xEnd; hx++) {
              const cv = capRaw[capY + hx + capXSlide];
              if (cv === 1) outFb[dstBase + hx] = CAP_COL1;
              else if (cv === 2) outFb[dstBase + hx] = CAP_COL2;
              else if (cv === 3) outFb[dstBase + hx] = BLACK_ABGR;
            }
          }
        } else {
          for (let sx = 0; sx < loW; sx++) {
            let col = bgLive[wBg[rowOff + sx] & 3];
            if (inClY && sx >= clX0 && sx < clX0 + CLUSTER_N * 2) {
              const dv = density[clRow + ((sx - clX0) >> 1)];
              if (dv > 0) {
                const rawC = dv >= 32 ? WHITE_ABGR : pal[dv];
                col = fadeStep < 16 ? fadeFromWhiteAbgr(rawC, fadeStep) : rawC;
              }
            }
            if (inCap) {
              const cx = (sx << 1) + capXSlide;
              if (cx < 352) {
                const cv = capRaw[capY + cx];
                if (cv === 1) col = CAP_COL1;
                else if (cv === 2) col = CAP_COL2;
                else if (cv === 3) col = BLACK_ABGR;
              }
            }
            outFb[dstBase + sx] = col;
          }
        }
      }
      return;
    }

    const clX0 = 66;
    const bgRaw = this.bgRaw;

    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * SRC_H) / height) | 0;
      const rowOff = sy * SRC_W;
      const dstBase = dy * width;
      const inCap = sy >= 13 && sy < 43;
      const capY = inCap ? (sy - 13) * 352 : 0;
      const inClY = sy >= clY0 && sy < clY0 + CLUSTER_N * 2;
      const clRow = inClY ? (((sy - clY0) >> 1) * CLUSTER_N) : 0;

      for (let dx = 0; dx < width; dx++) {
        const sx = ((dx * SRC_W) / width) | 0;
        let col = bgLive[bgRaw[rowOff + sx] & 3];

        if (inClY && sx >= clX0 && sx < clX0 + CLUSTER_N * 2) {
          const d = density[clRow + ((sx - clX0) >> 1)];
          if (d > 0) {
            const rawC = d >= 32 ? WHITE_ABGR : pal[d];
            col = fadeStep < 16 ? fadeFromWhiteAbgr(rawC, fadeStep) : rawC;
          }
        }

        if (inCap) {
          const hx = ((dx * HIRES_W) / width) | 0;
          const cx = hx + capXSlide;
          if (cx < 352) {
            const cv = capRaw[capY + cx];
            if (cv === 1) col = CAP_COL1;
            else if (cv === 2) col = CAP_COL2;
            else if (cv === 3) col = BLACK_ABGR;
          }
        }
        outFb[dstBase + dx] = col;
      }
    }
  }

  _renderPhaseB(outFb, width, height, alpha = 0) {
    const revealYMax = (this.pbHidden || this.pbRevealedLines === 0)
      ? 0
      : 56 + this.pbRevealedLines * 24;
    const textLayer = this.pbTextLayer;
    const a = (alpha > 0 && alpha < 1 && !this.pbHidden) ? alpha : 0;

    // Native arbitrary-aspect widescreen for Phase B ("Use Your Perception"):
    // Renders all 11 3D zooming lightning bolts across the entire wide screen with centered HIRES text!
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      const padLo = wt.padLo;
      if (!this.wideBoltsFb || this.wideBoltsW !== loW) {
        this.wideBoltsW = loW;
        this.wideBoltsFb = new Uint8Array(loW * SRC_H);
      }
      const wBolts = this.wideBoltsFb;
      wBolts.fill(0);
      const halfW = loW >>> 1;
      for (let bi = 0; bi < NUM_BOLTS; bi++) {
        const b = this.bolts[bi];
        let idx = b.head;
        const stopIdx = (b.head + 7) & 7;
        // Sub-VBL 60/120 Hz forward expansion between VBL `b.z + 3` and `b.z`
        let z = b.z + 3 - 3 * a;
        let segCol = 0;
        while (idx !== stopIdx) {
          const xA = b.px[idx], yA = b.py[idx];
          idx = (idx + 1) & 7;
          const xB = b.px[idx], yB = b.py[idx];
          if (z <= 11.5) break;
          const sx0 = halfW + (xA * 64) / z;
          const sy0 = 128 + (yA * 64) / z;
          z -= 11;
          if (z <= 1.0) break;
          const sx1 = halfW + (xB * 64) / z;
          const sy1 = 128 + (yB * 64) / z;
          segCol++;
          const shade = segCol < 7 ? segCol : 7;
          if (sx0 >= 0 && sx0 < loW && sx1 >= 0 && sx1 < loW &&
              sy0 >= 0 && sy0 < SRC_H && sy1 >= 0 && sy1 < SRC_H) {
            this._drawBoltLineW(wBolts, loW, Math.round(sx0), Math.round(sy0), Math.round(sx1), Math.round(sy1), shade);
          } else {
            this._clipDrawBoltW(wBolts, loW, sx0, sy0, sx1, sy1, shade);
            break;
          }
        }
      }

      const hires = wt.hires;
      for (let sy = 0; sy < SRC_H; sy++) {
        const rowOff = sy * loW;
        const hRowOff = sy * HIRES_W;
        const dstBase = sy * width;
        const showText = sy < revealYMax;

        if (hires) {
          for (let sx = 0, d = dstBase; sx < loW; sx++, d += 2) {
            const bc = PB_BLUE_PAL[wBolts[rowOff + sx] & 7];
            if (showText) {
              const hx = (sx - padLo) << 1;
              if (hx >= 0 && hx < HIRES_W) {
                const tv0 = textLayer[hRowOff + hx];
                const tv1 = textLayer[hRowOff + hx + 1];
                outFb[d] = tv0 !== 0 ? PB_TEXT_PAL[tv0 & 3] : bc;
                outFb[d + 1] = tv1 !== 0 ? PB_TEXT_PAL[tv1 & 3] : bc;
                continue;
              }
            }
            outFb[d] = bc;
            outFb[d + 1] = bc;
          }
        } else {
          for (let sx = 0; sx < loW; sx++) {
            if (showText) {
              const hx = (sx - padLo) << 1;
              if (hx >= 0 && hx < HIRES_W) {
                const tv = textLayer[hRowOff + hx];
                if (tv !== 0) {
                  outFb[dstBase + sx] = PB_TEXT_PAL[tv & 3];
                  continue;
                }
              }
            }
            outFb[dstBase + sx] = PB_BLUE_PAL[wBolts[rowOff + sx] & 7];
          }
        }
      }
      return;
    }

    const boltsFb = this.pbBoltsFb;

    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * SRC_H) / height) | 0;
      const rowOff = sy * SRC_W;
      const hRowOff = sy * HIRES_W;
      const dstBase = dy * width;
      const showText = sy < revealYMax;

      for (let dx = 0; dx < width; dx++) {
        if (showText) {
          const hx = ((dx * HIRES_W) / width) | 0;
          const tv = textLayer[hRowOff + hx];
          if (tv !== 0) {
            outFb[dstBase + dx] = PB_TEXT_PAL[tv & 3];
            continue;
          }
        }
        const sx = ((dx * SRC_W) / width) | 0;
        outFb[dstBase + dx] = PB_BLUE_PAL[boltsFb[rowOff + sx] & 7];
      }
    }
  }
}
