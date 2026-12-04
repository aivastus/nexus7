/**
 * ============================================================================
 * Nexus 7 — Part 01: Opening Credits & DLTA Vortex
 * (`04_part_0728e6.bin` + `01_part_000faa.bin`, sync `$00:00` – `$04:1E`)
 * ============================================================================
 *
 * CODER FOLKLORE — INTERLEAVED 704×136 HIRES DLTA & THE HALF-BANDWIDTH TRICK
 * ----------------------------------------------------------------------------
 * Opening a 1994 AGA demo with a smooth full-screen 704×136 HIRES 4-bitplane
 * hypnotic vortex at 50 Hz sounds impossible on a 14 MHz CPU — 4 bitplanes of
 * `704 × 136` is `47,872` bytes per frame (`2.4 MB/s` raw!). Andromeda pulled
 * it off with three classic Amiga tricks:
 *
 *   1. **Split-Plane Alternating IFF-ANIM `DLTA` Compression**:
 *      Instead of delta-decoding all 4 bitplanes every single VBL, the animation
 *      is split into TWO independent vertical-column delta streams:
 *        - **Stream 0** (`offset 0x00000`) updates only bitplanes 0 & 1
 *        - **Stream 1** (`offset 0x22CDC`) updates only bitplanes 2 & 3
 *      On alternating VBLs, the 68020 decodes ONLY half the bitplanes into the
 *      back buffer (`bgBufs[0]` / `bgBufs[1]`), cutting Chip RAM write traffic
 *      in half while producing an ethereal 50 Hz shimmering motion!
 *   2. **Double-Buffered Interleaved Bitplanes (`$43c0` & `$fec0`)**:
 *      Each half-buffer stores plane A and plane B interleaved line-by-line
 *      (`stride = 176 bytes = 2 × 88`), matching the exact Amiga Blitter /
 *      `BPLxMOD` interleaved memory layout.
 *   3. **Deterministic 68k Carry-PRNG Flying Credits (`$0eec`, seed `$0fda`)**:
 *      All 47 letters across the 6 credits (`andromeda`, `dr.jekyll`, `mr.hyde`,
 *      `interphace`, `archmage`, `view`) start scattered via a 4-word 68020
 *      `addx` carry-chain PRNG and fly into centered 2bpp overlay planes (bits
 *      4–5 of the 64-color AGA palette), while the 24-bit palette breathes using
 *      an exact 129-entry non-linear fade curve (`$02b0`).
 *
 * Porting gotcha: The DLTA decoder must strictly preserve the double-buffer
 * swap cadence (`frontIdx ^= 1`) and 2-frame delta semantics (each `DLTA` chunk
 * encodes the diff against `frame N-2`, NOT `frame N-1`!), otherwise pixels
 * immediately dissolve into rainbow static!
 */

import {
  packAbgr, abgrR, abgrG, abgrB, clamp, divTrunc,
  readU16LE, readI16BE, readU32LE, readU32BE,
} from './fixed.js';

const SRC_W = 704;
const SRC_H = 136;
export const PART01_SRC_W = SRC_W;
export const PART01_SRC_H = SRC_H;
const ROW_BYTES = 88;
const INTERLEAVED_STRIDE = ROW_BYTES * 2; // 0xB0 = 176 bytes
const HALF_BUF_BYTES = INTERLEAVED_STRIDE * SRC_H; // 0x5D80 = 23,936 bytes
const FRAME_BUF_BYTES = HALF_BUF_BYTES * 2; // 0xBB00 = 47,872 bytes
const DLTA_STREAM1_OFFSET = 0x22CDC;

const FONT_STRIDE = 156; // 39 glyphs * 4 bytes (32px wide)
const FONT_H = 38;
const CHARSET = 'abcdefghijklmnopqrstuvwxyz1234567890.,-';

