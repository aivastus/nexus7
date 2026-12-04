/**
 * ============================================================================
 * Nexus 7 — Part 13: The Legendary Raytraced 3D Extruded Scroller
 * (`14_part_0a3562.bin`, sync `$24:00` – `$27:3E`)
 * ============================================================================
 *
 * CODER FOLKLORE — FAKING REAL-TIME 3D RAYTRACED EXTRUSION WITH BLITTER `$B8`
 * ----------------------------------------------------------------------------
 * Ask any Amiga scener what their jaw-drop moment in *Nexus 7* was, and half of
 * them will immediately say: *"that impossible raytraced 3D metallic scroller!"*
 * Towering chrome letters seem to emerge from a liquid-metal ribbon and plunge
 * straight down off the bottom of the screen at a locked 50 Hz. How on earth
 * did a 1994 Amiga 1200 pull that off?! Four interlocking hardware miracles:
 *
 *   1. **Just 16 Pre-Raytraced Ribbon Frames (`352×96×4bpp`)**:
 *      Andromeda didn't raytrace the letters — they pre-raytraced ONLY 16
 *      looping frames of a tilted, undulating metallic wave ribbon (`framesRaw`).
 *   2. **3D Vector Glyphs + Blitter XOR Fill into Bitplane 5 (`0x0282`)**:
 *      All 30 characters (`a..z . , - !`) are tiny 2D vector outlines pre-rotated
 *      once at init by the zero-multiply 3×3 matrix (`0x053a`), including entry
 *      0 `(-164, 46)` which magically transforms into the exact 3D scroll velocity
 *      `(-264, -980, +136)`! Every VBL, up to 16 active glyphs advance by `vel`,
 *      project onto `352×96`, and Blitter-XOR-fill onto **Bitplane 5** (`mask`).
 *   3. **Single-Pass Blitter Minterm `$B8` Vertical Extrusion (`0x0110`)**:
 *      Here is the genius stroke! One 4-channel Amiga Blitter cookie-cut pass
 *      with `BLTCON0 = $0FB8` runs top-to-bottom executing:
 *        `D[y, x] = mask[y, x] ? tex[y, x] : D[y - 1, x]`
 *      Wherever Bitplane 5 (`mask`) is `1`, it stamps the gleaming metallic
 *      ribbon texel (`pal[16..31]`, bright silver-white top face); wherever
 *      `mask` is `0`, it drags the texel straight down from row `y - 1` into
 *      `pal[0..15]` (cooler silver-blue vertical extruded walls)!
 *   4. **Free Infinite Bottom Walls via Copper `BPLxMOD = -56` (`$eb`)**:
 *      Scanlines `0..95` are pure black (`DIWSTRT = $8c71`); `96..191` display
 *      the 5-bitplane extruded ribbon; and at scanline `192` (`$eb`), the Copper
 *      drops Bitplane 5 (`BPLCON0 = $4201`) and sets **`BPLxMOD = -56`** (negative
 *      line width!) so the Amiga DMA simply re-fetches scanline 95 forever down
 *      to scanline 255 — extruding the 3D pillars to the bottom edge for ZERO
 *      CPU or Blitter cycles!
 *
 * Porting gotchas: Notice `frameIdx = 2` on reset (exact 2-VBL triple-buffered
 * mask ring `$fd0 -> $fd8 -> $fd4`), `fx = 16 + ...` (cropping the 352px `$71..$d1`
 * overscan buffer to the active 320px PAL viewport), and the 4-VBL decrunch
 * lead-in matching stock 14 MHz A1200 timing past `$24:00`!
 */

import { sinQ8, cosQ8, packAbgr, divTrunc, readU16LE, readI16LE, readAbgrPalette } from './fixed.js';
import { resolveWideTarget } from './wide_bg_wings.js';

const FRAME_W = 352;
const FRAME_H = 96;
const NUM_FRAMES = 16;
const MAX_GLYPHS = 30;
const MAX_CONTOURS = 4;
const MAX_PTS = 24;
const MAX_SLOTS = 64;
const BLACK_ABGR = packAbgr(0, 0, 0);
const FLAT_REF_T = 24;
const FLAT_ORTHO_D = 166.0;
const FLAT_SPACING_K = 5.85;
const FLAT_SPEED_PX = 5.85;
const FLAT_SPACE_PX = 48.0;
const FLAT_SLOPE = -34.0 / 245.0;

function sByte(byteOff) {
  return sinQ8((byteOff & 0x0FFF) >> 1);
}

function cByte(byteOff) {
  return cosQ8((byteOff & 0x0FFF) >> 1);
}

function charToGlyph(ch) {
  if (ch >= 97 && ch <= 122) return ch - 97; // 'a'..'z'
  if (ch === 46) return 26; // '.'
  if (ch === 44) return 27; // ','
  if (ch === 45) return 28; // '-'
  if (ch === 33) return 29; // '!'
  return -1;
}

function cloneContours(srcContours, numContours, useFloat) {
  const out = new Array(numContours);
  const Ctor = useFloat ? Float64Array : Int32Array;
  for (let i = 0; i < numContours; i++) {
    const c = srcContours[i];
    out[i] = {
      z: new Ctor(c.z),
      x: new Ctor(c.x),
      y: new Ctor(c.y),
      count: c.count,
    };
  }
  return out;
}

