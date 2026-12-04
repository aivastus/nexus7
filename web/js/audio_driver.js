/**
 * Nexus 7 — Web Audio Driver (`WebAudioDriver`)
 *
 * Drives the 4-channel Paula ProTracker player (`ModPlayer`) via:
 *   1. **Primary (Modern HTTPS / localhost)**: `AudioWorkletNode` instantiated
 *      from an inline `Blob` URL running on the dedicated real-time audio thread.
 *   2. **Fallback (iOS Safari / Smart TV / `http://` origins)**: Quantum-aligned
 *      lookahead `AudioBufferSourceNode` scheduler queueing 1.28 s stereo chunks
 *      ~2.6 s ahead into native C++ CoreAudio / OS mixer threads with seamless
 *      32-sample overlap-add crossfades. Because audio plays off the main
 *      thread in native hardware buffers, music stays crisp and glitch-free
 *      while `pollVbls()` locks visuals to `ctx.currentTime` at exact 50.000 Hz!
 */

import { ModPlayer, PAL_VBL_HZ, buildModPlayerWorkletCode, buildModWorkerCode } from './engine/mod_player.js';

var _G = typeof globalThis !== 'undefined'
  ? globalThis
  : (typeof window !== 'undefined' ? window : self);

var CHUNK_VBLS = 64;         // 1.28 s chunks: exact 128-frame render quanta at BOTH 44.1 kHz (56448 = 441*128) and 48 kHz (61440 = 480*128)!
var LOOKAHEAD_SEC = 2.6;     // Keep 2.6 s of native audio queued ahead of ctx.currentTime
var RENDER_QUANTUM = 128;    // Standard Web Audio API render quantum in sample frames
var XFADE_FRAMES = 32;       // 0.72 ms zero-latency partition-of-unity crossfade at chunk seams
var DESIRED_WORKER_QUEUE = 4;
var VBL_PERIOD_SEC = 1.0 / PAL_VBL_HZ;