const GLYPH_WIDTHS = new Uint8Array([
  0x14, 0x14, 0x14, 0x14, 0x14, 0x14, 0x14, 0x14, 0x04, // a..i
  0x14, 0x14, 0x14, 0x15, 0x15, 0x14, 0x14, 0x14, 0x14, // j..r
  0x15, 0x14, 0x14, 0x14, 0x14, 0x15, 0x14, 0x15, 0x08, // s..z, 1
  0x15, 0x14, 0x14, 0x15, 0x14, 0x14, 0x15, 0x14, 0x14, // 2..0
  0x04, 0x06, 0x0C,                                     // . , -
]);

const CREDITS = [
  { y: 0x28, spacing: 0x37, text: 'andromeda' },
  { y: 0x28, spacing: 0x28, text: 'dr.jekyll' },
  { y: 0x28, spacing: 0x28, text: 'mr.hyde' },
  { y: 0x28, spacing: 0x28, text: 'interphace' },
  { y: 0x28, spacing: 0x28, text: 'archmage' },
  { y: 0x28, spacing: 0x28, text: 'view' },
];

const BLACK_ABGR = packAbgr(0, 0, 0);

function glyphIndex(ch) {
  const idx = CHARSET.indexOf(ch);
  return idx >= 0 ? idx : 0;
}

function matchTag4(buf, pos, a, b, c, d) {
  return pos + 4 <= buf.length &&
    buf[pos] === a && buf[pos + 1] === b && buf[pos + 2] === c && buf[pos + 3] === d;
}

/** Alpha-blends two XRGB8888 colors by `alpha128 / 128`, returning ABGR32. */
function blendRgbToAbgr(fromRgb, toRgb, alpha128) {
  const a = alpha128 > 128 ? 128 : alpha128;
  const inv = 128 - a;
  const r0 = (fromRgb >>> 16) & 0xFF;
  const g0 = (fromRgb >>> 8) & 0xFF;
  const b0 = fromRgb & 0xFF;
  const r1 = (toRgb >>> 16) & 0xFF;
  const g1 = (toRgb >>> 8) & 0xFF;
  const b1 = toRgb & 0xFF;
  const r = (r0 * inv + r1 * a) >>> 7;
  const g = (g0 * inv + g1 * a) >>> 7;
  const b = (b0 * inv + b1 * a) >>> 7;
  return packAbgr(r, g, b);
}

/** Alpha-blends an ABGR32 color toward an XRGB8888 target by `alpha128 / 128`. */
function blendAbgrToRgb(fromAbgr, toRgb, alpha128) {
  const a = alpha128 > 128 ? 128 : alpha128;
  const inv = 128 - a;
  const r0 = abgrR(fromAbgr);
  const g0 = abgrG(fromAbgr);
  const b0 = abgrB(fromAbgr);
  const r1 = (toRgb >>> 16) & 0xFF;
  const g1 = (toRgb >>> 8) & 0xFF;
  const b1 = toRgb & 0xFF;
  const r = (r0 * inv + r1 * a) >>> 7;
  const g = (g0 * inv + g1 * a) >>> 7;
  const b = (b0 * inv + b1 * a) >>> 7;
  return packAbgr(r, g, b);
}

export class Part01Intro {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.initFrames = assets['part01_init.bin'];
    this.dltaStreams = assets['part01_dlta.bin'];
    this.fontData = assets['part01_font.bin'];

    const fadeBytes = assets['part01_fade_curve.bin'];
    this.fadeCurve = new Uint16Array(129);
    for (let i = 0; i < 129; i++) {
      this.fadeCurve[i] = readU16LE(fadeBytes, i * 2);
    }

    const palBytes = assets['part01_palettes.bin'];
    this.fgTarget = new Uint32Array(3);
    for (let i = 0; i < 3; i++) {
      this.fgTarget[i] = readU32LE(palBytes, i * 4);
    }
    this.bgTarget = new Uint32Array(16);
    for (let i = 0; i < 16; i++) {
      this.bgTarget[i] = readU32LE(palBytes, (3 + i) * 4);
    }