export class Part13Scroller {
  /** @param {Record<string, Uint8Array>} assets */
  constructor(assets) {
    this.pal = readAbgrPalette(assets['part13_palette.bin'], 32, 0);
    this.framesRaw = assets['part13_frames.bin'];
    this.scrolltext = assets['part13_scrolltext.bin'];

    const vfontRaw = assets['part13_vfont.bin'];
    const widthsRaw = assets['part13_widths.bin'];

    // Verbatim 68020 3×3 Q8 rotation matrix (`14_part @ 0x053a..0x0648`)
    let d0 = 0x0D30;
    let d1 = 0x0000;
    let d2 = 0x0F40;
    const d7 = 0x0FFF;

    let d3 = (d0 - d1) & d7;
    let d4 = (d0 + d2) & d7;
    let d5 = (d0 - d2) & d7;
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

    const m0 = (cByte(d2) + cByte(d1)) >> 1; // 245
    const m1 = (sByte(d1) - sByte(d2)) >> 1; // 74
    const m3 = (((cByte(d4) + cByte(d5) - cByte(d3) - cByte(d6)) >> 1) + sByte(a4) - sByte(a5)) >> 1; // -34
    const m4 = (((sByte(d5) + sByte(d3) - sByte(d4) - sByte(d6)) >> 1) + cByte(a4) + cByte(a5)) >> 1; // 110
    const m6 = (((sByte(d4) + sByte(d5) - sByte(d3) - sByte(d6)) >> 1) + cByte(a5) - cByte(a4)) >> 1; // 66
    const m7 = (((cByte(d4) - cByte(d5) - cByte(d3) + cByte(d6)) >> 1) + sByte(a4) + sByte(a5)) >> 1; // -219

    this.glyphs = new Array(MAX_GLYPHS);
    for (let g = 0; g < MAX_GLYPHS; g++) {
      this.glyphs[g] = {
        contours: [],
        numContours: 0,
        widthVbls: readU16LE(widthsRaw, g * 2),
      };
    }

    this.velZ = 0;
    this.velX = 0;
    this.velY = 0;

    // Verbatim `0x0656..0x06ac` parser & 3D pre-transformer
    const totalWords = vfontRaw.byteLength >>> 1;
    let wi = 0;
    let entryIdx = 0;
    if (wi < totalWords) {
      let xRaw = readI16LE(vfontRaw, wi * 2);
      wi++;
      while (true) {
        const contoursTmp = [];
        let nc = 0;
        while (true) {
          const cz = [];
          const cx = [];
          const cy = [];
          while (true) {
            if (wi >= totalWords) break;
            const yRaw = readI16LE(vfontRaw, wi * 2);
            wi++;

            const pxW = xRaw + 160;
            const pyW = yRaw - 46;
            const pz = m6 * pxW + m7 * pyW;
            const px = m0 * pxW + m1 * pyW;
            const py = m3 * pxW + m4 * pyW;

            if (cz.length < MAX_PTS) {
              cz.push(pz);
              cx.push(px);
              cy.push(py);
            }

            if (wi >= totalWords) break;
            xRaw = readI16LE(vfontRaw, wi * 2);
            wi++;
            if (xRaw < 0) break;
          }
          if (cz.length > 0 && nc < MAX_CONTOURS) {
            contoursTmp.push({
              z: new Int32Array(cz),
              x: new Int32Array(cx),
              y: new Int32Array(cy),
              count: cz.length,
            });
            nc++;
          }
          if (wi >= totalWords) break;
          xRaw = readI16LE(vfontRaw, wi * 2);
          wi++;
          if (xRaw < 0) break;
        }

        if (entryIdx === 0) {
          if (nc > 0 && contoursTmp[0].count > 0) {
            this.velZ = contoursTmp[0].z[0];
            this.velX = contoursTmp[0].x[0];
            this.velY = contoursTmp[0].y[0];
          }
        } else if (entryIdx - 1 < MAX_GLYPHS) {
          this.glyphs[entryIdx - 1].contours = contoursTmp;
          this.glyphs[entryIdx - 1].numContours = nc;
        }
        entryIdx++;

        if (wi >= totalWords) break;
        xRaw = readI16LE(vfontRaw, wi * 2);
        wi++;
        if (xRaw < 0) break;
      }
    }

    let trimLen = this.scrolltext.length;
    while (trimLen > 0 && this.scrolltext[trimLen - 1] === 32) {
      trimLen--;
    }
    this.flatTextLen = trimLen;
    let totalFlatPx = 0;

    // Pre-project canonical 3D beveled glyphs with orthographic constant depth `FLAT_ORTHO_D`
    // so parallel vertical stems keep uniform inter-letter spacing from top to bottom across
    // widescreen displays instead of perspective-flaring bottoms touching before tops do.
    let flatGlobalMinX = 1e9;
    for (let g = 0; g < MAX_GLYPHS; g++) {
      const glyph = this.glyphs[g];
      const fContours = new Array(glyph.numContours);
      let gMaxX = -1e9;
      for (let ci = 0; ci < glyph.numContours; ci++) {
        const c = glyph.contours[ci];
        const px = new Float32Array(c.count);
        const py = new Float32Array(c.count);
        for (let pi = 0; pi < c.count; pi++) {
          const cx = c.x[pi] + FLAT_REF_T * this.velX;
          const cy = c.y[pi] + FLAT_REF_T * this.velY;
          const sx = cx / FLAT_ORTHO_D;
          const sy = cy / FLAT_ORTHO_D + 144.0;
          px[pi] = sx;
          py[pi] = sy;
          if (sx < flatGlobalMinX) flatGlobalMinX = sx;
          if (sx > gMaxX) gMaxX = sx;
        }
        fContours[ci] = { px: px, py: py, count: c.count };
      }
      glyph.flatContours = fContours;
      glyph.flatMaxPx = gMaxX;
      glyph.flatAdvPx = glyph.widthVbls * FLAT_SPACING_K;
    }
    if (flatGlobalMinX < 1e8) {
      for (let g = 0; g < MAX_GLYPHS; g++) {
        const glyph = this.glyphs[g];
        glyph.flatMaxPx -= flatGlobalMinX;
        for (let ci = 0; ci < glyph.numContours; ci++) {
          const fc = glyph.flatContours[ci];
          for (let pi = 0; pi < fc.count; pi++) {
            fc.px[pi] -= flatGlobalMinX;
          }
        }
      }
    }
    for (let si = 0; si < this.flatTextLen; si++) {
      const gi = charToGlyph(this.scrolltext[si]);
      totalFlatPx += gi >= 0 ? this.glyphs[gi].flatAdvPx : FLAT_SPACE_PX;
    }
    this.flatTotalPx = totalFlatPx;

    this.mask = new Uint8Array(FRAME_W * FRAME_H);
    this.fb96 = new Uint8Array(FRAME_W * FRAME_H);
    this.colVal = new Uint8Array(FRAME_W);
    this.row95Abgr320 = new Uint32Array(320);
    this.row95Abgr640 = new Uint32Array(640);
    this.nodesScratch = new Int32Array(MAX_PTS);
    this.sxScratch = new Int32Array(MAX_PTS);
    this.syScratch = new Int32Array(MAX_PTS);
    this.dirty = true;
    this.wideDirty = true;
    this.glActive = false;
    this.prevFrameIdx = 2;
    this._stepVelX = this.velX;
    this._stepVelY = this.velY;
    this._stepVelZ = this.velZ;
    this._stepSpeed = 1;
    this.glWallVerts = new Float32Array(2048 * 6 * 4);
    this.glFanVerts = new Float32Array(2048 * 4);
    this.glFanStarts = new Int32Array(256);
    this.glFanCounts = new Int32Array(256);
    this._glSx = new Float32Array(MAX_PTS);
    this._glSy = new Float32Array(MAX_PTS);
    this._glState = {
      loW: 320,
      frame0: 2,
      frame1: 2,
      waveAlpha: 0,
      wallVerts: this.glWallVerts,
      wallVertCount: 0,
      fanVerts: this.glFanVerts,
      fanVertCount: 0,
      fanStarts: this.glFanStarts,
      fanCounts: this.glFanCounts,
      contourCount: 0,
    };
    this.wideEnabled = false;
    this.wideLoW = 0;
    this.wBufLoW = 0;
    this.wFrameH = 0;
    this.wFxOff = 0;
    this.wFyOff = 0;

    // Lazy arbitrary-aspect widescreen mask, extruded buffer & precomputed ribbon UV map
    this.wideMask = null;
    this.wideFb = null;
    this.wideColVal = null;
    this.wideRowLastLo = null;
    this.wideRowLastHi = null;
    this.wideRibbonMap = null; // -1 = outside ribbon, else `srcY * 352 + srcX`
    this.ribbonColMinNZ = null;
    this.ribbonColMaxNZ = null;

    this.reset();
  }

