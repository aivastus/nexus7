/**
 * Nexus 7 — Browser Entry Point, Canvas Renderer, & Minimal Presentation Shell
 *
 * Pure zero-dependency browser runtime for Andromeda's 1994 Amiga AGA demo
 * *Nexus 7*. Renders natively at `640 × 256` (preserving full AGA HIRES sprites
 * and typography while cleanly pixel-doubling LoRes 320×256 effects) inside an
 * authentic 4:3 pixel-crisp viewport locked to the Web Audio 50 Hz PAL VBL clock.
 *
 * Engineered to run cleanly from legacy iOS 9 Safari (iPad 2 / iPhone 4S) all
 * the way to modern desktop, iPhone, and Android browsers with zero degradation:
 *   - Pure black screen with a stark black-and-white `START` button.
 *   - Pressing `START` immediately hides the button and mouse cursor, requests
 *     fullscreen (standard API or iPhone 4:3 `<video>` fallback), holds pure
 *     black for 5 seconds, then begins the demo cleanly from `$00:00`.
 *   - Mouse cursor hides immediately whenever not moving.
 */

import { packAbgr } from './engine/fixed.js';
import { loadAllAssets } from './assets.js';
import { DemoEngine, STAGE_MENU } from './engine/demo.js';
import { buildPart09WideWorkerCode } from './engine/part09_warper.js';
import { WebAudioDriver, isSmartTvBrowser, isIosDevice } from './audio_driver.js';

var _G = typeof globalThis !== 'undefined'
  ? globalThis
  : (typeof window !== 'undefined' ? window : self);

var _raf = typeof requestAnimationFrame === 'function'
  ? requestAnimationFrame
  : (typeof webkitRequestAnimationFrame === 'function' ? webkitRequestAnimationFrame : function (fn) { return setTimeout(fn, 16); });

var CANVAS_W = 640;
var CANVAS_WIDE_W = 848;
var CANVAS_H = 256;
var BLACK_PIXEL = packAbgr(0, 0, 0);
var START_PAUSE_MS = 5000;
var CURSOR_IDLE_HIDE_MS = 350;

// Capture the directory hosting `nexus7.js` so `wake.mp4` resolves over real HTTP(S)
// (required by LG webOS `uMediaServer`, which ignores `blob:` and `data:` URLs!).
var SCRIPT_DIR = '';
try {
  if (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) {
    var _csSrc = document.currentScript.src;
    var _csSlash = _csSrc.lastIndexOf('/');
    if (_csSlash >= 0) SCRIPT_DIR = _csSrc.slice(0, _csSlash + 1);
  }
} catch (_) {}

/**
 * Tiny 6.0 KB real 320×240 25 fps H.264 Baseline 3.0 + 48 kHz 64 kbps silent stereo AAC-LC MP4.
 * Routed through Smart TV hardware media pipelines (e.g. LG webOS `uMediaServer`)
 * to prevent OLED screensavers without `canvas.captureStream()` GPU readbacks.
 */
var TV_WAKE_MP4_B64 =
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAv6bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAC7gAACMoAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAABKt0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAACMoAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAUAAAADwAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAjKAAAAAAAABAAAAAAQjbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAAlgBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAADzm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAA45zdGJsAAAAunN0c2QAAAAAAAAAAQAAAKphdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAUAA8ABIAAAASAAAAAAAAAABFUxhdmM2My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAMGF2Y0MBQsAe/+EAGGdCwB7ZAUH7ARAAAAMAEAAAAwMg8WLkgAEABWjLgJSyAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAFmIAAAAAAAAAGHN0dHMAAAAAAAAAAQAAAEsAAAIAAAAAHHN0c3MAAAAAAAAAAwAAAAEAAAAaAAAAMwAAABxzdHNjAAAAAAAAAAEAAAABAAAAAQAAAAEAAAFAc3RzegAAAAAAAAAAAAAASwAAA2YAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAD0AAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAA8wAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAAAsAAAALAAAACwAAATxzdGNvAAAAAAAAAEsAAAxBAAAPswAAD8oAAA/hAAAP+AAAEA8AABAmAAAQPQAAEE4AABBlAAAQfAAAEJMAABCqAAAQwQAAENgAABDvAAARAAAAERcAABEuAAARRQAAEVwAABFzAAARigAAEaEAABGyAAARyQAAEskAABLgAAAS9wAAEw4AABMlAAATPAAAE00AABNkAAATewAAE5IAABOpAAATwAAAE9cAABPuAAAT/wAAFBYAABQtAAAURAAAFFsAABRyAAAUiQAAFKAAABSxAAAUyAAAFN8AABXeAAAV9QAAFgwAABYjAAAWOgAAFksAABZiAAAWeQAAFpAAABanAAAWvgAAFtUAABbsAAAW/QAAFxQAABcrAAAXQgAAF1kAABdwAAAXhwAAF54AABevAAAXxgAAF90AAAZ5dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAgAAAAAAAjKAAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAJGVkdHMAAAAcZWxzdAAAAAAAAAABAAIygAAABAAAAQAAAAAF8W1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAu4AAAjgAVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAABZxtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAABWBzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAACABAAAAAAu4AAAAAAADZlc2RzAAAAAAOAgIAlAAIABICAgBdAFQAAAAAA+gAAAAj2BYCAgAURkFblAAaAgIABAgAAABRidHJ0AAAAAAAA+gAAAAj2AAAAGHN0dHMAAAAAAAAAAQAAAI4AAAQAAAABAHN0c2MAAAAAAAAAFAAAAAEAAAABAAAAAQAAAAIAAAACAAAAAQAAAAkAAAABAAAAAQAAAAoAAAACAAAAAQAAABEAAAABAAAAAQAAABIAAAACAAAAAQAAABkAAAABAAAAAQAAABoAAAACAAAAAQAAACEAAAABAAAAAQAAACIAAAACAAAAAQAAACkAAAABAAAAAQAAACoAAAACAAAAAQAAADEAAAABAAAAAQAAADIAAAACAAAAAQAAADkAAAABAAAAAQAAADoAAAACAAAAAQAAAEEAAAABAAAAAQAAAEIAAAACAAAAAQAAAEkAAAABAAAAAQAAAEoAAAACAAAAAQAAAkxzdHN6AAAAAAAAAAAAAACOAAAAFwAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAUBzdGNvAAAAAAAAAEwAAAwqAAAPpwAAD74AAA/VAAAP7AAAEAMAABAaAAAQMQAAEEgAABBZAAAQcAAAEIcAABCeAAAQtQAAEMwAABDjAAAQ+gAAEQsAABEiAAAROQAAEVAAABFnAAARfgAAEZUAABGsAAARvQAAEr0AABLUAAAS6wAAEwIAABMZAAATMAAAE0cAABNYAAATbwAAE4YAABOdAAATtAAAE8sAABPiAAAT+QAAFAoAABQhAAAUOAAAFE8AABRmAAAUfQAAFJQAABSrAAAUvAAAFNMAABXSAAAV6QAAFgAAABYXAAAWLgAAFkUAABZWAAAWbQAAFoQAABabAAAWsgAAFskAABbgAAAW9wAAFwgAABcfAAAXNgAAF00AABdkAAAXewAAF5IAABepAAAXugAAF9EAABfoAAAAGnNncGQBAAAAcm9sbAAAAAIAAAAB//8AAAAcc2JncAAAAAByb2xsAAAAAQAAAI4AAAABAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2My4xNi4xMDAAAAAIZnJlZQAAC9JtZGF03gIATGF2YzYzLjI0LjEwMABCIAAAADgAAAJvBgX//2vcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIyIGIzNTYwNWEgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MCByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgxOjB4MTExIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9NyBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD0yNSBrZXlpbnRfbWluPTIgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD0yNSByYz1jcmYgbWJ0cmVlPTEgY3JmPTM1LjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAADvZYiEDPJigACLbJycnJycnJycnJycnJycnJycnJ11111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111114hEAAAABwhEAAAABwAAAAHQZo4GeAS2CEQAAAAHCEQAAAAHAAAAAdBmlQGeAS2IRAAAAAcIRAAAAAcAAAAB0GaYDPAJbAhEAAAABwhEAAAABwAAAAHQZqAM8AlsCEQAAAAHCEQAAAAHAAAAAdBmqAzwCWwIRAAAAAcIRAAAAAcAAAAB0GawDPAJbAhEAAAABwhEAAAABwAAAAHQZrgM8AlsCEQAAAAHAAAAAdBmwAzwCWwIRAAAAAcIRAAAAAcAAAAB0GbIDPAJbAhEAAAABwhEAAAABwAAAAHQZtAM8AlsCEQAAAAHCEQAAAAHAAAAAdBm2AzwCWwIRAAAAAcIRAAAAAcAAAAB0GbgDPAJbAhEAAAABwhEAAAABwAAAAHQZugM8AlsCEQAAAAHCEQAAAAHAAAAAdBm8AzwCWwIRAAAAAcIRAAAAAcAAAAB0Gb4DPAJbAhEAAAABwAAAAHQZoAM8AlsCEQAAAAHCEQAAAAHAAAAAdBmiAzwCWwIRAAAAAcIRAAAAAcAAAAB0GaQDPAJbAhEAAAABwhEAAAABwAAAAHQZpgM8AlsCEQAAAAHCEQAAAAHAAAAAdBmoAzwCWwIRAAAAAcIRAAAAAcAAAAB0GaoDPAJbAhEAAAABwhEAAAABwAAAAHQZrAM8AlsCEQAAAAHCEQAAAAHAAAAAdBmuAzwCWwIRAAAAAcAAAAB0GbADPAJbAhEAAAABwhEAAAABwAAADwZYiCA/yYoAAkDycnJycnJycnJycnJycnJycnJyddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddeAIRAAAAAcIRAAAAAcAAAAB0GaOBngEtghEAAAABwhEAAAABwAAAAHQZpUBngEtiEQAAAAHCEQAAAAHAAAAAdBmmAzwCWwIRAAAAAcIRAAAAAcAAAAB0GagDPAJbAhEAAAABwhEAAAABwAAAAHQZqgM8AlsCEQAAAAHCEQAAAAHAAAAAdBmsAzwCWwIRAAAAAcAAAAB0Ga4DPAJbAhEAAAABwhEAAAABwAAAAHQZsAM8AlsCEQAAAAHCEQAAAAHAAAAAdBmyAzwCWwIRAAAAAcIRAAAAAcAAAAB0GbQDPAJbAhEAAAABwhEAAAABwAAAAHQZtgM8AlsCEQAAAAHCEQAAAAHAAAAAdBm4AzwCWwIRAAAAAcIRAAAAAcAAAAB0GboDPAJbAhEAAAABwhEAAAABwAAAAHQZvAM8AlsCEQAAAAHAAAAAdBm+AzwCWwIRAAAAAcIRAAAAAcAAAAB0GaADPAJbAhEAAAABwhEAAAABwAAAAHQZogM8AlsCEQAAAAHCEQAAAAHAAAAAdBmkAzwCWwIRAAAAAcIRAAAAAcAAAAB0GaYDPAJbAhEAAAABwhEAAAABwAAAAHQZqAM8AlsCEQAAAAHCEQAAAAHAAAAAdBmqAzwCWwIRAAAAAcIRAAAAAcAAAAB0GawDPAJbAhEAAAABwAAAAHQZrgM8AlsCEQAAAAHCEQAAAAHAAAAAdBmwAzwCWwIRAAAAAcIRAAAAAcAAAA72WIhA/yYoAAkDycnJycnJycnJycnJycnJycnJyddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddeIRAAAAAcIRAAAAAcAAAAB0GaOBngEtghEAAAABwhEAAAABwAAAAHQZpUBngEtiEQAAAAHCEQAAAAHAAAAAdBmmAzwCWwIRAAAAAcIRAAAAAcAAAAB0GagDPAJbAhEAAAABwhEAAAABwAAAAHQZqgM8AlsCEQAAAAHAAAAAdBmsAzwCWwIRAAAAAcIRAAAAAcAAAAB0Ga4DPAJbAhEAAAABwhEAAAABwAAAAHQZsAM8AlsCEQAAAAHCEQAAAAHAAAAAdBmyAzwCWwIRAAAAAcIRAAAAAcAAAAB0GbQDPAJbAhEAAAABwhEAAAABwAAAAHQZtgM8AlsCEQAAAAHCEQAAAAHAAAAAdBm4AzwCWwIRAAAAAcIRAAAAAcAAAAB0GboDPAJbAhEAAAABwAAAAHQZvAM8AlsCEQAAAAHCEQAAAAHAAAAAdBm+AzwCWwIRAAAAAcIRAAAAAcAAAAB0GaADPAJbAhEAAAABwhEAAAABwAAAAHQZogM8AlsCEQAAAAHCEQAAAAHAAAAAdBmkAzwCWwIRAAAAAcIRAAAAAcAAAAB0GaYDPAJbAhEAAAABwhEAAAABwAAAAHQZqAM8AlsCEQAAAAHCEQAAAAHAAAAAdBmqAzwCWwIRAAAAAcAAAAB0GawC/AJbAhEAAAABwhEAAAABwAAAAHQZrgL8AlsCEQAAAAHCEQAAAAHAAAAAdBmwArwCWwIRAAAAAcIRAAAAAc';

function nowMs() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

