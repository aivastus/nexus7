/**
 * Nexus 7 — Browser Entry Point, Canvas Renderer, & Minimal Presentation Shell
 *
 * Pure zero-dependency browser runtime for Andromeda's 1994 Amiga AGA demo
 * *Nexus 7*. Renders natively at `640 × 256` (preserving full AGA HIRES sprites
 * and typography while cleanly pixel-doubling LoRes 320×256 effects) inside an
 * authentic 4:3 pixel-crisp viewport locked to the Web Audio 50 Hz PAL VBL clock.
 *
 * Presentation respects the original authors with zero visual chrome:
 *   - Pure black screen with a stark black-and-white `START` button.
 *   - Pressing `START` immediately hides the button and mouse cursor, holds
 *     pure black for 5 seconds, then begins the demo cleanly from `$00:00`.
 *   - Mouse cursor hides immediately whenever not moving.
 */

import { loadAllAssets } from './assets.js';
import { DemoEngine, STAGE_MENU } from './engine/demo.js';
import { WebAudioDriver } from './audio_driver.js';

const CANVAS_W = 640;
const CANVAS_H = 256;
const START_PAUSE_MS = 5000;
const CURSOR_IDLE_HIDE_MS = 350;

/** Inline fallback stylesheet used when `nexus7-demo.js` is loaded standalone without `style.css`. */
const INLINE_FALLBACK_CSS = `
html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; color: #fff;
  font-family: monospace; overflow: hidden; overscroll-behavior: none;
  -webkit-tap-highlight-color: transparent; }
body.n7-hide-cursor, body.n7-hide-cursor * { cursor: none !important; }
#nexus7-root { position: fixed; inset: 0; width: 100vw; height: 100vh; width: 100dvw; height: 100dvh;
  display: flex; align-items: center; justify-content: center; background: #000;
  user-select: none; -webkit-user-select: none; touch-action: manipulation; }
#nexus7-stage { position: relative; width: min(100vw, calc(100vh * 4 / 3));
  height: min(100vh, calc(100vw * 3 / 4)); width: min(100dvw, calc(100dvh * 4 / 3));
  height: min(100dvh, calc(100dvw * 3 / 4)); display: flex; align-items: center;
  justify-content: center; background: #000; }
#nexus7-canvas { width: 100%; height: 100%; display: block; background: #000;
  image-rendering: pixelated; image-rendering: crisp-edges; }
#nexus7-overlay { position: absolute; inset: 0; display: flex; align-items: center;
  justify-content: center; background: #000; z-index: 20; }
#nexus7-overlay.hidden { display: none; }
#nexus7-start-btn { min-width: 120px; min-height: 44px; padding: 10px 26px; border: 1px solid #fff;
  background: #000; color: #fff; font-family: monospace; font-size: 16px; letter-spacing: 0.12em;
  cursor: pointer; border-radius: 0; touch-action: manipulation;
  -webkit-tap-highlight-color: transparent; }
@media (hover: hover) { #nexus7-start-btn:hover:not(:disabled) { background: #fff; color: #000; } }
#nexus7-start-btn:disabled { visibility: hidden; cursor: default; }
#nexus7-hud { position: absolute; left: max(12px, env(safe-area-inset-left));
  right: max(12px, env(safe-area-inset-right)); bottom: max(12px, env(safe-area-inset-bottom));
  z-index: 15; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 8px; padding: 6px 10px; background: rgba(0, 0, 0, 0.88); border: 1px solid #fff;
  font-family: monospace; font-size: 12px; }
#nexus7-hud.hidden { display: none; }
.n7-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.n7-btn, .n7-select { background: #000; color: #fff; border: 1px solid #fff; border-radius: 0;
  padding: 3px 8px; font-family: monospace; font-size: 12px; cursor: pointer; }
@media (hover: hover) { .n7-btn:hover { background: #fff; color: #000; } }
.n7-sync { color: #fff; min-width: 60px; }
.n7-hint { color: #aaa; font-size: 11px; }
`;

