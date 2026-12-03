/**
 * Nexus 7 — Dual-Mode Asset Loader (Dev Fetch & Single-File Embedded Gzip Pack)
 *
 * In modular dev mode (`web/index.html`), fetches all 56 extracted binary assets
 * from `../assets/` in parallel (using `fetch` or `XMLHttpRequest` on legacy
 * browsers like iOS 9 Safari).
 *
 * In single-file bundle mode (`nexus7.js`), the gzip-compressed binary pack is
 * placed at the VERY TOP of the JS file (`__NEXUS7_ASSET_PAK__`) so the browser
 * caches it first and immediately decompresses it via native
 * `DecompressionStream('gzip')` (modern browsers) or a tiny built-in pure-JS
 * RFC 1951/1952 DEFLATE/gzip decoder (iOS 9–16.3 Safari & legacy engines).
 */

var _G = typeof globalThis !== 'undefined'
  ? globalThis
  : (typeof window !== 'undefined' ? window : self);

export const ASSET_MANIFEST = [
  'nexus7.mod',
  'sin_lut.bin',
  'part01_dlta.bin',
  'part01_fade_curve.bin',
  'part01_font.bin',
  'part01_init.bin',
  'part01_palettes.bin',
  'part02_logo.bin',
  'part02_palette.bin',
  'part02_sin4k.bin',
  'part02_voxel_map.bin',
  'part03_palette.bin',
  'part03_title_pixels.bin',
  'part04_bg.bin',
  'part04_palette.bin',
  'part04_sphere_shade.bin',
  'part05_mesh1_faces.bin',
  'part05_mesh1_verts.bin',
  'part05_mesh2_faces.bin',
  'part05_mesh2_verts.bin',
  'part05_palette.bin',
  'part05_sprites.bin',
  'part06_palette.bin',
  'part07_palette.bin',
  'part08_bg.bin',
  'part08_caption.bin',
  'part08_palettes.bin',
  'part08_phaseb_font.bin',
  'part08_phaseb_widths.bin',
  'part09_sprites.bin',
  'part09_texture.bin',
  'part10_bot.bin',
  'part10_center.bin',
  'part10_palettes.bin',
  'part10_top.bin',
  'part11a_data.bin',
  'part11a_palette.bin',
  'part11b_bg.bin',
  'part11b_env.bin',
  'part11b_palettes.bin',
  'part11b_sphere.bin',
  'part11b_texture.bin',
  'part11b_uv.bin',
  'part12_ramps.bin',
  'part12_sprites.bin',
  'part13_frames.bin',
  'part13_palette.bin',
  'part13_scrolltext.bin',
  'part13_vfont.bin',
  'part13_widths.bin',
  'part14_fly_ramp.bin',
  'part14_fly_verts.bin',
  'part14_font.bin',
  'part14_palette.bin',
  'part14_triangle.bin',
  'part14_widths.bin',
];

/**
 * Decodes a Base64 string into a `Uint8Array` (works in browsers back to iOS 9 & Node.js).
 * @param {string} b64
 * @returns {Uint8Array}
 */
function base64ToBytes(b64) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    var buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  var bin = atob(b64);
  var out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/* ----------------------------------------------------------------------------
 * Pure-JS RFC 1951/1952 `gunzip` Fallback (Zero Dependencies, iOS 9 Safe)
 * Used only when native `DecompressionStream('gzip')` is unavailable.
 * ---------------------------------------------------------------------------- */
var CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
var LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
var LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
var DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577,
];
var DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];

