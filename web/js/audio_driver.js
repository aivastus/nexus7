/**
 * Nexus 7 — Web Audio Driver (`WebAudioDriver`)
 *
 * Drives the 4-channel Paula ProTracker player (`ModPlayer`) via:
 *   1. **Primary (Modern HTTPS / localhost)**: `AudioWorkletNode` instantiated
 *      from an inline `Blob` URL running on the dedicated real-time audio thread.
 *   2. **Fallback (iOS 9–14 Safari & `file://` origins)**: Lookahead
 *      `AudioBufferSourceNode` scheduler queueing 0.5 s stereo chunks ~1.5 s
 *      ahead into native C++ CoreAudio / OS mixer threads. Because audio plays
 *      off the main thread in native hardware buffers, music stays 100% crisp
 *      and crackle-free even on a 2011 iPad 2 (iOS 9.3.5) when heavy 3D frames
 *      take > 25 ms — while `pollVbls()` locks visuals to `ctx.currentTime` at
 *      exact 50.000 Hz!
 */

import { ModPlayer, PAL_VBL_HZ, buildModPlayerWorkletCode } from './engine/mod_player.js';

var _G = typeof globalThis !== 'undefined'
  ? globalThis
  : (typeof window !== 'undefined' ? window : self);

var CHUNK_VBLS = 25;         // 0.50 s per pre-rendered AudioBuffer (exact 25 PAL VBLs)
var LOOKAHEAD_SEC = 2.5;     // Keep 2.5 s of native audio queued ahead of ctx.currentTime
var VBL_PERIOD_SEC = 1.0 / PAL_VBL_HZ;

function isSmartTvBrowser() {
  var ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
  return /(NetCast|Web0S|webOS|Tizen|SmartTV|SMART-TV|BRAVIA|HbbTV|Viera|CrKey)/i.test(ua);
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

    // Lookahead AudioBufferSourceNode scheduler state (iOS 9 / file:// fallback)
    this._activeSources = [];
    this._vblTimeline = [];
    this._nextChunkTime = 0;
    this._schedTimer = 0;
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
      this.gainNode.connect(this.ctx.destination);
    }

    var p = (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function')
      ? asPromise(this.ctx.resume())
      : Promise.resolve();

    // Emit a 1-sample silent buffer directly to `destination` inside the tap
    // gesture — the classic iOS 9 Safari WebKit unlock sequence.
    try {
      var buf = this.ctx.createBuffer(1, 1, 22050);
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

    // Legacy / file:// / Smart TV / high-latency audio path:
    // Schedule native AudioBuffers SYNCHRONOUSLY inside the user tap gesture with
    // 2.5 s of hardware lookahead. On embedded Smart TVs (e.g. LG CX webOS Chrome 79
    // with 43 ms ALSA baseLatency) and iOS 7–9 iPad 2, AudioWorklet's tiny 2.67 ms
    // render quanta can drop frames during GC/compositor stalls, whereas native
    // lookahead AudioBufferSourceNodes guarantee 100% continuous, glitch-free sound!
    var highLatencyCtx = !!(this.ctx && typeof this.ctx.baseLatency === 'number' && this.ctx.baseLatency >= 0.030);
    if (!this.ctx || !this.ctx.audioWorklet || typeof Blob === 'undefined' || typeof URL === 'undefined' ||
        isSmartTvBrowser() || highLatencyCtx) {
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
          for (var i = 0; i < list.length; i++) {
            self.onVbl(list[i]);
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

  _initBufferScheduler(pos, row, delaySec) {
    var self = this;
    var player = new ModPlayer(this.modBytes, this.ctx.sampleRate);
    player.seek(pos, row);
    this.fallbackPlayer = player;
    this._clearScheduledBuffers();

    // Schedule first audio chunk directly at `currentTime + delaySec` inside the
    // tap gesture so iOS 9 Safari locks in the hardware audio session immediately!
    this.paused = false;
    this._nextChunkTime = this.ctx.currentTime + Math.max(0.05, delaySec || 0);
    this._pumpBufferQueue();

    if (this._schedTimer) clearInterval(this._schedTimer);
    this._schedTimer = setInterval(function () {
      self._pumpBufferQueue();
    }, 200);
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
  }

  _pumpBufferQueue() {
    if (this.mode !== 'buffer' && !this.fallbackPlayer) return;
    if (!this.ctx || !this.fallbackPlayer || this.paused) return;

    var now = this.ctx.currentTime;
    // Recover cleanly if tab was backgrounded
    if (this._nextChunkTime < now - 0.1) {
      this._nextChunkTime = now + 0.05;
    }

    var player = this.fallbackPlayer;
    var chunkFrames = player.samplesPerTick * CHUNK_VBLS;
    var chunkDur = chunkFrames / this.ctx.sampleRate;
    var targetHorizon = now + LOOKAHEAD_SEC;
    // Always schedule 1 chunk immediately on initial pre-roll so iOS 9 locks
    // the hardware audio session synchronously inside the tap gesture.
    if (this._activeSources.length === 0 && targetHorizon <= this._nextChunkTime) {
      targetHorizon = this._nextChunkTime + 0.01;
    }

    // Limit to at most 2 chunks per pump call so scheduling stays snappy (~15 ms)
    var built = 0;
    while (this._nextChunkTime < targetHorizon && built < 2) {
      var chunkStart = this._nextChunkTime;
      var audioBuf = this.ctx.createBuffer(2, chunkFrames, this.ctx.sampleRate);
      var outL = audioBuf.getChannelData(0);
      var outR = audioBuf.getChannelData(1);

      var vblIdx = 0;
      var timeline = this._vblTimeline;
      player.renderStereoF32(outL, outR, function (sw) {
        timeline.push({ time: chunkStart + vblIdx * VBL_PERIOD_SEC, sw: sw });
        vblIdx++;
      });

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

      this._nextChunkTime = chunkStart + chunkDur;
      built++;
    }
  }

  /**
   * Flushes any scheduled VBL ticks whose hardware `AudioContext.currentTime`
   * has arrived (no-op in `AudioWorklet` mode where ticks arrive via port).
   */
  pollVbls() {
    if (this.mode !== 'buffer' || !this.ctx || this.paused) return;
    var now = this.ctx.currentTime;
    var tl = this._vblTimeline;
    var flushed = 0;
    while (flushed < tl.length && tl[flushed].time <= now) {
      this.onVbl(tl[flushed].sw);
      flushed++;
    }
    if (flushed > 0) {
      tl.splice(0, flushed);
    }
    if (this._nextChunkTime < now + LOOKAHEAD_SEC) {
      this._pumpBufferQueue();
    }
  }

  seek(pos, row) {
    if (row === undefined) row = 0;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'seek', pos: pos, row: row });
    } else if (this.fallbackPlayer) {
      this._clearScheduledBuffers();
      this.fallbackPlayer.seek(pos, row);
      if (!this.paused && this.ctx) {
        this._nextChunkTime = this.ctx.currentTime + 0.05;
        this._pumpBufferQueue();
      }
    }
  }

  setPaused(paused) {
    this.paused = !!paused;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'pause', paused: this.paused });
    } else if (this.fallbackPlayer && this.ctx) {
      if (this.paused) {
        this._clearScheduledBuffers();
      } else {
        this._nextChunkTime = this.ctx.currentTime + 0.05;
        this._pumpBufferQueue();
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