function ensureStylesAndDom() {
  if (!document.getElementById('nexus7-style-link') && !document.getElementById('nexus7-inline-style')) {
    const style = document.createElement('style');
    style.id = 'nexus7-inline-style';
    style.textContent = INLINE_FALLBACK_CSS;
    document.head.appendChild(style);
  }

  let root = document.getElementById('nexus7-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'nexus7-root';
    root.innerHTML = `
      <div id="nexus7-stage">
        <canvas id="nexus7-canvas" width="${CANVAS_W}" height="${CANVAS_H}"></canvas>
        <div id="nexus7-overlay">
          <button id="nexus7-start-btn" disabled>START</button>
        </div>
        <div id="nexus7-hud" class="hidden">
          <div class="n7-group">
            <span id="nexus7-sync" class="n7-sync">$00:00</span>
            <button id="nexus7-prev" class="n7-btn" title="Previous Stage ([)">&laquo;</button>
            <select id="nexus7-stage-select" class="n7-select" aria-label="Jump to stage"></select>
            <button id="nexus7-next" class="n7-btn" title="Next Stage (])">&raquo;</button>
          </div>
          <div class="n7-group">
            <button id="nexus7-pause" class="n7-btn">Pause</button>
            <button id="nexus7-mute" class="n7-btn">Mute</button>
            <button id="nexus7-fs" class="n7-btn">Fullscreen</button>
            <span class="n7-hint">H: HUD &middot; Space: Pause &middot; [ / ]: Stage &middot; F: Fullscreen &middot; R: Restart</span>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(root);
  }
  return root;
}

function formatSyncWord(sw) {
  const pos = ((sw >>> 8) & 0xFF).toString(16).toUpperCase().padStart(2, '0');
  const row = (sw & 0xFF).toString(16).toUpperCase().padStart(2, '0');
  return `$${pos}:${row}`;
}

/**
 * Boots the complete Nexus 7 browser demo player.
 * @param {{ assetsBaseUrl?: string }} [options]
 */
export async function bootNexus7Demo(options = {}) {
  const root = ensureStylesAndDom();
  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('nexus7-canvas'));
  const overlay = document.getElementById('nexus7-overlay');
  const startBtn = /** @type {HTMLButtonElement} */ (document.getElementById('nexus7-start-btn'));
  const hud = document.getElementById('nexus7-hud');
  const syncEl = document.getElementById('nexus7-sync');
  const selectEl = /** @type {HTMLSelectElement} */ (document.getElementById('nexus7-stage-select'));
  const prevBtn = document.getElementById('nexus7-prev');
  const nextBtn = document.getElementById('nexus7-next');
  const pauseBtn = document.getElementById('nexus7-pause');
  const muteBtn = document.getElementById('nexus7-mute');
  const fsBtn = document.getElementById('nexus7-fs');

  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx2d = canvas.getContext('2d', { alpha: false });
  const imgData = ctx2d.createImageData(CANVAS_W, CANVAS_H);
  const fb32 = new Uint32Array(imgData.data.buffer);
  fb32.fill(0xFF000000);
  ctx2d.putImageData(imgData, 0, 0);

  // Populate 18-stage jump selector (hidden behind `H`)
  selectEl.innerHTML = '';
  for (let i = 0; i < STAGE_MENU.length; i++) {
    const opt = document.createElement('option');
    opt.value = STAGE_MENU[i].id;
    opt.textContent = STAGE_MENU[i].label;
    selectEl.appendChild(opt);
  }

  // Load all 56 assets (embedded top-of-file gzip pack or modular dev fetch)
  const baseUrl = options.assetsBaseUrl || '../assets/';
  const assets = await loadAllAssets(baseUrl);

  const engine = new DemoEngine(assets);
  const vblQueue = [];
  const audio = new WebAudioDriver(assets['nexus7.mod'], (sw) => {
    vblQueue.push(sw);
  });

  startBtn.disabled = false;

  const reqFsFn = root.requestFullscreen || root.webkitRequestFullscreen || null;

  // iPhone Safari does not expose `Element.requestFullscreen()` on `<div>`/`<canvas>`,
  // only `HTMLVideoElement.webkitEnterFullscreen()`. Pre-arm a muted 4:3 (`640×480`)
  // offscreen mirror canvas + `<video>` stream so `START` can trigger native iOS
  // fullscreen synchronously inside the tap gesture without distorting 2.5:1 pixels.
  let iosMirrorCanvas = null;
  let iosMirrorCtx = null;
  let iosVideo = null;
  if (!reqFsFn && typeof HTMLVideoElement !== 'undefined' &&
      typeof HTMLVideoElement.prototype.webkitEnterFullscreen === 'function' &&
      typeof canvas.captureStream === 'function') {
    try {
      iosMirrorCanvas = document.createElement('canvas');
      iosMirrorCanvas.width = 640;
      iosMirrorCanvas.height = 480;
      iosMirrorCtx = iosMirrorCanvas.getContext('2d', { alpha: false });
      iosMirrorCtx.imageSmoothingEnabled = false;
      iosMirrorCtx.fillStyle = '#000';
      iosMirrorCtx.fillRect(0, 0, 640, 480);

      iosVideo = document.createElement('video');
      iosVideo.muted = true;
      iosVideo.playsInline = true;
      iosVideo.setAttribute('playsinline', '');
      iosVideo.setAttribute('webkit-playsinline', '');
      iosVideo.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:0;';
      iosVideo.srcObject = iosMirrorCanvas.captureStream(50);
      document.body.appendChild(iosVideo);
      iosVideo.play().catch(() => {});
    } catch (_) {
      iosMirrorCanvas = null;
      iosMirrorCtx = null;
      iosVideo = null;
    }
  }

  function presentFrame() {
    ctx2d.putImageData(imgData, 0, 0);
    if (iosMirrorCtx) {
      iosMirrorCtx.imageSmoothingEnabled = false;
      iosMirrorCtx.drawImage(canvas, 0, 0, 640, 480);
    }
  }

  function enterBestFullscreen() {
    if (reqFsFn) {
      try {
        const res = reqFsFn.call(root);
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_) {}
      return;
    }
    if (iosVideo && typeof iosVideo.webkitEnterFullscreen === 'function') {
      try {
        if (iosVideo.paused) iosVideo.play().catch(() => {});
        if (iosVideo.readyState >= 1) {
          iosVideo.webkitEnterFullscreen();
        } else {
          iosVideo.addEventListener('loadedmetadata', () => {
            try { iosVideo.webkitEnterFullscreen(); } catch (_) {}
          }, { once: true });
        }
      } catch (_) {}
    }
  }

  if (fsBtn && !reqFsFn && !iosVideo) {
    fsBtn.style.display = 'none';
  }

  let starting = false;
  let started = false;
  let hudVisible = false;
  let rafId = 0;
  let cursorTimer = 0;
  let wakeLock = null;

  async function requestWakeLock() {
    if (typeof navigator === 'undefined' || !navigator.wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (_) {}
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (starting || started) && !engine.paused) {
      requestWakeLock();
    }
  });

  function hideCursorNow() {
    if (cursorTimer) {
      clearTimeout(cursorTimer);
      cursorTimer = 0;
    }
    if (!hudVisible) {
      document.body.classList.add('n7-hide-cursor');
    }
  }

  function showCursorBriefly() {
    document.body.classList.remove('n7-hide-cursor');
    if (cursorTimer) clearTimeout(cursorTimer);
    if ((starting || started) && !hudVisible) {
      cursorTimer = setTimeout(hideCursorNow, CURSOR_IDLE_HIDE_MS);
    }
  }

  // Hide mouse cursor immediately once movement stops during playback/pre-roll
  window.addEventListener('mousemove', () => {
    if (starting || started) showCursorBriefly();
  }, { passive: true });
  window.addEventListener('mousedown', () => {
    if ((starting || started) && !hudVisible) hideCursorNow();
  }, { passive: true });

  function activeMenuIndex() {
    const st = engine.prevStage;
    if (st === 'part8_void' && engine.part8.inPhaseB) {
      return STAGE_MENU.findIndex((s) => s.id === 'part8_percept');
    }
    if (st === 'part11_morph' && engine.part11.isSpherePhase) {
      return STAGE_MENU.findIndex((s) => s.id === 'part11_ball');
    }
    return STAGE_MENU.findIndex((s) => s.id === st);
  }

  function updateHud() {
    syncEl.textContent = formatSyncWord(engine.syncWord());
    const idx = activeMenuIndex();
    if (idx >= 0 && selectEl.selectedIndex !== idx) {
      selectEl.selectedIndex = idx;
    }
    pauseBtn.textContent = engine.paused ? 'Resume' : 'Pause';
    muteBtn.textContent = audio.muted ? 'Unmute' : 'Mute';
  }

  function jumpToStageId(id) {
    vblQueue.length = 0;
    const { pos, row } = engine.jumpToStage(id);
    if (started) audio.seek(pos, row);
    engine.render(fb32, CANVAS_W, CANVAS_H);
    presentFrame();
    updateHud();
  }

  function stepStage(delta) {
    const cur = Math.max(0, activeMenuIndex());
    const next = Math.max(0, Math.min(STAGE_MENU.length - 1, cur + delta));
    jumpToStageId(STAGE_MENU[next].id);
  }

  function togglePause() {
    if (!started) return;
    engine.paused = !engine.paused;
    audio.setPaused(engine.paused);
    if (engine.paused) vblQueue.length = 0;
    updateHud();
  }

  function toggleHud() {
    hudVisible = !hudVisible;
    hud.classList.toggle('hidden', !hudVisible);
    if (hudVisible) {
      document.body.classList.remove('n7-hide-cursor');
      if (cursorTimer) { clearTimeout(cursorTimer); cursorTimer = 0; }
      updateHud();
    } else if (starting || started) {
      hideCursorNow();
    }
  }

  function toggleFullscreen() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fsEl) {
      enterBestFullscreen();
    } else {
      const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
      if (exitFn) {
        try {
          const res = exitFn.call(document);
          if (res && typeof res.catch === 'function') res.catch(() => {});
        } catch (_) {}
      }
    }
  }

  function renderLoop() {
    rafId = requestAnimationFrame(renderLoop);
    if (!started || engine.paused) return;

    if (vblQueue.length > 0) {
      let count = vblQueue.length;
      if (count > 12) {
        vblQueue.splice(0, count - 4);
        count = vblQueue.length;
      }
      for (let i = 0; i < count; i++) {
        engine.stepVbl(vblQueue[i]);
      }
      vblQueue.length = 0;

      engine.render(fb32, CANVAS_W, CANVAS_H);
      presentFrame();
      if (hudVisible) updateHud();
    }
  }

  async function startDemo() {
    if (starting || started) return;
    starting = true;

    // Immediately drop to pure black & hide cursor on press.
    // Kick off Web Audio unlock AND fullscreen synchronously in the SAME tap
    // gesture before awaiting anything so neither iOS Safari nor Chrome rejects them.
    overlay.classList.add('hidden');
    fb32.fill(0xFF000000);
    presentFrame();
    hideCursorNow();

    const t0 = performance.now();
    vblQueue.length = 0;
    const audioInitPromise = audio.start(0, 0, true);
    enterBestFullscreen();

    try {
      await audioInitPromise;
    } catch (err) {
      starting = false;
      overlay.classList.remove('hidden');
      document.body.classList.remove('n7-hide-cursor');
      console.error('[Nexus7] Audio init failed:', err);
      return;
    }

    // Keep mobile screens awake for the full ~5-minute demo
    requestWakeLock();

    // Exact 5-second black pause before demo begins
    const waitMs = Math.max(0, START_PAUSE_MS - (performance.now() - t0));
    await new Promise((resolve) => setTimeout(resolve, waitMs));

    vblQueue.length = 0;
    audio.setPaused(false);
    started = true;
    engine.render(fb32, CANVAS_W, CANVAS_H);
    presentFrame();
    if (hudVisible) updateHud();
    if (!rafId) rafId = requestAnimationFrame(renderLoop);
  }

  // UI event bindings
  startBtn.addEventListener('click', (e) => { e.stopPropagation(); startDemo(); });
  selectEl.addEventListener('change', () => { jumpToStageId(selectEl.value); selectEl.blur(); });
  prevBtn.addEventListener('click', () => stepStage(-1));
  nextBtn.addEventListener('click', () => stepStage(1));
  pauseBtn.addEventListener('click', togglePause);
  muteBtn.addEventListener('click', () => { audio.setMuted(!audio.muted); updateHud(); });
  fsBtn.addEventListener('click', toggleFullscreen);

  window.addEventListener('keydown', (ev) => {
    if (!starting && !started && (ev.code === 'Enter' || ev.code === 'Space')) {
      ev.preventDefault();
      startDemo();
      return;
    }
    if (ev.target && ev.target.tagName === 'SELECT') return;

    switch (ev.code) {
      case 'Space':
        ev.preventDefault();
        togglePause();
        break;
      case 'KeyH':
        toggleHud();
        break;
      case 'KeyF':
        toggleFullscreen();
        break;
      case 'KeyM':
        audio.setMuted(!audio.muted);
        updateHud();
        break;
      case 'KeyR':
        if (started) jumpToStageId('part1_intro');
        break;
      case 'BracketLeft':
      case 'ArrowLeft':
        if (started) stepStage(-1);
        break;
      case 'BracketRight':
      case 'ArrowRight':
        if (started) stepStage(1);
        break;
    }
  });

  return { engine, audio, jumpToStageId };
}

// Auto-boot in browser environments unless disabled via `globalThis.__NEXUS7_NO_AUTOBOOT__`
if (typeof document !== 'undefined' && !globalThis.__NEXUS7_NO_AUTOBOOT__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bootNexus7Demo(); });
  } else {
    bootNexus7Demo();
  }
}
