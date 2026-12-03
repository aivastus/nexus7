/**
 * Nexus 7 — Web Audio Driver (`WebAudioDriver`)
 *
 * Drives the 4-channel Paula ProTracker player (`ModPlayer`) via:
 *   1. **Primary**: `AudioWorkletNode` instantiated from an inline `Blob` URL
 *      (works identically in modular dev mode AND inside the single-file JS
 *      bundle, running on the dedicated real-time audio rendering thread).
 *   2. **Fallback**: `ScriptProcessorNode` (automatically used on `file://`
 *      origins and older browsers down to iOS 9 Safari `webkitAudioContext`).
 *
 * Emits exact 50 Hz PAL VBL `syncWord` ticks (`(songPos << 8) | row`) back to
 * the main thread so visuals lock sample-accurately to the ProTracker clock
 * with zero drift.
 */

import { ModPlayer, buildModPlayerWorkletCode } from './engine/mod_player.js';

var _G = typeof globalThis !== 'undefined'
  ? globalThis
  : (typeof window !== 'undefined' ? window : self);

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
    this.scriptNode = null;
    this.fallbackPlayer = null;
    this.mode = 'idle'; // 'worklet' | 'script' | 'idle'
    this.paused = false;
    this.muted = false;
    this._blobUrl = null;
  }

  /**
   * Unlocks the browser `AudioContext` synchronously inside a user gesture so
   * playback can safely begin after a pre-roll pause (e.g. 5 seconds of black).
   * Safe on legacy iOS 9 `webkitAudioContext` where `resume()` may return void.
   */
  unlock() {
    var AudioCtx = _G.AudioContext || _G.webkitAudioContext;
    if (!AudioCtx) {
      return Promise.reject(new Error('Web Audio API is not supported in this browser.'));
    }
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0.0 : 1.0;
      this.gainNode.connect(this.ctx.destination);
    }

    var p = (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function')
      ? asPromise(this.ctx.resume())
      : Promise.resolve();

    // Emit a 1-sample silent buffer inside the tap gesture so iOS Safari
    // (including iOS 9!) unlocks and keeps the audio graph alive through the
    // 5-second black pre-roll.
    try {
      var buf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      var src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.gainNode);
      if (typeof src.start === 'function') src.start(0);
      else if (typeof src.noteOn === 'function') src.noteOn(0);
    } catch (_) {}

    return p;
  }

  /**
   * Initializes Web Audio inside a user gesture, optionally starting in silent
   * paused mode so iOS Safari stays unlocked during a pre-roll pause.
   * @param {number} [pos=0] - Initial song order position.
   * @param {number} [row=0] - Initial pattern row.
   * @param {boolean} [startPaused=false] - Keep audio output silent until `setPaused(false)`.
   */
  start(pos, row, startPaused) {
    if (pos === undefined) pos = 0;
    if (row === undefined) row = 0;
    if (startPaused === undefined) startPaused = false;

    var self = this;
    var unlockPromise = this.unlock();
    this.paused = !!startPaused;

    if (this.mode !== 'idle') {
      this.seek(pos, row);
      this.setPaused(this.paused);
      return unlockPromise;
    }

    // Legacy / file:// path (including iOS 9 Safari): attach ScriptProcessorNode
    // SYNCHRONOUSLY inside the user tap gesture (not deferred into `.then()`),
    // which is required for iOS 9 WebKit to keep Web Audio unmuted and running.
    if (!this.ctx || !this.ctx.audioWorklet || typeof Blob === 'undefined' || typeof URL === 'undefined') {
      if (this.ctx) {
        this._initScriptProcessor(pos, row);
        this.mode = 'script';
      }
      return unlockPromise;
    }

    // Modern path: dedicated-thread AudioWorklet (HTTPS / localhost)
    return unlockPromise.then(function () {
      return self._initWorklet(pos, row, self.paused).then(function () {
        self.mode = 'worklet';
      }, function (err) {
        console.warn('[Nexus7] AudioWorklet unavailable, falling back to ScriptProcessorNode:', err);
        self._initScriptProcessor(pos, row);
        self.mode = 'script';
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

  _initScriptProcessor(pos, row) {
    var self = this;
    var player = new ModPlayer(this.modBytes, this.ctx.sampleRate);
    player.seek(pos, row);
    this.fallbackPlayer = player;

    // 4096-frame buffer (~93 ms at 44.1 kHz) with 1 input channel avoids the
    // iOS 9 WebKit 0-input ScriptProcessor stall and prevents audio underruns
    // on older mobile CPUs (e.g. iPad 2 A5).
    var createProc = this.ctx.createScriptProcessor || this.ctx.createJavaScriptNode;
    var node = createProc.call(this.ctx, 4096, 1, 2);
    node.onaudioprocess = function (ev) {
      var outL = ev.outputBuffer.getChannelData(0);
      var outR = ev.outputBuffer.getChannelData(1);
      if (self.paused) {
        for (var i = 0; i < outL.length; i++) {
          outL[i] = 0;
          outR[i] = 0;
        }
        return;
      }
      player.renderStereoF32(outL, outR, self.onVbl);
    };
    node.connect(this.gainNode);
    this.scriptNode = node;
  }

  seek(pos, row) {
    if (row === undefined) row = 0;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'seek', pos: pos, row: row });
    } else if (this.fallbackPlayer) {
      this.fallbackPlayer.seek(pos, row);
    }
  }

  setPaused(paused) {
    this.paused = !!paused;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'pause', paused: this.paused });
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
    if (this.workletNode) {
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.scriptNode) {
      this.scriptNode.disconnect();
      this.scriptNode = null;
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