function perfNowMs() {
  return (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now();
}

export function isSmartTvBrowser() {
  var ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
  return /(NetCast|Web0S|webOS|Tizen|SmartTV|SMART-TV|BRAVIA|HbbTV|Viera|CrKey)/i.test(ua);
}

/**
 * Returns true on iOS / iPadOS browsers (including iPadOS 13+ "Desktop" Safari UAs).
 * Apple mobile Safari `AudioWorklet` uses tiny 2.9 ms quanta on dual-core chips like
 * iPad 5 (Apple A9), dropping audio during 60 fps canvas/WebGL rendering; routing iOS
 * to the off-thread Worker + 2.6 s hardware lookahead buffer scheduler guarantees smooth audio.
 */
export function isIosDevice() {
  var ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
  if (/(iPad|iPhone|iPod)/i.test(ua)) return true;
  var tp = (typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number')
    ? navigator.maxTouchPoints : 0;
  return /Macintosh/i.test(ua) && tp > 1;
}

function asPromise(maybeThenable) {
  if (maybeThenable && typeof maybeThenable.then === 'function') {
    return maybeThenable;
  }
  return Promise.resolve();
}

export class WebAudioDriver {
  /**
   * @param {Uint8Array} modBytes - Complete `assets/nexus7.mod` binary.
   * @param {(syncWord: number) => void} onVbl - Invoked for each 50 Hz PAL VBL tick.
   */
  constructor(modBytes, onVbl) {
    this.modBytes = modBytes;
    this.onVbl = onVbl;
    this.ctx = null;
    this.gainNode = null;
    this.workletNode = null;
    this.fallbackPlayer = null;
    this.mode = 'idle'; // 'worklet' | 'buffer' | 'idle'
    this.paused = false;
    this.muted = false;
    this._blobUrl = null;

    // Lookahead AudioBufferSourceNode scheduler state (Smart TV / iOS / http:// fallback)
    this._activeSources = [];
    this._vblTimeline = [];
    this._nextChunkTime = 0;
    this._schedSamplePos = 0;
    this._stagedChunk = null;
    this._nextChunkApplyFadeIn = false;
    this._schedTimer = 0;
    this.onAudioEvent = null;
    this._dbgChunksScheduled = 0;
    this._dbgUnderruns = 0;
    this._dbgLastLateMs = 0;
    this._dbgSyncFallbacks = 0;
    this._dbgClockJumps = 0;
    this._dbgStateEvents = 0;
    this._dbgLastSeenState = '';

    // Off-thread Worker pre-render queue & PLL clock interpolation (unlocks 50/60/120 Hz!)
    this._worker = null;
    this._workerBlobUrl = null;
    this._workerGen = 1;
    this._workerQueue = [];
    this._workerInFlight = 0;
    this._lastRawCtxTime = -1;
    this._anchorCtxTime = 0;
    this._anchorPerfMs = 0;
    this._pllLastPerfMs = 0;
    this._pllTime = 0;
    this._lastSmoothTime = 0;
    this._lastVblAudioTime = 0;
    this.vblAlpha = 0;
    this._wClockMs = 0;
    this._wVblTimeline = [];
    this._wNextTickMs = 0;
    this._wPllSmoothMs = 0;
    this._wPllLastPerfMs = 0;
    this._wLastVblMs = 0;
    this._wAlpha = 0;
  }

  /**
   * Unlocks the browser `AudioContext` synchronously inside a user gesture.
   * Safe on legacy iOS 9 `webkitAudioContext` where `resume()` may return void.
   */
  unlock() {
    var AudioCtx = _G.AudioContext || _G.webkitAudioContext;
    if (!AudioCtx) {
      return Promise.reject(new Error('Web Audio API is not supported in this browser.'));
    }
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain ? this.ctx.createGain() : this.ctx.createGainNode();
      this.gainNode.gain.value = this.muted ? 0.0 : 1.0;
      if (typeof this.ctx.createBiquadFilter === 'function') {
        // Authentic Amiga A1200 Paula-style analog output low-pass filter (6.8 kHz Butterworth):
        // preserves Interphace's hi-hats & synth shimmer while rounding off harsh 1-sample
        // digital note-retrigger "taps" on crisp iPhone/modern speakers.
        try {
          var lpf = this.ctx.createBiquadFilter();
          lpf.type = 'lowpass';
          lpf.frequency.value = 6800;
          lpf.Q.value = 0.707;
          this.filterNode = lpf;
          this.gainNode.connect(lpf);
          lpf.connect(this.ctx.destination);
        } catch (_) {
          this.gainNode.connect(this.ctx.destination);
        }
      } else {
        this.gainNode.connect(this.ctx.destination);
      }
    }

    var p = (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function')
      ? asPromise(this.ctx.resume())
      : Promise.resolve();

    // Emit a 1-sample silent buffer directly to `destination` inside the tap
    // gesture — using the context's native sample rate so CoreAudio doesn't configure SRC first.
    try {
      var unlockSr = (this.ctx && this.ctx.sampleRate) ? this.ctx.sampleRate : 44100;
      var buf = this.ctx.createBuffer(1, 1, unlockSr);
      var src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.ctx.destination);
      if (typeof src.start === 'function') src.start(0);
      else if (typeof src.noteOn === 'function') src.noteOn(0);
    } catch (_) {}

    return p;
  }

  /**
   * Initializes Web Audio inside a user gesture.
   * @param {number} [pos=0] - Initial song order position.
   * @param {number} [row=0] - Initial pattern row.
   * @param {boolean} [startPaused=false] - Keep audio silent until `setPaused(false)` (worklet)
   *   or start after `delaySec` seconds directly on the hardware clock (buffer fallback).
   * @param {number} [delaySec=0] - Optional hardware-timed pre-roll delay in seconds.
   */
  start(pos, row, startPaused, delaySec) {
    if (pos === undefined) pos = 0;
    if (row === undefined) row = 0;
    if (startPaused === undefined) startPaused = false;
    if (delaySec === undefined) delaySec = 0;

    var self = this;
    var unlockPromise = this.unlock();
    this.paused = !!startPaused;

    if (this.mode !== 'idle') {
      this.seek(pos, row);
      this.setPaused(this.paused);
      return unlockPromise;
    }

    // Legacy / file:// / Smart TV / iOS & iPadOS / high-latency audio path:
    // Schedule native AudioBuffers SYNCHRONOUSLY inside the user tap gesture with
    // 2.6 s of hardware lookahead (64-VBL quantum-aligned chunks from off-thread Worker).
    // On Smart TVs and iPad/iPhone (e.g. dual-core A9 iPad 5 or webOS Chrome 79),
    // AudioWorklet's tiny 2.7–2.9 ms quanta drop frames during GC/compositor/heavy-3D bursts,
    // whereas native lookahead AudioBufferSourceNodes guarantee continuous glitch-free sound!
    var highLatencyCtx = !!(this.ctx && typeof this.ctx.baseLatency === 'number' && this.ctx.baseLatency >= 0.030);
    if (!this.ctx || !this.ctx.audioWorklet || typeof Blob === 'undefined' || typeof URL === 'undefined' ||
        isSmartTvBrowser() || isIosDevice() || highLatencyCtx) {
      if (this.ctx) {
        this._initBufferScheduler(pos, row, delaySec);
        this.mode = 'buffer';
      }
      return unlockPromise;
    }

    // Modern path: dedicated-thread AudioWorklet (HTTPS / localhost)
    return unlockPromise.then(function () {
      return self._initWorklet(pos, row, self.paused).then(function () {
        self.mode = 'worklet';
      }, function (err) {
        console.warn('[Nexus7] AudioWorklet unavailable, falling back to AudioBuffer scheduler:', err);
        self._initBufferScheduler(pos, row, delaySec);
        self.mode = 'buffer';
      });
    });
  }

  _initWorklet(pos, row, startPaused) {
    var self = this;
    var code = buildModPlayerWorkletCode();
    var blob = new Blob([code], { type: 'application/javascript' });
    this._blobUrl = URL.createObjectURL(blob);

    return this.ctx.audioWorklet.addModule(this._blobUrl).then(function () {
      var node = new AudioWorkletNode(self.ctx, 'nexus7-mod-worklet', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      node.port.onmessage = function (ev) {
        var msg = ev.data;
        if (msg && msg.type === 'vbls' && !self.paused) {
          var list = msg.syncWords;
          var pNow = perfNowMs();
          if (self._wNextTickMs === 0) {
            self._wPllSmoothMs = pNow;
            self._wPllLastPerfMs = pNow;
            self._wNextTickMs = pNow + 28.0;
          }
          for (var i = 0; i < list.length; i++) {
            self._wVblTimeline.push({ timeMs: self._wNextTickMs, sw: list[i] });
            self._wNextTickMs += 20.0;
          }
          var drift = (pNow + 28.0) - (self._wNextTickMs - 20.0);
          if (drift > 90 || drift < -90) {
            // Re-anchor cleanly only after major tab suspension / OS audio reset
            var base = pNow + 28.0;
            var rem = self._wVblTimeline.length;
            var firstMs = base - (rem > 0 ? (rem - 1) * 20.0 : 0);
            for (var k = 0; k < rem; k++) {
              self._wVblTimeline[k].timeMs = firstMs + k * 20.0;
            }
            self._wNextTickMs = firstMs + rem * 20.0;
            self._wPllSmoothMs = pNow;
          } else {
            self._wNextTickMs += drift * 0.01;
          }
        }
      };

      var modCopy = new Uint8Array(self.modBytes.byteLength);
      modCopy.set(self.modBytes);
      node.port.postMessage(
        { type: 'init', modBuffer: modCopy.buffer, pos: pos, row: row, paused: !!startPaused },
        [modCopy.buffer]
      );

      node.connect(self.gainNode);
      self.workletNode = node;
    });
  }

  _initModWorker(pos, row, skipVbls) {
    if (this._worker || typeof Worker !== 'function' || typeof Blob === 'undefined' || typeof URL === 'undefined') return;
    try {
      var wCode = buildModWorkerCode();
      var wBlob = new Blob([wCode], { type: 'application/javascript' });
      this._workerBlobUrl = URL.createObjectURL(wBlob);
      var w = new Worker(this._workerBlobUrl);
      var self = this;
      w.onmessage = function (ev) {
        var m = ev.data;
        if (!m || m.type !== 'chunk') return;
        if ((m.gen | 0) !== (self._workerGen | 0)) return;
        if (self._workerInFlight > 0) self._workerInFlight--;
        m.l = new Float32Array(m.lBuf);
        m.r = new Float32Array(m.rBuf);
        m.sw = new Int32Array(m.swBuf);
        self._workerQueue.push(m);
        if (self.mode === 'buffer' && !self.paused) {
          self._pumpBufferQueue();
        }
      };
      w.onerror = function () {
        try { w.terminate(); } catch (_) {}
        self._worker = null;
        self._workerInFlight = 0;
      };
      this._worker = w;
      var modCopy = new Uint8Array(this.modBytes.byteLength);
      modCopy.set(this.modBytes);
      var initCount = DESIRED_WORKER_QUEUE;
      this._workerInFlight = initCount;
      w.postMessage({
        type: 'init',
        gen: this._workerGen,
        modBuffer: modCopy.buffer,
        sampleRate: this.ctx.sampleRate,
        pos: pos,
        row: row,
        skipVbls: skipVbls,
        chunkVbls: CHUNK_VBLS,
        count: initCount,
      }, [modCopy.buffer]);
    } catch (_) {
      this._worker = null;
      this._workerInFlight = 0;
    }
  }

  _resetClockPll() {
    this._lastRawCtxTime = -1;
    this._anchorCtxTime = 0;
    this._anchorPerfMs = perfNowMs();
    this._pllLastPerfMs = this._anchorPerfMs;
    this._pllTime = 0;
    this._lastSmoothTime = 0;
    this._lastVblAudioTime = 0;
    this.vblAlpha = 0;
    this._wClockMs = 0;
    this._wVblTimeline = [];
    this._wNextTickMs = 0;
    this._wPllSmoothMs = 0;
    this._wPllLastPerfMs = 0;
    this._wLastVblMs = 0;
    this._wAlpha = 0;
  }

  _alignOriginSample(delaySec) {
    var sr = this.ctx.sampleRate;
    var targetSec = this.ctx.currentTime + Math.max(0.05, delaySec || 0);
    var q = Math.ceil((targetSec * sr) / RENDER_QUANTUM) * RENDER_QUANTUM;
    this._schedSamplePos = q;
    this._nextChunkTime = (q + 1e-5) / sr;
  }

  _initBufferScheduler(pos, row, delaySec) {
    var self = this;
    var player = new ModPlayer(this.modBytes, this.ctx.sampleRate);
    player.declick = true;
    player.seek(pos, row);
    this.fallbackPlayer = player;
    this._clearScheduledBuffers();
    this._resetClockPll();
    this._dbgChunksScheduled = 0;
    this._dbgUnderruns = 0;
    this._dbgLastLateMs = 0;
    this._dbgSyncFallbacks = 0;
    this._dbgClockJumps = 0;
    this._dbgStateEvents = 0;
    this._dbgLastSeenState = this.ctx.state || '';

    // Pre-roll quantum-aligned 64-VBL (1.28 s) chunk synchronously during user gesture,
    // and stream remaining chunks off-thread from our Blob Worker with 32-sample crossfades.
    this.paused = false;
    var effectiveDelay = Math.max(0.05, delaySec || 0);
    this._alignOriginSample(effectiveDelay);
    this._scheduleSingleSyncChunk(CHUNK_VBLS);
    this._initModWorker(pos, row, CHUNK_VBLS);
    if (!this._worker || effectiveDelay < 0.15) {
      this._scheduleSingleSyncChunk(CHUNK_VBLS);
      if (this._worker) {
        this._workerGen++;
        this._workerInFlight = DESIRED_WORKER_QUEUE;
        this._worker.postMessage({
          type: 'seek',
          gen: this._workerGen,
          pos: pos,
          row: row,
          skipVbls: CHUNK_VBLS * 2,
          chunkVbls: CHUNK_VBLS,
          count: DESIRED_WORKER_QUEUE,
        });
      }
    }
    this._pumpBufferQueue();

    if (this._schedTimer) clearInterval(this._schedTimer);
    this._schedTimer = setInterval(function () {
      self._pumpBufferQueue();
    }, 120);
  }

  _clearScheduledBuffers() {
    for (var i = 0; i < this._activeSources.length; i++) {
      try {
        if (typeof this._activeSources[i].stop === 'function') this._activeSources[i].stop(0);
        this._activeSources[i].disconnect();
      } catch (_) {}
    }
    this._activeSources.length = 0;
    this._vblTimeline.length = 0;
    this._workerQueue.length = 0;
    this._stagedChunk = null;
    this._nextChunkApplyFadeIn = false;
  }

  _commitChunkToCtx(chunk, nextL, nextR) {
    var sr = this.ctx.sampleRate;
    var chunkStart = (chunk.samplePos + 1e-5) / sr;
    var hasTail = !!(nextL && nextR && nextL.length >= XFADE_FRAMES);
    var fadeIn = !!chunk.applyFadeIn;
    var bufFrames = chunk.frames + (hasTail ? XFADE_FRAMES : 0);
    var audioBuf = this.ctx.createBuffer(2, bufFrames, sr);
    var ch0 = audioBuf.getChannelData(0);
    var ch1 = audioBuf.getChannelData(1);
    ch0.set(chunk.outL, 0);
    ch1.set(chunk.outR, 0);
    if (fadeIn) {
      var fiLen = chunk.frames < XFADE_FRAMES ? chunk.frames : XFADE_FRAMES;
      for (var i = 0; i < fiLen; i++) {
        var wIn = i / XFADE_FRAMES;
        ch0[i] *= wIn;
        ch1[i] *= wIn;
      }
    }
    if (hasTail) {
      var base = chunk.frames;
      for (var j = 0; j < XFADE_FRAMES; j++) {
        var wOut = 1.0 - (j / XFADE_FRAMES);
        ch0[base + j] = nextL[j] * wOut;
        ch1[base + j] = nextR[j] * wOut;
      }
    }
    this._nextChunkApplyFadeIn = hasTail;

    var timeline = this._vblTimeline;
    var tickSec = (chunk.frames / CHUNK_VBLS) / sr;
    var tickBase = CHUNK_VBLS > chunk.vblCount ? (CHUNK_VBLS - chunk.vblCount) : 0;
    for (var k = 0; k < chunk.vblCount; k++) {
      timeline.push({ time: chunkStart + (k + tickBase) * tickSec, sw: chunk.swList[k] });
    }

    var src = this.ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(this.gainNode);
    var self = this;
    src.onended = function () {
      var idx = self._activeSources.indexOf(src);
      if (idx >= 0) self._activeSources.splice(idx, 1);
    };
    if (typeof src.start === 'function') src.start(chunkStart);
    else if (typeof src.noteOn === 'function') src.noteOn(chunkStart);
    this._activeSources.push(src);
    this._dbgChunksScheduled++;
  }

  _schedulePcmChunk(outL, outR, swList, vblCount, frames) {
    var sr = this.ctx.sampleRate;
    var samplePos = this._schedSamplePos;
    this._schedSamplePos = samplePos + frames;
    this._nextChunkTime = (this._schedSamplePos + 1e-5) / sr;

    if (this._stagedChunk) {
      var prev = this._stagedChunk;
      this._stagedChunk = null;
      this._commitChunkToCtx(prev, outL, outR);
    }

    this._stagedChunk = {
      outL: outL,
      outR: outR,
      swList: swList,
      vblCount: vblCount,
      frames: frames,
      samplePos: samplePos,
      applyFadeIn: this._nextChunkApplyFadeIn,
    };
  }

  _flushStagedWithQueuePeek() {
    if (!this._stagedChunk) return false;
    if (this._workerQueue.length > 0) {
      var peek = this._workerQueue[0];
      var s = this._stagedChunk;
      this._stagedChunk = null;
      this._commitChunkToCtx(s, peek.l, peek.r);
      return true;
    }
    return false;
  }

  _scheduleSingleSyncChunk(vblCount) {
    if (!this.ctx || !this.fallbackPlayer) return;
    var player = this.fallbackPlayer;
    var chunkFrames = player.samplesPerTick * vblCount;
    var outL = new Float32Array(chunkFrames);
    var outR = new Float32Array(chunkFrames);
    var swList = new Int32Array(vblCount);
    var vblIdx = 0;
    player.renderStereoF32(outL, outR, function (sw) {
      if (vblIdx < vblCount) swList[vblIdx++] = sw;
    });
    this._schedulePcmChunk(outL, outR, swList, vblIdx, chunkFrames);
  }

  _pumpBufferQueue() {
    if (this.mode !== 'buffer' && !this.fallbackPlayer) return;
    if (!this.ctx || !this.fallbackPlayer || this.paused) return;

    var sr = this.ctx.sampleRate;
    var now = this.ctx.currentTime;
    var curSt = this.ctx.state || '';
    if (curSt !== this._dbgLastSeenState) {
      this._dbgLastSeenState = curSt;
      this._dbgStateEvents++;
      if (typeof this.onAudioEvent === 'function') {
        this.onAudioEvent('AUDSTATE', 'state=' + curSt + ' t=' + now.toFixed(3));
      }
    }

    var schedEndSec = this._schedSamplePos / sr;
    if (schedEndSec < now - 0.05) {
      this._dbgUnderruns++;
      this._dbgLastLateMs = Math.round((now - schedEndSec) * 1000);
      if (this._stagedChunk && (this._stagedChunk.samplePos / sr) < now - 0.05) {
        this._stagedChunk = null;
        this._nextChunkApplyFadeIn = false;
      }
      var snapQ = Math.ceil(((now + 0.06) * sr) / RENDER_QUANTUM) * RENDER_QUANTUM;
      this._schedSamplePos = snapQ;
      this._nextChunkTime = (snapQ + 1e-5) / sr;
      if (typeof this.onAudioEvent === 'function') {
        this.onAudioEvent('AUDGLITCH', 'underrun=' + this._dbgUnderruns + ' lateMs=' + this._dbgLastLateMs);
      }
    }

    // Flush staged chunk immediately once its successor is already sitting in _workerQueue
    this._flushStagedWithQueuePeek();

    var targetHorizon = now + LOOKAHEAD_SEC;
    if (this._worker) {
      while ((this._schedSamplePos / sr) < targetHorizon && this._workerQueue.length > 0) {
        var msg = this._workerQueue.shift();
        this._schedulePcmChunk(msg.l, msg.r, msg.sw, msg.vbls, msg.frames);
      }
      this._flushStagedWithQueuePeek();
      // Safety deadline: never hold a staged chunk past 60 ms before its scheduled hardware time
      if (this._stagedChunk && ((this._stagedChunk.samplePos / sr) - now) < 0.06) {
        var deadlineChunk = this._stagedChunk;
        this._stagedChunk = null;
        this._dbgSyncFallbacks++;
        this._commitChunkToCtx(deadlineChunk, null, null);
      }
      var deficit = DESIRED_WORKER_QUEUE - (this._workerQueue.length + this._workerInFlight);
      if (deficit > 0) {
        this._workerInFlight += deficit;
        this._worker.postMessage({
          type: 'more',
          gen: this._workerGen,
          chunkVbls: CHUNK_VBLS,
          count: deficit,
        });
      }
      return;
    }

    // Main-thread fallback (when Web Workers are unavailable)
    if ((this._schedSamplePos / sr) < targetHorizon) {
      this._dbgSyncFallbacks++;
      this._scheduleSingleSyncChunk(CHUNK_VBLS);
    }
    if (this._stagedChunk && ((this._stagedChunk.samplePos / sr) - now) < 0.06) {
      var fbChunk = this._stagedChunk;
      this._stagedChunk = null;
      this._commitChunkToCtx(fbChunk, null, null);
    }
  }

  /**
   * Flushes scheduled VBL ticks using a continuous drift-locked PLL clock (`performance.now()`
   * phase-locked to `AudioContext.currentTime`), eliminating sawtooth ALSA quantum jitter on
   * Smart TVs (e.g. 42.67 ms steps at 60 Hz) while staying sample-locked across the full demo.
   */
  pollVbls(frameNowMs) {
    if (!this.ctx || this.paused) return;
    var realNow = perfNowMs();
    // Lock frame intervals to the hardware compositor VSync timestamp (`rafTs`) when on the
    // `performance.now()` timebase, eliminating rAF JS wakeup jitter for glassy sub-VBL panning.
    var pNow = (typeof frameNowMs === 'number' && frameNowMs > 0 && Math.abs(realNow - frameNowMs) < 120)
      ? frameNowMs
      : realNow;
    if (this.mode === 'worklet') {
      if (this._wPllSmoothMs === 0) return;
      var wpNow = pNow < this._wPllLastPerfMs ? this._wPllLastPerfMs : pNow;
      var wDtMs = wpNow - this._wPllLastPerfMs;
      if (wDtMs < 0) wDtMs = 0;
      else if (wDtMs > 100) wDtMs = 100;
      this._wPllLastPerfMs = wpNow;
      var wSmooth = this._wPllSmoothMs + wDtMs;
      var lead = this._wNextTickMs - wSmooth;
      if (lead > 64) {
        wSmooth += Math.min(0.6, (lead - 44) * 0.03);
      } else if (lead < 4 && this._wVblTimeline.length === 0) {
        wSmooth = Math.max(this._wPllSmoothMs, this._wNextTickMs - 4);
      }
      this._wPllSmoothMs = wSmooth;

      var wtl = this._wVblTimeline;
      var wFlushed = 0;
      while (wFlushed < wtl.length && wtl[wFlushed].timeMs <= wSmooth) {
        this._wLastVblMs = wtl[wFlushed].timeMs;
        this.onVbl(wtl[wFlushed].sw);
        wFlushed++;
      }
      if (wFlushed > 0) wtl.splice(0, wFlushed);
      if (this._wLastVblMs > 0) {
        var wSpan = wtl.length > 0 ? (wtl[0].timeMs - this._wLastVblMs) : 20.0;
        if (wSpan < 16.0 || wSpan > 24.0) wSpan = 20.0;
        var wa = (wSmooth - this._wLastVblMs) / wSpan;
        this._wAlpha = wa < 0 ? 0 : (wa > 0.999 ? 0.999 : wa);
      } else {
        this._wAlpha = 0;
      }
      return;
    }
    if (this.mode !== 'buffer') return;
    var rawNow = this.ctx.currentTime;
    if (pNow < this._pllLastPerfMs) pNow = this._pllLastPerfMs;
    var stepped = rawNow !== this._lastRawCtxTime;
    if (stepped) {
      this._lastRawCtxTime = rawNow;
    }

    var smoothNow;
    if (rawNow <= 0) {
      this._pllLastPerfMs = pNow;
      this._pllTime = 0;
      smoothNow = 0;
    } else if (this._pllTime <= 0) {
      this._pllTime = rawNow;
      this._pllLastPerfMs = pNow;
      smoothNow = rawNow;
    } else {
      var dtSec = (pNow - this._pllLastPerfMs) * 0.001;
      if (dtSec < 0) dtSec = 0;
      else if (dtSec > 0.1) dtSec = 0.1;
      this._pllLastPerfMs = pNow;
      smoothNow = this._pllTime + dtSec;

      var err = smoothNow - rawNow;
      if (err < -0.10 || err > 0.25) {
        // Recover cleanly after tab suspension or audio output re-routing
        this._dbgClockJumps++;
        smoothNow = rawNow;
      } else {
        if (stepped && err >= -0.02 && err <= 0.065) {
          // Gently pull toward hardware clock midpoint right on ALSA quantum edge (never backwards)
          var pull = (rawNow + 0.008 - smoothNow) * 0.06;
          if (pull > 0) smoothNow += pull;
          else if (smoothNow + pull >= this._lastSmoothTime) smoothNow += pull;
        }
        if (smoothNow < rawNow) {
          smoothNow += Math.min(0.012, (rawNow - smoothNow) * 0.5);
        } else if (smoothNow > rawNow + 0.068) {
          smoothNow = Math.max(this._lastSmoothTime, rawNow + 0.068);
        }
      }
      if (smoothNow < this._lastSmoothTime) smoothNow = this._lastSmoothTime;
      this._pllTime = smoothNow;
    }
    this._lastSmoothTime = smoothNow;

    var tl = this._vblTimeline;
    var flushed = 0;
    while (flushed < tl.length && tl[flushed].time <= smoothNow) {
      this._lastVblAudioTime = tl[flushed].time;
      this.onVbl(tl[flushed].sw);
      flushed++;
    }
    if (flushed > 0) {
      tl.splice(0, flushed);
    }
    if (this._lastVblAudioTime > 0) {
      var a = (smoothNow - this._lastVblAudioTime) / VBL_PERIOD_SEC;
      this.vblAlpha = a < 0 ? 0 : (a > 0.999 ? 0.999 : a);
    } else {
      this.vblAlpha = 0;
    }
    var sr = this.ctx.sampleRate || 44100;
    var committedEndSec = (this._stagedChunk ? this._stagedChunk.samplePos : this._schedSamplePos) / sr;
    if (committedEndSec < rawNow + LOOKAHEAD_SEC || (this._stagedChunk && this._workerQueue.length > 0)) {
      this._pumpBufferQueue();
    }
  }

  /** Returns continuous sub-VBL fraction `alpha ∈ [0, 1)` between the last and next 50 Hz PAL VBL. */
  getVblAlpha() {
    if (this.paused) return 0;
    if (this.mode === 'buffer') return this.vblAlpha;
    if (this.mode === 'worklet') {
      return this._wAlpha;
    }
    return 0;
  }

  /** Returns lightweight runtime audio telemetry for `/lg` and `/ios` debug monitors. */
  getDebugStats() {
    var sr = this.ctx ? (this.ctx.sampleRate | 0) : 0;
    var state = this.ctx && this.ctx.state ? String(this.ctx.state) : 'none';
    var baseLatMs = (this.ctx && typeof this.ctx.baseLatency === 'number')
      ? Math.round(this.ctx.baseLatency * 1000)
      : -1;
    var leadMs = 0;
    var qLen = 0;
    if (this.mode === 'buffer' && this.ctx) {
      var effSr = sr || 44100;
      var committedEnd = (this._stagedChunk ? this._stagedChunk.samplePos : this._schedSamplePos) / effSr;
      leadMs = Math.round((committedEnd - this.ctx.currentTime) * 1000);
      qLen = this._vblTimeline.length;
    } else if (this.mode === 'worklet') {
      qLen = this._wVblTimeline.length;
      leadMs = qLen * 20;
    }
    return {
      mode: this.mode || 'idle',
      state: state,
      sr: sr,
      baseLatMs: baseLatMs,
      leadMs: leadMs,
      qLen: qLen,
      wkIn: this._workerInFlight | 0,
      wkQ: this._workerQueue.length,
      hasWk: !!this._worker,
      chunkVbls: CHUNK_VBLS,
      xfade: XFADE_FRAMES,
      chunks: this._dbgChunksScheduled | 0,
      underruns: this._dbgUnderruns | 0,
      lateMs: this._dbgLastLateMs | 0,
      syncFb: this._dbgSyncFallbacks | 0,
      clkJumps: this._dbgClockJumps | 0,
      stateEv: this._dbgStateEvents | 0,
    };
  }

  seek(pos, row) {
    if (row === undefined) row = 0;
    if (this.workletNode) {
      this._wClockMs = 0;
      this._wVblTimeline.length = 0;
      this._wNextTickMs = 0;
      this._wPllSmoothMs = 0;
      this._wLastVblMs = 0;
      this._wAlpha = 0;
      this.workletNode.port.postMessage({ type: 'seek', pos: pos, row: row });
    } else if (this.fallbackPlayer) {
      this._workerGen++;
      this._workerInFlight = 0;
      this._clearScheduledBuffers();
      this._resetClockPll();
      this.fallbackPlayer.seek(pos, row);
      if (!this.paused && this.ctx) {
        this._alignOriginSample(0.08);
        this._nextChunkApplyFadeIn = true;
        this._scheduleSingleSyncChunk(CHUNK_VBLS);
        if (this._worker) {
          this._workerInFlight = DESIRED_WORKER_QUEUE;
          this._worker.postMessage({
            type: 'seek',
            gen: this._workerGen,
            pos: pos,
            row: row,
            skipVbls: CHUNK_VBLS,
            chunkVbls: CHUNK_VBLS,
            count: DESIRED_WORKER_QUEUE,
          });
        } else {
          this._scheduleSingleSyncChunk(CHUNK_VBLS);
        }
        this._pumpBufferQueue();
      }
    }
  }

  setPaused(paused) {
    this.paused = !!paused;
    if (this.workletNode) {
      this._wClockMs = 0;
      this._wVblTimeline.length = 0;
      this._wNextTickMs = 0;
      this._wPllSmoothMs = 0;
      this._wLastVblMs = 0;
      this._wAlpha = 0;
      this.workletNode.port.postMessage({ type: 'pause', paused: this.paused });
    } else if (this.fallbackPlayer && this.ctx) {
      if (!this.paused) {
        this._anchorPerfMs = perfNowMs();
        this._pllLastPerfMs = this._anchorPerfMs;
        this._lastRawCtxTime = this.ctx.currentTime;
        this._anchorCtxTime = this.ctx.currentTime;
        this._pllTime = this.ctx.currentTime;
      }
    }
    if (this.ctx) {
      if (this.paused && this.ctx.state === 'running' && typeof this.ctx.suspend === 'function') {
        var sp = this.ctx.suspend();
        if (sp && typeof sp.catch === 'function') sp.catch(function () {});
      } else if (!this.paused && this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
        var rp = this.ctx.resume();
        if (rp && typeof rp.catch === 'function') rp.catch(function () {});
      }
    }
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.gainNode && this.ctx) {
      if (typeof this.gainNode.gain.setValueAtTime === 'function') {
        this.gainNode.gain.setValueAtTime(this.muted ? 0.0 : 1.0, this.ctx.currentTime);
      } else {
        this.gainNode.gain.value = this.muted ? 0.0 : 1.0;
      }
    }
  }

  /**
   * Smoothly ramps gain down on iOS background/lock/pagehide so CoreAudio never
   * tears down a live bass drone mid-waveform (eliminating the metallic power-down "ping"),
   * and fades back in cleanly when returning to the foreground.
   */
  setBackgroundFade(hidden) {
    if (!this.ctx || !this.gainNode) return;
    var g = this.gainNode.gain;
    var now = this.ctx.currentTime || 0;
    try {
      if (typeof g.cancelScheduledValues === 'function') g.cancelScheduledValues(now);
      if (hidden) {
        if (typeof g.setValueAtTime === 'function' && typeof g.linearRampToValueAtTime === 'function') {
          g.setValueAtTime(g.value, now);
          g.linearRampToValueAtTime(0.0, now + 0.012);
        } else {
          g.value = 0.0;
        }
      } else {
        if (this.ctx.state === 'suspended' && !this.paused && typeof this.ctx.resume === 'function') {
          var rp = this.ctx.resume();
          if (rp && typeof rp.catch === 'function') rp.catch(function () {});
        }
        var target = this.muted ? 0.0 : 1.0;
        if (typeof g.setValueAtTime === 'function' && typeof g.linearRampToValueAtTime === 'function') {
          g.setValueAtTime(g.value, now);
          g.linearRampToValueAtTime(target, now + 0.025);
        } else {
          g.value = target;
        }
      }
    } catch (_) {
      g.value = (hidden || this.muted) ? 0.0 : 1.0;
    }
  }

  dispose() {
    if (this._schedTimer) {
      clearInterval(this._schedTimer);
      this._schedTimer = 0;
    }
    this._clearScheduledBuffers();
    if (this.workletNode) {
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this._worker) {
      try { this._worker.terminate(); } catch (_) {}
      this._worker = null;
    }
    if (this._workerBlobUrl) {
      URL.revokeObjectURL(this._workerBlobUrl);
      this._workerBlobUrl = null;
    }
    if (this._blobUrl) {
      URL.revokeObjectURL(this._blobUrl);
      this._blobUrl = null;
    }
    if (this.ctx) {
      if (typeof this.ctx.close === 'function') {
        var cp = this.ctx.close();
        if (cp && typeof cp.catch === 'function') cp.catch(function () {});
      }
      this.ctx = null;
    }
    this.mode = 'idle';
  }
}
