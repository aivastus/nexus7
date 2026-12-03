/**
 * Nexus 7 — Web Audio Driver (`WebAudioDriver`)
 *
 * Drives the 4-channel Paula ProTracker player (`ModPlayer`) via:
 *   1. **Primary**: `AudioWorkletNode` instantiated from an inline `Blob` URL
 *      (works identically in modular dev mode AND inside the single-file JS
 *      bundle, running on the dedicated real-time audio rendering thread).
 *   2. **Fallback**: `ScriptProcessorNode` (automatically used on `file://`
 *      origins or older browsers where `audioWorklet` is unavailable).
 *
 * Emits exact 50 Hz PAL VBL `syncWord` ticks (`(songPos << 8) | row`) back to
 * the main thread so visuals lock sample-accurately to the ProTracker clock
 * with zero drift.
 */

import { ModPlayer, buildModPlayerWorkletCode } from './engine/mod_player.js';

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
   */
  async unlock() {
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('Web Audio API is not supported in this browser.');
    }
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0.0 : 1.0;
      this.gainNode.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    // Emit a 1-sample silent buffer inside the tap gesture so iOS Safari
    // keeps the audio graph unlocked through the 5-second black pre-roll.
    try {
      const buf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.gainNode);
      src.start(0);
    } catch (_) {}
  }

  /**
   * Initializes Web Audio inside a user gesture, optionally starting in silent
   * paused mode so iOS Safari stays unlocked during a pre-roll pause.
   * @param {number} [pos=0] - Initial song order position.
   * @param {number} [row=0] - Initial pattern row.
   * @param {boolean} [startPaused=false] - Keep audio output silent until `setPaused(false)`.
   */
  async start(pos = 0, row = 0, startPaused = false) {
    await this.unlock();
    this.paused = !!startPaused;

    if (this.mode !== 'idle') {
      this.seek(pos, row);
      this.setPaused(this.paused);
      return;
    }

    // Prefer dedicated-thread AudioWorklet when available (HTTPS / localhost)
    if (this.ctx.audioWorklet && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      try {
        await this._initWorklet(pos, row, this.paused);
        this.mode = 'worklet';
        return;
      } catch (err) {
        console.warn('[Nexus7] AudioWorklet unavailable, falling back to ScriptProcessorNode:', err);
      }
    }

    // Fallback for file:// origins or browsers without AudioWorklet
    this._initScriptProcessor(pos, row);
    this.mode = 'script';
  }

  async _initWorklet(pos, row, startPaused) {
    const code = buildModPlayerWorkletCode();
    const blob = new Blob([code], { type: 'application/javascript' });
    this._blobUrl = URL.createObjectURL(blob);
    await this.ctx.audioWorklet.addModule(this._blobUrl);

    const node = new AudioWorkletNode(this.ctx, 'nexus7-mod-worklet', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    node.port.onmessage = (ev) => {
      const msg = ev.data;
      if (msg && msg.type === 'vbls' && !this.paused) {
        const list = msg.syncWords;
        for (let i = 0; i < list.length; i++) {
          this.onVbl(list[i]);
        }
      }
    };

    // Transfer a clean standalone ArrayBuffer copy of `nexus7.mod` to the audio thread
    const modCopy = new Uint8Array(this.modBytes.byteLength);
    modCopy.set(this.modBytes);
    node.port.postMessage(
      { type: 'init', modBuffer: modCopy.buffer, pos, row, paused: !!startPaused },
      [modCopy.buffer]
    );

    node.connect(this.gainNode);
    this.workletNode = node;
  }

  _initScriptProcessor(pos, row) {
    const player = new ModPlayer(this.modBytes, this.ctx.sampleRate);
    player.seek(pos, row);
    this.fallbackPlayer = player;

    const node = this.ctx.createScriptProcessor(1024, 0, 2);
    node.onaudioprocess = (ev) => {
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.getChannelData(1);
      if (this.paused) {
        outL.fill(0);
        outR.fill(0);
        return;
      }
      player.renderStereoF32(outL, outR, this.onVbl);
    };
    node.connect(this.gainNode);
    this.scriptNode = node;
  }

  seek(pos, row = 0) {
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'seek', pos, row });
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
      if (this.paused && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      } else if (!this.paused && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setValueAtTime(this.muted ? 0.0 : 1.0, this.ctx.currentTime);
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
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.mode = 'idle';
  }
}