/** Inline fallback stylesheet used when `nexus7.js` is loaded standalone without `style.css`. */
var INLINE_FALLBACK_CSS = [
  'html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; color: #fff;',
  '  font-family: monospace; overflow: hidden; overscroll-behavior: none;',
  '  -webkit-tap-highlight-color: transparent; }',
  'body.n7-hide-cursor, body.n7-hide-cursor * { cursor: none !important; }',
  '#nexus7-root { position: fixed; top: 0; right: 0; bottom: 0; left: 0;',
  '  display: -webkit-flex; display: flex;',
  '  -webkit-align-items: center; align-items: center; -webkit-justify-content: center;',
  '  justify-content: center; background: #000; user-select: none; -webkit-user-select: none;',
  '  touch-action: manipulation; }',
  '#nexus7-stage { position: relative; width: 100%; height: 100%;',
  '  width: min(100vw, calc(100vh * 4 / 3)); height: min(100vh, calc(100vw * 3 / 4));',
  '  width: min(100dvw, calc(100dvh * 4 / 3)); height: min(100dvh, calc(100dvw * 3 / 4));',
  '  display: -webkit-flex; display: flex; -webkit-align-items: center; align-items: center;',
  '  -webkit-justify-content: center; justify-content: center; background: #000; overflow: hidden; z-index: 2; }',
  '#nexus7-stage.n7-wide { width: min(100vw, calc(100vh * 16 / 9)); height: min(100vh, calc(100vw * 9 / 16));',
  '  width: min(100dvw, calc(100dvh * 16 / 9)); height: min(100dvh, calc(100dvw * 9 / 16)); }',
  '#nexus7-stage.n7-wide.n7-tv-wake { width: min(calc(100vw - 2px), calc((100vh - 2px) * 16 / 9));',
  '  height: min(calc(100vh - 2px), calc((100vw - 2px) * 9 / 16));',
  '  width: min(calc(100dvw - 2px), calc((100dvh - 2px) * 16 / 9));',
  '  height: min(calc(100dvh - 2px), calc((100dvw - 2px) * 9 / 16)); }',
  '#nexus7-sprite { position: absolute; left: 0; top: 0; width: 20%; height: 12.5%;',
  '  display: none; pointer-events: none; z-index: 5; image-rendering: -webkit-optimize-contrast;',
  '  image-rendering: crisp-edges; image-rendering: pixelated;',
  '  -webkit-backface-visibility: hidden; backface-visibility: hidden; }',
  '#nexus7-part1-sprites { position: absolute; left: 0; top: 23.4375%; width: 100%; height: 53.125%;',
  '  display: none; overflow: hidden; pointer-events: none; z-index: 5; }',
  '.nexus7-p1-glyph { position: absolute; left: 0; top: 0; width: 4.545455%; height: 27.941176%;',
  '  display: none; pointer-events: none; image-rendering: -webkit-optimize-contrast;',
  '  image-rendering: crisp-edges; image-rendering: pixelated;',
  '  -webkit-backface-visibility: hidden; backface-visibility: hidden; }',
  '#nexus7-part11-sphere { position: absolute; left: 0; top: 0; width: 49.0566%; height: 81.25%;',
  '  display: none; pointer-events: none; z-index: 5; image-rendering: -webkit-optimize-contrast;',
  '  image-rendering: crisp-edges; image-rendering: pixelated;',
  '  -webkit-backface-visibility: hidden; backface-visibility: hidden; }',
  '#nexus7-part13-gl { position: absolute; left: 0; top: 0; width: 100%; height: 100%;',
  '  display: none; pointer-events: none; z-index: 4; }',
  '#nexus7-canvas { width: 100%; height: 100%; display: block; background: #000;',
  '  image-rendering: -webkit-optimize-contrast; image-rendering: crisp-edges;',
  '  image-rendering: pixelated; }',
  '#nexus7-overlay { position: absolute; top: 0; right: 0; bottom: 0; left: 0;',
  '  display: -webkit-flex; display: flex; -webkit-align-items: center; align-items: center;',
  '  -webkit-justify-content: center; justify-content: center; background: #000; z-index: 20; }',
  '#nexus7-overlay.hidden { display: none; }',
  '#nexus7-start-btn { min-width: 120px; min-height: 44px; padding: 10px 26px; border: 1px solid #fff;',
  '  background: #000; color: #fff; font-family: monospace; font-size: 16px; letter-spacing: 0.12em;',
  '  cursor: pointer; border-radius: 0; -webkit-appearance: none; touch-action: manipulation;',
  '  -webkit-tap-highlight-color: transparent; }',
  '@media (hover: hover) { #nexus7-start-btn:hover:not(:disabled) { background: #fff; color: #000; } }',
  '#nexus7-start-btn:disabled { visibility: hidden; cursor: default; }',
  '#nexus7-hud { position: absolute; left: 12px; right: 12px; bottom: 12px;',
  '  left: max(12px, env(safe-area-inset-left)); right: max(12px, env(safe-area-inset-right));',
  '  bottom: max(12px, env(safe-area-inset-bottom)); z-index: 15; display: -webkit-flex;',
  '  display: flex; -webkit-flex-wrap: wrap; flex-wrap: wrap; -webkit-align-items: center;',
  '  align-items: center; -webkit-justify-content: space-between; justify-content: space-between;',
  '  gap: 8px; padding: 6px 10px; background: rgba(0, 0, 0, 0.88); border: 1px solid #fff;',
  '  font-family: monospace; font-size: 12px; }',
  '#nexus7-hud.hidden { display: none; }',
  '.n7-group { display: -webkit-flex; display: flex; -webkit-align-items: center; align-items: center;',
  '  -webkit-flex-wrap: wrap; flex-wrap: wrap; gap: 8px; }',
  '.n7-btn, .n7-select { background: #000; color: #fff; border: 1px solid #fff; border-radius: 0;',
  '  padding: 3px 8px; font-family: monospace; font-size: 12px; cursor: pointer; }',
  '@media (hover: hover) { .n7-btn:hover { background: #fff; color: #000; } }',
  '.n7-sync { color: #fff; min-width: 60px; }',
  '.n7-hint { color: #aaa; font-size: 11px; }',
  '#nexus7-debug { position: absolute; right: 8px; bottom: 8px;',
  '  right: max(8px, env(safe-area-inset-right)); bottom: max(8px, env(safe-area-inset-bottom));',
  '  z-index: 25; pointer-events: none; padding: 4px 7px; background: rgba(0,0,0,0.78);',
  '  border: 1px solid #0f0; color: #0f0; font-family: monospace; font-size: 11px;',
  '  line-height: 1.35; white-space: pre-wrap; max-width: 92%; }',
  '#nexus7-debug.hidden { display: none; }',
].join('\n');

function ensureStylesAndDom() {
  if (!document.getElementById('nexus7-style-link') && !document.getElementById('nexus7-inline-style')) {
    var style = document.createElement('style');
    style.id = 'nexus7-inline-style';
    style.textContent = INLINE_FALLBACK_CSS;
    document.head.appendChild(style);
  }

  var root = document.getElementById('nexus7-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'nexus7-root';
    root.innerHTML =
      '<div id="nexus7-stage">' +
        '<canvas id="nexus7-canvas" width="' + CANVAS_W + '" height="' + CANVAS_H + '"></canvas>' +
        '<div id="nexus7-debug" class="hidden"></div>' +
        '<div id="nexus7-overlay">' +
          '<button id="nexus7-start-btn" disabled>START</button>' +
        '</div>' +
        '<div id="nexus7-hud" class="hidden">' +
          '<div class="n7-group">' +
            '<span id="nexus7-sync" class="n7-sync">$00:00</span>' +
            '<button id="nexus7-prev" class="n7-btn" title="Previous Stage (&larr;)">&laquo;</button>' +
            '<select id="nexus7-stage-select" class="n7-select" aria-label="Jump to stage"></select>' +
            '<button id="nexus7-next" class="n7-btn" title="Next Stage (&rarr;)">&raquo;</button>' +
          '</div>' +
          '<div class="n7-group">' +
            '<button id="nexus7-pause" class="n7-btn">Pause</button>' +
            '<button id="nexus7-mute" class="n7-btn">Mute</button>' +
            '<button id="nexus7-aspect" class="n7-btn" title="Toggle 16:9 / 4:3 (A)">16:9</button>' +
            '<button id="nexus7-fs" class="n7-btn">Fullscreen</button>' +
            '<span class="n7-hint">H: HUD &middot; Space: Pause &middot; &larr;/&rarr; or 1-0/Q-I: Stage &middot; A: 16:9 &middot; F: Fullscreen</span>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(root);
  }
  return root;
}

function hex2(v) {
  var s = (v & 0xFF).toString(16).toUpperCase();
  return s.length < 2 ? '0' + s : s;
}

function formatSyncWord(sw) {
  return '$' + hex2(sw >>> 8) + ':' + hex2(sw);
}

/**
 * Boots the complete Nexus 7 browser demo player.
 * @param {{ assetsBaseUrl?: string }} [options]
 */