    // Double-buffered 704×136×4bpp background frames (exact layout of $43c0 & $fec0)
    this.bgBufs = [new Uint8Array(FRAME_BUF_BYTES), new Uint8Array(FRAME_BUF_BYTES)];
    this.textOverlay = new Uint8Array(SRC_W * SRC_H);
    this.textDirtyMinY = SRC_H;
    this.textDirtyMaxY = -1;
    this.textDirtyMinX = SRC_W;
    this.textDirtyMaxX = -1;
    this.palette64 = new Uint32Array(64);
    this.lineRgb = new Uint32Array(SRC_W);
    this._hasCopyWithin = typeof Uint32Array !== 'undefined' &&
      typeof Uint32Array.prototype.copyWithin === 'function';
    // 16-frame chunky & dstW-resampled caches populated lazily on first display of each slot.
    this.chunkySlots = new Array(16);
    this.resampSlots = new Array(16);

    // Pre-unpack 39 glyphs' 32×38 2bpp bitplane masks once at init so moving-letter
    // frames never call `readU32BE` or test empty rows/pixels in the hot loop.
    this.glyphP0 = new Uint32Array(39 * FONT_H);
    this.glyphP1 = new Uint32Array(39 * FONT_H);
    for (let gi = 0; gi < 39; gi++) {
      const gOff = gi * 4;
      for (let gy = 0; gy < FONT_H; gy++) {
        this.glyphP0[gi * FONT_H + gy] = readU32BE(this.fontData, (gy * 2) * FONT_STRIDE + gOff);
        this.glyphP1[gi * FONT_H + gy] = readU32BE(this.fontData, (gy * 2 + 1) * FONT_STRIDE + gOff);
      }
    }

