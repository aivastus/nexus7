/**
 * ============================================================================
 * Nexus 7 — Shared 68020 Fixed-Point Math, Sine LUT, & Pixel Packing Helpers
 * ============================================================================
 *
 * CODER FOLKLORE — HOW A 14 MHz 68EC020 DID REAL-TIME 3D WITHOUT AN FPU
 * ----------------------------------------------------------------------------
 * A stock Amiga 1200 shipped with a Motorola 68EC020 at 14.1875 MHz and ZERO
 * floating-point hardware (`muls.w` took ~28 cycles, `divs.w` took ~56+ cycles).
 * To run real-time 3D rotation, Gouraud shading, bicubic warping, and voxel
 * raycasting at 50 Hz PAL, Andromeda's master bootstrap (`00_player.bin + 0xfb0`)
 * delta-decoded ONE shared 2,560-entry Q8.8 signed sine table into Fast/Chip RAM
 * (`hunk1 + $b6b88`) and passed its pointer to every demo part via `$14(a0)`.
 *
 *   1. Why 2,560 entries instead of 2,048?
 *      `2048 + 512 = 2560`. Because a quarter-turn (90°) is 512 entries,
 *      `cos(a)` is literally `SIN_LUT[(a & 0x7FF) + 512]` — zero wrapping
 *      branches in the inner loop!
 *   2. Zero-multiply 3×3 Euler matrices:
 *      Across Parts 5, 11, 13, and 14, you'll see wild chains of `d0..d6`
 *      angle sums/differences feeding `sinQ8`/`cosQ8`. That's the classic
 *      demoscene Werner/prosthaphaeresis trig trick:
 *        `cos(a) * cos(b) = (cos(a + b) + cos(a - b)) >> 1`
 *      building an entire 3×3 Q8 rotation matrix using ONLY additions,
 *      subtractions, and 1-bit arithmetic shifts — ZERO `muls` instructions!
 *   3. Why `divTrunc` (`(a / b) | 0`) instead of `Math.floor(a / b)`?
 *      68020 `divs.w` truncates toward ZERO (`-7 / 2 = -3`), whereas JS
 *      `Math.floor` rounds toward `-Infinity` (`-4`). Getting signed division
 *      semantics exact is mandatory for bit-exact 3D projection and scanlines.
 *   4. Canvas2D pixel packing (`0xAABBGGRR`):
 *      Browser `ImageData` wraps a little-endian `Uint8ClampedArray` `[R,G,B,A]`,
 *      so writing a `Uint32Array` view requires ABGR (`0xFF000000 | B<<16 | G<<8 | R`).
 *      Pre-packing every AGA palette into ABGR32 lets every scanline blit write
 *      one native 32-bit word per pixel with zero per-pixel channel swizzling.
 */