  _ensureRibbonBounds() {
    if (this.ribbonColMinNZ) return;
    const minNZ = new Int16Array(FRAME_W);
    const maxNZ = new Int16Array(FRAME_W);
    const fr = this.framesRaw;
    for (let x = 0; x < FRAME_W; x++) {
      let mn = FRAME_H;
      let mx = -1;
      for (let y = 0; y < FRAME_H; y++) {
        let allNonZero = true;
        for (let f = 0; f < NUM_FRAMES; f++) {
          const m = y * FRAME_W + x;
          const packedB = fr[f * FRAME_H * 176 + (m >>> 1)];
          const texV = (m & 1) === 0 ? (packedB >>> 4) : (packedB & 0x0F);
          if (texV === 0) {
            allNonZero = false;
            break;
          }
        }
        if (allNonZero) {
          if (y < mn) mn = y;
          if (y > mx) mx = y;
        }
      }
      minNZ[x] = mn;
      maxNZ[x] = mx;
    }
    this.ribbonColMinNZ = minNZ;
    this.ribbonColMaxNZ = maxNZ;
  }

  _ensureWideBuffers(loW) {
    if (this.wideMask && this.wBufLoW === loW) return;
    this._ensureRibbonBounds();
    const fxOff = (loW - FRAME_W) >> 1; // maps 4:3 active fx=16..335 cleanly into center of loW
    const extraR = Math.max(0, (loW - fxOff) - 335);
    const fyOff = Math.min(72, Math.max(32, Math.ceil(extraR * 0.16) + 29));
    const frameH = Math.min(256 - (96 - fyOff), FRAME_H + fyOff * 2);
    this.wBufLoW = loW;
    this.wFrameH = frameH;
    this.wFxOff = fxOff;
    this.wFyOff = fyOff;

    this.wideMask = new Uint8Array(loW * frameH);
    this.wideFb = new Uint8Array(loW * frameH);
    this.wideColVal = new Uint8Array(loW);
    this.wideRowLastLo = new Uint32Array(loW);
    this.wideRowLastHi = new Uint32Array(loW << 1);

    // Precompute exact diagonal perspective continuation of the 352×96 chrome ribbon.
    // Clamp wing UVs to `[0, 1]` within per-column all-frame non-zero bounds so wings
    // never emit `-1` / `0` black wall dropouts, keep left/right boundaries seam-free,
    // and reflect right wings strictly within calm distant columns (`320..350`) instead
    // of folding bright high-contrast center highlights back onto distant walls.
    const minNZ = this.ribbonColMinNZ;
    const maxNZ = this.ribbonColMaxNZ;
    const L_LEN = 48;
    const L_SPAN = L_LEN * 2;
    const R_MIN = 320;
    const R_MAX = 350;
    const R_LEN = R_MAX - R_MIN;
    const R_SPAN = R_LEN * 2;
    const map = new Int32Array(loW * frameH);
    for (let wy = 0; wy < frameH; wy++) {
      const fy = wy - fyOff;
      const rowOff = wy * loW;
      for (let wx = 0; wx < loW; wx++) {
        const fx = wx - fxOff;
        const topFy = 28.83 - 0.138776 * fx;
        let v = (fy - topFy) / 46.37;
        if (v < 0) v = 0;
        if (v > 1) v = 1;
        let srcX;
        if (fx >= 0 && fx <= R_MAX) {
          srcX = fx;
        } else if (fx > R_MAX) {
          const d = fx - R_MAX;
          const p = d % R_SPAN;
          srcX = p <= R_LEN ? (R_MAX - p) : (R_MIN + (p - R_LEN));
        } else {
          const d = -fx;
          const p = d % L_SPAN;
          srcX = p <= L_LEN ? p : (L_SPAN - p);
        }
        const mn = minNZ[srcX];
        const mx = maxNZ[srcX];
        let srcY = Math.round(mn + v * (mx - mn));
        if (srcY < mn) srcY = mn;
        if (srcY > mx) srcY = mx;
        map[rowOff + wx] = srcY * FRAME_W + srcX;
      }
    }
    this.wideRibbonMap = map;
    this.wideDirty = true;
  }

