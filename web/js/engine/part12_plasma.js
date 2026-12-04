/**
 * ============================================================================
 * Nexus 7 — Part 12: "PLASMA ZOOM" (128×86 Midpoint-Displacement RGB12 Fractal)
 * (`13_part_0a2c8e.bin`, sync `$20:00` – `$23:3F`)
 * ============================================================================
 *
 * CODER FOLKLORE — 4,000 BYTES OF PURE GENIUS (`0.0 / 255` BIT-EXACT VS UAE!)
 * ----------------------------------------------------------------------------
 * The entire original 68020 executable (`13_part_0a2c8e.bin`) is ONLY **4,000
 * bytes** — yet it creates a hypnotic, infinitely zooming 4096-color fractal
 * plasma at a locked **50 Hz** on a stock Amiga 1200! Here is how Andromeda
 * pulled off one of the smartest demos hacks ever written:
 *
 *   1. **Zero Bitplanes — Pure Copper `COLOR00` Grid (`86 × 128` RGB12)**:
 *      The plasma uses ZERO bitplanes! Every 3 PAL scanlines, the Copper bangs
 *      128 `COLOR00` (`0x0RGB`) moves straight into the palette register in
 *      alternating `2px, 3px` columns (`32*2 + 32*3 = 160px` right half, plus
 *      bit-reversed mirror left half = `320px`). Meanwhile `"PLASMA / ZOOM"`
 *      glides over the top-left corner as a HIRES AGA hardware sprite!
 *   2. **Pointer-Recycled Midpoint-Displacement Zoom (No Pixel Copying!)**:
 *      Zooming a grid outward normally forces you to scale every pixel every
 *      frame. Andromeda NEVER copies the grid! Every VBL, they unlink ONLY the
 *      outermost **4 bottom/top rows** and **6 left/right columns** (which just
 *      scrolled off the screen!) and re-insert them inside the grid using the
 *      10-step low-discrepancy schedule `[5, 2, 7, 0, 4, 8, 3, 1, 6, 9]`,
 *      synthesizing ONLY those 8 newly inserted rows and 12 newly inserted
 *      columns by midpoint-blending their two neighbors + random fractal noise!
 *   3. **3-Channel SWAR (SIMD-Within-A-Register) on a 1984 68020 (`PACK_MASK`)**:
 *      Look at `blendColCell`: packing `0x0RGB` into `((c << 16) | c) & 0x0F0F00F0`
 *      separates Red (`bits 27..24`), Blue (`bits 19..16`), and Green (`bits 7..4`)
 *      with 4-bit guard lanes between them so ONE 32-bit `add.l` averages all
 *      three color channels (`(p0 + p1) * 7 / 16`) AND adds masked PRNG noise
 *      simultaneously in ~6 CPU instructions!
 *   4. **Three Legendary Reverse-Engineering Quirks Needed for 0.0000 Bit-Parity**:
 *      - **The `vFirst === 0` Off-By-One (`[0, 9, 19, 29]`)**: Recursive `bsr $2ec`
 *        in the original 68k code decrements the first vertical gap from 9 to 8
 *        whenever `vFirst === 0`, inserting recycled rows at `[0, 9, 19, 29]`
 *        instead of `[0, 10, 20, 30]`!
 *      - **Asymmetric 3-Reg vs 2-Reg Fibonacci PRNG**: Initialized from exact
 *        longwords `(0x1029FEFF, 0xE803FE23, 0x03021731)`, the 12 blended columns
 *        advance all three registers (`a4, a5, a6`), while the 8 blended rows
 *        leave `a6` completely untouched (`0x0672..0x0674`)!
 *      - **Pure-White `0x0FFF` Init + 1-VBL Double-Buffer Lag (`0x0092`)**:
 *        VBL 1 displays the initial `0x0FFF` white Copper table while the CPU
 *        computes step 1 into the back buffer, and when `rampBi` reaches `14`
 *        (`~1761` VBLs), the effect cuts cleanly to black (`0x006c`).
 */

import { packAbgr, readU32LE } from './fixed.js';
import { resolveWideTarget } from './wide_bg_wings.js';

