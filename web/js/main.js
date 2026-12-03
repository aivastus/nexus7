/**
 * Nexus 7 — Browser Entry Point, Canvas Renderer, & Minimal HUD Controller
 *
 * Pure zero-dependency browser runtime for Andromeda's 1994 Amiga AGA demo
 * *Nexus 7*. Renders natively at `640 × 256` (preserving full AGA HIRES sprites
 * and typography while cleanly pixel-doubling LoRes 320×256 effects) inside an
 * authentic 4:3 pixel-crisp viewport locked to the Web Audio 50 Hz PAL VBL clock.
 *
 * Works identically in:
 *   1. Modular ES dev mode (`web/index.html`) fetching `../assets/*.bin`.
 *   2. Single-file self-contained JS bundle (`work/nexus7-demo.js`) with all 56
 *      assets embedded & gzip-compressed at the very top of the file.
 */

import { loadAllAssets } from './assets.js';
import { DemoEngine, STAGE_MENU } from './engine/demo.js';
import { WebAudioDriver } from './audio_driver.js';

const CANVAS_W = 640;
const CANVAS_H = 256;

/** Inline fallback stylesheet used when `nexus7-demo.js` is loaded standalone without `style.css`. */
const INLINE_FALLBACK_CSS = `
html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; color: #d8e2ff;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; overflow: hidden; }
#nexus7-root { position: relative; width: 100vw; height: 100vh; display: flex;
  align-items: center; justify-content: center; background: #000; user-select: none; }
#nexus7-stage { position: relative; width: min(100vw, calc(100vh * 4 / 3));
  height: min(100vh, calc(100vw * 3 / 4)); display: flex; align-items: center; justify-content: center; }
#nexus7-canvas { width: 100%; height: 100%; display: block; background: #000;
  image-rendering: pixelated; image-rendering: crisp-edges; }
#nexus7-overlay { position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 14px; background: rgba(0, 0, 8, 0.88);
  backdrop-filter: blur(4px); z-index: 20; cursor: pointer; text-align: center; padding: 24px; }
#nexus7-overlay.hidden { display: none; }
#nexus7-overlay h1 { margin: 0; font-size: clamp(22px, 4vw, 38px); letter-spacing: 0.28em;
  color: #fff; text-shadow: 0 0 18px rgba(90, 140, 255, 0.7); }
#nexus7-overlay p { margin: 0; font-size: 13px; color: #9cb2e8; letter-spacing: 0.08em; }
#nexus7-start-btn { margin-top: 8px; padding: 12px 28px; border: 1px solid #5a84ff;
  background: rgba(34, 62, 160, 0.45); color: #fff; font: inherit; font-size: 14px;
  letter-spacing: 0.16em; text-transform: uppercase; cursor: pointer; border-radius: 3px; }
#nexus7-start-btn:hover:not(:disabled) { background: rgba(74, 114, 255, 0.65); }
#nexus7-start-btn:disabled { opacity: 0.5; cursor: wait; }
#nexus7-hud { position: absolute; left: 12px; right: 12px; bottom: 12px; z-index: 15;
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
  padding: 8px 12px; background: rgba(6, 10, 24, 0.82); border: 1px solid rgba(100, 140, 255, 0.35);
  border-radius: 4px; font-size: 12px; transition: opacity 0.2s ease; }
#nexus7-hud.hidden { opacity: 0; pointer-events: none; }
.n7-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.n7-btn, .n7-select { background: rgba(20, 30, 62, 0.9); color: #e4ecff;
  border: 1px solid rgba(110, 150, 255, 0.4); border-radius: 3px; padding: 4px 8px;
  font: inherit; font-size: 12px; cursor: pointer; }
.n7-btn:hover { background: rgba(45, 70, 140, 0.9); }
.n7-sync { color: #7eb2ff; font-weight: 600; min-width: 68px; }
.n7-hint { color: #7e8db5; font-size: 11px; }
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
          <h1>NEXUS 7</h1>
          <p>ANDROMEDA &middot; AMIGA AGA (1994) &middot; PURE JAVASCRIPT PORT</p>
          <button id="nexus7-start-btn" disabled>UNPACKING ASSETS&hellip;</button>
          <p id="nexus7-status">Preparing 56 binary assets&hellip;</p>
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
            <span class="n7-hint">Space: Pause &middot; [ / ]: Stage &middot; H: HUD &middot; F: Fullscreen &middot; R: Restart</span>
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
  const statusEl = document.getElementById('nexus7-status');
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

  // Populate 18-stage jump selector
  selectEl.innerHTML = '';
  for (let i = 0; i < STAGE_MENU.length; i++) {
    const opt = document.createElement('option');
    opt.value = STAGE_MENU[i].id;
    opt.textContent = STAGE_MENU[i].label;
    selectEl.appendChild(opt);
  }

  // Load all 56 assets (either unpacking top-of-file gzip pack or fetching in dev mode)
  const t0 = performance.now();
  const baseUrl = options.assetsBaseUrl || '../assets/';
  const assets = await loadAllAssets(baseUrl, (done, total) => {
    statusEl.textContent = `Loading assets: ${done} / ${total}`;
  });
  const loadMs = Math.round(performance.now() - t0);

  const engine = new DemoEngine(assets);
  const vblQueue = [];
  const audio = new WebAudioDriver(assets['nexus7.mod'], (sw) => {
    vblQueue.push(sw);
  });

  // Render initial frame 0 cleanly
  engine.render(fb32, CANVAS_W, CANVAS_H);
  ctx2d.putImageData(imgData, 0, 0);

  startBtn.disabled = false;
  startBtn.textContent = 'START DEMO';
  const modeHint = globalThis.__NEXUS7_ASSET_PAK__ ? 'single-file embedded pack' : 'modular dev mode';
  statusEl.textContent = `Ready (${modeHint}, unpacked in ${loadMs} ms) — click or press Enter`;

  let started = false;
  let hudVisible = false;
  let rafId = 0;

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
    ctx2d.putImageData(imgData, 0, 0);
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
    if (hudVisible) updateHud();
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      (root.requestFullscreen ? root.requestFullscreen() : Promise.resolve()).catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }

  function renderLoop() {
    rafId = requestAnimationFrame(renderLoop);
    if (!started || engine.paused) return;

    // Drain exact 50 Hz PAL VBL ticks emitted by the Web Audio thread.
    // Cap burst size so waking from a background tab never stalls the UI.
    if (vblQueue.length > 0) {
      let count = vblQueue.length;
      if (count > 12) {
        // Drop intermediate catch-up frames cleanly while keeping exact final syncWord
        vblQueue.splice(0, count - 4);
        count = vblQueue.length;
      }
      for (let i = 0; i < count; i++) {
        engine.stepVbl(vblQueue[i]);
      }
      vblQueue.length = 0;

      engine.render(fb32, CANVAS_W, CANVAS_H);
      ctx2d.putImageData(imgData, 0, 0);
      if (hudVisible) updateHud();
    }
  }

  async function startDemo() {
    if (started) return;
    startBtn.disabled = true;
    startBtn.textContent = 'STARTING AUDIO…';
    try {
      vblQueue.length = 0;
      await audio.start(0, 0);
      started = true;
      overlay.classList.add('hidden');
      updateHud();
      if (!rafId) rafId = requestAnimationFrame(renderLoop);
    } catch (err) {
      startBtn.disabled = false;
      startBtn.textContent = 'RETRY START';
      statusEl.textContent = `Audio init failed: ${err && err.message ? err.message : err}`;
    }
  }

  // UI event bindings
  startBtn.addEventListener('click', (e) => { e.stopPropagation(); startDemo(); });
  overlay.addEventListener('click', () => startDemo());
  selectEl.addEventListener('change', () => { jumpToStageId(selectEl.value); selectEl.blur(); });
  prevBtn.addEventListener('click', () => stepStage(-1));
  nextBtn.addEventListener('click', () => stepStage(1));
  pauseBtn.addEventListener('click', togglePause);
  muteBtn.addEventListener('click', () => { audio.setMuted(!audio.muted); updateHud(); });
  fsBtn.addEventListener('click', toggleFullscreen);

  // Clicking the canvas toggles the minimal HUD overlay
  canvas.addEventListener('click', () => {
    if (started) toggleHud();
  });

  window.addEventListener('keydown', (ev) => {
    if (!started && (ev.code === 'Enter' || ev.code === 'Space')) {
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
        jumpToStageId('part1_intro');
        break;
      case 'BracketLeft':
      case 'ArrowLeft':
        stepStage(-1);
        break;
      case 'BracketRight':
      case 'ArrowRight':
        stepStage(1);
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