export function bootNexus7Demo(options) {
  if (options === undefined) options = {};
  var root = ensureStylesAndDom();
  var stage = document.getElementById('nexus7-stage');
  var canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('nexus7-canvas'));
  var overlay = document.getElementById('nexus7-overlay');
  var startBtn = /** @type {HTMLButtonElement} */ (document.getElementById('nexus7-start-btn'));
  var hud = document.getElementById('nexus7-hud');
  var syncEl = document.getElementById('nexus7-sync');
  var selectEl = /** @type {HTMLSelectElement} */ (document.getElementById('nexus7-stage-select'));
  var prevBtn = document.getElementById('nexus7-prev');
  var nextBtn = document.getElementById('nexus7-next');
  var pauseBtn = document.getElementById('nexus7-pause');
  var muteBtn = document.getElementById('nexus7-mute');
  var aspectBtn = document.getElementById('nexus7-aspect');
  var fsBtn = document.getElementById('nexus7-fs');

  var widescreen = false;
  var wideHiresW = CANVAS_WIDE_W; // Dynamically adapted to display aspect (768..1536, mult of 16)
  var wideAr = 16 / 9;
  var lowResMode = false;

  // Legacy CSS fallback (iOS 9–11 Safari) when CSS `min()` is unsupported:
  // compute exact 4:3 or arbitrary widescreen stage size in JS on resize / orientationchange.
  var hasCssMin = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' &&
    CSS.supports('width', 'min(1px, 2px)');
  var hasCssDvh = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' &&
    CSS.supports('height', '100dvh');
  function getRootViewportSize() {
    var rw = (root && root.clientWidth) ? root.clientWidth : 0;
    var rh = (root && root.clientHeight) ? root.clientHeight : 0;
    if (!rw || !rh) {
      rw = window.innerWidth || (document.documentElement ? document.documentElement.clientWidth : 640);
      rh = window.innerHeight || (document.documentElement ? document.documentElement.clientHeight : 480);
    }
    return { w: rw, h: rh };
  }
  function fitLegacyStage() {
    if (!stage) return;
    var vp = getRootViewportSize();
    var vw = vp.w;
    var vh = vp.h;
    var tvWake = stage.classList.contains('n7-tv-wake');
    if (tvWake) { vw = Math.max(1, vw - 2); vh = Math.max(1, vh - 2); }
    var ar = widescreen ? wideAr : (4 / 3);
    var w = Math.min(vw, vh * ar);
    var h = Math.min(vh, vw / ar);
    if (!tvWake && Math.abs(w - vw) < 2 && Math.abs(h - vh) < 2) {
      stage.style.width = '100%';
      stage.style.height = '100%';
    } else {
      stage.style.width = Math.floor(w) + 'px';
      stage.style.height = Math.floor(h) + 'px';
    }
  }
  function updateStageGeometry() {
    if (!stage) return;
    var vp = getRootViewportSize();
    if (!hasCssMin || (vp.w > 0 && vp.h > 0)) {
      fitLegacyStage();
      return;
    }
    if (!widescreen) {
      stage.style.width = '';
      stage.style.height = '';
      return;
    }
    var arStr = wideAr.toFixed(6);
    var invStr = (1 / wideAr).toFixed(6);
    var vwUnit = hasCssDvh ? '100dvw' : '100vw';
    var vhUnit = hasCssDvh ? '100dvh' : '100vh';
    if (stage.classList.contains('n7-tv-wake')) {
      stage.style.width = 'min(calc(' + vwUnit + ' - 2px), calc((' + vhUnit + ' - 2px) * ' + arStr + '))';
      stage.style.height = 'min(calc(' + vhUnit + ' - 2px), calc((' + vwUnit + ' - 2px) * ' + invStr + '))';
    } else {
      stage.style.width = 'min(' + vwUnit + ', calc(' + vhUnit + ' * ' + arStr + '))';
      stage.style.height = 'min(' + vhUnit + ', calc(' + vwUnit + ' * ' + invStr + '))';
    }
  }
  if (!hasCssMin) {
    fitLegacyStage();
    window.addEventListener('resize', fitLegacyStage);
    window.addEventListener('orientationchange', fitLegacyStage);
  }

  var renderW = CANVAS_W;
  var renderH = CANVAS_H;
  var backingW = CANVAS_W;
  var fb32 = new Uint32Array(renderW * renderH);
  var fb8 = new Uint8Array(fb32.buffer);
  fb32.fill(BLACK_PIXEL);

  var gl = null;
  var glProg = null;
  var glTex = null;
  var glVbo = null;
  var glTexW = 0;
  var glTexH = 0;
  var glReady = false;
  var ctx2d = null;
  var imgData = null;

  function setupGlResources() {
    if (!gl) return false;
    try {
      var vsSrc =
        'attribute vec2 a_pos;' +
        'varying vec2 v_uv;' +
        'void main() {' +
        '  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);' +
        '  gl_Position = vec4(a_pos, 0.0, 1.0);' +
        '}';
      var fsSrc =
        'precision mediump float;' +
        'uniform sampler2D u_tex;' +
        'varying vec2 v_uv;' +
        'void main() {' +
        '  gl_FragColor = texture2D(u_tex, v_uv);' +
        '}';
      var compileShader = function (type, src) {
        var sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          gl.deleteShader(sh);
          return null;
        }
        return sh;
      };
      var vs = compileShader(gl.VERTEX_SHADER, vsSrc);
      var fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return false;
      var prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;

      var vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, 'a_pos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      gl.useProgram(prog);
      gl.uniform1i(gl.getUniformLocation(prog, 'u_tex'), 0);
      gl.viewport(0, 0, canvas.width, canvas.height);

      glProg = prog;
      glTex = tex;
      glVbo = vbo;
      glTexW = 0;
      glTexH = 0;
      glReady = true;
      return true;
    } catch (_) {
      glReady = false;
      return false;
    }
  }

  canvas.width = backingW;
  canvas.height = renderH;
  try {
    var glOpts = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    };
    gl = canvas.getContext('webgl', glOpts) || canvas.getContext('experimental-webgl', glOpts);
  } catch (_) {
    gl = null;
  }
  if (gl && !setupGlResources()) {
    gl = null;
  }
  if (gl) {
    canvas.addEventListener('webglcontextlost', function (ev) {
      ev.preventDefault();
      glReady = false;
    });
    canvas.addEventListener('webglcontextrestored', function () {
      setupGlResources();
    });
  } else {
    ctx2d = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
    imgData = ctx2d.createImageData(renderW, renderH);
    fb32 = new Uint32Array(imgData.data.buffer);
    fb8 = new Uint8Array(fb32.buffer);
    fb32.fill(BLACK_PIXEL);
    ctx2d.putImageData(imgData, 0, 0);
  }

  // Authentic AGA Lisa-style GPU hardware-sprite layer (`128×32` HIRES overlay):
  // engaged automatically when low-end CPUs drop the playfield to `320×256` LoRes
  // so `"MOTION BLUR"` and `"PLASMA ZOOM"` stay razor-sharp & glide smoothly at 640-wide HIRES!
  var sprCanvas = document.getElementById('nexus7-sprite');
  if (!sprCanvas && stage) {
    sprCanvas = document.createElement('canvas');
    sprCanvas.id = 'nexus7-sprite';
    sprCanvas.width = 128;
    sprCanvas.height = 32;
    stage.appendChild(sprCanvas);
  }
  var sprCtx = sprCanvas ? sprCanvas.getContext('2d') : null;
  var sprImg = sprCtx ? sprCtx.createImageData(128, 32) : null;
  var sprFb32 = sprImg ? new Uint32Array(sprImg.data.buffer) : null;
  var sprLoadedPixels = null;
  var sprShowing = false;
  var sprLastHx = -99999;
  var sprLastY = -1;
  var sprLastStageW = 0;
  var hwSpriteActive = false;

  // Part 01 opening-credits GPU hardware-sprite layer (up to 12 32×38 glyphs inside 704×136 strip)
  var P1_MAX_GLYPHS = 12;
  var p1Wrap = stage ? document.getElementById('nexus7-part1-sprites') : null;
  if (!p1Wrap && stage) {
    p1Wrap = document.createElement('div');
    p1Wrap.id = 'nexus7-part1-sprites';
    stage.appendChild(p1Wrap);
  }
  var p1GlyphEls = [];
  var p1GlyphCtx = [];
  var p1GlyphImg = [];
  var p1GlyphFb = [];
  if (p1Wrap) {
    for (var pg = 0; pg < P1_MAX_GLYPHS; pg++) {
      var gc = document.createElement('canvas');
      gc.className = 'nexus7-p1-glyph';
      gc.width = 32;
      gc.height = 38;
      var gctx = gc.getContext('2d');
      var gimg = gctx ? gctx.createImageData(32, 38) : null;
      p1Wrap.appendChild(gc);
      p1GlyphEls.push(gc);
      p1GlyphCtx.push(gctx);
      p1GlyphImg.push(gimg);
      p1GlyphFb.push(gimg ? new Uint32Array(gimg.data.buffer) : null);
    }
  }
  var p1LoadedWord = -1;
  var p1Showing = false;
  var p1LastCount = 0;
  var p1LastOpacity = '';
  var p1LastOpacityNum = 1;
  var p1LastSw = 0;
  var p1LastSh = 0;
  var p1NeedReposition = false;
  var p1LastBgKey = -1;
  var p1LastBgW = 0;

  // Part 11B Celtic Swirl whole-ball 208×208 GPU hardware sprite
  var p11Canvas = stage ? document.getElementById('nexus7-part11-sphere') : null;
  if (!p11Canvas && stage) {
    p11Canvas = document.createElement('canvas');
    p11Canvas.id = 'nexus7-part11-sphere';
    p11Canvas.width = 208;
    p11Canvas.height = 208;
    stage.appendChild(p11Canvas);
  }
  var p11Ctx = p11Canvas ? p11Canvas.getContext('2d') : null;
  var p11Img = p11Ctx ? p11Ctx.createImageData(208, 208) : null;
  var p11Fb32 = p11Img ? new Uint32Array(p11Img.data.buffer) : null;
  var p11LoadedKey = -1;
  var p11Showing = false;
  var p11LastLoW = 0;
  var p11LastSw = 0;
  var p11LastSh = 0;
  var p11LastX = -99999;
  var p11LastY = -99999;
  var p11LastBgKey = -1;
  var p11LastBgW = 0;

  // Part 13 Raytraced 3D Scroller dedicated MSAA WebGL 3D canvas (depth + stencil XOR)
  var p13Canvas = stage ? document.getElementById('nexus7-part13-gl') : null;
  if (!p13Canvas && stage) {
    p13Canvas = document.createElement('canvas');
    p13Canvas.id = 'nexus7-part13-gl';
    stage.appendChild(p13Canvas);
  }
  var gl13 = null;
  var p13GlReady = false;
  var p13Showing = false;
  var p13StaticUploaded = false;
  var p13Prog = null;
  var p13DynBuf = null;
  var p13QuadBuf = null;
  var p13TexFrames = null;
  var p13TexBounds = null;
  var p13AttrPos = -1;
  var p13ULoW = null;
  var p13UPassMode = null;
  var p13UWaveAlpha = null;
  var p13UPalYOff = null;
  var p13W = 0;
  var p13H = 0;

  function setupPart13Gl() {
    if (!p13Canvas) return false;
    try {
      var p13Aa = !isSmartTvBrowser();
      var opts = { alpha: false, antialias: p13Aa, depth: true, stencil: true, preserveDrawingBuffer: false };
      gl13 = p13Canvas.getContext('webgl', opts) || p13Canvas.getContext('experimental-webgl', opts);
      if (!gl13) return false;
      if (gl13.getParameter(gl13.DEPTH_BITS) < 16 || gl13.getParameter(gl13.STENCIL_BITS) < 1) {
        gl13 = null;
        return false;
      }
      var vsSrc =
        'attribute vec4 a_v;\n' +
        'uniform float u_loW;\n' +
        'uniform float u_passMode;\n' +
        'varying vec2 v_amiga;\n' +
        'void main() {\n' +
        '  float sx = (u_passMode > 1.5 && u_passMode < 2.5) ? (a_v.x * u_loW) : a_v.x;\n' +
        '  float sy = (u_passMode > 1.5 && u_passMode < 2.5) ? (a_v.y * 256.0) : a_v.y;\n' +
        '  float rx = (u_passMode < 0.5) ? a_v.z : sx;\n' +
        '  float ry = (u_passMode < 0.5) ? a_v.w : sy;\n' +
        '  v_amiga = vec2(rx, ry);\n' +
        '  float ndcX = (sx / u_loW) * 2.0 - 1.0;\n' +
        '  float ndcY = 1.0 - (sy / 256.0) * 2.0;\n' +
        '  float ndcZ = (u_passMode < 0.5) ? (1.0 - 2.0 * clamp(ry / 256.0, 0.0, 1.0)) : 0.0;\n' +
        '  gl_Position = vec4(ndcX, ndcY, ndcZ, 1.0);\n' +
        '}';
      var fsSrc =
        '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n' +
        'uniform sampler2D u_frames0;\n' +
        'uniform sampler2D u_frames1;\n' +
        'uniform sampler2D u_bounds;\n' +
        'uniform float u_loW;\n' +
        'uniform float u_passMode;\n' +
        'uniform float u_waveAlpha;\n' +
        'uniform float u_palYOff;\n' +
        'varying vec2 v_amiga;\n' +
        'vec2 mapRibbonCoord(float fx, float fy) {\n' +
        '  if (u_loW <= 320.5 && fx >= 16.0 && fx <= 335.0 && fy >= 0.0 && fy <= 95.0) {\n' +
        '    return vec2(fx, fy);\n' +
        '  }\n' +
        '  float v;\n' +
        '  if (u_loW > 320.5) {\n' +
        '    float topFy = 28.83 - 0.138776 * fx;\n' +
        '    v = clamp((fy - topFy) / 46.37, 0.0, 1.0);\n' +
        '  } else {\n' +
        '    float topY = 35.0 - 0.1045 * fx;\n' +
        '    float botY = 97.6 - 0.160 * fx;\n' +
        '    v = clamp((fy - topY) / (botY - topY), 0.0, 1.0);\n' +
        '  }\n' +
        '  float sx;\n' +
        '  if (fx >= 0.0 && fx <= 350.0) {\n' +
        '    sx = fx;\n' +
        '  } else if (fx > 350.0) {\n' +
        '    float p = mod(fx - 350.0, 60.0);\n' +
        '    sx = p <= 30.0 ? (350.0 - p) : (320.0 + (p - 30.0));\n' +
        '  } else {\n' +
        '    float p = mod(-fx, 96.0);\n' +
        '    sx = p <= 48.0 ? p : (96.0 - p);\n' +
        '  }\n' +
        '  float csx = clamp(sx, 0.0, 350.0);\n' +
        '  vec2 bnd = texture2D(u_bounds, vec2((floor(csx) + 0.5) / 352.0, 0.5)).rg * 255.0;\n' +
        '  float sy = clamp(bnd.r + v * (bnd.g - bnd.r), bnd.r, bnd.g);\n' +
        '  return vec2(csx, clamp(sy, 0.0, 95.0));\n' +
        '}\n' +
        'void main() {\n' +
        '  if (u_passMode > 0.5 && u_passMode < 1.5) { gl_FragColor = vec4(0.0); return; }\n' +
        '  float fx = v_amiga.x - u_loW * 0.5 + 176.0;\n' +
        '  float fy = v_amiga.y - 96.0;\n' +
        '  vec2 rc = mapRibbonCoord(fx, fy);\n' +
        '  vec2 uv = vec2((rc.x + 0.5) / 352.0, (u_palYOff + rc.y + 0.5) / 196.0);\n' +
        '  vec3 col0 = texture2D(u_frames0, uv).rgb;\n' +
        '  vec3 col1 = (u_waveAlpha > 0.001) ? texture2D(u_frames1, uv).rgb : col0;\n' +
        '  gl_FragColor = vec4(mix(col0, col1, u_waveAlpha), 1.0);\n' +
        '}';
      var comp13 = function (type, src) {
        var s = gl13.createShader(type);
        gl13.shaderSource(s, src);
        gl13.compileShader(s);
        if (!gl13.getShaderParameter(s, gl13.COMPILE_STATUS)) { gl13.deleteShader(s); return null; }
        return s;
      };
      var vs13 = comp13(gl13.VERTEX_SHADER, vsSrc);
      var fs13 = comp13(gl13.FRAGMENT_SHADER, fsSrc);
      if (!vs13 || !fs13) return false;
      p13Prog = gl13.createProgram();
      gl13.attachShader(p13Prog, vs13);
      gl13.attachShader(p13Prog, fs13);
      gl13.linkProgram(p13Prog);
      if (!gl13.getProgramParameter(p13Prog, gl13.LINK_STATUS)) return false;

      gl13.useProgram(p13Prog);
      p13AttrPos = gl13.getAttribLocation(p13Prog, 'a_v');
      gl13.enableVertexAttribArray(p13AttrPos);
      p13ULoW = gl13.getUniformLocation(p13Prog, 'u_loW');
      p13UPassMode = gl13.getUniformLocation(p13Prog, 'u_passMode');
      p13UWaveAlpha = gl13.getUniformLocation(p13Prog, 'u_waveAlpha');
      p13UPalYOff = gl13.getUniformLocation(p13Prog, 'u_palYOff');
      gl13.uniform1i(gl13.getUniformLocation(p13Prog, 'u_frames0'), 0);
      gl13.uniform1i(gl13.getUniformLocation(p13Prog, 'u_bounds'), 1);
      gl13.uniform1i(gl13.getUniformLocation(p13Prog, 'u_frames1'), 2);

      p13DynBuf = gl13.createBuffer();
      gl13.bindBuffer(gl13.ARRAY_BUFFER, p13DynBuf);
      gl13.bufferData(gl13.ARRAY_BUFFER, 2048 * 6 * 16, gl13.DYNAMIC_DRAW);

      p13QuadBuf = gl13.createBuffer();
      gl13.bindBuffer(gl13.ARRAY_BUFFER, p13QuadBuf);
      gl13.bufferData(gl13.ARRAY_BUFFER, new Float32Array([
        0, 0, 0, 0,  1, 0, 0, 0,  0, 1, 0, 0,  1, 1, 0, 0,
      ]), gl13.STATIC_DRAW);

      p13StaticUploaded = false;
      p13GlReady = true;
      return true;
    } catch (_) {
      p13GlReady = false;
      gl13 = null;
      return false;
    }
  }
  // Part 13 now renders via the authentic 0.2ms/frame software Blitter-$B8 extruder into
  // the single GL2D framebuffer (locked 60 fps, crisp Amiga pixels, zero MSAA GPU heat/stalls).
  // setupPart13Gl();
  if (p13Canvas) {
    p13Canvas.addEventListener('webglcontextlost', function (ev) {
      ev.preventDefault();
      p13GlReady = false;
    });
  }

  function setRenderWidth(newW, newBackingW) {
    var wantBacking = newBackingW || newW;
    if (gl) {
      if (canvas.width !== wantBacking || canvas.height !== renderH) {
        backingW = wantBacking;
        canvas.width = backingW;
        canvas.height = renderH;
        gl.viewport(0, 0, backingW, renderH);
      }
      if (renderW !== newW) {
        renderW = newW;
        fb32 = new Uint32Array(renderW * renderH);
        fb8 = new Uint8Array(fb32.buffer);
        fb32.fill(BLACK_PIXEL);
      }
      return;
    }
    if (renderW === newW) return;
    renderW = newW;
    backingW = newW;
    canvas.width = renderW;
    canvas.height = renderH;
    imgData = ctx2d.createImageData(renderW, renderH);
    fb32 = new Uint32Array(imgData.data.buffer);
    fb8 = new Uint8Array(fb32.buffer);
    fb32.fill(BLACK_PIXEL);
  }

  var iosMirrorCanvas = null;
  var iosMirrorCtx = null;

  function applyAspectMode(useWide, targetHiresW, targetAr, wantHiresStage) {
    widescreen = !!useWide;
    if (targetHiresW && targetHiresW >= 656) {
      wideHiresW = targetHiresW;
    }
    if (targetAr && targetAr >= 1.34) {
      wideAr = targetAr;
    }
    if (stage) {
      if (widescreen) stage.classList.add('n7-wide');
      else stage.classList.remove('n7-wide');
    }
    var useHires = !lowResMode && (wantHiresStage !== undefined ? !!wantHiresStage : true);
    var fullW = widescreen ? wideHiresW : CANVAS_W;
    var targetW = useHires ? fullW : (fullW >>> 1);
    setRenderWidth(targetW, fullW);
    if (iosMirrorCanvas) {
      var mw = widescreen ? wideHiresW : CANVAS_W;
      var mh = 480;
      if (iosMirrorCanvas.width !== mw || iosMirrorCanvas.height !== mh) {
        iosMirrorCanvas.width = mw;
        iosMirrorCanvas.height = mh;
        if (iosMirrorCtx) {
          iosMirrorCtx.imageSmoothingEnabled = false;
          iosMirrorCtx.fillStyle = '#000';
          iosMirrorCtx.fillRect(0, 0, mw, mh);
        }
      }
    }
    if (sprCanvas) {
      sprCanvas.style.width = widescreen ? ((128 * 100 / wideHiresW).toFixed(4) + '%') : '20%';
      sprLastHx = -99999;
    }
    updateStageGeometry();
  }

  // Populate 18-stage jump selector (hidden behind `H`)
  selectEl.innerHTML = '';
  for (var si = 0; si < STAGE_MENU.length; si++) {
    var opt = document.createElement('option');
    opt.value = STAGE_MENU[si].id;
    opt.textContent = STAGE_MENU[si].label;
    selectEl.appendChild(opt);
  }

  var _n7Log = (_G && typeof _G.__n7Log === 'function') ? _G.__n7Log : function () {};
  var _n7Err = (_G && typeof _G.__n7Err === 'function') ? _G.__n7Err : function () {};
  _n7Log('boot-start');
  var baseUrl = options.assetsBaseUrl || '../assets/';
  return loadAllAssets(baseUrl).then(function (assets) {
    _n7Log('assets-ok');
    var engine = new DemoEngine(assets);
    if (typeof engine.setWebDisplayEnhancements === 'function') {
      engine.setWebDisplayEnhancements(true);
    }
    _n7Log('engine-ok');
    if (gl && sprCanvas && sprFb32) {
      hwSpriteActive = true;
      engine.setHardwareSpriteMode(true);
      // Desktop browsers (notably Chromium/Edge ANGLE D3D11 on Intel UHD) can stall to 30 fps
      // when compositing a large 2D <canvas> putImageData overlay over a fullscreen WebGL canvas
      // every VBL. Composite the 208x208 Celtic Swirl Ball directly into the single WebGL fb32!
      if (!isSmartTvBrowser() && !isIosDevice() && !lowResMode && engine.part11) {
        engine.part11.suppressSphereSprite = false;
      }
    }
    if (p13GlReady && engine.part13) {
      engine.part13.glActive = true;
    }
    function syncRenderWidthForStage() {
      var fullW = widescreen ? wideHiresW : CANVAS_W;
      var useHires = !lowResMode && engine.isHiresStage();
      var wantW = useHires ? fullW : (fullW >>> 1);
      setRenderWidth(wantW, fullW);
    }
    syncRenderWidthForStage();
    var vblQueue = [];
    var audio = new WebAudioDriver(assets['nexus7.mod'], function (sw) {
      vblQueue.push(sw);
    });
    audio.onAudioEvent = function (tag, detail) {
      _n7Tel(tag, detail);
    };

    var gpuLabel = '';
    if (gl) {
      try {
        var dbgExt = gl.getExtension('WEBGL_debug_renderer_info');
        var rawRend = dbgExt ? gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        gpuLabel = String(rawRend || '').replace(/\s+/g, ' ').trim();
      } catch (_) {}
    }
    var p13DepthBits = gl13 ? (gl13.getParameter(gl13.DEPTH_BITS) | 0) : 0;
    var p13StenBits = gl13 ? (gl13.getParameter(gl13.STENCIL_BITS) | 0) : 0;
    startBtn.disabled = false;
    _n7Log('start-enabled gl=' + (glReady ? 1 : 0) + ' p13gl=' + (p13GlReady ? 1 : 0) +
      ' d=' + p13DepthBits + ' s=' + p13StenBits + (gpuLabel ? (' gpu="' + gpuLabel + '"') : ''));

    var reqFsFn = root.requestFullscreen || root.webkitRequestFullscreen || null;
    var isStandalonePwa = (typeof navigator !== 'undefined' && navigator.standalone === true) ||
      (typeof window.matchMedia === 'function' && (
        window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches
      ));
    if (isStandalonePwa) {
      // iOS/iPadOS `black-translucent` Home Screen PWAs report `100%` / `innerHeight`
      // 20px short of the physical screen (`748px` instead of `768px` on iPad 5),
      // leaving a 20px black strip at the bottom. `100vh` fills the full display edge-to-edge.
      try {
        document.documentElement.style.height = '100vh';
        document.body.style.height = '100vh';
        root.style.height = '100vh';
      } catch (_) {}
    }
    var hasIosVideoFs = !reqFsFn && !isStandalonePwa && typeof HTMLVideoElement !== 'undefined' &&
      typeof HTMLVideoElement.prototype.webkitEnterFullscreen === 'function' &&
      typeof canvas.captureStream === 'function';
    var isTouchDevice = (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) ||
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);

    // Compute exact PAL-aspect HIRES render width (multiple of 16, `656..1536`) for ANY display:
    //   - 4:3 iPad (`1.33`) -> `640` (4:3)
    //   - 16:10 MacBook (`1.60`) -> `768`
    //   - 16:9 LG OLED / TV (`1.78`) -> `848`
    //   - 19.5:9 iPhone 15 Pro Max (`2.17`) -> `1040` (`1040×480` fills full screen!)
    //   - 21:9 Ultrawide (`2.37`) -> `1136`
    var iosVideo = null;
    function computeDisplayWideSpec() {
      var vp = getRootViewportSize();
      var vw = vp.w;
      var vh = vp.h;
      var scrW = (typeof window.screen !== 'undefined' && window.screen.width) ? window.screen.width : vw;
      var scrH = (typeof window.screen !== 'undefined' && window.screen.height) ? window.screen.height : vh;
      var scrLong = Math.max(scrW, scrH);
      var scrShort = Math.min(scrW, scrH);
      var inVideoFs = !!(iosVideo && iosVideo.webkitDisplayingFullscreen);
      var ar = inVideoFs
        ? (scrShort > 0 ? (scrLong / scrShort) : 0)
        : (vh > 0 ? (vw / vh) : 0);
      if (ar < 1.35) return null;
      var clampedAr = Math.min(3.2, ar);
      var hiresW = Math.round((480 * clampedAr) / 16) * 16;
      if (hiresW < 656) hiresW = 656;
      if (hiresW > 1536) hiresW = 1536;
      // Keep exact 16:9 `848` on standard 16:9 displays (`1.75..1.80`)
      if (Math.abs(clampedAr - (16 / 9)) < 0.025) hiresW = CANVAS_WIDE_W;
      return { hiresW: hiresW, ar: clampedAr };
    }

    var initSpec = computeDisplayWideSpec();
    if (initSpec) {
      engine.setWideWidth(initSpec.hiresW >>> 1);
      applyAspectMode(true, initSpec.hiresW, initSpec.ar, engine.isHiresStage());
    } else {
      updateStageGeometry();
    }

    var userToggledAspect = false;
    var triggerPart09Warmup = null;
    function syncAutoWidescreenOnResize() {
      var spec = computeDisplayWideSpec();
      if (!spec) {
        if (widescreen) {
          applyAspectMode(false, undefined, undefined, engine.isHiresStage());
          engine.setWideWidth(0);
          if (started) {
            syncRenderWidthForStage();
            engine.render(fb32, renderW, renderH);
            presentFrame();
            updateHardwareSprite(0);
          }
          if (hudVisible) updateHud();
        } else {
          updateStageGeometry();
        }
        return;
      }
      if (!widescreen && userToggledAspect) return;
      if (!widescreen || spec.hiresW !== wideHiresW || Math.abs(spec.ar - wideAr) > 0.02) {
        engine.setWideWidth(spec.hiresW >>> 1);
        applyAspectMode(true, spec.hiresW, spec.ar, engine.isHiresStage());
        if (started) {
          if (triggerPart09Warmup) triggerPart09Warmup(true);
          syncRenderWidthForStage();
          engine.render(fb32, renderW, renderH);
          presentFrame();
          updateHardwareSprite(0);
        }
        if (hudVisible) updateHud();
      } else {
        updateStageGeometry();
      }
    }
    window.addEventListener('resize', syncAutoWidescreenOnResize);
    window.addEventListener('orientationchange', function () {
      syncAutoWidescreenOnResize();
      setTimeout(syncAutoWidescreenOnResize, 150);
      setTimeout(syncAutoWidescreenOnResize, 400);
    });
    window.addEventListener('fullscreenchange', syncAutoWidescreenOnResize);
    window.addEventListener('webkitfullscreenchange', syncAutoWidescreenOnResize);
    if (typeof window.visualViewport !== 'undefined' && window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncAutoWidescreenOnResize);
    }

    // iPhone Safari does not expose `Element.requestFullscreen()` on `<div>`/`<canvas>`,
    // only `HTMLVideoElement.webkitEnterFullscreen()`. Pre-arm a muted offscreen mirror
    // canvas (`wideHiresW × 480` matching physical screen aspect, e.g. `1040×480` for 19.5:9
    // iPhone 15 Pro Max, or `640×480` in 4:3) + `<video>` stream when available.
    if (hasIosVideoFs) {
      try {
        var mirrorW = widescreen ? wideHiresW : CANVAS_W;
        var mirrorH = 480;
        iosMirrorCanvas = document.createElement('canvas');
        iosMirrorCanvas.width = mirrorW;
        iosMirrorCanvas.height = mirrorH;
        iosMirrorCtx = iosMirrorCanvas.getContext('2d', { alpha: false }) || iosMirrorCanvas.getContext('2d');
        iosMirrorCtx.imageSmoothingEnabled = false;
        iosMirrorCtx.fillStyle = '#000';
        iosMirrorCtx.fillRect(0, 0, mirrorW, mirrorH);

        iosVideo = document.createElement('video');
        iosVideo.muted = true;
        iosVideo.playsInline = true;
        iosVideo.setAttribute('playsinline', '');
        iosVideo.setAttribute('webkit-playsinline', '');
        iosVideo.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:0;';
        iosVideo.srcObject = iosMirrorCanvas.captureStream(50);
        iosVideo.addEventListener('webkitbeginfullscreen', syncAutoWidescreenOnResize);
        iosVideo.addEventListener('webkitendfullscreen', syncAutoWidescreenOnResize);
        document.body.appendChild(iosVideo);
        var playP = iosVideo.play();
        if (playP && typeof playP.catch === 'function') playP.catch(function () {});
      } catch (_) {
        iosMirrorCanvas = null;
        iosMirrorCtx = null;
        iosVideo = null;
      }
    }

    function presentFrame() {
      if (gl && glReady) {
        gl.bindTexture(gl.TEXTURE_2D, glTex);
        if (glTexW !== renderW || glTexH !== renderH) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, renderW, renderH, 0, gl.RGBA, gl.UNSIGNED_BYTE, fb8);
          glTexW = renderW;
          glTexH = renderH;
        } else {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, renderW, renderH, gl.RGBA, gl.UNSIGNED_BYTE, fb8);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      } else if (ctx2d && imgData) {
        ctx2d.putImageData(imgData, 0, 0);
      }
      if (iosMirrorCtx && iosMirrorCanvas) {
        iosMirrorCtx.imageSmoothingEnabled = false;
        iosMirrorCtx.drawImage(canvas, 0, 0, iosMirrorCanvas.width, iosMirrorCanvas.height);
        if (hwSpriteActive && sprShowing && sprCanvas && sprLastHx > -99999) {
          var baseW = widescreen ? wideHiresW : CANVAS_W;
          iosMirrorCtx.drawImage(
            sprCanvas,
            (sprLastHx * iosMirrorCanvas.width) / baseW,
            (sprLastY * iosMirrorCanvas.height) / CANVAS_H,
            (128 * iosMirrorCanvas.width) / baseW,
            (32 * iosMirrorCanvas.height) / CANVAS_H
          );
        }
        if (hwSpriteActive && p1Showing && p1LastCount > 0 && typeof engine.getPart1Sprites === 'function') {
          var msp1 = engine.getPart1Sprites(0);
          if (msp1) {
            var mw = iosMirrorCanvas.width;
            var mh = iosMirrorCanvas.height;
            var mBandY = (60 * mh) / 256;
            var mBandH = (136 * mh) / 256;
            var mPrevAlpha = iosMirrorCtx.globalAlpha;
            iosMirrorCtx.globalAlpha = msp1.opacity;
            for (var mi = 0; mi < msp1.count; mi++) {
              if (!p1GlyphEls[mi]) continue;
              iosMirrorCtx.drawImage(
                p1GlyphEls[mi],
                (msp1.posX[mi] * mw) / 704,
                mBandY + (msp1.posY[mi] * mBandH) / 136,
                (32 * mw) / 704,
                (38 * mBandH) / 136
              );
            }
            iosMirrorCtx.globalAlpha = mPrevAlpha;
          }
        }
        if (hwSpriteActive && p11Showing && p11Canvas && typeof engine.getPart11SphereSprite === 'function') {
          var msp11 = engine.getPart11SphereSprite(0);
          if (msp11) {
            var mw11 = iosMirrorCanvas.width;
            var mh11 = iosMirrorCanvas.height;
            iosMirrorCtx.drawImage(
              p11Canvas,
              (msp11.x * mw11) / msp11.loW,
              (msp11.y * mh11) / 256,
              (208 * mw11) / msp11.loW,
              (208 * mh11) / 256
            );
          }
        }
      }
    }

    function presentExistingFrame() {
      if (gl && glReady && glTexW > 0) {
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }

    function enterBestFullscreen() {
      if (reqFsFn) {
        try {
          var res = reqFsFn.call(root);
          if (res && typeof res.catch === 'function') res.catch(function () {});
        } catch (_) {}
        return;
      }
      if (iosVideo && typeof iosVideo.webkitEnterFullscreen === 'function') {
        try {
          if (iosVideo.paused) {
            var p = iosVideo.play();
            if (p && typeof p.catch === 'function') p.catch(function () {});
          }
          if (iosVideo.readyState >= 1) {
            iosVideo.webkitEnterFullscreen();
          } else {
            iosVideo.addEventListener('loadedmetadata', function onMeta() {
              iosVideo.removeEventListener('loadedmetadata', onMeta);
              try { iosVideo.webkitEnterFullscreen(); } catch (_) {}
            });
          }
        } catch (_) {}
      }
    }

    if (fsBtn && !reqFsFn && !iosVideo) {
      fsBtn.style.display = 'none';
    }

    var debugEl = document.getElementById('nexus7-debug');
    var urlSearch = (typeof window !== 'undefined' && window.location && window.location.search)
      ? String(window.location.search)
      : '';
    var debugMode = /[?&](?:d|debug)(?:=|&|$)/.test(urlSearch) || !!(_G && _G.__NEXUS7_DEBUG__);
    var pMatch = /[?&]p=(\d+)/.exec(urlSearch);
    var startPartNum = pMatch ? (parseInt(pMatch[1], 10) | 0) : ((_G && (_G.__NEXUS7_PART__ | 0)) || 0);
    var dbgFrames = 0;
    var dbgLastMs = nowMs();
    var dbgFps = 0;
    var dbgLastErr = '';
    var dbgSumMs = 0;
    var dbgMaxMs = 0;
    var dbgVblSteps = 0;
    var dbgVblDrops = 0;
    var dbgLastRafMs = 0;
    var dbgMaxRafGap = 0;
    var dbgLastTelemMs = 0;
    var dbgLastSpikeMs = 0;
    var dbgStgName = '';
    var dbgStgStartMs = 0;
    var dbgStgFrames = 0;
    var dbgStgSumMs = 0;
    var dbgStgMaxMs = 0;
    var dbgStgMaxGap = 0;
    var dbgStgDrops = 0;
    var dbgStgSteps = 0;
    var dbgGpuShort = gpuLabel ? gpuLabel.replace(/^ANGLE\s*\(([^,)]+).*$/, '$1').slice(0, 26) : (glReady ? 'WebGL' : 'C2D');
    function _n7Tel(tag, msg) {
      if (debugMode) _n7Log(tag + ' ' + msg);
    }
    if (debugMode) {
      var vp0 = getRootViewportSize();
      _n7Log('CAPS vp=' + vp0.w + 'x' + vp0.h + ' wide=' + (widescreen ? wideHiresW : 0) +
        ' ar=' + wideAr.toFixed(3) + ' pwa=' + (isStandalonePwa ? 1 : 0) +
        ' hwSpr=' + (hwSpriteActive ? 1 : 0) +
        ' iosVidFs=' + (hasIosVideoFs ? 1 : 0) + ' touch=' + (isTouchDevice ? 1 : 0) +
        ' part=' + startPartNum + ' gpu=' + (gpuLabel || 'none'));
    }
    if (debugMode && debugEl) {
      debugEl.classList.remove('hidden');
      debugEl.textContent = 'NEXUS7 DEBUG | TAP START | ' + dbgGpuShort +
        (widescreen ? (' W:' + (wideHiresW >>> 1)) : ' 4:3');
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('error', function (ev) {
          if (ev && !ev.filename && !ev.lineno && !ev.colno) {
            _n7Log('ext-err: ' + (ev.message || 'script error'));
            return;
          }
          dbgLastErr = (ev && ev.message) ? String(ev.message) : 'script error';
          if (debugEl) {
            debugEl.style.borderColor = '#f44';
            debugEl.style.color = '#f88';
            debugEl.textContent = 'ERR: ' + dbgLastErr;
          }
        });
      }
    }

    var starting = false;
    var started = false;
    var hudVisible = false;
    var rafId = 0;
    var cursorTimer = 0;
    var wakeLock = null;
    var tvWakeVideo = null;
    var tvWakeBlob = null;
    var tvWakeBlobUrl = null;
    var tvWakePulseTimer = 0;
    var tvWakePulseCount = 0;
    var tvWakeHttpFailed = false;
    var tvWakeActive = false;
    var webOsBridge = null;
    var tvWakeHttpUrl = options.wakeVideoUrl || (SCRIPT_DIR ? (SCRIPT_DIR + 'wake.mp4') : 'wake.mp4');
    var prevLoopStage = '';
    var endWakeDisabled = false;
    var endYearActivated = false;
    var END_EASTEREGG_MIN_MS = 300000; // 5 minutes minimum on End Screen
    var endStageEnteredWallMs = 0;
    var endPrevRafMs = 0;
    var endThrottledFrames = 0;
    var endLastUserActivityWallMs = Date.now();
    var endWatchTimer = 0;
    var endLastWatchWallMs = 0;
    var endYearBlackUntilMs = 0;
    var endYearRevealTimer = 0;

    /**
     * LG OLED webOS 5.0 (`Linux; NetCast; U; Chrome/79`) Screensaver Bypass
     * ---------------------------------------------------------------------
     * Verified on real LG CX 65" OLED hardware (`10+ minutes` / 11 pulses, zero screensaver):
     *   - LG OLED TVs remove the user screensaver toggle and enforce a hard 2-minute
     *     fireworks OLED burn-in screensaver inside the built-in Web Browser.
     *   - What DOES NOT stop it (all verified on real LG CX hardware):
     *       * `navigator.wakeLock` (not implemented in Chrome 79)
     *       * `canvas.captureStream()` into `<video>` (even with `video.requestFullscreen()`)
     *       * `128×96` / `8 kbps` AAC MP4 (rejected by LG `uMediaServer` with `MEDIA_ERR_DECODE`)
     *       * `blob:` and `data:` MP4 URLs! Because LG's `uMediaServer` is an out-of-process OS
     *         daemon, `WebMediaPlayerNeva` ONLY routes `http://` and `https://` URLs to
     *         `uMediaServer` over Luna IPC — `blob:` and `data:` fall back to in-process
     *         Chromium FFmpeg, which NEVER notifies `tvpower` to reset the OLED timer!
     *       * A single continuously-looping HTTP(S) MP4 (reuses one `uMediaServer` session,
     *         so LG's 2-minute idle timer still expires at ~135 s)
     *   - What DOES stop it:
     *       * Tearing down and spawning a **brand-new** `<video>` element every **55 seconds**
     *         pointing to a **real HTTP(S) URL with a unique query string** (`wake.mp4?p=N&t=TS`)
     *         serving a `uMediaServer`-valid `320×240` 25 fps H.264 Baseline 3.0 + 48 kHz
     *         64 kbps silent stereo AAC-LC pure-black MP4 at `100% × 100%`, `opacity: 1`,
     *         `muted: false`, `volume: 0.05` (`z-index: 0`, right behind `#nexus7-stage`).
     *       * Each fresh `<video>` + unique HTTP(S) URL forces `WebMediaPlayerNeva` to open
     *         a brand-new `uMediaServer` session on the Luna bus, resetting the 2-minute OLED
     *         screensaver timer indefinitely!
     *       * Falls back cleanly to the embedded `TV_WAKE_MP4_B64` Blob URL on `file://` or
     *         standalone single-file deployments without `wake.mp4` alongside `nexus7.js`.
     */
    function initWebOsBridgeWake() {
      if (webOsBridge || typeof _G.WebOSServiceBridge !== 'function') return;
      try {
        var b = new _G.WebOSServiceBridge();
        b.onservicecallback = function (msg) {
          try {
            var parsed = JSON.parse(msg);
            if (parsed && parsed.state === 'Active') {
              if (endWakeDisabled && (Date.now() - endStageEnteredWallMs) >= END_EASTEREGG_MIN_MS) {
                activateEndYearEasterEgg('webos');
              }
              b.call(
                'luna://com.webos.service.tvpower/power/responseScreenSaverRequest',
                JSON.stringify({ clientName: 'nexus7', ack: !!endWakeDisabled, timestamp: parsed.timestamp })
              );
            }
          } catch (_) {}
        };
        b.call(
          'luna://com.webos.service.tvpower/power/registerScreenSaverRequest',
          JSON.stringify({ subscribe: true, clientName: 'nexus7' })
        );
        webOsBridge = b;
      } catch (_) {}
    }

    function teardownTvWakeVideo() {
      if (tvWakeVideo) {
        try {
          tvWakeVideo.onerror = null;
          tvWakeVideo.pause();
          tvWakeVideo.removeAttribute('src');
          tvWakeVideo.load();
          if (tvWakeVideo.parentNode) tvWakeVideo.parentNode.removeChild(tvWakeVideo);
        } catch (_) {}
        tvWakeVideo = null;
      }
      if (tvWakeBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(tvWakeBlobUrl); } catch (_) {}
        tvWakeBlobUrl = null;
      }
    }

    function respawnTvWakeVideo() {
      if (iosVideo || !isSmartTvBrowser()) return;
      try {
        var v = document.createElement('video');
        // Never trigger fullscreen QuickTime on legacy iOS 7–9 lacking `playsInline`
        if (!('playsInline' in v)) return;
        teardownTvWakeVideo();

        v.loop = true;
        v.playsInline = true;
        v.setAttribute('playsinline', '');
        v.setAttribute('webkit-playsinline', '');
        v.muted = false;
        v.volume = 0.05;
        v.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;object-fit:fill;pointer-events:none;z-index:0;';

        var isHttp = typeof location !== 'undefined' &&
          (location.protocol === 'http:' || location.protocol === 'https:');
        if (isHttp && !tvWakeHttpFailed) {
          tvWakePulseCount++;
          var sep = tvWakeHttpUrl.indexOf('?') >= 0 ? '&' : '?';
          v.src = tvWakeHttpUrl + sep + 'p=' + tvWakePulseCount;
          _n7Tel('WAKE', 'video http p=' + tvWakePulseCount + ' src=' + v.src);
          v.onerror = function () {
            // ONLY fall back to embedded Blob if `wake.mp4` is genuinely missing (HTTP 404:
            // readyState === 0, networkState === NETWORK_NO_SOURCE (3), MEDIA_ERR_SRC_NOT_SUPPORTED (4)).
            // Never latch fallback on transient LG `uMediaServer` seek/loop errors!
            if (v !== tvWakeVideo) return;
            _n7Tel('WAKE', 'video-err rs=' + v.readyState + ' ns=' + v.networkState +
              ' code=' + (v.error ? v.error.code : 0));
            if (v.readyState === 0 && v.networkState === 3 && v.error && v.error.code === 4) {
              tvWakeHttpFailed = true;
              respawnTvWakeVideo();
            }
          };
        } else {
          if (!tvWakeBlob && typeof Blob !== 'undefined') {
            var bin = atob(TV_WAKE_MP4_B64);
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            tvWakeBlob = new Blob([bytes], { type: 'video/mp4' });
          }
          if (tvWakeBlob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            tvWakeBlobUrl = URL.createObjectURL(tvWakeBlob);
            v.src = tvWakeBlobUrl;
          } else {
            v.src = 'data:video/mp4;base64,' + TV_WAKE_MP4_B64;
          }
        }

        tvWakeVideo = v;
        (root || document.body).appendChild(v);
        var vp = v.play();
        if (vp && typeof vp.then === 'function') {
          vp.then(function () {}, function () {
            // Fallback to muted if autoplay policy rejects unmuted playback
            try {
              v.muted = true;
              var vp2 = v.play();
              if (vp2 && typeof vp2.catch === 'function') vp2.catch(function () {});
            } catch (_) {}
          });
        }
      } catch (_) {
        tvWakeVideo = null;
      }
    }

    function startTvWakeVideo() {
      if (iosVideo || !isSmartTvBrowser()) return;
      initWebOsBridgeWake();
      if (tvWakeActive) return;
      tvWakeActive = true;
      if (stage) stage.classList.add('n7-tv-wake');
      updateStageGeometry();
      respawnTvWakeVideo();
      if (tvWakePulseTimer) clearInterval(tvWakePulseTimer);
      // Every 55 s (safely inside LG OLED's 120 s screensaver timeout), spawn a fresh
      // `<video>` + unique Blob URL so `uMediaServer` emits a new media-start IPC!
      tvWakePulseTimer = setInterval(function () {
        if (!tvWakeActive || engine.paused) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        respawnTvWakeVideo();
      }, 55000);
    }

    function setTvWakePaused(isPaused) {
      if (isPaused) {
        tvWakeActive = false;
        if (stage) stage.classList.remove('n7-tv-wake');
        updateStageGeometry();
        if (tvWakePulseTimer) {
          clearInterval(tvWakePulseTimer);
          tvWakePulseTimer = 0;
        }
        if (tvWakeVideo) {
          try { tvWakeVideo.pause(); } catch (_) {}
        }
      } else if (tvWakeVideo || !wakeLock) {
        startTvWakeVideo();
      }
    }

    function releaseWakeLock() {
      if (wakeLock && typeof wakeLock.release === 'function') {
        try {
          var rp = wakeLock.release();
          if (rp && typeof rp.catch === 'function') rp.catch(function () {});
        } catch (_) {}
      }
      wakeLock = null;
    }

    function stopEndWatchTimer() {
      if (endWatchTimer) {
        clearInterval(endWatchTimer);
        endWatchTimer = 0;
      }
    }

    function clearEndYearGlitch() {
      endYearBlackUntilMs = 0;
      if (endYearRevealTimer) {
        clearTimeout(endYearRevealTimer);
        endYearRevealTimer = 0;
      }
    }

    function activateEndYearEasterEgg(reason) {
      if (!endWakeDisabled || endYearActivated) return;
      if (engine.prevStage !== 'part14_end') return;
      if ((Date.now() - endStageEnteredWallMs) < END_EASTEREGG_MIN_MS) return;
      endYearActivated = true;
      stopEndWatchTimer();
      clearEndYearGlitch();
      var yr = (typeof Date !== 'undefined') ? new Date().getFullYear() : 2026;
      if (yr < 1995) yr = 2026;
      engine.setEndScreenEasterEggYear(yr);
      // Draw a 300ms pure-black "glitch" while audio keeps playing seamlessly,
      // so the viewer never sees the Roman numerals flip in place.
      endYearBlackUntilMs = nowMs() + 300;
      fb32.fill(BLACK_PIXEL);
      presentFrame();
      endYearRevealTimer = setTimeout(function () {
        endYearRevealTimer = 0;
        endYearBlackUntilMs = 0;
        if (engine.prevStage === 'part14_end') {
          engine.render(fb32, renderW, renderH);
          presentFrame();
        }
      }, 300);
      _n7Tel('EASTEREGG', 'year=' + yr + ' reason=' + reason +
        ' elapsed=' + Math.round((Date.now() - endStageEnteredWallMs) / 1000) + 's');
    }

    function syncStageWakePolicy(forceStageReset) {
      var st = engine.prevStage;
      if (!forceStageReset && st === prevLoopStage) return;
      prevLoopStage = st;
      if (st === 'part14_end') {
        // End screen reached: release screensaver preventors so the display screensaver /
        // screen-off can trigger naturally, switching the Roman year strictly one-way once detected.
        endWakeDisabled = true;
        endYearActivated = false;
        clearEndYearGlitch();
        endStageEnteredWallMs = Date.now();
        endLastWatchWallMs = endStageEnteredWallMs;
        endPrevRafMs = nowMs();
        endThrottledFrames = 0;
        releaseWakeLock();
        setTvWakePaused(true);
        teardownTvWakeVideo();
        stopEndWatchTimer();
        endWatchTimer = setInterval(function () {
          if (!endWakeDisabled || endYearActivated) {
            stopEndWatchTimer();
            return;
          }
          var tW = Date.now();
          var timerGap = tW - endLastWatchWallMs;
          endLastWatchWallMs = tW;
          if ((tW - endStageEnteredWallMs) < END_EASTEREGG_MIN_MS) return;
          if (timerGap >= 8500) {
            activateEndYearEasterEgg('sleep-gap');
          } else if ((tW - Math.max(endStageEnteredWallMs, endLastUserActivityWallMs)) >= END_EASTEREGG_MIN_MS) {
            activateEndYearEasterEgg('idle');
          }
        }, 4000);
      } else {
        var wasDisabled = endWakeDisabled;
        endWakeDisabled = false;
        endYearActivated = false;
        endThrottledFrames = 0;
        stopEndWatchTimer();
        clearEndYearGlitch();
        if (wasDisabled && (starting || started) && !engine.paused) {
          requestWakeLock();
        }
      }
    }

    function requestWakeLock() {
      if (endWakeDisabled) return;
      if (typeof navigator !== 'undefined' && navigator.wakeLock) {
        try {
          navigator.wakeLock.request('screen').then(function (wl) {
            wakeLock = wl;
            wakeLock.addEventListener('release', function () { wakeLock = null; });
          }, function () {
            if (isSmartTvBrowser()) startTvWakeVideo();
          });
          return;
        } catch (_) {}
      }
      // Smart TVs (e.g. LG CX OLED webOS 5.0) lack `navigator.wakeLock`:
      // run our 55-second fresh `uMediaServer` HTTP MP4 pulse ONLY on Smart TVs
      // so iPad/iOS over HTTP never runs a competing 48 kHz AAC `<video>` track!
      if (isSmartTvBrowser()) startTvWakeVideo();
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        if (isIosDevice() && typeof audio.setBackgroundFade === 'function') {
          audio.setBackgroundFade(true);
        }
        if (endWakeDisabled && !endYearActivated && (Date.now() - endStageEnteredWallMs) >= END_EASTEREGG_MIN_MS) {
          activateEndYearEasterEgg('visibility-hidden');
        }
      } else if (document.visibilityState === 'visible') {
        if (isIosDevice() && typeof audio.setBackgroundFade === 'function') {
          audio.setBackgroundFade(false);
        }
        if ((starting || started) && !engine.paused && !endWakeDisabled) {
          requestWakeLock();
        }
      }
    });

    window.addEventListener('pagehide', function () {
      if (typeof audio.setBackgroundFade === 'function') {
        audio.setBackgroundFade(true);
      }
      if (endWakeDisabled && !endYearActivated && (Date.now() - endStageEnteredWallMs) >= END_EASTEREGG_MIN_MS) {
        activateEndYearEasterEgg('pagehide');
      }
    });

    window.addEventListener('blur', function () {
      if (isIosDevice() && typeof audio.setBackgroundFade === 'function') {
        audio.setBackgroundFade(true);
      }
      var tNow = Date.now();
      if (
        endWakeDisabled &&
        !endYearActivated &&
        (tNow - endStageEnteredWallMs) >= END_EASTEREGG_MIN_MS &&
        (tNow - endLastUserActivityWallMs) >= 12000
      ) {
        activateEndYearEasterEgg('blur');
      }
    });

    window.addEventListener('focus', function () {
      if (isIosDevice() && typeof audio.setBackgroundFade === 'function') {
        audio.setBackgroundFade(false);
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

    window.addEventListener('mousemove', function () {
      endLastUserActivityWallMs = Date.now();
      if (starting || started) showCursorBriefly();
    });
    window.addEventListener('mousedown', function () {
      endLastUserActivityWallMs = Date.now();
      if ((starting || started) && !hudVisible) hideCursorNow();
    });

    function findMenuIndexById(id) {
      for (var i = 0; i < STAGE_MENU.length; i++) {
        if (STAGE_MENU[i].id === id) return i;
      }
      return -1;
    }

    function activeMenuIndex() {
      var st = engine.prevStage;
      if (st === 'part8_void' && engine.part8.inPhaseB) return findMenuIndexById('part8_percept');
      if (st === 'part11_morph' && engine.part11.isSpherePhase) return findMenuIndexById('part11_ball');
      return findMenuIndexById(st);
    }

    function updateHud() {
      syncEl.textContent = formatSyncWord(engine.syncWord());
      var idx = activeMenuIndex();
      if (idx >= 0 && selectEl.selectedIndex !== idx) {
        selectEl.selectedIndex = idx;
      }
      pauseBtn.textContent = engine.paused ? 'Resume' : 'Pause';
      muteBtn.textContent = audio.muted ? 'Unmute' : 'Mute';
      if (aspectBtn) {
        if (!widescreen) {
          aspectBtn.textContent = '4:3';
        } else if (Math.abs(wideAr - (16 / 9)) < 0.04) {
          aspectBtn.textContent = '16:9';
        } else if (Math.abs(wideAr - 1.6) < 0.04) {
          aspectBtn.textContent = '16:10';
        } else if (Math.abs(wideAr - (19.5 / 9)) < 0.06) {
          aspectBtn.textContent = '19.5:9';
        } else if (Math.abs(wideAr - (21 / 9)) < 0.08) {
          aspectBtn.textContent = '21:9';
        } else {
          aspectBtn.textContent = (Math.round(wideAr * 90) / 10).toFixed(1) + ':9';
        }
      }
    }

    function toggleWidescreen() {
      userToggledAspect = true;
      if (!widescreen) {
        var spec = computeDisplayWideSpec();
        var wideHi = spec ? spec.hiresW : CANVAS_WIDE_W;
        engine.setWideWidth(wideHi >>> 1);
        applyAspectMode(true, wideHi, spec ? spec.ar : (16 / 9), engine.isHiresStage());
      } else {
        engine.setWideWidth(0);
        applyAspectMode(false, undefined, undefined, engine.isHiresStage());
      }
      if (started) {
        p1LastBgKey = -1;
        p11LastBgKey = -1;
        p11LastX = -99999;
        p1NeedReposition = true;
        if (p13GlReady && engine.prevStage === 'part13_scroller' && engine.part13 && engine.part13.glActive) {
          fb32.fill(BLACK_PIXEL);
          presentFrame();
          updateHardwareSprite(0);
          renderPart13Gl(0);
        } else {
          hidePart13Gl();
          engine.render(fb32, renderW, renderH);
          presentFrame();
          updateHardwareSprite(0);
        }
      } else {
        fb32.fill(BLACK_PIXEL);
        presentFrame();
      }
      updateHud();
    }

    function jumpToStageId(id) {
      vblQueue.length = 0;
      p1LastBgKey = -1;
      p1LoadedWord = -1;
      p11LastBgKey = -1;
      p11LoadedKey = -1;
      p11LastX = -99999;
      var target = engine.jumpToStage(id);
      if (started) audio.seek(target.pos, target.row);
      syncStageWakePolicy(true);
      syncRenderWidthForStage();
      if (p13GlReady && engine.prevStage === 'part13_scroller' && engine.part13 && engine.part13.glActive) {
        fb32.fill(BLACK_PIXEL);
        presentFrame();
        updateHardwareSprite(0);
        renderPart13Gl(0);
      } else {
        hidePart13Gl();
        engine.render(fb32, renderW, renderH);
        presentFrame();
        updateHardwareSprite(0);
      }
      updateHud();
    }

    function stepStage(delta) {
      var cur = Math.max(0, activeMenuIndex());
      var next = Math.max(0, Math.min(STAGE_MENU.length - 1, cur + delta));
      jumpToStageId(STAGE_MENU[next].id);
    }

    function togglePause() {
      if (!started) return;
      engine.paused = !engine.paused;
      audio.setPaused(engine.paused);
      setTvWakePaused(engine.paused || endWakeDisabled);
      if (engine.paused) vblQueue.length = 0;
      updateHud();
    }

    function toggleHud() {
      hudVisible = !hudVisible;
      if (hudVisible) {
        hud.classList.remove('hidden');
        document.body.classList.remove('n7-hide-cursor');
        if (cursorTimer) { clearTimeout(cursorTimer); cursorTimer = 0; }
        updateHud();
      } else {
        hud.classList.add('hidden');
        if (starting || started) hideCursorNow();
      }
    }

    function toggleFullscreen() {
      var fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (!fsEl) {
        enterBestFullscreen();
      } else {
        var exitFn = document.exitFullscreen || document.webkitExitFullscreen;
        if (exitFn) {
          try {
            var res = exitFn.call(document);
            if (res && typeof res.catch === 'function') res.catch(function () {});
          } catch (_) {}
        }
      }
    }

    var slowFrames = 0;
    var part4WarmedThisTitle = false;

    function ensurePart13GlTextures() {
      if (!p13GlReady || !gl13 || p13StaticUploaded || !engine.part13) return p13StaticUploaded;
      var d = engine.part13.getGlStaticData();
      function makeTex(unit, w, h, fmt, filt, pixels) {
        var t = gl13.createTexture();
        gl13.activeTexture(unit);
        gl13.bindTexture(gl13.TEXTURE_2D, t);
        gl13.pixelStorei(gl13.UNPACK_ALIGNMENT, 1);
        gl13.texParameteri(gl13.TEXTURE_2D, gl13.TEXTURE_MIN_FILTER, filt);
        gl13.texParameteri(gl13.TEXTURE_2D, gl13.TEXTURE_MAG_FILTER, filt);
        gl13.texParameteri(gl13.TEXTURE_2D, gl13.TEXTURE_WRAP_S, gl13.CLAMP_TO_EDGE);
        gl13.texParameteri(gl13.TEXTURE_2D, gl13.TEXTURE_WRAP_T, gl13.CLAMP_TO_EDGE);
        gl13.texImage2D(gl13.TEXTURE_2D, 0, fmt, w, h, 0, fmt, gl13.UNSIGNED_BYTE, pixels);
        return t;
      }
      // Upload 16 compact 352×196 RGBA textures (y=1..96 walls pal[0..15], y=99..194 top
      // faces pal[16..31], 1px guard rows) so PowerVR SGX fp16 UVs stay 100% crisp.
      p13TexFrames = new Array(16);
      var pal = d.pal;
      var raw = d.framesRaw;
      var fBuf32 = new Uint32Array(352 * 196);
      var fBuf8 = new Uint8Array(fBuf32.buffer);
      for (var fi = 0; fi < 16; fi++) {
        var fRawBase = fi * 96 * 176;
        for (var ry = 0; ry < 96; ry++) {
          var sRow = fRawBase + ry * 176;
          var wRow = (1 + ry) * 352;
          var tRow = (99 + ry) * 352;
          for (var pxPair = 0; pxPair < 176; pxPair++) {
            var b = raw[sRow + pxPair];
            var i0 = (b >>> 4) & 0x0F;
            var i1 = b & 0x0F;
            var x2 = pxPair * 2;
            fBuf32[wRow + x2] = pal[i0];
            fBuf32[wRow + x2 + 1] = pal[i1];
            fBuf32[tRow + x2] = pal[16 | i0];
            fBuf32[tRow + x2 + 1] = pal[16 | i1];
          }
        }
        // Extend non-black edge texels across [0..mn-1] and [mx+1..95] (plus mirror x=351
        // from empty col 351->350) so gl.LINEAR never bleeds pal[0]=#000000 spikes on slopes.
        for (var cx = 0; cx < 352; cx++) {
          var srcX = cx < 351 ? cx : 350;
          var mn = d.minNZ[srcX];
          var mx = d.maxNZ[srcX];
          if (cx === 351) {
            for (var copyY = mn; copyY <= mx; copyY++) {
              fBuf32[(1 + copyY) * 352 + 351] = fBuf32[(1 + copyY) * 352 + 350];
              fBuf32[(99 + copyY) * 352 + 351] = fBuf32[(99 + copyY) * 352 + 350];
            }
          }
          var topW = fBuf32[(1 + mn) * 352 + cx];
          var topT = fBuf32[(99 + mn) * 352 + cx];
          for (var padT = 0; padT < mn; padT++) {
            fBuf32[(1 + padT) * 352 + cx] = topW;
            fBuf32[(99 + padT) * 352 + cx] = topT;
          }
          var botW = fBuf32[(1 + mx) * 352 + cx];
          var botT = fBuf32[(99 + mx) * 352 + cx];
          for (var padB = mx + 1; padB < 96; padB++) {
            fBuf32[(1 + padB) * 352 + cx] = botW;
            fBuf32[(99 + padB) * 352 + cx] = botT;
          }
        }
        fBuf32.set(fBuf32.subarray(352, 704), 0);
        fBuf32.set(fBuf32.subarray(96 * 352, 97 * 352), 97 * 352);
        fBuf32.set(fBuf32.subarray(99 * 352, 100 * 352), 98 * 352);
        fBuf32.set(fBuf32.subarray(194 * 352, 195 * 352), 195 * 352);
        p13TexFrames[fi] = makeTex(gl13.TEXTURE0, 352, 196, gl13.RGBA, gl13.NEAREST, fBuf8);
      }

      var bnd = new Uint8Array(352 * 4);
      for (var xi = 0; xi < 352; xi++) {
        var bSrc = xi < 351 ? xi : 350;
        bnd[xi * 4] = d.minNZ[bSrc];
        bnd[xi * 4 + 1] = d.maxNZ[bSrc];
        bnd[xi * 4 + 2] = 0;
        bnd[xi * 4 + 3] = 255;
      }
      p13TexBounds = makeTex(gl13.TEXTURE1, 352, 1, gl13.RGBA, gl13.NEAREST, bnd);
      p13StaticUploaded = true;

      // Pre-allocate MSAA+Depth+Stencil backing store and warm the D3D11/Metal/GL shader
      // pipeline while p13Canvas is hidden so Part 13 enters at 60 fps from frame 1.
      syncPart13GlSize();
      try {
        gl13.useProgram(p13Prog);
        gl13.activeTexture(gl13.TEXTURE0);
        gl13.bindTexture(gl13.TEXTURE_2D, p13TexFrames[0]);
        gl13.activeTexture(gl13.TEXTURE1);
        gl13.bindTexture(gl13.TEXTURE_2D, p13TexBounds);
        gl13.activeTexture(gl13.TEXTURE2);
        gl13.bindTexture(gl13.TEXTURE_2D, p13TexFrames[0]);
        gl13.uniform1f(p13ULoW, widescreen ? (wideHiresW >>> 1) : 320);
        gl13.uniform1f(p13UPassMode, 2.0);
        gl13.uniform1f(p13UWaveAlpha, 0.0);
        gl13.uniform1f(p13UPalYOff, 1.0);
        gl13.bindBuffer(gl13.ARRAY_BUFFER, p13QuadBuf);
        gl13.vertexAttribPointer(p13AttrPos, 4, gl13.FLOAT, false, 0, 0);
        gl13.clearColor(0, 0, 0, 1);
        gl13.clear(gl13.COLOR_BUFFER_BIT | gl13.DEPTH_BUFFER_BIT | gl13.STENCIL_BUFFER_BIT);
        gl13.drawArrays(gl13.TRIANGLE_STRIP, 0, 4);
        gl13.clear(gl13.COLOR_BUFFER_BIT | gl13.DEPTH_BUFFER_BIT | gl13.STENCIL_BUFFER_BIT);
      } catch (_) {}
      return true;
    }

    function syncPart13GlSize() {
      if (!p13Canvas || !gl13) return;
      var sw = stage ? stage.clientWidth : (widescreen ? wideHiresW : CANVAS_W);
      var sh = stage ? stage.clientHeight : ((sw * 9) / 16);
      var rawDpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
      var tvMode = isSmartTvBrowser();
      var iosMode = isIosDevice();
      var dpr = (!tvMode && !iosMode && !lowResMode)
        ? Math.min(2, rawDpr)
        : (sw >= 960 ? 1 : Math.min(1.5, rawDpr));
      var maxGlW = (!tvMode && !iosMode && !lowResMode) ? 2560 : 1920;
      var maxGlH = (!tvMode && !iosMode && !lowResMode) ? 1600 : 1080;
      var wantW = Math.min(maxGlW, Math.max(wideHiresW || 640, Math.round(sw * dpr)));
      var wantH = Math.min(maxGlH, Math.max(256, Math.round(sh * dpr)));
      if (p13Canvas.width !== wantW || p13Canvas.height !== wantH) {
        p13W = wantW;
        p13H = wantH;
        p13Canvas.width = wantW;
        p13Canvas.height = wantH;
        gl13.viewport(0, 0, wantW, wantH);
      }
    }

    function hidePart13Gl() {
      if (p13Showing && p13Canvas) {
        p13Canvas.style.display = 'none';
        p13Showing = false;
      }
    }

    function renderPart13Gl(alpha) {
      if (!p13GlReady || !gl13 || !p13Canvas || typeof engine.getPart13GlState !== 'function') return false;
      if (!ensurePart13GlTextures()) return false;
      syncPart13GlSize();
      if (!p13Showing) {
        p13Canvas.style.display = 'block';
        p13Showing = true;
      }

      var st = engine.getPart13GlState(alpha || 0);
      if (!st) return false;

      var g = gl13;
      g.useProgram(p13Prog);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, p13TexFrames[st.frame0 & 15]);
      g.activeTexture(g.TEXTURE1);
      g.bindTexture(g.TEXTURE_2D, p13TexBounds);
      g.activeTexture(g.TEXTURE2);
      g.bindTexture(g.TEXTURE_2D, p13TexFrames[st.frame1 & 15]);
      g.uniform1f(p13ULoW, st.loW);
      g.uniform1f(p13UWaveAlpha, st.waveAlpha);

      g.clearColor(0, 0, 0, 1);
      g.clearDepth(1.0);
      g.clearStencil(0);
      g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT | g.STENCIL_BUFFER_BIT);

      if (st.wallVertCount > 0) {
        g.disable(g.STENCIL_TEST);
        g.enable(g.DEPTH_TEST);
        g.depthFunc(g.LESS);
        g.depthMask(true);
        g.colorMask(true, true, true, true);
        g.bindBuffer(g.ARRAY_BUFFER, p13DynBuf);
        g.bufferSubData(g.ARRAY_BUFFER, 0, st.wallVerts.subarray(0, st.wallVertCount * 4));
        g.vertexAttribPointer(p13AttrPos, 4, g.FLOAT, false, 0, 0);
        g.uniform1f(p13UPassMode, 0.0);
        g.uniform1f(p13UPalYOff, 1.0);
        g.drawArrays(g.TRIANGLES, 0, st.wallVertCount);
      }

      if (st.contourCount > 0) {
        // Pass 2: Hardware Even-Odd Stencil XOR fill of floating-point glyph contours
        g.disable(g.DEPTH_TEST);
        g.depthMask(false);
        g.enable(g.STENCIL_TEST);
        g.colorMask(false, false, false, false);
        g.stencilMask(0xFF);
        g.stencilFunc(g.ALWAYS, 0, 0xFF);
        g.stencilOp(g.KEEP, g.KEEP, g.INVERT);
        g.uniform1f(p13UPassMode, 1.0);
        g.bindBuffer(g.ARRAY_BUFFER, p13DynBuf);
        g.bufferSubData(g.ARRAY_BUFFER, 0, st.fanVerts.subarray(0, st.fanVertCount * 4));
        g.vertexAttribPointer(p13AttrPos, 4, g.FLOAT, false, 0, 0);
        var starts = st.fanStarts;
        var counts = st.fanCounts;
        for (var ci = 0; ci < st.contourCount; ci++) {
          g.drawArrays(g.TRIANGLE_FAN, starts[ci], counts[ci]);
        }

        // Pass 3: Lit metallic top face (`pal[16..31]`) wherever stencil != 0
        g.colorMask(true, true, true, true);
        g.stencilFunc(g.NOTEQUAL, 0, 0xFF);
        g.stencilOp(g.ZERO, g.ZERO, g.ZERO);
        g.uniform1f(p13UPassMode, 2.0);
        g.uniform1f(p13UPalYOff, 99.0);
        g.bindBuffer(g.ARRAY_BUFFER, p13QuadBuf);
        g.vertexAttribPointer(p13AttrPos, 4, g.FLOAT, false, 0, 0);
        g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
        g.disable(g.STENCIL_TEST);
      }
      g.depthMask(true);

      if (iosMirrorCtx && iosMirrorCanvas) {
        iosMirrorCtx.drawImage(p13Canvas, 0, 0, iosMirrorCanvas.width, iosMirrorCanvas.height);
      }
      return true;
    }

    function tickDebugHud(rMs, isP13, stepCnt, dropCnt, rafGap) {
      if (!debugMode || !debugEl) return;
      var dbgNow = nowMs();
      var stg = engine.prevStage || 'init';
      if (!dbgStgName) {
        dbgStgName = stg;
        dbgStgStartMs = dbgNow;
      } else if (stg !== dbgStgName) {
        var durS = (dbgNow - dbgStgStartMs) / 1000;
        var stgAvgFps = durS > 0.05 ? Math.round(dbgStgFrames / durS) : 0;
        var stgAvgMs = dbgStgFrames > 0 ? (dbgStgSumMs / dbgStgFrames).toFixed(1) : '0.0';
        var audS = typeof audio.getDebugStats === 'function' ? audio.getDebugStats() : null;
        _n7Log('STAGE ' + dbgStgName + '->' + stg + ' sync=' + formatSyncWord(engine.lastSyncWord) +
          ' | prev dur=' + durS.toFixed(1) + 's fps=' + stgAvgFps + ' avg=' + stgAvgMs +
          'ms max=' + dbgStgMaxMs.toFixed(1) + 'ms gapMax=' + Math.round(dbgStgMaxGap) +
          'ms vbls=' + dbgStgSteps + ' drops=' + dbgStgDrops +
          ' | now=' + renderW + 'x' + renderH + (widescreen ? (' W:' + (wideHiresW >>> 1)) : ' 4:3') +
          (audS ? (' aud=' + audS.mode + '/' + audS.state + ' c=' + audS.chunkVbls + ' x=' + audS.xfade +
            ' q=' + audS.qLen + ' lead=' + audS.leadMs + 'ms und=' + audS.underruns + ' fb=' + audS.syncFb + ' clk=' + audS.clkJumps) : ''));
        dbgStgName = stg;
        dbgStgStartMs = dbgNow;
        dbgStgFrames = 0;
        dbgStgSumMs = 0;
        dbgStgMaxMs = 0;
        dbgStgMaxGap = 0;
        dbgStgDrops = 0;
        dbgStgSteps = 0;
      }

      var curMs = rMs >= 0 ? rMs : 0;
      var curGap = rafGap > 0 ? rafGap : 0;
      dbgFrames++;
      dbgSumMs += curMs;
      if (curMs > dbgMaxMs) dbgMaxMs = curMs;
      if (curGap > dbgMaxRafGap) dbgMaxRafGap = curGap;
      dbgVblSteps += stepCnt || 0;
      dbgVblDrops += dropCnt || 0;

      dbgStgFrames++;
      dbgStgSumMs += curMs;
      if (curMs > dbgStgMaxMs) dbgStgMaxMs = curMs;
      if (curGap > dbgStgMaxGap) dbgStgMaxGap = curGap;
      dbgStgSteps += stepCnt || 0;
      dbgStgDrops += dropCnt || 0;

      if ((curMs > 32 || curGap > 65 || (dropCnt || 0) > 0) && (dbgNow - dbgLastSpikeMs) >= 1500) {
        dbgLastSpikeMs = dbgNow;
        _n7Log('SPIKE stage=' + stg + ' sync=' + formatSyncWord(engine.lastSyncWord) +
          ' rMs=' + curMs.toFixed(1) + ' rafGap=' + Math.round(curGap) +
          ' steps=' + (stepCnt || 0) + ' drops=' + (dropCnt || 0) +
          ' res=' + renderW + 'x' + renderH);
      }

      var winMs = dbgNow - dbgLastMs;
      if (winMs < 450) return;
      dbgFps = Math.round((dbgFrames * 1000) / winMs);
      var winAvgMs = dbgFrames > 0 ? (dbgSumMs / dbgFrames) : 0;
      var winMaxMs = dbgMaxMs;
      var winMaxGap = dbgMaxRafGap;
      var winSteps = dbgVblSteps;
      var winDrops = dbgVblDrops;
      dbgFrames = 0;
      dbgSumMs = 0;
      dbgMaxMs = 0;
      dbgMaxRafGap = 0;
      dbgVblSteps = 0;
      dbgVblDrops = 0;
      dbgLastMs = dbgNow;

      var rPath = isP13 ? '13-GL' : (glReady ? 'GL2D' : 'C2D');
      if (lowResMode) rPath += '-LO';
      var aud = typeof audio.getDebugStats === 'function' ? audio.getDebugStats() : null;
      var audStr = aud
        ? (aud.mode + '/' + Math.round(aud.sr / 1000) + 'k c=' + aud.chunkVbls + ' x=' + aud.xfade +
           ' q=' + aud.qLen + ' lead=' + aud.leadMs + 'ms' +
           (aud.hasWk ? (' wk=' + aud.wkIn + '+' + aud.wkQ) : '') +
           ' und=' + aud.underruns + ' fb=' + aud.syncFb + ' clk=' + aud.clkJumps)
        : (audio.mode || 'init');

      if (!dbgLastTelemMs || (dbgNow - dbgLastTelemMs) >= 2000) {
        dbgLastTelemMs = dbgNow;
        var extra = (isP13 && p13Canvas) ? (' gl13=' + p13W + 'x' + p13H) : '';
        _n7Log('TELEM stg=' + stg + ' sync=' + formatSyncWord(engine.lastSyncWord) +
          ' fps=' + dbgFps + ' avg=' + winAvgMs.toFixed(1) + ' max=' + winMaxMs.toFixed(1) +
          ' gap=' + Math.round(winMaxGap) + ' v=' + winSteps + ' drp=' + winDrops +
          ' r=' + rPath + ' ' + renderW + 'x' + renderH +
          (widescreen ? (' W:' + (wideHiresW >>> 1)) : ' 4:3') + extra +
          ' aud=[' + audStr + ' st=' + (aud ? aud.state : '?') + ' bl=' + (aud ? aud.baseLatMs : -1) + ']');
      }

      var line1 = dbgFps + 'fps ' + winAvgMs.toFixed(1) + '/' + winMaxMs.toFixed(1) + 'ms gap=' +
        Math.round(winMaxGap) + ' | ' + formatSyncWord(engine.lastSyncWord) + ' | ' + stg;
      var line2 = rPath + ' ' + renderW + 'x' + renderH +
        (widescreen ? (' W:' + (wideHiresW >>> 1)) : ' 4:3') +
        ' | ' + audStr + ' | ' + dbgGpuShort;
      var dTxt = line1 + '\n' + line2;
      if (dbgLastErr) dTxt += '\nERR: ' + dbgLastErr;
      debugEl.textContent = dTxt;
    }

    function renderLoop(rafTs) {
      rafId = _raf(renderLoop);
      if (!started || engine.paused) return;
      var rafNow = nowMs();
      var rafGap = dbgLastRafMs > 0 ? (rafNow - dbgLastRafMs) : 0;
      dbgLastRafMs = rafNow;

      if (engine.prevStage !== 'part3_title') {
        part4WarmedThisTitle = false;
      } else if (!part4WarmedThisTitle && engine.part3.fadeIn > 64 && engine.part3.fadeOut === 64) {
        part4WarmedThisTitle = true;
        // Nexus 7 Title is completely static while held (~4.5 s); pre-warm heavy stages here
        // so Opening Credits ("dr.jekyll" etc.) and Voxel run with zero background stalls.
        setTimeout(function () {
          if (started && !engine.paused && engine.prevStage === 'part3_title') {
            engine.preparePart4();
          }
        }, 50);
        if (typeof engine.prepareWideStep === 'function') {
          setTimeout(function () {
            if (started && !engine.paused && engine.prevStage === 'part3_title') engine.prepareWideStep(1);
          }, 400);
          setTimeout(function () {
            if (started && !engine.paused && engine.prevStage === 'part3_title') engine.prepareWideStep(2);
          }, 800);
          setTimeout(function () {
            if (started && !engine.paused && engine.prevStage === 'part3_title') {
              engine.prepareWideStep(3);
              if (widescreen && engine.part9 && engine.part9.wideBaseR) engine.prepareWideStep(0);
              ensurePart13GlTextures();
            }
          }, 1200);
        }
      }

      syncStageWakePolicy(false);
      if (endWakeDisabled && !endYearActivated) {
        var rNow = nowMs();
        var rGap = endPrevRafMs ? (rNow - endPrevRafMs) : 0;
        endPrevRafMs = rNow;
        var wNow = Date.now();
        if ((wNow - endStageEnteredWallMs) >= END_EASTEREGG_MIN_MS) {
          if (rGap >= 650) {
            endThrottledFrames++;
            if (endThrottledFrames >= 2 || rGap >= 2500) {
              activateEndYearEasterEgg('raf-throttle');
            }
          } else {
            endThrottledFrames = 0;
            if ((wNow - Math.max(endStageEnteredWallMs, endLastUserActivityWallMs)) >= END_EASTEREGG_MIN_MS) {
              activateEndYearEasterEgg('idle');
            }
          }
        }
      }

      // Flush hardware-clock-locked VBLs via PLL-smoothed AudioContext clock synced to rAF VSync
      audio.pollVbls(rafTs);

      var droppedVbls = 0;
      if (vblQueue.length > 32) {
        droppedVbls = vblQueue.length - 8;
        vblQueue.splice(0, droppedVbls);
      }
      var steps = vblQueue.length;
      for (var i = 0; i < steps; i++) {
        engine.stepVbl(vblQueue[i]);
      }
      vblQueue.length = 0;

      var interp = (lowResMode && !glReady) ? false : engine.isInterpolatedStage();
      var part1Gpu = hwSpriteActive && engine.prevStage === 'part1_intro' &&
        engine.part1 && engine.part1.suppressText;
      var part11Gpu = hwSpriteActive && engine.prevStage === 'part11_morph' &&
        engine.part11 && engine.part11.isSpherePhase && engine.part11.suppressSphereSprite;
      var part13Gpu = p13GlReady && engine.prevStage === 'part13_scroller' &&
        engine.part13 && engine.part13.glActive;
      var spriteSmooth = hwSpriteActive &&
        (engine.prevStage === 'part9_warper' || engine.prevStage === 'part12_plasma' || part1Gpu || part11Gpu);
      var rawAlpha = typeof audio.getVblAlpha === 'function' ? audio.getVblAlpha() : 0;

      if (part13Gpu) {
        if (p13Showing === false) {
          fb32.fill(BLACK_PIXEL);
          presentFrame();
        }
        updateHardwareSprite(0);
        var r13Start = nowMs();
        if (renderPart13Gl(rawAlpha > 0.0001 ? rawAlpha : 0.0001)) {
          var r13Ms = nowMs() - r13Start;
          if (hudVisible && steps > 0) updateHud();
          tickDebugHud(r13Ms, true, steps, droppedVbls, rafGap);
          return;
        }
      } else {
        hidePart13Gl();
      }

      var forceEndReveal = false;
      if (endYearBlackUntilMs) {
        if (nowMs() < endYearBlackUntilMs) {
          fb32.fill(BLACK_PIXEL);
          presentFrame();
          tickDebugHud(0, false, steps, droppedVbls, rafGap);
          return;
        }
        clearEndYearGlitch();
        forceEndReveal = true;
      }

      if (!forceEndReveal && steps === 0 && (!interp || part1Gpu || part11Gpu)) {
        presentExistingFrame();
        if (spriteSmooth) {
          updateHardwareSprite(rawAlpha > 0.0001 ? rawAlpha : 0.0001);
        }
        tickDebugHud(0, false, steps, droppedVbls, rafGap);
        return;
      }

      syncRenderWidthForStage();
      var alpha = interp ? (rawAlpha > 0.0001 ? rawAlpha : 0.0001) : 0;

      if (part1Gpu && gl && glReady && glTexW === renderW) {
        var curP1Key = engine.part1.getBgStateKey();
        if (curP1Key === p1LastBgKey && renderW === p1LastBgW) {
          presentExistingFrame();
          updateHardwareSprite(spriteSmooth ? (rawAlpha > 0.0001 ? rawAlpha : 0.0001) : 0);
          if (hudVisible && steps > 0) updateHud();
          tickDebugHud(0, false, steps, droppedVbls, rafGap);
          return;
        }
        p1LastBgKey = curP1Key;
        p1LastBgW = renderW;
      } else {
        p1LastBgKey = -1;
      }

      if (part11Gpu && gl && glReady && glTexW === renderW) {
        var curP11Key = engine.part11.getSphereBgStateKey();
        if (curP11Key === p11LastBgKey && renderW === p11LastBgW) {
          presentExistingFrame();
          updateHardwareSprite(spriteSmooth ? (rawAlpha > 0.0001 ? rawAlpha : 0.0001) : 0);
          if (hudVisible && steps > 0) updateHud();
          tickDebugHud(0, false, steps, droppedVbls, rafGap);
          return;
        }
        p11LastBgKey = curP11Key;
        p11LastBgW = renderW;
      } else {
        p11LastBgKey = -1;
      }

      var r0 = nowMs();
      engine.render(fb32, renderW, renderH, alpha);
      presentFrame();
      updateHardwareSprite((alpha > 0 || spriteSmooth) ? (rawAlpha > 0.0001 ? rawAlpha : 0.0001) : 0);
      var rMs = nowMs() - r0;

      // Adaptive low-CPU guard (never triggers on modern devices or fast 4-core TVs):
      // require 8 consecutive slow frames (> 28 ms at 640×256) so transient GC spikes
      // don't downgrade Smart TVs, while 2011 iPad 2 still drops to 320×256 in ~0.3 s.
      if (rMs > 28 && !lowResMode) {
        slowFrames++;
        if (slowFrames >= 8) {
          lowResMode = true;
          _n7Tel('LOWRES', 'triggered at stage=' + engine.prevStage + ' rMs=' + rMs.toFixed(1));
          applyAspectMode(widescreen, undefined, undefined, false);
          if (sprCanvas && sprFb32) {
            hwSpriteActive = true;
            engine.setHardwareSpriteMode(true);
          }
          slowFrames = 0;
        }
      } else {
        slowFrames = 0;
      }

      if (hudVisible && steps > 0) updateHud();
      tickDebugHud(rMs, false, steps, droppedVbls, rafGap);
    }

    function updatePart1Sprites(alpha) {
      if (!p1Wrap) return;
      var sp1 = (hwSpriteActive && typeof engine.getPart1Sprites === 'function')
        ? engine.getPart1Sprites(alpha || 0)
        : null;
      if (!sp1) {
        if (p1Showing) {
          p1Wrap.style.display = 'none';
          p1Showing = false;
          p1LastOpacity = '';
        }
        return;
      }
      var sw1 = stage ? stage.clientWidth : (widescreen ? wideHiresW : CANVAS_W);
      var sh1 = stage ? stage.clientHeight : ((sw1 * 9) / 16);
      var clipH = (sh1 * 136) / 256;
      if (sp1.wordIdx !== p1LoadedWord) {
        p1LoadedWord = sp1.wordIdx;
        p1NeedReposition = true;
        var gLen = sp1.count;
        for (var gi = 0; gi < P1_MAX_GLYPHS; gi++) {
          if (gi < gLen) {
            if (p1GlyphCtx[gi] && p1GlyphImg[gi] && p1GlyphFb[gi]) {
              p1GlyphFb[gi].set(sp1.glyphs[sp1.letters[gi].glyphIdx]);
              p1GlyphCtx[gi].putImageData(p1GlyphImg[gi], 0, 0);
            }
            p1GlyphEls[gi].style.display = 'block';
          } else if (gi < p1LastCount) {
            p1GlyphEls[gi].style.display = 'none';
          }
        }
        p1LastCount = gLen;
      }
      if (!p1Showing) {
        p1Wrap.style.display = 'block';
        p1Showing = true;
      }
      var opStr = sp1.opacity >= 0.996 ? '1' : sp1.opacity.toFixed(3);
      if (opStr !== p1LastOpacity) {
        p1LastOpacity = opStr;
        p1Wrap.style.opacity = opStr;
      }
      if (sp1.moving || p1NeedReposition || sw1 !== p1LastSw || sh1 !== p1LastSh) {
        p1LastSw = sw1;
        p1LastSh = sh1;
        p1NeedReposition = false;
        for (var li = 0; li < sp1.count; li++) {
          var lx = ((sp1.posX[li] * sw1) / 704).toFixed(2);
          var ly = ((sp1.posY[li] * clipH) / 136).toFixed(2);
          var gtf = 'translate3d(' + lx + 'px,' + ly + 'px,0)';
          p1GlyphEls[li].style.webkitTransform = gtf;
          p1GlyphEls[li].style.transform = gtf;
        }
      }
    }

    function updatePart11SphereSprite(alpha) {
      if (!p11Canvas || !p11Fb32) return;
      var sp11 = (hwSpriteActive && typeof engine.getPart11SphereSprite === 'function')
        ? engine.getPart11SphereSprite(alpha || 0)
        : null;
      if (!sp11) {
        if (p11Showing) {
          p11Canvas.style.display = 'none';
          p11Showing = false;
          p11LastX = -99999;
        }
        return;
      }
      if (sp11.key !== p11LoadedKey) {
        p11LoadedKey = sp11.key;
        p11Fb32.set(sp11.pixels);
        p11Ctx.putImageData(p11Img, 0, 0);
      }
      if (sp11.loW !== p11LastLoW) {
        p11LastLoW = sp11.loW;
        p11Canvas.style.width = ((208 * 100) / sp11.loW).toFixed(4) + '%';
        p11LastX = -99999;
      }
      if (!p11Showing) {
        p11Canvas.style.display = 'block';
        p11Showing = true;
      }
      var sw = stage ? stage.clientWidth : (widescreen ? wideHiresW : CANVAS_W);
      var sh = stage ? stage.clientHeight : ((sw * 9) / 16);
      if (sp11.x !== p11LastX || sp11.y !== p11LastY || sw !== p11LastSw || sh !== p11LastSh) {
        p11LastX = sp11.x;
        p11LastY = sp11.y;
        p11LastSw = sw;
        p11LastSh = sh;
        var tx = ((sp11.x * sw) / sp11.loW).toFixed(2);
        var ty = ((sp11.y * sh) / 256).toFixed(2);
        var tf = 'translate3d(' + tx + 'px,' + ty + 'px,0)';
        p11Canvas.style.webkitTransform = tf;
        p11Canvas.style.transform = tf;
      }
    }

    function updateHardwareSprite(alpha) {
      updatePart1Sprites(alpha);
      updatePart11SphereSprite(alpha);
      if (!hwSpriteActive || !sprCanvas || !sprFb32) return;
      var sp = engine.getHardwareSprite(alpha || 0);
      if (!sp) {
        if (sprShowing) {
          sprCanvas.style.display = 'none';
          sprShowing = false;
          sprLastHx = -99999;
        }
        return;
      }
      if (sp.pixels !== sprLoadedPixels) {
        sprLoadedPixels = sp.pixels;
        var px = sp.pixels;
        var pal = sp.pal;
        var len = sp.w * sp.h;
        for (var k = 0; k < len; k++) {
          var ci = px[k];
          sprFb32[k] = ci !== 0 ? pal[ci] : 0;
        }
        sprCtx.putImageData(sprImg, 0, 0);
      }
      if (!sprShowing) {
        sprCanvas.style.display = 'block';
        sprShowing = true;
      }
      if (sp.y !== sprLastY) {
        sprLastY = sp.y;
        sprCanvas.style.top = ((sp.y * 100) / 256) + '%';
      }
      var sw = stage ? stage.clientWidth : (widescreen ? wideHiresW : CANVAS_W);
      if (sp.hx !== sprLastHx || sw !== sprLastStageW) {
        sprLastHx = sp.hx;
        sprLastStageW = sw;
        var baseW = widescreen ? wideHiresW : CANVAS_W;
        var tx = ((sp.hx * sw) / baseW).toFixed(2) + 'px';
        var tf = 'translate3d(' + tx + ',0,0)';
        sprCanvas.style.webkitTransform = tf;
        sprCanvas.style.transform = tf;
      }
    }

    function startDemo() {
      if (starting || started) return;
      starting = true;

      overlay.classList.add('hidden');
      fb32.fill(BLACK_PIXEL);
      presentFrame();
      hideCursorNow();

      var t0 = nowMs();
      _n7Tel('START', 'clicked wide=' + (widescreen ? wideHiresW : 0) + ' lo=' + (lowResMode ? 1 : 0));
      vblQueue.length = 0;
      var audioInitPromise = audio.start(0, 0, true, START_PAUSE_MS / 1000);
      enterBestFullscreen();
      // Start wake-lock / TV hardware-pipeline MP4 synchronously inside user gesture
      requestWakeLock();

      var wideWarmStarted = false;
      function launchPart09WideWorker(allowMainFallback) {
        var needP9Wide = widescreen || (engine.part9 && engine.part9.fullWidth43);
        if (wideWarmStarted || !needP9Wide || typeof engine.prepareWideStep !== 'function') return;
        if (engine.part9 && engine.part9.wideBaseR) { wideWarmStarted = true; return; }
        wideWarmStarted = true;
        var p9w0 = nowMs();
        _n7Tel('WARM', 'part09-wide begin allowFb=' + (allowMainFallback ? 1 : 0));

        function startSlicedFallback() {
          function tickWarm() {
            if (!started) return;
            if (engine.paused) {
              setTimeout(tickWarm, 500);
              return;
            }
            if (engine.prepareWideStep(0)) return;
            setTimeout(tickWarm, 250);
          }
          setTimeout(tickWarm, 500);
        }

        if (typeof Worker === 'function' && typeof Blob === 'function' &&
            typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' &&
            engine.part9 && engine.part9.texRaw) {
          try {
            var code = buildPart09WideWorkerCode();
            var blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
            var worker = new Worker(blobUrl);
            worker.onmessage = function (ev) {
              var d = ev.data;
              if (d && d.rBuf && d.gBuf && d.bBuf && engine.part9) {
                engine.part9.setWideTexBuffers(d.rBuf, d.gBuf, d.bBuf);
                _n7Tel('WARM', 'part09-worker done in ' + (nowMs() - p9w0).toFixed(0) + 'ms');
              }
              try { URL.revokeObjectURL(blobUrl); } catch (_) {}
              worker.terminate();
            };
            worker.onerror = function (wev) {
              _n7Tel('WARM', 'part09-worker err=' + (wev && wev.message ? wev.message : 'err'));
              try { URL.revokeObjectURL(blobUrl); } catch (_) {}
              worker.terminate();
              if (allowMainFallback) {
                startSlicedFallback();
              } else {
                wideWarmStarted = false;
              }
            };
            var copyBuf = new Uint8Array(engine.part9.texRaw).buffer;
            worker.postMessage(copyBuf, [copyBuf]);
            return;
          } catch (_) {}
        }
        if (allowMainFallback) {
          startSlicedFallback();
        } else {
          wideWarmStarted = false;
        }
      }
      triggerPart09Warmup = launchPart09WideWorker;

      var p1WarmDone = false;
      var p1WarmSlice = 0;
      var warmScratchFb = null;
      var warmScratchW = 0;

      function runNextPart1WarmSlice() {
        syncRenderWidthForStage();
        if (!warmScratchFb || warmScratchW !== renderW) {
          warmScratchW = renderW;
          warmScratchFb = new Uint32Array(renderW * renderH);
        }
        var done = engine.warmupPart1Slice(p1WarmSlice, renderW, renderH, warmScratchFb);
        p1WarmSlice++;
        if (done || p1WarmSlice > 16) p1WarmDone = true;
      }

      function schedulePrePlaybackWarmups() {
        var firstDelay = Math.max(50, 450 - (nowMs() - t0));
        function tickP1() {
          if (started || p1WarmDone) {
            if (!started) scheduleHeavyWaitWarmups();
            return;
          }
          if ((nowMs() - t0) >= START_PAUSE_MS - 180) return;
          runNextPart1WarmSlice();
          if (p1WarmDone) {
            scheduleHeavyWaitWarmups();
          } else {
            setTimeout(tickP1, 50);
          }
        }
        function scheduleHeavyWaitWarmups() {
          function ifRoom(minRemainMs, fn) {
            if (!started && (START_PAUSE_MS - (nowMs() - t0)) > minRemainMs) fn();
          }
          function logWarmStep(label, fn) {
            var w0 = nowMs();
            fn();
            _n7Tel('WARM', label + ' ' + (nowMs() - w0).toFixed(1) + 'ms');
          }
          setTimeout(function () {
            ifRoom(600, function () { logWarmStep('part04', function () { engine.preparePart4(); }); });
          }, 80);
          if (typeof engine.prepareWideStep === 'function') {
            setTimeout(function () {
              ifRoom(550, function () { logWarmStep('step1(p11+p5)', function () { engine.prepareWideStep(1); }); });
            }, 250);
            setTimeout(function () {
              ifRoom(500, function () { logWarmStep('step2(p7+p13+p14)', function () { engine.prepareWideStep(2); }); });
            }, 450);
            setTimeout(function () {
              ifRoom(450, function () { logWarmStep('step3(p6+p8+p12)', function () { engine.prepareWideStep(3); }); });
            }, 650);
          }
          if (widescreen || (engine.part9 && engine.part9.fullWidth43)) {
            setTimeout(function () {
              if (!started && (START_PAUSE_MS - (nowMs() - t0)) > 350) {
                launchPart09WideWorker(false);
              }
            }, 850);
          }
          setTimeout(function () {
            ifRoom(350, function () { logWarmStep('p13gl-tex', function () { ensurePart13GlTextures(); }); });
          }, 1050);
          // Pre-warm GPU texture upload / compositor path while still holding black screen
          var gpuWarmDelay = Math.max(50, (START_PAUSE_MS - 350) - (nowMs() - t0));
          setTimeout(function () {
            if (!started) {
              fb32.fill(BLACK_PIXEL);
              presentFrame();
            }
          }, gpuWarmDelay);
        }
        setTimeout(tickP1, firstDelay);
      }

      function startBackgroundWideWarmup() {
        // Only spawns Part 09 Worker/fallback at +12s if it didn't already run during the 5s wait
        setTimeout(function () {
          if (!started) return;
          launchPart09WideWorker(true);
        }, 12000);
      }

      audioInitPromise.then(function () {
        var audInfo = typeof audio.getDebugStats === 'function' ? audio.getDebugStats() : null;
        _n7Tel('AUDIO', 'ready in ' + (nowMs() - t0).toFixed(0) + 'ms mode=' + audio.mode +
          (audInfo ? (' sr=' + audInfo.sr + ' bl=' + audInfo.baseLatMs + 'ms wk=' + (audInfo.hasWk ? 1 : 0) +
            ' c=' + audInfo.chunkVbls + ' x=' + audInfo.xfade) : ''));
        requestWakeLock();
        schedulePrePlaybackWarmups();
        var waitMs = Math.max(0, START_PAUSE_MS - (nowMs() - t0));
        setTimeout(function () {
          while (!p1WarmDone && p1WarmSlice <= 16) {
            runNextPart1WarmSlice();
          }
          warmScratchFb = null;
          vblQueue.length = 0;
          if (audio.mode === 'worklet') {
            audio.setPaused(false);
          }
          started = true;
          if (startPartNum >= 1 && startPartNum <= STAGE_MENU.length) {
            jumpToStageId(STAGE_MENU[startPartNum - 1].id);
          }
          _n7Tel('PLAY', 'started at +' + (nowMs() - t0).toFixed(0) + 'ms part=' + engine.prevStage);
          syncRenderWidthForStage();
          engine.render(fb32, renderW, renderH);
          presentFrame();
          updateHardwareSprite(0);
          if (hudVisible) updateHud();
          if (!rafId) rafId = _raf(renderLoop);
          startBackgroundWideWarmup();
        }, waitMs);
      }, function (err) {
        starting = false;
        overlay.classList.remove('hidden');
        document.body.classList.remove('n7-hide-cursor');
        console.error('[Nexus7] Audio init failed:', err);
      });
    }

    // UI event bindings (include `touchend` for iOS 9 Safari Web Audio unlock!)
    startBtn.addEventListener('touchend', function (e) {
      e.preventDefault();
      e.stopPropagation();
      startDemo();
    });
    startBtn.addEventListener('click', function (e) { e.stopPropagation(); startDemo(); });
    document.addEventListener('touchend', function () {
      endLastUserActivityWallMs = Date.now();
      if (starting || started) {
        audio.unlock();
      }
    });
    selectEl.addEventListener('change', function () { jumpToStageId(selectEl.value); selectEl.blur(); });
    prevBtn.addEventListener('click', function () { stepStage(-1); });
    nextBtn.addEventListener('click', function () { stepStage(1); });
    pauseBtn.addEventListener('click', togglePause);
    muteBtn.addEventListener('click', function () { audio.setMuted(!audio.muted); updateHud(); });
    if (aspectBtn) aspectBtn.addEventListener('click', toggleWidescreen);
    fsBtn.addEventListener('click', toggleFullscreen);

    // Direct 1-key stage jump (`1`..`0` = stages 01..10, `Q`..`I` = stages 11..18)
    var STAGE_KEY_MAP = {
      '1': 0, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5, '7': 6, '8': 7, '9': 8, '0': 9,
      'q': 10, 'w': 11, 'e': 12, 'r': 13, 't': 14, 'y': 15, 'u': 16, 'i': 17,
    };

    window.addEventListener('keydown', function (ev) {
      endLastUserActivityWallMs = Date.now();
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      var code = ev.code || '';
      var kc = ev.keyCode || 0;
      var key = ev.key ? String(ev.key).toLowerCase() : '';
      if (!starting && !started && (code === 'Enter' || code === 'Space' || kc === 13 || kc === 32)) {
        ev.preventDefault();
        startDemo();
        return;
      }
      if (ev.target && ev.target.tagName === 'SELECT') return;

      if (started && STAGE_KEY_MAP[key] !== undefined) {
        var idx = STAGE_KEY_MAP[key];
        if (idx < STAGE_MENU.length) {
          ev.preventDefault();
          jumpToStageId(STAGE_MENU[idx].id);
        }
        return;
      }

      if (code === 'Space' || kc === 32) {
        ev.preventDefault();
        togglePause();
      } else if (code === 'KeyH' || kc === 72) {
        toggleHud();
      } else if (code === 'KeyF' || kc === 70) {
        toggleFullscreen();
      } else if (code === 'KeyA' || kc === 65) {
        toggleWidescreen();
      } else if (code === 'KeyM' || kc === 77) {
        audio.setMuted(!audio.muted);
        updateHud();
      } else if (code === 'BracketLeft' || code === 'ArrowLeft' || kc === 219 || kc === 37) {
        if (started) stepStage(-1);
      } else if (code === 'BracketRight' || code === 'ArrowRight' || kc === 221 || kc === 39) {
        if (started) stepStage(1);
      }
    });

    return { engine: engine, audio: audio, jumpToStageId: jumpToStageId };
  }, function (err) {
    var msg = (err && err.stack) ? String(err.stack) : String(err && err.message ? err.message : err);
    _n7Err('boot-fail: ' + msg);
    if (typeof console !== 'undefined' && console.error) console.error('[Nexus7] Boot failed:', err);
  });
}

// Auto-boot in browser environments unless disabled via `__NEXUS7_NO_AUTOBOOT__`
if (typeof document !== 'undefined' && !(_G && _G.__NEXUS7_NO_AUTOBOOT__)) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { bootNexus7Demo(); });
  } else {
    bootNexus7Demo();
  }
}
