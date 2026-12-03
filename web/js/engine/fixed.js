/**
 * Nexus 7 — Shared 68020 Fixed-Point Math, Sine LUT, & Pixel Packing Helpers
 *
 * Mirrors `src/engine/fixed.zig`:
 *   - Exact 2560-entry Q8.8 signed sine/cosine lookup table ripped from
 *     `00_player.bin + 0xfb0` (originally delta-decoded into `hunk1 + $b6b88`
 *     and passed to every demo part via `$14(a0)`).
 *   - Integer division, clamping, binary readers, and native little-endian
 *     Canvas2D ImageData (`0xAABBGGRR`) pixel packing helpers.
 */

export const SIN_PERIOD = 2048;
export const SIN_MASK = SIN_PERIOD - 1;
export const SIN_TABLE_LEN = 2560; // 2048 + 512 so cos(x) = sin[x + 512]

/** @type {Int16Array} Populated once by `initFixedLut(assets['sin_lut.bin'])`. */
export let SIN_LUT = new Int16Array(SIN_TABLE_LEN);

/**
 * Loads the exact 2560-entry Q8.8 sine table (`[-256, +256]`) from `sin_lut.bin`.
 * @param {Uint8Array} bytes - Exact 5120-byte `assets/sin_lut.bin` buffer.
 */
export function initFixedLut(bytes) {
  if (bytes.byteLength !== SIN_TABLE_LEN * 2) {
    throw new Error(`sin_lut.bin must be ${SIN_TABLE_LEN * 2} bytes, got ${bytes.byteLength}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lut = new Int16Array(SIN_TABLE_LEN);
  for (let i = 0; i < SIN_TABLE_LEN; i++) {
    lut[i] = view.getInt16(i * 2, true);
  }
  SIN_LUT = lut;
}

/** Exact Q8 sine in `[-256, +256]` for a 2048-period angle index. */
export function sinQ8(angle) {
  return SIN_LUT[angle & SIN_MASK];
}

/** Exact Q8 cosine in `[-256, +256]` for a 2048-period angle index. */
export function cosQ8(angle) {
  return SIN_LUT[(angle & SIN_MASK) + 512];
}

/** Packs 8-bit `(r, g, b)` into little-endian Canvas2D `Uint32Array` (`0xAABBGGRR`). */
export function packAbgr(r, g, b) {
  return (0xFF000000 | ((b & 0xFF) << 16) | ((g & 0xFF) << 8) | (r & 0xFF)) >>> 0;
}

/** Converts a `0xFFRRGGBB` (or `0x00RRGGBB`) word into little-endian `0xAABBGGRR`. */
export function xrgbToAbgr(xrgb) {
  return (
    0xFF000000 |
    ((xrgb & 0xFF) << 16) |
    (xrgb & 0x0000FF00) |
    ((xrgb >>> 16) & 0xFF)
  ) >>> 0;
}

/** Extracts `(r, g, b)` components from a packed `0xAABBGGRR` pixel. */
export function abgrR(c) { return c & 0xFF; }
export function abgrG(c) { return (c >>> 8) & 0xFF; }
export function abgrB(c) { return (c >>> 16) & 0xFF; }

/** Signed integer truncating division matching 68020 `divs` / Zig `@divTrunc`. */
export function divTrunc(a, b) {
  return (a / b) | 0;
}

/** Clamps integer `v` into `[lo, hi]`. */
export function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

/** Integer floor square root matching Zig `std.math.sqrt` for non-negative values. */
export function isqrt(v) {
  if (v <= 0) return 0;
  return Math.floor(Math.sqrt(v)) | 0;
}

/** Binary readers over raw `Uint8Array` buffers (matching Zig `std.mem.readInt`). */
export function readU16LE(bytes, off) {
  return bytes[off] | (bytes[off + 1] << 8);
}

export function readI16LE(bytes, off) {
  const v = bytes[off] | (bytes[off + 1] << 8);
  return v & 0x8000 ? v - 0x10000 : v;
}

export function readU32LE(bytes, off) {
  return (
    bytes[off] |
    (bytes[off + 1] << 8) |
    (bytes[off + 2] << 16) |
    (bytes[off + 3] << 24)
  ) >>> 0;
}

export function readI32LE(bytes, off) {
  return (
    bytes[off] |
    (bytes[off + 1] << 8) |
    (bytes[off + 2] << 16) |
    (bytes[off + 3] << 24)
  ) | 0;
}

export function readU16BE(bytes, off) {
  return (bytes[off] << 8) | bytes[off + 1];
}

export function readI16BE(bytes, off) {
  const v = (bytes[off] << 8) | bytes[off + 1];
  return v & 0x8000 ? v - 0x10000 : v;
}

export function readU32BE(bytes, off) {
  return (
    (bytes[off] << 24) |
    (bytes[off + 1] << 16) |
    (bytes[off + 2] << 8) |
    bytes[off + 3]
  ) >>> 0;
}

/** Reads `count` little-endian `u32` RGB24 colors into a packed ABGR32 `Uint32Array`. */
export function readAbgrPalette(bytes, count, byteOffset = 0) {
  const pal = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    pal[i] = xrgbToAbgr(readU32LE(bytes, byteOffset + i * 4));
  }
  return pal;
}