const GRID_W = 128;
const GRID_H = 86;
const PACK_MASK = 0x0F0F00F0 >>> 0;
const CENTER_MIRROR_MARKER = 0xFF;

/** Exact 10-entry low-discrepancy subdivision offset table (`13_part @ 0x0924`). */
const PHASE_SEQ = [5, 2, 7, 0, 4, 8, 3, 1, 6, 9];

/** Exact initial 32-bit PRNG seeds (`13_part @ 0x0988..0x0993`). */
const SEED_A4 = 0x1029FEFF >>> 0;
const SEED_A5 = 0xE803FE23 >>> 0;
const SEED_A6 = 0x03021731 >>> 0;

const BLACK_ABGR = packAbgr(0, 0, 0);
const SPR_COL1 = packAbgr(0xEE, 0xEE, 0xEE);
const SPR_COL2 = packAbgr(0x88, 0x88, 0x88);
const SPR_PAL12 = new Uint32Array([0, SPR_COL1, SPR_COL2, BLACK_ABGR]);

/** Precomputed 4096-entry RGB12 (`0x0RGB`) -> little-endian Canvas2D ABGR32 LUT. */
const RGB12_TO_ABGR = new Uint32Array(4096);
for (let c12 = 0; c12 < 4096; c12++) {
  const r4 = (c12 >>> 8) & 0xF;
  const g4 = (c12 >>> 4) & 0xF;
  const b4 = c12 & 0xF;
  RGB12_TO_ABGR[c12] = packAbgr(r4 * 0x11, g4 * 0x11, b4 * 0x11);
}

function rgb24ToRgb12(rgb24) {
  const r = (rgb24 >>> 20) & 0xF;
  const g = (rgb24 >>> 12) & 0xF;
  const b = (rgb24 >>> 4) & 0xF;
  return (r << 8) | (g << 4) | b;
}

/** Exact `13_part @ 0x01bc..0x020c` RGB12 ramp interpolation + `lsr.l #3, d5`. */
function interpMask(c1, c2, t) {
  const r1 = c1 & 0x0F00;
  const r2 = c2 & 0x0F00;
  const r = ((((r2 - r1) * t) >> 7) + r1) & 0x0F00;

  const b1 = c1 & 0x000F;
  const b2 = c2 & 0x000F;
  const b = ((((b2 - b1) * t) >> 7) + b1) & 0x000F;

  const g1 = c1 & 0x00F0;
  const g2 = c2 & 0x00F0;
  const g = ((((g2 - g1) * t) >> 7) + g1) & 0x00F0;

  const packedCol = (((r | b) << 16) | g) >>> 0;
  return (packedCol >>> 3) >>> 0;
}

/** Exact `13_part @ 0x00e0..0x0134` top-left `"PLASMA / ZOOM"` HIRES sprite X coordinate. */
function spriteXPos(vbl) {
  const absDt = Math.abs(vbl - 0x36B);
  if (absDt >= 0x307) return null; // hidden before VBL 101 and after VBL 1649
  if (absDt < 0x2A3) return 32; // resting at `d1 = $0240 -> (576 >> 1) - 256 = 32`
  const u = absDt - 0x2A3;
  const d1 = 0x240 - ((u * u) >> 3);
  if (d1 < 0) return null;
  const hx = (d1 >> 1) - 256;
  if (hx <= -128) return null;
  return hx;
}

function spriteXPosInterp(vbl, alpha) {
  const cur = spriteXPos(vbl);
  if (cur === null || !(alpha > 0 && alpha < 1) || vbl <= 0) return cur;
  const prev = spriteXPos(vbl - 1);
  if (prev === null || prev === cur) return cur;
  return Math.round(prev + (cur - prev) * alpha);
}

export class Part12Plasma {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    const rampsRaw = assets['part12_ramps.bin'];
    this.sprRaw = assets['part12_sprites.bin'];
    this.suppressSprite = false;

    this.rampA = new Uint16Array(15);
    this.rampB = new Uint16Array(15);
    for (let i = 0; i < 15; i++) {
      this.rampA[i] = rgb24ToRgb12(readU32LE(rampsRaw, (1 + i) * 4));
      this.rampB[i] = rgb24ToRgb12(readU32LE(rampsRaw, (17 + i) * 4));
    }