    this.wordLetters = [];
    this.suppressText = false;
    this._glyphSpritePix = null;
    this._sprPosX = new Float64Array(12);
    this._sprPosY = new Float64Array(12);
    this._sprObj = {
      wordIdx: 0,
      count: 0,
      opacity: 0,
      moving: false,
      letters: null,
      posX: this._sprPosX,
      posY: this._sprPosY,
      glyphs: null,
    };
    this._sampleW = 0;
    this._sampleSx = null;
    this._initCreditsScatter();
    this.reset();
  }

  reset() {
    this.frontIdx = 0;
    this.bgBufs[0].set(this.initFrames.subarray(0, FRAME_BUF_BYTES));
    this.bgBufs[1].set(this.initFrames.subarray(FRAME_BUF_BYTES, FRAME_BUF_BYTES * 2));
    this.textOverlay.fill(0);
    this.textDirtyMinY = SRC_H;
    this.textDirtyMaxY = -1;
    this.textDirtyMinX = SRC_W;
    this.textDirtyMaxX = -1;
    this.stream0Pos = 0;
    this.stream1Pos = DLTA_STREAM1_OFFSET;
    this.vblTick = 0;
    this.halfStepToggle = false;
    this.wordIdx = 0;
    this.wordTick = 0;
    this.creditsDone = false;
    this._updatePalettes();
  }

  /** Replicates exact 68k PRNG ($0eec, seed $0fda) and word centering ($0c5a..$0cf8). */
  _initCreditsScatter() {
    let d0 = 0xAEC2, d1 = 0x3F2B, d2 = 0xE9AD, d3 = 0xA39E;
    function nextRand() {
      let s = d1 + d0; d1 = s & 0xFFFF; let x = s >>> 16;
      s = d2 + d1 + x; d2 = s & 0xFFFF; x = s >>> 16;
      s = d3 + d2 + x; d3 = s & 0xFFFF; x = s >>> 16;
      s = d0 + d3 + x; d0 = s & 0xFFFF;
      return d0;
    };

    const randDx = new Int32Array(47);
    const randDy = new Int32Array(47);
    for (let i = 0; i < 47; i++) {
      randDx[i] = (nextRand() % 0xC8) - 0x64;
      randDy[i] = (nextRand() % 0x50) - 0x28;
    }

    let rIdx = 0;
    this.wordLetters = CREDITS.map(function (cred) {
      let totalW = 0;
      for (let i = 0; i < cred.text.length; i++) {
        totalW += GLYPH_WIDTHS[glyphIndex(cred.text[i])] + cred.spacing;
      }
      totalW -= cred.spacing;

      let curX = divTrunc(704 - totalW, 2);
      const letters = [];
      for (let i = 0; i < cred.text.length; i++) {
        const g = glyphIndex(cred.text[i]);
        const sx = clamp(curX + randDx[rIdx], 0, 0x28F);
        const sy = clamp(cred.y + randDy[rIdx], 0, 0x61);
        rIdx++;
        letters.push({ glyphIdx: g, startX: sx, startY: sy, targetX: curX, targetY: cred.y });
        curX += GLYPH_WIDTHS[g] + cred.spacing;
      }
      return letters;
    });
  }

  /** Advances Part 1 by one 50Hz PAL VBL (`04_part_0728e6.bin @ $0100`). */
  stepVbl() {
    this.vblTick = (this.vblTick + 1) >>> 0;
    this.halfStepToggle = !this.halfStepToggle;

    const backIdx = 1 - this.frontIdx;
    if (this.halfStepToggle) {
      this.stream0Pos = this._applyDltaHalf(
        this.bgBufs[backIdx].subarray(0, HALF_BUF_BYTES),
        this.stream0Pos,
        0
      );
    } else {
      this.stream1Pos = this._applyDltaHalf(
        this.bgBufs[backIdx].subarray(HALF_BUF_BYTES, FRAME_BUF_BYTES),
        this.stream1Pos,
        DLTA_STREAM1_OFFSET
      );
      this.frontIdx = backIdx;
    }

    if (this.vblTick >= 0x190 && !this.creditsDone) {
      this._stepCredits();
    }
    this._updatePalettes();
  }

  _applyDltaHalf(dstHalf, pos, streamStart) {
    const dlta = this.dltaStreams;
    // "ENDP" = 0x45, 0x4E, 0x44, 0x50 ; "DLTA" = 0x44, 0x4C, 0x54, 0x41
    if (matchTag4(dlta, pos, 0x45, 0x4E, 0x44, 0x50)) {
      pos = streamStart;
    }
    while (pos + 4 <= dlta.length && !matchTag4(dlta, pos, 0x44, 0x4C, 0x54, 0x41)) {
      pos += 2;
    }
    if (pos + 4 > dlta.length) return streamStart;
    pos += 4; // skip "DLTA"

    while (pos + 4 <= dlta.length && !matchTag4(dlta, pos, 0x44, 0x4C, 0x54, 0x41)) {
      const offRaw = readI16BE(dlta, pos);
      const cntRaw = readI16BE(dlta, pos + 2);
      pos += 4;

      let dstOff = offRaw > 0 ? offRaw : 0;
      if (cntRaw < 0) {
        const runLen = -cntRaw;
        const b0 = dlta[pos];
        const b1 = dlta[pos + 1];
        pos += 2;
        for (let k = 0; k < runLen; k++) {
          if (dstOff + ROW_BYTES < dstHalf.length) {
            dstHalf[dstOff] = b0;
            dstHalf[dstOff + ROW_BYTES] = b1;
          }
          dstOff += INTERLEAVED_STRIDE;
        }
      } else {
        for (let k = 0; k < cntRaw; k++) {
          const b0 = dlta[pos];
          const b1 = dlta[pos + 1];
          pos += 2;
          if (dstOff + ROW_BYTES < dstHalf.length) {
            dstHalf[dstOff] = b0;
            dstHalf[dstOff + ROW_BYTES] = b1;
          }
          dstOff += INTERLEAVED_STRIDE;
        }
      }
    }

    if (
      matchTag4(dlta, pos, 0x44, 0x4C, 0x54, 0x41) &&
      matchTag4(dlta, pos + 4, 0x45, 0x4E, 0x44, 0x50)
    ) {
      return streamStart;
    }
    return pos;
  }

  _clearDirtyOverlay() {
    if (this.textDirtyMinY <= this.textDirtyMaxY) {
      this.textOverlay.fill(0, this.textDirtyMinY * SRC_W, (this.textDirtyMaxY + 1) * SRC_W);
      this.textDirtyMinY = SRC_H;
      this.textDirtyMaxY = -1;
      this.textDirtyMinX = SRC_W;
      this.textDirtyMaxX = -1;
    }
  }

  _stepCredits() {
    this.wordTick++;
    if (this.wordTick > 0x132) {
      this.wordTick = 1;
      this.wordIdx++;
      if (this.wordIdx >= CREDITS.length) {
        this.creditsDone = true;
        this._clearDirtyOverlay();
        return;
      }
    }

    if (this.wordTick <= 0x80 && !this.suppressText) {
      this._clearDirtyOverlay();
      const t = this.wordTick;
      const letters = this.wordLetters[this.wordIdx];
      for (let i = 0; i < letters.length; i++) {
        const la = letters[i];
        const x = la.startX + divTrunc((la.targetX - la.startX) * t, 128);
        const y = la.startY + divTrunc((la.targetY - la.startY) * t, 128);
        this._blitGlyph(la.glyphIdx, x, y);
      }
    }
  }

  _blitGlyph(glyphIdx, dstX, dstY) {
    if (dstX >= SRC_W || dstX + 32 <= 0 || dstY >= SRC_H || dstY + FONT_H <= 0) return;
    const gxStart = dstX < 0 ? -dstX : 0;
    const gxEnd = dstX + 32 > SRC_W ? SRC_W - dstX : 32;
    const gyStart = dstY < 0 ? -dstY : 0;
    const gyEnd = dstY + FONT_H > SRC_H ? SRC_H - dstY : FONT_H;

    const p0Arr = this.glyphP0;
    const p1Arr = this.glyphP1;
    const gBase = glyphIdx * FONT_H;
    const overlay = this.textOverlay;

    const x0 = dstX + gxStart;
    const x1 = dstX + gxEnd - 1;
    const y0 = dstY + gyStart;
    const y1 = dstY + gyEnd - 1;
    if (x0 < this.textDirtyMinX) this.textDirtyMinX = x0;
    if (x1 > this.textDirtyMaxX) this.textDirtyMaxX = x1;
    if (y0 < this.textDirtyMinY) this.textDirtyMinY = y0;
    if (y1 > this.textDirtyMaxY) this.textDirtyMaxY = y1;

    for (let gy = gyStart; gy < gyEnd; gy++) {
      const p0 = p0Arr[gBase + gy];
      const p1 = p1Arr[gBase + gy];
      if ((p0 | p1) === 0) continue;
      const rowBase = (dstY + gy) * SRC_W + dstX;
      for (let gx = gxStart; gx < gxEnd; gx++) {
        const shift = 31 - gx;
        const val = ((p0 >>> shift) & 1) | (((p1 >>> shift) & 1) << 1);
        if (val !== 0) overlay[rowBase + gx] |= val;
      }
    }
  }

  _textAlphaAt(wt) {
    if (wt <= 0) return 0;
    if (wt <= 0x80) return this.fadeCurve[wt];
    if (wt < 0xF2) return 128;
    const drop = (wt - 0xF2) * 2;
    const rem = drop < 128 ? 128 - drop : 0;
    return this.fadeCurve[rem < 128 ? rem : 128];
  }

  _updatePalettes() {
    const bgAlpha = this.fadeCurve[this.vblTick < 128 ? this.vblTick : 128];
    const pal = this.palette64;
    for (let bg = 0; bg < 16; bg++) {
      pal[bg] = blendRgbToAbgr(0x000000, this.bgTarget[bg], bgAlpha);
    }
    if (this.suppressText) return;

    let textAlpha = 0;
    if (this.vblTick >= 0x190 && !this.creditsDone) {
      textAlpha = this._textAlphaAt(this.wordTick);
    }

    for (let fgI = 0; fgI < 3; fgI++) {
      const fgCol = this.fgTarget[fgI];
      const base = (fgI + 1) * 16;
      for (let bg = 0; bg < 16; bg++) {
        pal[base + bg] = blendAbgrToRgb(pal[bg], fgCol, textAlpha);
      }
    }
  }

  /** Builds & caches 39 pre-colored `32×38` ABGR32 glyph bitmaps for GPU sprite rendering. */
  getGlyphSpritePixels() {
    if (this._glyphSpritePix) return this._glyphSpritePix;
    const c1 = this.fgTarget[0];
    const c2 = this.fgTarget[1];
    const c3 = this.fgTarget[2];
    const colPal = new Uint32Array([
      0,
      packAbgr((c1 >>> 16) & 0xFF, (c1 >>> 8) & 0xFF, c1 & 0xFF),
      packAbgr((c2 >>> 16) & 0xFF, (c2 >>> 8) & 0xFF, c2 & 0xFF),
      packAbgr((c3 >>> 16) & 0xFF, (c3 >>> 8) & 0xFF, c3 & 0xFF),
    ]);
    const p0Arr = this.glyphP0;
    const p1Arr = this.glyphP1;
    const out = new Array(39);
    for (let gi = 0; gi < 39; gi++) {
      const pix = new Uint32Array(32 * FONT_H);
      const gBase = gi * FONT_H;
      for (let gy = 0; gy < FONT_H; gy++) {
        const p0 = p0Arr[gBase + gy];
        const p1 = p1Arr[gBase + gy];
        if ((p0 | p1) === 0) continue;
        const rowOff = gy * 32;
        for (let gx = 0; gx < 32; gx++) {
          const sh = 31 - gx;
          const v = ((p0 >>> sh) & 1) | (((p1 >>> sh) & 1) << 1);
          if (v !== 0) pix[rowOff + gx] = colPal[v];
        }
      }
      out[gi] = pix;
    }
    this._glyphSpritePix = out;
    return out;
  }

  /** Returns active background cache key `(bgAlpha << 4) | slot` for skipping duplicate uploads. */
  getBgStateKey() {
    const slot = (this.vblTick >>> 1) & 15;
    const bgAlpha = this.fadeCurve[this.vblTick < 128 ? this.vblTick : 128];
    return (bgAlpha << 4) | slot;
  }

  /**
   * Returns 60/120 Hz interpolated letter sprites & group opacity for GPU overlay,
   * or `null` when credits are inactive.
   * @param {number} [alpha=0]
   */
  getTextSprites(alpha = 0) {
    if (this.vblTick < 0x190 || this.creditsDone || this.wordTick === 0) return null;
    const wt = this.wordTick;
    const prevWt = wt <= 1 ? 0 : wt - 1;
    const a0 = this._textAlphaAt(prevWt);
    const a1 = this._textAlphaAt(wt);
    const opacity = (a0 + (a1 - a0) * alpha) / 128;
    if (opacity <= 0.001) return null;

    const letters = this.wordLetters[this.wordIdx];
    const count = letters.length;
    const pxArr = this._sprPosX;
    const pyArr = this._sprPosY;
    const moving = wt <= 0x80;
    if (moving) {
      const tSmooth = prevWt + alpha;
      for (let i = 0; i < count; i++) {
        const la = letters[i];
        pxArr[i] = la.startX + ((la.targetX - la.startX) * tSmooth) / 128;
        pyArr[i] = la.startY + ((la.targetY - la.startY) * tSmooth) / 128;
      }
    } else {
      for (let i = 0; i < count; i++) {
        const la = letters[i];
        pxArr[i] = la.targetX;
        pyArr[i] = la.targetY;
      }
    }
    const obj = this._sprObj;
    obj.wordIdx = this.wordIdx;
    obj.count = count;
    obj.opacity = opacity > 1 ? 1 : opacity;
    obj.moving = moving;
    obj.letters = letters;
    obj.glyphs = this.getGlyphSpritePixels();
    return obj;
  }

  _unpackSlot(slot) {
    const chunky = new Uint8Array(SRC_W * SRC_H);
    const front = this.bgBufs[this.frontIdx];
    for (let sy = 0; sy < SRC_H; sy++) {
      const half0Row = sy * INTERLEAVED_STRIDE;
      const half0P1 = half0Row + ROW_BYTES;
      const half1Row = HALF_BUF_BYTES + half0Row;
      const half1P3 = half1Row + ROW_BYTES;
      const outRow = sy * SRC_W;
      for (let bx = 0; bx < ROW_BYTES; bx++) {
        const b0 = front[half0Row + bx];
        const b1 = front[half0P1 + bx];
        const b2 = front[half1Row + bx];
        const b3 = front[half1P3 + bx];
        if ((b0 | b1 | b2 | b3) === 0) continue;
        const xBase = outRow + (bx << 3);
        chunky[xBase] = ((b0 >>> 7) & 1) | (((b1 >>> 7) & 1) << 1) | (((b2 >>> 7) & 1) << 2) | (((b3 >>> 7) & 1) << 3);
        chunky[xBase + 1] = ((b0 >>> 6) & 1) | (((b1 >>> 6) & 1) << 1) | (((b2 >>> 6) & 1) << 2) | (((b3 >>> 6) & 1) << 3);
        chunky[xBase + 2] = ((b0 >>> 5) & 1) | (((b1 >>> 5) & 1) << 1) | (((b2 >>> 5) & 1) << 2) | (((b3 >>> 5) & 1) << 3);
        chunky[xBase + 3] = ((b0 >>> 4) & 1) | (((b1 >>> 4) & 1) << 1) | (((b2 >>> 4) & 1) << 2) | (((b3 >>> 4) & 1) << 3);
        chunky[xBase + 4] = ((b0 >>> 3) & 1) | (((b1 >>> 3) & 1) << 1) | (((b2 >>> 3) & 1) << 2) | (((b3 >>> 3) & 1) << 3);
        chunky[xBase + 5] = ((b0 >>> 2) & 1) | (((b1 >>> 2) & 1) << 1) | (((b2 >>> 2) & 1) << 2) | (((b3 >>> 2) & 1) << 3);
        chunky[xBase + 6] = ((b0 >>> 1) & 1) | (((b1 >>> 1) & 1) << 1) | (((b2 >>> 1) & 1) << 2) | (((b3 >>> 1) & 1) << 3);
        chunky[xBase + 7] = (b0 & 1) | ((b1 & 1) << 1) | ((b2 & 1) << 2) | ((b3 & 1) << 3);
      }
    }
    this.chunkySlots[slot] = chunky;
    return chunky;
  }

  _getResampledSlot(slot, dstW) {
    if (this._sampleW !== dstW) {
      this._sampleW = dstW;
      this.resampSlots = new Array(16);
      const xArr = new Int16Array(dstW);
      const stepFp = ((SRC_W << 16) / (dstW || 1)) >>> 0;
      let sxFp = 0;
      for (let dx = 0; dx < dstW; dx++) {
        xArr[dx] = sxFp >>> 16;
        sxFp = (sxFp + stepFp) >>> 0;
      }
      this._sampleSx = xArr;
    }
    let resamp = this.resampSlots[slot];
    if (!resamp) {
      let chunky = this.chunkySlots[slot];
      if (!chunky) chunky = this._unpackSlot(slot);
      resamp = new Uint8Array(dstW * SRC_H);
      const sxArr = this._sampleSx;
      for (let sy = 0; sy < SRC_H; sy++) {
        const sBase = sy * SRC_W;
        const dBase = sy * dstW;
        for (let dx = 0; dx < dstW; dx++) {
          resamp[dBase + dx] = chunky[sBase + sxArr[dx]];
        }
      }
      this.resampSlots[slot] = resamp;
    }
    return resamp;
  }

  /**
   * Pre-warms one slice (`0..16`) of the 16-frame vortex cache and JIT loops during
   * the pre-playback black wait so `vbl = 0..400` runs with zero cold stalls.
   * Slices `0..15` unpack/resample one frame each; slice `16` JIT-warms both text
   * and non-text render paths into `scratchFb` then resets back to clean `vbl = 0`.
   * @param {number} sliceIdx
   * @param {number} width
   * @param {number} height
   * @param {Uint32Array} scratchFb
   * @returns {boolean} `true` when warmup is complete and `reset()` has run.
   */
  warmupSlice(sliceIdx, width, height, scratchFb) {
    if (sliceIdx === 0) {
      this.reset();
    }
    if (sliceIdx >= 0 && sliceIdx < 16) {
      const slot = (this.vblTick >>> 1) & 15;
      this._getResampledSlot(slot, width);
      this.stepVbl();
      this.stepVbl();
      return false;
    }
    if (scratchFb) {
      const prevSuppress = this.suppressText;
      this.suppressText = false;
      this.vblTick = 0x190;
      for (let i = 0; i < 6; i++) {
        this._stepCredits();
        this._updatePalettes();
        this.render(scratchFb, width, height);
      }
      this.suppressText = prevSuppress;
    }
    this.getGlyphSpritePixels();
    this.reset();
    return true;
  }

  /** Synchronously warms all 16 vortex slots and render paths for `width x height`. */
  warmup(width, height) {
    const scratchFb = new Uint32Array(width * height);
    for (let s = 0; s <= 16; s++) {
      this.warmupSlice(s, width, height, scratchFb);
    }
  }

  /**
   * Renders the active 704×136 cinemascope frame into an ABGR32 framebuffer.
   * @param {Uint32Array} outFb
   * @param {number} width
   * @param {number} height
   */
  render(outFb, width, height) {
    const dstW = width;
    // Part 1 displays `SRC_H = 136` active PAL scanlines centered inside the
    // 256-line PAL frame (53.1% of 4:3 screen height — exact cinemascope ratio
    // whether `outFb` is non-square 640×256/320×256 or square-pixel 4:3!).
    const dstH = Math.min(height, ((height * SRC_H) / 256) | 0);
    const yOffset = ((height - dstH) / 2) | 0;

    // Only clear top & bottom black letterbox bars (middle `dstH` rows are overwritten)
    if (yOffset > 0) {
      outFb.fill(BLACK_ABGR, 0, yOffset * width);
    }
    const botStart = (yOffset + dstH) * width;
    if (botStart < width * height) {
      outFb.fill(BLACK_ABGR, botStart, width * height);
    }

    const slot = (this.vblTick >>> 1) & 15;
    const resampBuf = this._getResampledSlot(slot, dstW);
    const pal = this.palette64;
    const overlay = this.textOverlay;
    const hasText = !this.suppressText &&
      this.textDirtyMinY <= this.textDirtyMaxY &&
      this.textDirtyMinX <= this.textDirtyMaxX;
    const txtMinY = this.textDirtyMinY;
    const txtMaxY = this.textDirtyMaxY;
    const sampleSx = this._sampleSx;
    const dx0 = hasText ? Math.max(0, (((this.textDirtyMinX * dstW) / SRC_W) | 0) - 1) : 0;
    const dx1 = hasText ? Math.min(dstW - 1, ((((this.textDirtyMaxX + 1) * dstW) / SRC_W) | 0) + 1) : -1;
    let cachedSy = -1;



    for (let dy = 0; dy < dstH; dy++) {
      const sy = ((dy * SRC_H) / dstH) | 0;
      const dstBase = (yOffset + dy) * width;

      // Skip re-decoding the same bitplane scanline when vertical scaling repeats `sy`!
      if (sy === cachedSy) {
        if (this._hasCopyWithin) {
          outFb.copyWithin(dstBase, dstBase - width, dstBase);
        } else {
          outFb.set(outFb.subarray(dstBase - width, dstBase), dstBase);
        }
        continue;
      }
      cachedSy = sy;

      const rBase = sy * dstW;
      const rowHasText = hasText && sy >= txtMinY && sy <= txtMaxY;

      if (rowHasText) {
        for (let dx = 0; dx < dx0; dx++) {
          outFb[dstBase + dx] = pal[resampBuf[rBase + dx]];
        }
        const txtBase = sy * SRC_W;
        for (let dx = dx0; dx <= dx1; dx++) {
          outFb[dstBase + dx] = pal[(overlay[txtBase + sampleSx[dx]] << 4) | resampBuf[rBase + dx]];
        }
        for (let dx = dx1 + 1; dx < dstW; dx++) {
          outFb[dstBase + dx] = pal[resampBuf[rBase + dx]];
        }
      } else {
        for (let dx = 0; dx < dstW; dx++) {
          outFb[dstBase + dx] = pal[resampBuf[rBase + dx]];
        }
      }
    }
  }
}