  reset() {
    this.vbl = 0;
    // Exact triple-buffered mask ring (`$fd0 -> $fd8 -> $fd4`) +2 frame phase
    this.frameIdx = 2;
    this.prevFrameIdx = 2;
    this.slots = [];
    for (let si = 0; si < MAX_SLOTS; si++) {
      this.slots.push({
        contours: [],
        numContours: 0,
        timer: 0,
        spawnedNext: false,
        flatGi: -1,
        flatX: 0,
        flatMaxPx: 0,
      });
    }
    this.head = 0;
    this.tail = 1;
    this.slots[0].numContours = 0;
    this.slots[0].timer = 1;
    this.textPos = 0;
    this.finished = false;
    this.scrollExited = false;
    this.flatMode = false;
    this.flatNextX = 0;
    this.flatAllSpawned = false;
    this.flatIdlePause = 0;
    this._stepVelX = this.velX;
    this._stepVelY = this.velY;
    this._stepVelZ = this.velZ;
    this._stepSpeed = 1;
    this.mask.fill(0);
    this.fb96.fill(0);
    if (this.wideMask) this.wideMask.fill(0);
    if (this.wideFb) this.wideFb.fill(0);
    this.dirty = false;
    this.wideDirty = false;
  }

  drawFilledPolyW(maskDst, w, h, ptsX, ptsY, n) {
    if (n < 3) return;
    let minY = h;
    let maxY = -1;
    for (let i = 0; i < n; i++) {
      const py = ptsY[i];
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    minY = Math.max(0, minY);
    maxY = Math.min(h - 1, maxY);
    if (minY > maxY) return;

    const nodes = this.nodesScratch;
    for (let y = minY; y <= maxY; y++) {
      let nc = 0;
      let j = n - 1;
      for (let i = 0; i < n; i++) {
        const yi = ptsY[i];
        const yj = ptsY[j];
        if ((yi < y && yj >= y) || (yj < y && yi >= y)) {
          if (nc < MAX_PTS) {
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
      const rowBase = y * w;
      for (let k = 0; k + 1 < nc; k += 2) {
        const x0 = Math.max(0, nodes[k]);
        const x1 = Math.min(w - 1, nodes[k + 1]);
        for (let x = x0; x <= x1; x++) {
          maskDst[rowBase + x] ^= 1;
        }
      }
    }
  }

  drawFilledPoly(ptsX, ptsY, n) {
    if (n < 3) return;
    let minY = FRAME_H;
    let maxY = -1;
    for (let i = 0; i < n; i++) {
      const py = ptsY[i];
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    minY = Math.max(0, minY);
    maxY = Math.min(FRAME_H - 1, maxY);
    if (minY > maxY) return;

    const nodes = this.nodesScratch;
    const mask = this.mask;

    for (let y = minY; y <= maxY; y++) {
      let nc = 0;
      let j = n - 1;
      for (let i = 0; i < n; i++) {
        const yi = ptsY[i];
        const yj = ptsY[j];
        if ((yi < y && yj >= y) || (yj < y && yi >= y)) {
          if (nc < MAX_PTS) {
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
      const rowBase = y * FRAME_W;
      for (let k = 0; k + 1 < nc; k += 2) {
        const x0 = Math.max(0, nodes[k]);
        const x1 = Math.min(FRAME_W - 1, nodes[k + 1]);
        for (let x = x0; x <= x1; x++) {
          mask[rowBase + x] ^= 1;
        }
      }
    }
  }

  stepVbl() {
    this.vbl++;
    // Authentic stock 14 MHz A1200 decrunch lead-in (4 VBLs past `$24:00`)
    if (this.vbl <= 4) return;

    // 1. Exact 16-frame loop of the pre-raytraced metallic ribbon
    this.prevFrameIdx = this.frameIdx;
    this.frameIdx = (this.frameIdx + 1) & (NUM_FRAMES - 1);

    // 2. Step active characters & spawn/retire:
    //    - 4:3 (`activeWideW <= 320`): bit-exact Amiga 3D trajectory for Zig parity
    //    - Widescreen (`activeWideW > 320`): flattened constant horizontal `FLAT_SPEED_PX`
    //      across the whole viewport with clean off-left completion (`scrollExited`)
    const activeWideW = this.wideLoW > 320 ? this.wideLoW : (this.wideEnabled ? 424 : 0);
    if (activeWideW > 320) {
      const needSpeed = (this.flatTotalPx + activeWideW + 24) / 1640;
      const flatSpeed = needSpeed > FLAT_SPEED_PX ? needSpeed : FLAT_SPEED_PX;
      this._flatStepPx = flatSpeed;
      if (!this.flatMode) {
        this.flatMode = true;
        this.head = 0;
        this.tail = 0;
        this.textPos = 0;
        this.flatNextX = activeWideW + 8;
        this.flatAllSpawned = false;
        this.scrollExited = false;
        this.flatIdlePause = 0;
      }

      let si = this.head;
      while (si !== this.tail) {
        this.slots[si].flatX -= flatSpeed;
        si = (si + 1) & (MAX_SLOTS - 1);
      }
      this.flatNextX -= flatSpeed;

      while (this.head !== this.tail) {
        const hs = this.slots[this.head];
        if (hs.flatX + hs.flatMaxPx < -6) {
          this.head = (this.head + 1) & (MAX_SLOTS - 1);
        } else {
          break;
        }
      }

      while (!this.flatAllSpawned && this.flatNextX <= activeWideW + 8) {
        if (this.textPos < this.flatTextLen) {
          const ch = this.scrolltext[this.textPos++];
          const gi = charToGlyph(ch);
          if (gi >= 0) {
            const g = this.glyphs[gi];
            const nextSlot = this.tail;
            if (((nextSlot + 1) & (MAX_SLOTS - 1)) === this.head) break;
            const ns = this.slots[nextSlot];
            ns.flatGi = gi;
            ns.flatX = this.flatNextX;
            ns.flatMaxPx = g.flatMaxPx;
            ns.numContours = g.numContours;
            this.tail = (nextSlot + 1) & (MAX_SLOTS - 1);
            this.flatNextX += g.flatAdvPx;
          } else {
            this.flatNextX += FLAT_SPACE_PX;
          }
        } else {
          this.flatAllSpawned = true;
          this.finished = true;
        }
      }

      if (this.flatAllSpawned && this.head === this.tail) {
        this.scrollExited = true;
        this.flatIdlePause++;
        if (this.flatIdlePause > 120) {
          this.textPos = 0;
          this.flatNextX = activeWideW + 8;
          this.flatAllSpawned = false;
          this.flatIdlePause = 0;
        }
      }

      this.dirty = true;
      this.wideDirty = true;
      return;
    }

    this.flatMode = false;
    const vx = this.velX;
    const vy = this.velY;
    const vz = this.velZ;
    this._stepVelX = vx;
    this._stepVelY = vy;
    this._stepVelZ = vz;
    this._stepSpeed = 1;

    let slotIdx = this.head;
    while (slotIdx !== this.tail) {
      const slot = this.slots[slotIdx];
      for (let ci = 0; ci < slot.numContours; ci++) {
        const c = slot.contours[ci];
        for (let pi = 0; pi < c.count; pi++) {
          c.z[pi] += vz;
          c.x[pi] += vx;
          c.y[pi] += vy;
        }
      }

      slot.timer--;
      if (slot.timer === 0) {
        const nextSlot = this.tail;
        if (this.textPos < this.scrolltext.length) {
          const ch = this.scrolltext[this.textPos++];
          const gi = charToGlyph(ch);
          if (gi >= 0) {
            const g = this.glyphs[gi];
            this.slots[nextSlot] = {
              contours: cloneContours(g.contours, g.numContours, false),
              numContours: g.numContours,
              timer: g.widthVbls,
              spawnedNext: false,
              flatGi: -1,
              flatX: 0,
              flatMaxPx: 0,
            };
          } else {
            this.slots[nextSlot] = {
              contours: [],
              numContours: 0,
              timer: 11,
              spawnedNext: false,
              flatGi: -1,
              flatX: 0,
              flatMaxPx: 0,
            };
          }
        } else {
          this.finished = true;
          this.scrollExited = true;
          this.textPos = 0;
          this.slots[nextSlot] = {
            contours: [],
            numContours: 0,
            timer: 11,
            spawnedNext: false,
            flatGi: -1,
            flatX: 0,
            flatMaxPx: 0,
          };
        }
        this.tail = (this.tail + 1) & (MAX_SLOTS - 1);
      }

      if (slot.timer === -65) {
        this.head = (this.head + 1) & (MAX_SLOTS - 1);
      }

      slotIdx = (slotIdx + 1) & (MAX_SLOTS - 1);
    }

    // Mark raster dirty so `render()` builds `mask` & `fb96` ONCE per drawn frame
    // instead of repeating 33,792-pixel extrusion on every catch-up VBL!
    this.dirty = true;
    this.wideDirty = true;
  }

  /** Returns static metallic wave frames, column NZ bounds & palette for WebGL 3D Part 13 init. */
  getGlStaticData() {
    this._ensureRibbonBounds();
    return {
      pal: this.pal,
      framesRaw: this.framesRaw,
      minNZ: this.ribbonColMinNZ,
      maxNZ: this.ribbonColMaxNZ,
    };
  }

  /**
   * Builds floating-point 3D extruded chrome wall quads and stencil fan polygons in
   * `[0..loW] x [0..256]` Amiga screen space for smooth full-resolution WebGL 3D rendering.
   * @param {number} [alpha=0]
   * @param {number} [loWOverride=0]
   */
  getGlFrameState(alpha = 0, loWOverride = 0) {
    const loW = loWOverride > 320 ? loWOverride : (this.wideLoW > 320 ? this.wideLoW : 320);
    const a = (alpha > 0 && alpha < 1 && this.vbl > 4) ? alpha : 0;
    const st = this._glState;
    st.loW = loW;
    st.frame0 = this.prevFrameIdx;
    st.frame1 = this.frameIdx;
    st.waveAlpha = a;

    if (this.vbl <= 4) {
      st.wallVertCount = 0;
      st.fanVertCount = 0;
      st.contourCount = 0;
      return st;
    }

    const back = a > 0 ? (1 - a) : 0;
    const flatShiftX = this.flatMode ? ((this._flatStepPx || FLAT_SPEED_PX) * back) : 0;
    const ox = this._stepVelX * back;
    const oy = this._stepVelY * back;
    const oz = this._stepVelZ * back;
    const halfW = loW * 0.5;

    const sxArr = this._glSx;
    const syArr = this._glSy;
    const wallVerts = this.glWallVerts;
    const fanVerts = this.glFanVerts;
    const fanStarts = this.glFanStarts;
    const fanCounts = this.glFanCounts;

    let wv = 0;
    let fv = 0;
    let cc = 0;
    const maxWallTrisVerts = (wallVerts.length / 4) | 0;
    const maxFanVerts = (fanVerts.length / 4) | 0;

    let slotIdx = this.head;
    while (slotIdx !== this.tail) {
      const slot = this.slots[slotIdx];
      const fGlyph = (this.flatMode && slot.flatGi >= 0) ? this.glyphs[slot.flatGi] : null;
      const numC = fGlyph ? fGlyph.numContours : slot.numContours;
      const flatXOff = fGlyph ? (slot.flatX + flatShiftX) : 0;
      const flatYOff = fGlyph ? ((flatXOff - halfW) * FLAT_SLOPE) : 0;
      for (let ci = 0; ci < numC; ci++) {
        let n;
        if (fGlyph) {
          const fc = fGlyph.flatContours[ci];
          n = fc.count;
          if (n < 3) continue;
          for (let pi = 0; pi < n; pi++) {
            sxArr[pi] = fc.px[pi] + flatXOff;
            syArr[pi] = fc.py[pi] + flatYOff;
          }
        } else {
          const c = slot.contours[ci];
          n = c.count;
          if (n < 3) continue;
          let ok = true;
          for (let pi = 0; pi < n; pi++) {
            const denom = (c.z[pi] - oz) / 256.0 + 128.0;
            if (denom <= 1.0) {
              ok = false;
              break;
            }
            sxArr[pi] = (c.x[pi] - ox) / denom + halfW;
            syArr[pi] = (c.y[pi] - oy) / denom + 144.0;
          }
          if (!ok) continue;
        }

        if (cc < fanStarts.length && fv + n <= maxFanVerts) {
          fanStarts[cc] = fv;
          fanCounts[cc] = n;
          cc++;
          for (let pi = 0; pi < n; pi++) {
            const o = fv * 4;
            fanVerts[o] = sxArr[pi];
            fanVerts[o + 1] = syArr[pi];
            fanVerts[o + 2] = sxArr[pi];
            fanVerts[o + 3] = syArr[pi];
            fv++;
          }
        }

        if (wv + n * 6 <= maxWallTrisVerts) {
          for (let pi = 0; pi < n; pi++) {
            const pj = (pi + 1) < n ? (pi + 1) : 0;
            const x0 = sxArr[pi], y0 = syArr[pi];
            const x1 = sxArr[pj], y1 = syArr[pj];
            if (x0 === x1) continue;
            // Quad extruded downward from edge (x0,y0)->(x1,y1) to bottom edge y=256
            let o = wv * 4;
            wallVerts[o] = x0; wallVerts[o + 1] = y0; wallVerts[o + 2] = x0; wallVerts[o + 3] = y0;
            wallVerts[o + 4] = x1; wallVerts[o + 5] = y1; wallVerts[o + 6] = x1; wallVerts[o + 7] = y1;
            wallVerts[o + 8] = x1; wallVerts[o + 9] = 256.0; wallVerts[o + 10] = x1; wallVerts[o + 11] = y1;
            wallVerts[o + 12] = x0; wallVerts[o + 13] = y0; wallVerts[o + 14] = x0; wallVerts[o + 15] = y0;
            wallVerts[o + 16] = x1; wallVerts[o + 17] = 256.0; wallVerts[o + 18] = x1; wallVerts[o + 19] = y1;
            wallVerts[o + 20] = x0; wallVerts[o + 21] = 256.0; wallVerts[o + 22] = x0; wallVerts[o + 23] = y0;
            wv += 6;
          }
        }
      }
      slotIdx = (slotIdx + 1) & (MAX_SLOTS - 1);
    }

    st.wallVertCount = wv;
    st.fanVertCount = fv;
    st.contourCount = cc;
    return st;
  }

  _rebuildWideFrame(alpha = 0) {
    this.wideDirty = false;
    const loW = this.wBufLoW;
    const frameH = this.wFrameH;
    const fxOff = this.wFxOff;
    const fyOff = this.wFyOff;
    const back = (alpha > 0 && alpha < 1 && this.vbl > 4) ? (1 - alpha) : 0;
    const flatShiftX = this.flatMode ? ((this._flatStepPx || FLAT_SPEED_PX) * back) : 0;
    const ox = back > 0 ? Math.round(this._stepVelX * back) : 0;
    const oy = back > 0 ? Math.round(this._stepVelY * back) : 0;
    const oz = back > 0 ? Math.round(this._stepVelZ * back) : 0;
    const mask = this.wideMask;
    mask.fill(0);
    const sx = this.sxScratch;
    const sy = this.syScratch;
    let slotIdx = this.head;
    const halfLoW = loW * 0.5;
    while (slotIdx !== this.tail) {
      const slot = this.slots[slotIdx];
      const fGlyph = (this.flatMode && slot.flatGi >= 0) ? this.glyphs[slot.flatGi] : null;
      const numC = fGlyph ? fGlyph.numContours : slot.numContours;
      const flatXOff = fGlyph ? (slot.flatX + flatShiftX) : 0;
      const flatYOff = fGlyph ? ((flatXOff - halfLoW) * FLAT_SLOPE) : 0;
      for (let ci = 0; ci < numC; ci++) {
        if (fGlyph) {
          const fc = fGlyph.flatContours[ci];
          if (fc.count < 3) continue;
          for (let pi = 0; pi < fc.count; pi++) {
            sx[pi] = Math.round(fc.px[pi] + flatXOff);
            sy[pi] = Math.round(fc.py[pi] + flatYOff - 96.0 + fyOff);
          }
          this.drawFilledPolyW(mask, loW, frameH, sx, sy, fc.count);
        } else {
          const c = slot.contours[ci];
          if (c.count < 3) continue;
          let ok = true;
          for (let pi = 0; pi < c.count; pi++) {
            const denom = ((c.z[pi] - oz) >> 8) + 128;
            if (denom <= 1) {
              ok = false;
              break;
            }
            sx[pi] = divTrunc(c.x[pi] - ox, denom) + 176 + fxOff;
            sy[pi] = divTrunc(c.y[pi] - oy, denom) + 48 + fyOff;
          }
          if (ok) {
            this.drawFilledPolyW(mask, loW, frameH, sx, sy, c.count);
          }
        }
      }
      slotIdx = (slotIdx + 1) & (MAX_SLOTS - 1);
    }

    const fbase = this.frameIdx * FRAME_H * 176;
    const framesRaw = this.framesRaw;
    const fb = this.wideFb;
    const colVal = this.wideColVal;
    const rMap = this.wideRibbonMap;
    colVal.fill(0);

    for (let wy = 0; wy < frameH; wy++) {
      const mrow = wy * loW;
      for (let wx = 0; wx < loW; wx++) {
        if (mask[mrow + wx] !== 0) {
          const mIdx = rMap[mrow + wx];
          let texV = 0;
          if (mIdx >= 0) {
            const packedB = framesRaw[fbase + (mIdx >>> 1)];
            texV = (mIdx & 1) === 0 ? (packedB >>> 4) : (packedB & 0x0F);
          }
          colVal[wx] = texV;
          fb[mrow + wx] = 16 | texV;
        } else {
          fb[mrow + wx] = colVal[wx];
        }
      }
    }
  }

  _rebuildFrame(alpha = 0) {
    this.dirty = false;
    // 3. Project & XOR-fill all active 3D contours onto 352×96 bitplane 5
    const back = (alpha > 0 && alpha < 1 && this.vbl > 4) ? (1 - alpha) : 0;
    const ox = back > 0 ? Math.round(this._stepVelX * back) : 0;
    const oy = back > 0 ? Math.round(this._stepVelY * back) : 0;
    const oz = back > 0 ? Math.round(this._stepVelZ * back) : 0;
    this.mask.fill(0);
    const sx = this.sxScratch;
    const sy = this.syScratch;
    let slotIdx = this.head;
    while (slotIdx !== this.tail) {
      const slot = this.slots[slotIdx];
      for (let ci = 0; ci < slot.numContours; ci++) {
        const c = slot.contours[ci];
        if (c.count < 3) continue;
        let ok = true;
        for (let pi = 0; pi < c.count; pi++) {
          const denom = ((c.z[pi] - oz) >> 8) + 128;
          if (denom <= 1) {
            ok = false;
            break;
          }
          sx[pi] = divTrunc(c.x[pi] - ox, denom) + 176;
          sy[pi] = divTrunc(c.y[pi] - oy, denom) + 48;
        }
        if (ok) {
          this.drawFilledPoly(sx, sy, c.count);
        }
      }
      slotIdx = (slotIdx + 1) & (MAX_SLOTS - 1);
    }

    // 4. Exact Amiga Blitter minterm `$B8` vertical extrusion
    const fbase = this.frameIdx * FRAME_H * 176;
    const framesRaw = this.framesRaw;
    const mask = this.mask;
    const fb96 = this.fb96;
    const colVal = this.colVal;
    colVal.fill(0);

    for (let y = 0; y < FRAME_H; y++) {
      const mrow = y * FRAME_W;
      const trow = fbase + y * 176;
      for (let x = 0; x < FRAME_W; x++) {
        if (mask[mrow + x] !== 0) {
          const packedB = framesRaw[trow + (x >>> 1)];
          const texV = (x & 1) === 0 ? (packedB >>> 4) : (packedB & 0x0F);
          colVal[x] = texV;
          fb96[mrow + x] = 16 | texV; // Bitplane 5 = 1: lit top face
        } else {
          fb96[mrow + x] = colVal[x]; // Bitplane 5 = 0: extruded vertical wall
        }
      }
    }
  }

  render(outFb, width, height, alpha = 0) {
    const a = (alpha > 0 && alpha < 1 && this.vbl > 4) ? alpha : 0;
    // Native arbitrary-aspect widescreen 3D extruded chrome scroller
    const wt = resolveWideTarget(width, height, this.wideLoW);
    if (wt) {
      const loW = wt.loW;
      this.wideEnabled = true;
      this.wideLoW = loW;
      this._ensureWideBuffers(loW);
      if (this.wideDirty || a > 0) {
        this._rebuildWideFrame(a);
        if (a > 0) this.wideDirty = true;
      }
      const pal = this.pal;
      const wFb = this.wideFb;
      const frameH = this.wFrameH;
      const topBlackRows = 96 - this.wFyOff;
      const extStartRow = topBlackRows + frameH;
      const lastRow = (frameH - 1) * loW;

      outFb.fill(BLACK_ABGR, 0, topBlackRows * width);
      if (wt.hires) {
        for (let wy = 0; wy < frameH; wy++) {
          const rowOff = wy * loW;
          const dstBase = (wy + topBlackRows) * width;
          for (let wx = 0, d = dstBase; wx < loW; wx++, d += 2) {
            const c = pal[wFb[rowOff + wx]];
            outFb[d] = c;
            outFb[d + 1] = c;
          }
        }
        const rLast = this.wideRowLastHi;
        for (let wx = 0, d = 0; wx < loW; wx++, d += 2) {
          const c = pal[wFb[lastRow + wx] & 0x0F];
          rLast[d] = c;
          rLast[d + 1] = c;
        }
        for (let sy = extStartRow; sy < 256; sy++) {
          outFb.set(rLast, sy * width);
        }
      } else {
        for (let wy = 0; wy < frameH; wy++) {
          const rowOff = wy * loW;
          const dstBase = (wy + topBlackRows) * loW;
          for (let wx = 0; wx < loW; wx++) {
            outFb[dstBase + wx] = pal[wFb[rowOff + wx]];
          }
        }
        const rLast = this.wideRowLastLo;
        for (let wx = 0; wx < loW; wx++) {
          rLast[wx] = pal[wFb[lastRow + wx] & 0x0F];
        }
        for (let sy = extStartRow; sy < 256; sy++) {
          outFb.set(rLast, sy * loW);
        }
      }
      return;
    }

    if (this.dirty || a > 0) {
      this._rebuildFrame(a);
      if (a > 0) this.dirty = true;
    }
    const pal = this.pal;
    const fb96 = this.fb96;
    const lastRow = (FRAME_H - 1) * FRAME_W;

    if (width === 320 && height === 256) {
      outFb.fill(BLACK_ABGR, 0, 96 * 320);
      for (let sy = 0; sy < 96; sy++) {
        const rowOff = sy * FRAME_W + 16;
        const dstBase = (sy + 96) * 320;
        for (let dx = 0; dx < 320; dx++) {
          outFb[dstBase + dx] = pal[fb96[rowOff + dx]];
        }
      }
      const r95 = this.row95Abgr320;
      const lastOff = lastRow + 16;
      for (let dx = 0; dx < 320; dx++) {
        r95[dx] = pal[fb96[lastOff + dx] & 0x0F];
      }
      for (let sy = 192; sy < 256; sy++) {
        outFb.set(r95, sy * 320);
      }
      return;
    }

    if (width === 640 && height === 256) {
      outFb.fill(BLACK_ABGR, 0, 96 * 640);
      for (let sy = 0; sy < 96; sy++) {
        const rowOff = sy * FRAME_W + 16;
        const dstBase = (sy + 96) * 640;
        for (let sx = 0, d = dstBase; sx < 320; sx++, d += 2) {
          const c = pal[fb96[rowOff + sx]];
          outFb[d] = c;
          outFb[d + 1] = c;
        }
      }
      const r95 = this.row95Abgr640;
      const lastOff = lastRow + 16;
      for (let sx = 0, d = 0; sx < 320; sx++, d += 2) {
        const c = pal[fb96[lastOff + sx] & 0x0F];
        r95[d] = c;
        r95[d + 1] = c;
      }
      for (let sy = 192; sy < 256; sy++) {
        outFb.set(r95, sy * 640);
      }
      return;
    }

    for (let dy = 0; dy < height; dy++) {
      const sy = ((dy * 256) / height) | 0;
      const dstBase = dy * width;

      if (sy < 96) {
        outFb.fill(BLACK_ABGR, dstBase, dstBase + width);
        continue;
      }

      if (sy < 192) {
        const rowOff = (sy - 96) * FRAME_W;
        for (let dx = 0; dx < width; dx++) {
          const fx = 16 + (((dx * 320) / width) | 0);
          outFb[dstBase + dx] = pal[fb96[rowOff + fx]];
        }
      } else {
        // Copper wait `$eb`: `BPLxMOD = -56` repeats row 95 in 4-bitplane wall palette
        for (let dx = 0; dx < width; dx++) {
          const fx = 16 + (((dx * 320) / width) | 0);
          outFb[dstBase + dx] = pal[fb96[lastRow + fx] & 0x0F];
        }
      }
    }
  }
}