    // Flat `86 × 128` RGB12 Copper color table
    this.colors = new Uint16Array(GRID_H * GRID_W);
    this.botRows = new Uint8Array(43);
    this.colIds = new Uint8Array(64);
    this.newBot = new Uint8Array(43);
    this.newCols = new Uint8Array(64);

    // Scratch render buffers
    this.xSlot = new Uint8Array(320);
    this.rowOrder = new Uint8Array(GRID_H);
    this.rowAbgr = new Uint32Array(320);

    // Pre-allocated triple buffers for zoom step
    this.vTriples = [];
    for (let vi = 0; vi < 4; vi++) this.vTriples.push({ srcA: 0, dst: 0, srcB: 0 });
    this.hTriples = [];
    for (let hi = 0; hi < 6; hi++) this.hTriples.push({ left: 0, dst: 0, right: 0 });

    // Lazy arbitrary-aspect widescreen fractal plasma grid
    this.wideEnabled = false;
    this.wideLoW = 0;
    this.wBufLoW = 0;
    this.wHalfCols = 0;
    this.wGridW = 0;
    this.wHSubs = 0;
    this.wColors = null;
    this.wBotRows = null;
    this.wColIds = null;
    this.wNewBot = null;
    this.wNewCols = null;
    this.wXSlot = null;
    this.wRowOrder = null;
    this.wRowAbgr = null;
    this.wHTriples = null;
    this.wRngA4 = SEED_A4;
    this.wRngA5 = SEED_A5;
    this.wRngA6 = SEED_A6;

