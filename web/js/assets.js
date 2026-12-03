/**
 * Nexus 7 — Dual-Mode Asset Loader (Dev Fetch & Single-File Embedded Gzip Pack)
 *
 * In modular dev mode (`web/index.html`), fetches all 56 extracted binary assets
 * from `../assets/` in parallel.
 *
 * In single-file bundle mode (`work/nexus7-demo.js`), the gzip-compressed binary
 * pack is placed at the VERY TOP of the JS file (`globalThis.__NEXUS7_ASSET_PAK__`)
 * so the browser caches it first and immediately decompresses it in parallel via
 * the native `DecompressionStream('gzip')` API with zero external libraries.
 */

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
 * Decodes a Base64 string into a `Uint8Array` (works in both browser and Node.js).
 * @param {string} b64
 * @returns {Uint8Array}
 */
function base64ToBytes(b64) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Decompresses a gzip `Uint8Array` using native browser `DecompressionStream('gzip')`
 * (or Node's built-in `zlib` when running headless verification scripts).
 * @param {Uint8Array} gzBytes
 * @returns {Promise<Uint8Array>}
 */
async function gunzipBytes(gzBytes) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([gzBytes]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  // Fallback for Node.js environments without global DecompressionStream
  const zlib = await import('node:zlib');
  const buf = zlib.gunzipSync(gzBytes);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Unpacks the embedded single-file asset pack `{ entries: [[name, size], ...], gzipBase64 }`.
 * @param {{ entries: Array<[string, number]>, gzipBase64: string }} pak
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export async function unpackEmbeddedAssets(pak, onProgress) {
  if (onProgress) onProgress(0, pak.entries.length);
  const gz = base64ToBytes(pak.gzipBase64);
  const raw = await gunzipBytes(gz);
  /** @type {Record<string, Uint8Array>} */
  const assets = Object.create(null);
  let offset = 0;
  for (let i = 0; i < pak.entries.length; i++) {
    const [name, size] = pak.entries[i];
    assets[name] = raw.subarray(offset, offset + size);
    offset += size;
  }
  if (onProgress) onProgress(pak.entries.length, pak.entries.length);
  return assets;
}

/**
 * Loads all 56 Nexus 7 binary assets — automatically choosing the embedded
 * top-of-file gzip pack when bundled, or parallel `fetch()` in modular dev mode.
 *
 * @param {string} [baseUrl='../assets/']
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Record<string, Uint8Array>>}
 */
export async function loadAllAssets(baseUrl = '../assets/', onProgress) {
  if (typeof globalThis !== 'undefined' && globalThis.__NEXUS7_ASSET_PAK__) {
    return unpackEmbeddedAssets(globalThis.__NEXUS7_ASSET_PAK__, onProgress);
  }

  const total = ASSET_MANIFEST.length;
  let done = 0;
  /** @type {Record<string, Uint8Array>} */
  const assets = Object.create(null);

  await Promise.all(
    ASSET_MANIFEST.map(async (name) => {
      const resp = await fetch(`${baseUrl}${name}`);
      if (!resp.ok) {
        throw new Error(`Failed to fetch ${baseUrl}${name}: HTTP ${resp.status}`);
      }
      assets[name] = new Uint8Array(await resp.arrayBuffer());
      done += 1;
      if (onProgress) onProgress(done, total);
    })
  );

  return assets;
}