// Minimal ES5 polyfills for legacy browsers (iOS 7.1.2–9 Safari):
// `TypedArray.prototype.fill`, `Math.trunc`, `Math.imul`, and minimal `Promise`.
// Modern browsers already provide all of these natively and skip them completely.
(function () {
  var _g = typeof globalThis !== 'undefined'
    ? globalThis
    : (typeof window !== 'undefined' ? window : self);

  if (typeof Math.trunc !== 'function') {
    Math.trunc = function (x) { return x < 0 ? Math.ceil(x) : Math.floor(x); };
  }
  if (typeof Math.hypot !== 'function') {
    Math.hypot = function (a, b) { return Math.sqrt(a * a + b * b); };
  }
  if (typeof Math.imul !== 'function') {
    Math.imul = function (a, b) {
      var ah = (a >>> 16) & 0xFFFF;
      var al = a & 0xFFFF;
      var bh = (b >>> 16) & 0xFFFF;
      var bl = b & 0xFFFF;
      return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0)) | 0;
    };
  }

  var ctors = [
    typeof Uint8Array !== 'undefined' ? Uint8Array : null,
    typeof Uint16Array !== 'undefined' ? Uint16Array : null,
    typeof Uint32Array !== 'undefined' ? Uint32Array : null,
    typeof Int8Array !== 'undefined' ? Int8Array : null,
    typeof Int16Array !== 'undefined' ? Int16Array : null,
    typeof Int32Array !== 'undefined' ? Int32Array : null,
    typeof Float32Array !== 'undefined' ? Float32Array : null,
  ];
  function polyFill(val, start, end) {
    var len = this.length;
    var s = start === undefined ? 0 : (start < 0 ? Math.max(len + start, 0) : Math.min(start, len));
    var e = end === undefined ? len : (end < 0 ? Math.max(len + end, 0) : Math.min(end, len));
    for (var i = s; i < e; i++) this[i] = val;
    return this;
  }
  for (var i = 0; i < ctors.length; i++) {
    if (ctors[i] && typeof ctors[i].prototype.fill !== 'function') {
      ctors[i].prototype.fill = polyFill;
    }
  }

  if (typeof _g.Promise !== 'function') {
    var MiniPromise = function (executor) {
      var self = this;
      self._state = 0; // 0=pending, 1=fulfilled, 2=rejected
      self._val = undefined;
      self._cbs = [];
      function settle(st, v) {
        if (self._state !== 0) return;
        if (st === 1 && v && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function') {
          v.then(function (r) { settle(1, r); }, function (e) { settle(2, e); });
          return;
        }
        self._state = st;
        self._val = v;
        var list = self._cbs;
        self._cbs = [];
        for (var j = 0; j < list.length; j++) handle(list[j]);
      }
      function handle(cb) {
        if (self._state === 0) {
          self._cbs.push(cb);
          return;
        }
        var fn = self._state === 1 ? cb.ok : cb.err;
        if (typeof fn !== 'function') {
          if (self._state === 1) cb.res(self._val);
          else cb.rej(self._val);
          return;
        }
        try { cb.res(fn(self._val)); } catch (ex) { cb.rej(ex); }
      }
      self._handle = handle;
      try {
        executor(function (v) { settle(1, v); }, function (e) { settle(2, e); });
      } catch (ex) {
        settle(2, ex);
      }
    };
    MiniPromise.prototype.then = function (onOk, onErr) {
      var self = this;
      return new MiniPromise(function (res, rej) {
        self._handle({ ok: onOk, err: onErr, res: res, rej: rej });
      });
    };
    MiniPromise.prototype['catch'] = function (onErr) {
      return this.then(null, onErr);
    };
    MiniPromise.resolve = function (v) {
      return v instanceof MiniPromise ? v : new MiniPromise(function (res) { res(v); });
    };
    MiniPromise.reject = function (e) {
      return new MiniPromise(function (_, rej) { rej(e); });
    };
    MiniPromise.all = function (arr) {
      return new MiniPromise(function (res, rej) {
        var out = new Array(arr.length);
        var rem = arr.length;
        if (rem === 0) { res(out); return; }
        for (var k = 0; k < arr.length; k++) {
          (function (idx) {
            MiniPromise.resolve(arr[idx]).then(function (v) {
              out[idx] = v;
              if (--rem === 0) res(out);
            }, rej);
          })(k);
        }
      });
    };
    _g.Promise = MiniPromise;
  }
})();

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
    throw new Error('sin_lut.bin must be ' + (SIN_TABLE_LEN * 2) + ' bytes, got ' + bytes.byteLength);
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

/** True on big-endian hosts (e.g. PowerPC AmigaOS 4 / MorphOS Wayfarer & OWB). */
export const IS_BIG_ENDIAN =
  (new Uint8Array(new Uint32Array([0x01020304]).buffer))[0] === 0x01;

/**
 * Packs 8-bit `(r, g, b)` into native host-endian Canvas2D `Uint32Array` pixel
 * (`0xAABBGGRR` on little-endian x86/ARM, `0xRRGGBBAA` on big-endian PowerPC).
 */
export function packAbgr(r, g, b) {
  if (IS_BIG_ENDIAN) {
    return (((r & 0xFF) << 24) | ((g & 0xFF) << 16) | ((b & 0xFF) << 8) | 0xFF) >>> 0;
  }
  return (0xFF000000 | ((b & 0xFF) << 16) | ((g & 0xFF) << 8) | (r & 0xFF)) >>> 0;
}

/** Converts a `0xFFRRGGBB` (or `0x00RRGGBB`) word into native Canvas2D pixel order. */
export function xrgbToAbgr(xrgb) {
  if (IS_BIG_ENDIAN) {
    return (((xrgb & 0x00FFFFFF) << 8) | 0xFF) >>> 0;
  }
  return (
    0xFF000000 |
    ((xrgb & 0xFF) << 16) |
    (xrgb & 0x0000FF00) |
    ((xrgb >>> 16) & 0xFF)
  ) >>> 0;
}

/** Extracts `(r, g, b)` components from a packed native Canvas2D pixel. */
export function abgrR(c) { return IS_BIG_ENDIAN ? ((c >>> 24) & 0xFF) : (c & 0xFF); }
export function abgrG(c) { return IS_BIG_ENDIAN ? ((c >>> 16) & 0xFF) : ((c >>> 8) & 0xFF); }
export function abgrB(c) { return IS_BIG_ENDIAN ? ((c >>> 8) & 0xFF) : ((c >>> 16) & 0xFF); }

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
export function readAbgrPalette(bytes, count, byteOffset) {
  if (byteOffset === undefined) byteOffset = 0;
  const pal = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    pal[i] = xrgbToAbgr(readU32LE(bytes, byteOffset + i * 4));
  }
  return pal;
}