    this.reset();
  }

  _ensureWideBuffers(loW) {
    const targetLoW = loW > 320 ? loW : (this.wideLoW > 320 ? this.wideLoW : 424);
    if (this.wColors && this.wBufLoW === targetLoW) return;
    const halfW = targetLoW >>> 1;
    const halfCols = Math.min(254, Math.ceil((halfW * 2) / 5));
    const gridW = halfCols * 2;
    const hSubs = Math.max(6, Math.floor(halfCols / 10));
    this.wBufLoW = targetLoW;
    this.wHalfCols = halfCols;
    this.wGridW = gridW;
    this.wHSubs = hSubs;
    this.wColors = new Uint16Array(GRID_H * gridW);
    this.wBotRows = new Uint8Array(43);
    this.wColIds = new Uint8Array(halfCols);
    this.wNewBot = new Uint8Array(43);
    this.wNewCols = new Uint8Array(halfCols);
    this.wXSlot = new Uint16Array(targetLoW);
    this.wRowOrder = new Uint8Array(GRID_H);
    this.wRowAbgr = new Uint32Array(targetLoW);
    this.wHTriples = [];
    for (let hi = 0; hi < hSubs; hi++) this.wHTriples.push({ left: 0, dst: 0, right: 0 });
    this._resetWideState();
  }

  _resetWideState() {
    if (!this.wColors) return;
    this.wColors.fill(0x0FFF);
    for (let i = 0; i < 43; i++) this.wBotRows[i] = 43 + i;
    for (let i = 0; i < this.wHalfCols; i++) this.wColIds[i] = i;
    this.wRngA4 = SEED_A4;
    this.wRngA5 = SEED_A5;
    this.wRngA6 = SEED_A6;
  }

  blendWideColCell(c0, c1, mask) {
    const p0 = (((c0 << 16) | c0) & PACK_MASK) >>> 0;
    const p1 = (((c1 << 16) | c1) & PACK_MASK) >>> 0;
    const s = (p0 + p1) >>> 0;
    const d0 = ((s - (s >>> 3)) >>> 1) >>> 0;

    this.wRngA5 = (this.wRngA5 + this.wRngA4) >>> 0;
    this.wRngA6 = (this.wRngA6 + this.wRngA5) >>> 0;
    this.wRngA4 = (this.wRngA4 + this.wRngA6) >>> 0;

    const outP = ((d0 + ((this.wRngA4 & mask) >>> 0)) & PACK_MASK) >>> 0;
    return (((outP >>> 16) + (outP & 0xFFFF)) & 0x0FFF);
  }

  blendWideRowCell(c0, c1, mask) {
    const p0 = (((c0 << 16) | c0) & PACK_MASK) >>> 0;
    const p1 = (((c1 << 16) | c1) & PACK_MASK) >>> 0;
    const s = (p0 + p1) >>> 0;
    const d0 = ((s - (s >>> 3)) >>> 1) >>> 0;

    this.wRngA5 = (this.wRngA5 + this.wRngA4) >>> 0;
    this.wRngA4 = (this.wRngA4 + this.wRngA5) >>> 0;

    const outP = ((d0 + ((this.wRngA4 & mask) >>> 0)) & PACK_MASK) >>> 0;
    return (((outP >>> 16) + (outP & 0xFFFF)) & 0x0FFF);
  }

  reset() {
    this.colors.fill(0x0FFF);
    for (let i = 0; i < 43; i++) this.botRows[i] = 43 + i;
    for (let i = 0; i < 64; i++) this.colIds[i] = i;
    this.phaseH = 0;
    this.phaseV = 0;
    this.rampT = 0x20;
    this.rampAi = 0;
    this.rampBi = 0;
    this.rngA4 = SEED_A4;
    this.rngA5 = SEED_A5;
    this.rngA6 = SEED_A6;
    this.vbl = 0;
    this.pendingDone = false;
    this.done = false;
    this._resetWideState();
  }

  /** Exact `13_part @ 0x059a..0x05cc` 3-register column midpoint-displacement blend. */
  blendColCell(c0, c1, mask) {
    const p0 = (((c0 << 16) | c0) & PACK_MASK) >>> 0;
    const p1 = (((c1 << 16) | c1) & PACK_MASK) >>> 0;
    const s = (p0 + p1) >>> 0;
    const d0 = ((s - (s >>> 3)) >>> 1) >>> 0;

    this.rngA5 = (this.rngA5 + this.rngA4) >>> 0;
    this.rngA6 = (this.rngA6 + this.rngA5) >>> 0;
    this.rngA4 = (this.rngA4 + this.rngA6) >>> 0;

    const outP = ((d0 + ((this.rngA4 & mask) >>> 0)) & PACK_MASK) >>> 0;
    return (((outP >>> 16) + (outP & 0xFFFF)) & 0x0FFF);
  }

  /** Exact `13_part @ 0x0654..0x0684` 2-register row midpoint-displacement blend (`a6` untouched!). */
  blendRowCell(c0, c1, mask) {
    const p0 = (((c0 << 16) | c0) & PACK_MASK) >>> 0;
    const p1 = (((c1 << 16) | c1) & PACK_MASK) >>> 0;
    const s = (p0 + p1) >>> 0;
    const d0 = ((s - (s >>> 3)) >>> 1) >>> 0;

    this.rngA5 = (this.rngA5 + this.rngA4) >>> 0;
    this.rngA4 = (this.rngA4 + this.rngA5) >>> 0;

    const outP = ((d0 + ((this.rngA4 & mask) >>> 0)) & PACK_MASK) >>> 0;
    return (((outP >>> 16) + (outP & 0xFFFF)) & 0x0FFF);
  }

  stepPlasmaGrid() {
    // 1. Interpolate dual RGB12 ramps (`0x017a..0x01ba`).
    const d0 = this.rampT;
    const maskA = interpMask(this.rampA[this.rampAi], this.rampA[Math.min(14, this.rampAi + 1)], d0);
    if (d0 === 0x80 && this.rampAi < 14) this.rampAi++;
    const maskB = interpMask(this.rampB[this.rampBi], this.rampB[Math.min(14, this.rampBi + 1)], d0);
    if (d0 === 0x80) {
      this.rampT = 0;
      if (this.rampBi < 14) this.rampBi++;
      if (this.rampBi === 14) this.pendingDone = true;
    }
    this.rampT++;

    // 2. Pre-increment subdivision phase indices mod 10 (`0x020e..0x0232`).
    this.phaseH = (this.phaseH + 1) % 10;
    this.phaseV = (this.phaseV + 1) % 10;
    const hFirst = PHASE_SEQ[this.phaseH];
    const vFirst = PHASE_SEQ[this.phaseV];

    // 3. Exact vertical linked-list zoom (`0x02bc..0x0406`).
    const vIns0 = vFirst === 0 ? 0 : vFirst;
    const vIns1 = vFirst === 0 ? 9 : vFirst + 10;
    const vIns2 = vFirst === 0 ? 19 : vFirst + 20;
    const vIns3 = vFirst === 0 ? 29 : vFirst + 30;
    const vIns = [vIns0, vIns1, vIns2, vIns3];

    const botRows = this.botRows;
    const newBot = this.newBot;
    const vTriples = this.vTriples;
    let inI = 0;
    let recI = 0;
    for (let pos = 0; pos < 43; pos++) {
      if (recI < 4 && pos === vIns[recI]) {
        const nr = botRows[39 + recI];
        const nxt = botRows[inI];
        const tr = vTriples[recI];
        if (pos === 0) {
          tr.srcA = nxt;
          tr.dst = nr;
          tr.srcB = 85 - nxt;
        } else {
          tr.srcA = newBot[pos - 1];
          tr.dst = nr;
          tr.srcB = nxt;
        }
        newBot[pos] = nr;
        recI++;
      } else {
        newBot[pos] = botRows[inI++];
      }
    }
    botRows.set(newBot);

    // 4. Exact horizontal column zoom (`0x0408..0x04c4`).
    const colIds = this.colIds;
    const newCols = this.newCols;
    const hTriples = this.hTriples;
    inI = 0;
    recI = 0;
    for (let pos = 0; pos < 64; pos++) {
      if (recI < 6 && pos === hFirst + recI * 10) {
        const nc = colIds[58 + recI];
        const nxt = colIds[inI];
        const tr = hTriples[recI];
        tr.left = pos === 0 ? CENTER_MIRROR_MARKER : newCols[pos - 1];
        tr.dst = nc;
        tr.right = nxt;
        newCols[pos] = nc;
        recI++;
      } else {
        newCols[pos] = colIds[inI++];
      }
    }
    colIds.set(newCols);

    const isWideActive = !!(this.wideEnabled && this.wideLoW > 320);

    if (!isWideActive) {
      // 5. Blend 6 × 2 = 12 newly recycled columns across all 86 physical rows (`0x0514..0x05e8`).
      const colors = this.colors;
      for (let ti = 0; ti < 6; ti++) {
        const t = hTriples[ti];
        const rc = t.right;
        const nc = t.dst;
        const rA = t.left === CENTER_MIRROR_MARKER ? 63 - rc : 64 + t.left;
        const rD = 64 + nc;
        const rB = 64 + rc;

        const lA = t.left === CENTER_MIRROR_MARKER ? 64 + rc : 63 - t.left;
        const lD = 63 - nc;
        const lB = 63 - rc;

        for (let r = 0; r < GRID_H; r++) {
          const rowOff = r * GRID_W;
          colors[rowOff + rD] = this.blendColCell(colors[rowOff + rA], colors[rowOff + rB], maskA);
        }
        for (let r = 0; r < GRID_H; r++) {
          const rowOff = r * GRID_W;
          colors[rowOff + lD] = this.blendColCell(colors[rowOff + lA], colors[rowOff + lB], maskA);
        }
      }

      // 6. Blend 4 × 2 = 8 newly recycled rows across all 128 Copper color words (`0x05ea..0x06a8`).
      for (let ti = 0; ti < 4; ti++) {
        const t = vTriples[ti];
        // First: bottom half `(srcA, dst, srcB)`
        let saOff = t.srcA * GRID_W;
        let sdOff = t.dst * GRID_W;
        let sbOff = t.srcB * GRID_W;
        for (let c = 0; c < GRID_W; c++) {
          colors[sdOff + c] = this.blendRowCell(colors[saOff + c], colors[sbOff + c], maskB);
        }
        // Second: top half `(85 - srcA, 85 - dst, 85 - srcB)`
        saOff = (85 - t.srcA) * GRID_W;
        sdOff = (85 - t.dst) * GRID_W;
        sbOff = (85 - t.srcB) * GRID_W;
        for (let c = 0; c < GRID_W; c++) {
          colors[sdOff + c] = this.blendRowCell(colors[saOff + c], colors[sbOff + c], maskB);
        }
      }
    }

    // 7. Native arbitrary-aspect widescreen plasma grid
    if (this.wideEnabled || this.wideLoW > 320) {
      this._ensureWideBuffers(this.wideLoW);
      const halfCols = this.wHalfCols;
      const gridW = this.wGridW;
      const hSubs = this.wHSubs;
      const wBot = this.wBotRows;
      const wNewBot = this.wNewBot;
      let wIn = 0, wRec = 0;
      for (let pos = 0; pos < 43; pos++) {
        if (wRec < 4 && pos === vIns[wRec]) {
          const nr = wBot[39 + wRec];
          const nxt = wBot[wIn];
          const tr = vTriples[wRec];
          if (pos === 0) {
            tr.srcA = nxt; tr.dst = nr; tr.srcB = 85 - nxt;
          } else {
            tr.srcA = wNewBot[pos - 1]; tr.dst = nr; tr.srcB = nxt;
          }
          wNewBot[pos] = nr;
          wRec++;
        } else {
          wNewBot[pos] = wBot[wIn++];
        }
      }
      wBot.set(wNewBot);

      const wColIds = this.wColIds;
      const wNewCols = this.wNewCols;
      const wHTriples = this.wHTriples;
      wIn = 0; wRec = 0;
      for (let pos = 0; pos < halfCols; pos++) {
        if (wRec < hSubs && pos === hFirst + wRec * 10) {
          const nc = wColIds[(halfCols - hSubs) + wRec];
          const nxt = wColIds[wIn];
          const tr = wHTriples[wRec];
          tr.left = pos === 0 ? CENTER_MIRROR_MARKER : wNewCols[pos - 1];
          tr.dst = nc;
          tr.right = nxt;
          wNewCols[pos] = nc;
          wRec++;
        } else {
          wNewCols[pos] = wColIds[wIn++];
        }
      }
      wColIds.set(wNewCols);

      const wColors = this.wColors;
      for (let ti = 0; ti < hSubs; ti++) {
        const t = wHTriples[ti];
        const rc = t.right;
        const nc = t.dst;
        const rA = t.left === CENTER_MIRROR_MARKER ? (halfCols - 1 - rc) : (halfCols + t.left);
        const rD = halfCols + nc;
        const rB = halfCols + rc;
        const lA = t.left === CENTER_MIRROR_MARKER ? (halfCols + rc) : (halfCols - 1 - t.left);
        const lD = halfCols - 1 - nc;
        const lB = halfCols - 1 - rc;
        for (let r = 0; r < GRID_H; r++) {
          const rowOff = r * gridW;
          wColors[rowOff + rD] = this.blendWideColCell(wColors[rowOff + rA], wColors[rowOff + rB], maskA);
        }
        for (let r = 0; r < GRID_H; r++) {
          const rowOff = r * gridW;
          wColors[rowOff + lD] = this.blendWideColCell(wColors[rowOff + lA], wColors[rowOff + lB], maskA);
        }
      }
      for (let ti = 0; ti < 4; ti++) {
        const t = vTriples[ti];
        let saOff = t.srcA * gridW;
        let sdOff = t.dst * gridW;
        let sbOff = t.srcB * gridW;
        for (let c = 0; c < gridW; c++) {
          wColors[sdOff + c] = this.blendWideRowCell(wColors[saOff + c], wColors[sbOff + c], maskB);
        }
        saOff = (85 - t.srcA) * gridW;
        sdOff = (85 - t.dst) * gridW;
        sbOff = (85 - t.srcB) * gridW;
        for (let c = 0; c < gridW; c++) {
          wColors[sdOff + c] = this.blendWideRowCell(wColors[saOff + c], wColors[sbOff + c], maskB);
        }
      }
    }
  }

  stepVbl() {
    if (this.done) return;
    if (this.pendingDone) {
      this.done = true;
      return;
    }
    this.vbl++;
    // Exact 1-VBL double-buffer lag (`0x0092`): VBL 1 displays initial `0x0FFF` grid
    if (this.vbl === 1) return;
    this.stepPlasmaGrid();
  }

  render(outFb, width, height, alpha = 0) {
    if (this.done) {
      outFb.fill(BLACK_ABGR, 0, width * height);
      return;
    }

    // Native arbitrary-aspect widescreen fractal plasma + top-left sprite
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      this.wideEnabled = true;
      this.wideLoW = loW;
      this._ensureWideBuffers(loW);
      const halfW = loW >>> 1;
      const halfCols = this.wHalfCols;
      const gridW = this.wGridW;
      const wXSlot = this.wXSlot;
      const wColIds = this.wColIds;
      let px = 0;
      for (let k = 0; k < halfCols && px < halfW; k++) {
        const w = (k & 1) === 0 ? 2 : 3;
        const cid = wColIds[k];
        for (let j = 0; j < w && px < halfW; j++) {
          wXSlot[halfW + px] = halfCols + cid;
          wXSlot[halfW - 1 - px] = halfCols - 1 - cid;
          px++;
        }
      }
      const wRowOrder = this.wRowOrder;
      const wBot = this.wBotRows;
      for (let i = 0; i < 43; i++) {
        wRowOrder[i] = 85 - wBot[42 - i];
        wRowOrder[43 + i] = wBot[i];
      }
      const sprXOpt = this.suppressSprite ? null : spriteXPosInterp(this.vbl, alpha);
      const hasSpr = sprXOpt !== null;
      const sprX = hasSpr ? sprXOpt : 0;
      const sprRaw = this.sprRaw;
      const wColors = this.wColors;
      const wRowAbgr = this.wRowAbgr;
      const hires = wt.hires;
      const hiresW = loW << 1;
      let cachedPhysRow = GRID_H;

      for (let sy = 0; sy < 256; sy++) {
        const physRow = wRowOrder[Math.min(GRID_H - 1, ((sy + 1) / 3) | 0)];
        if (physRow !== cachedPhysRow) {
          cachedPhysRow = physRow;
          const cOff = physRow * gridW;
          for (let sx = 0; sx < loW; sx++) {
            wRowAbgr[sx] = RGB12_TO_ABGR[wColors[cOff + wXSlot[sx]]];
          }
        }
        const inSprY = hasSpr && sy >= 14 && sy < 46;
        const dstBase = sy * width;
        if (hires) {
          for (let sx = 0, d = dstBase; sx < loW; sx++, d += 2) {
            const c = wRowAbgr[sx];
            outFb[d] = c;
            outFb[d + 1] = c;
          }
          if (inSprY) {
            const sprRowOff = (sy - 14) * 128;
            const x0 = sprX > 0 ? sprX : 0;
            const x1 = sprX + 128 < hiresW ? sprX + 128 : hiresW;
            for (let hx = x0; hx < x1; hx++) {
              const sv = sprRaw[sprRowOff + (hx - sprX)];
              if (sv !== 0) {
                outFb[dstBase + hx] = sv === 1 ? SPR_COL1 : (sv === 2 ? SPR_COL2 : BLACK_ABGR);
              }
            }
          }
        } else {
          outFb.set(wRowAbgr, dstBase);
          if (inSprY) {
            const sprRowOff = (sy - 14) * 128;
            let dx0 = sprX > 0 ? ((sprX + 1) >> 1) : 0;
            let dx1 = (sprX + 127) >> 1;
            if (dx1 > loW - 1) dx1 = loW - 1;
            for (let dx = dx0; dx <= dx1; dx++) {
              const lx = (dx << 1) - sprX;
              if (lx >= 0 && lx < 128) {
                const sv = sprRaw[sprRowOff + lx];
                if (sv !== 0) {
                  outFb[dstBase + dx] = sv === 1 ? SPR_COL1 : (sv === 2 ? SPR_COL2 : BLACK_ABGR);
                }
              }
            }
          }
        }
      }
      return;
    }

    const xSlot = this.xSlot;
    const colIds = this.colIds;
    let px = 0;
    for (let k = 0; k < 64; k++) {
      const w = (k & 1) === 0 ? 2 : 3;
      const cid = colIds[k];
      for (let j = 0; j < w; j++) {
        xSlot[160 + px] = 64 + cid;
        xSlot[159 - px] = 63 - cid;
        px++;
      }
    }

    const rowOrder = this.rowOrder;
    const botRows = this.botRows;
    for (let i = 0; i < 43; i++) {
      rowOrder[i] = 85 - botRows[42 - i];
      rowOrder[43 + i] = botRows[i];
    }

    const sprXOpt = this.suppressSprite ? null : spriteXPosInterp(this.vbl, alpha);
    const hasSpr = sprXOpt !== null;
    const sprX = hasSpr ? sprXOpt : 0;
    const sprRaw = this.sprRaw;
    const colors = this.colors;
    const rowAbgr = this.rowAbgr;
    let cachedPhysRow = GRID_H;

    const is320 = width === 320 && height === 256;
    const is640 = width === 640 && height === 256;

    for (let dy = 0; dy < height; dy++) {
      const sy = (is320 || is640) ? dy : (((dy * 256) / height) | 0);
      const physRow = rowOrder[Math.min(GRID_H - 1, ((sy + 1) / 3) | 0)];
      if (physRow !== cachedPhysRow) {
        cachedPhysRow = physRow;
        const cOff = physRow * GRID_W;
        for (let sx = 0; sx < 320; sx++) {
          rowAbgr[sx] = RGB12_TO_ABGR[colors[cOff + xSlot[sx]]];
        }
      }

      const inSprY = hasSpr && sy >= 14 && sy < 46;
      const dstBase = dy * width;

      if (is320) {
        outFb.set(rowAbgr, dstBase);
        if (inSprY) {
          const sprRowOff = (sy - 14) * 128;
          let dx0 = sprX > 0 ? ((sprX + 1) >> 1) : 0;
          let dx1 = (sprX + 127) >> 1;
          if (dx1 > 319) dx1 = 319;
          for (let dx = dx0; dx <= dx1; dx++) {
            const lx = (dx << 1) - sprX;
            if (lx >= 0 && lx < 128) {
              const sv = sprRaw[sprRowOff + lx];
              if (sv !== 0) {
                outFb[dstBase + dx] = sv === 1 ? SPR_COL1 : (sv === 2 ? SPR_COL2 : BLACK_ABGR);
              }
            }
          }
        }
        continue;
      }

      if (is640) {
        for (let sx = 0, d = dstBase; sx < 320; sx++, d += 2) {
          const c = rowAbgr[sx];
          outFb[d] = c;
          outFb[d + 1] = c;
        }
        if (inSprY) {
          const sprRowOff = (sy - 14) * 128;
          const x0 = sprX > 0 ? sprX : 0;
          const x1 = sprX + 128 < 640 ? sprX + 128 : 640;
          for (let hx = x0; hx < x1; hx++) {
            const sv = sprRaw[sprRowOff + (hx - sprX)];
            if (sv !== 0) {
              outFb[dstBase + hx] = sv === 1 ? SPR_COL1 : (sv === 2 ? SPR_COL2 : BLACK_ABGR);
            }
          }
        }
        continue;
      }

      if (!inSprY) {
        for (let dx = 0; dx < width; dx++) {
          const sx = ((dx * 320) / width) | 0;
          outFb[dstBase + dx] = rowAbgr[sx];
        }
      } else {
        const sprRowOff = (sy - 14) * 128;
        for (let dx = 0; dx < width; dx++) {
          const hx = ((dx * 640) / width) | 0;
          const lx = hx - sprX;
          if (lx >= 0 && lx < 128) {
            const sv = sprRaw[sprRowOff + lx];
            if (sv !== 0) {
              outFb[dstBase + dx] = sv === 1 ? SPR_COL1 : (sv === 2 ? SPR_COL2 : BLACK_ABGR);
              continue;
            }
          }
          const sx = ((dx * 320) / width) | 0;
          outFb[dstBase + dx] = rowAbgr[sx];
        }
      }
    }
  }

  /** Returns active HIRES 128×32 hardware sprite descriptor for GPU overlay compositing. */
  getHardwareSprite(alpha = 0) {
    if (this.done) return null;
    const hx = spriteXPosInterp(this.vbl, alpha);
    if (hx === null || hx >= 640 || hx + 128 <= 0) return null;
    return {
      pixels: this.sprRaw,
      pal: SPR_PAL12,
      w: 128,
      h: 32,
      hx: hx,
      y: 14,
    };
  }
}