function buildHuffTable(lengths, count) {
  var blCount = new Uint16Array(16);
  var maxLen = 0;
  for (var i = 0; i < count; i++) {
    var l = lengths[i];
    if (l > 0) {
      blCount[l]++;
      if (l > maxLen) maxLen = l;
    }
  }
  var nextCode = new Uint16Array(16);
  var code = 0;
  for (var bits = 1; bits <= maxLen; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  var tableSize = 1 << maxLen;
  var syms = new Uint16Array(tableSize);
  var lens = new Uint8Array(tableSize);
  for (var s = 0; s < count; s++) {
    var len = lengths[s];
    if (len === 0) continue;
    var c = nextCode[len]++;
    // Reverse `len` bits for LSB-first DEFLATE lookup
    var rev = 0;
    for (var b = 0; b < len; b++) {
      rev = (rev << 1) | ((c >>> b) & 1);
    }
    var step = 1 << len;
    for (var idx = rev; idx < tableSize; idx += step) {
      syms[idx] = s;
      lens[idx] = len;
    }
  }
  return { syms: syms, lens: lens, mask: tableSize - 1, maxLen: maxLen };
}

var FIXED_LIT_TBL = null;
var FIXED_DIST_TBL = null;

function initFixedHuff() {
  if (FIXED_LIT_TBL) return;
  var litLen = new Uint8Array(288);
  var i;
  for (i = 0; i <= 143; i++) litLen[i] = 8;
  for (i = 144; i <= 255; i++) litLen[i] = 9;
  for (i = 256; i <= 279; i++) litLen[i] = 7;
  for (i = 280; i <= 287; i++) litLen[i] = 8;
  FIXED_LIT_TBL = buildHuffTable(litLen, 288);

  var distLen = new Uint8Array(32);
  for (i = 0; i < 32; i++) distLen[i] = 5;
  FIXED_DIST_TBL = buildHuffTable(distLen, 32);
}

/**
 * Pure-JS RFC 1951/1952 gzip decompressor (zero external dependencies, iOS 9 safe).
 * @param {Uint8Array} gz
 * @returns {Uint8Array}
 */
export function gunzipBytesSync(gz) {
  var len = gz.length;
  if (len < 18 || gz[0] !== 0x1F || gz[1] !== 0x8B || gz[2] !== 8) {
    throw new Error('Invalid gzip header');
  }
  var flg = gz[3];
  var pos = 10;
  if (flg & 4) pos += 2 + (gz[pos] | (gz[pos + 1] << 8));
  if (flg & 8) while (pos < len && gz[pos++] !== 0) {}
  if (flg & 16) while (pos < len && gz[pos++] !== 0) {}
  if (flg & 2) pos += 2;

  var isize = (gz[len - 4] | (gz[len - 3] << 8) | (gz[len - 2] << 16) | (gz[len - 1] << 24)) >>> 0;
  var out = new Uint8Array(isize > 0 ? isize : 65536);
  var outPos = 0;

  var bitBuf = 0;
  var bitCnt = 0;
  function readBits(n) {
    while (bitCnt < n) {
      bitBuf |= gz[pos++] << bitCnt;
      bitCnt += 8;
    }
    var v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return v;
  }
  function decodeSym(tbl) {
    while (bitCnt < tbl.maxLen && pos < len) {
      bitBuf |= gz[pos++] << bitCnt;
      bitCnt += 8;
    }
    var idx = bitBuf & tbl.mask;
    var l = tbl.lens[idx];
    bitBuf >>>= l;
    bitCnt -= l;
    return tbl.syms[idx];
  }

  var bfinal = 0;
  while (!bfinal) {
    bfinal = readBits(1);
    var btype = readBits(2);
    if (btype === 0) {
      bitBuf = 0;
      bitCnt = 0;
      var blockLen = gz[pos] | (gz[pos + 1] << 8);
      pos += 4;
      out.set(gz.subarray(pos, pos + blockLen), outPos);
      pos += blockLen;
      outPos += blockLen;
    } else if (btype === 1 || btype === 2) {
      var litTbl, distTbl;
      if (btype === 1) {
        initFixedHuff();
        litTbl = FIXED_LIT_TBL;
        distTbl = FIXED_DIST_TBL;
      } else {
        var hlit = readBits(5) + 257;
        var hdist = readBits(5) + 1;
        var hclen = readBits(4) + 4;
        var clLens = new Uint8Array(19);
        for (var ci = 0; ci < hclen; ci++) clLens[CL_ORDER[ci]] = readBits(3);
        var clTbl = buildHuffTable(clLens, 19);

        var totalCodes = hlit + hdist;
        var allLens = new Uint8Array(totalCodes);
        var ai = 0;
        while (ai < totalCodes) {
          var sym = decodeSym(clTbl);
          if (sym < 16) {
            allLens[ai++] = sym;
          } else {
            var rep = 0;
            var val = 0;
            if (sym === 16) {
              rep = readBits(2) + 3;
              val = allLens[ai - 1];
            } else if (sym === 17) {
              rep = readBits(3) + 3;
            } else {
              rep = readBits(7) + 11;
            }
            while (rep-- > 0) allLens[ai++] = val;
          }
        }
        litTbl = buildHuffTable(allLens, hlit);
        distTbl = buildHuffTable(allLens.subarray(hlit), hdist);
      }

      while (true) {
        var s = decodeSym(litTbl);
        if (s < 256) {
          out[outPos++] = s;
        } else if (s === 256) {
          break;
        } else {
          var lIdx = s - 257;
          var copyLen = LEN_BASE[lIdx] + readBits(LEN_EXTRA[lIdx]);
          var dSym = decodeSym(distTbl);
          var dist = DIST_BASE[dSym] + readBits(DIST_EXTRA[dSym]);
          var srcIdx = outPos - dist;
          while (copyLen-- > 0) {
            out[outPos++] = out[srcIdx++];
          }
        }
      }
    } else {
      throw new Error('Invalid DEFLATE block type: ' + btype);
    }
  }

  return outPos === out.length ? out : out.subarray(0, outPos);
}

/**
 * Decompresses a gzip `Uint8Array` using native `DecompressionStream('gzip')`
 * when available, automatically falling back to pure-JS `gunzipBytesSync()`
 * (for iOS 9–16.3 Safari & legacy browsers).
 * @param {Uint8Array} gzBytes
 * @returns {Promise<Uint8Array>}
 */
function gunzipBytes(gzBytes) {
  if (typeof DecompressionStream !== 'undefined' && typeof Response !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      var ds = new DecompressionStream('gzip');
      var stream = new Blob([gzBytes]).stream().pipeThrough(ds);
      return new Response(stream).arrayBuffer().then(function (buf) {
        return new Uint8Array(buf);
      });
    } catch (_) {}
  }
  return Promise.resolve(gunzipBytesSync(gzBytes));
}

/**
 * Unpacks the embedded single-file asset pack `{ entries: [[name, size], ...], gzipBase64 }`.
 * @param {{ entries: Array<[string, number]>, gzipBase64: string }} pak
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export function unpackEmbeddedAssets(pak, onProgress) {
  if (onProgress) onProgress(0, pak.entries.length);
  var gz = base64ToBytes(pak.gzipBase64);
  return gunzipBytes(gz).then(function (raw) {
    /** @type {Record<string, Uint8Array>} */
    var assets = Object.create(null);
    var offset = 0;
    for (var i = 0; i < pak.entries.length; i++) {
      var entry = pak.entries[i];
      var name = entry[0];
      var size = entry[1];
      assets[name] = raw.subarray(offset, offset + size);
      offset += size;
    }
    if (onProgress) onProgress(pak.entries.length, pak.entries.length);
    return assets;
  });
}

function fetchBinary(url) {
  if (typeof fetch === 'function') {
    return fetch(url).then(function (resp) {
      if (!resp.ok) throw new Error('Failed to fetch ' + url + ': HTTP ' + resp.status);
      return resp.arrayBuffer();
    }).then(function (ab) {
      return new Uint8Array(ab);
    });
  }
  return new Promise(function (resolve, reject) {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.responseType = 'arraybuffer';
    xhr.onload = function () {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(new Uint8Array(xhr.response));
      } else {
        reject(new Error('Failed to fetch ' + url + ': HTTP ' + xhr.status));
      }
    };
    xhr.onerror = function () { reject(new Error('Network error fetching ' + url)); };
    xhr.send();
  });
}

/**
 * Loads all 56 Nexus 7 binary assets — automatically choosing the embedded
 * top-of-file gzip pack when bundled, or parallel HTTP fetch in modular dev mode.
 *
 * @param {string} [baseUrl='../assets/']
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export function loadAllAssets(baseUrl, onProgress) {
  if (baseUrl === undefined) baseUrl = '../assets/';
  if (_G && _G.__NEXUS7_ASSET_PAK__) {
    return unpackEmbeddedAssets(_G.__NEXUS7_ASSET_PAK__, onProgress);
  }

  var total = ASSET_MANIFEST.length;
  var done = 0;
  /** @type {Record<string, Uint8Array>} */
  var assets = Object.create(null);

  return Promise.all(
    ASSET_MANIFEST.map(function (name) {
      return fetchBinary(baseUrl + name).then(function (bytes) {
        assets[name] = bytes;
        done += 1;
        if (onProgress) onProgress(done, total);
      });
    })
  ).then(function () {
    return assets;
  });
}
