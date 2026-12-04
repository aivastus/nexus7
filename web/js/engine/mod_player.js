/**
 * ============================================================================
 * Nexus 7 — 4-Channel Amiga Paula ProTracker MOD Replayer
 * ============================================================================
 *
 * CODER FOLKLORE — PAULA DMA, P60A PACKING, & THE `$6F8` MASTER CLOCK
 * ----------------------------------------------------------------------------
 * Inside the original `nexus7.exe`, the soundtrack wasn't stored as a raw `.mod`
 * file — Andromeda packed it with Jarno Paananen's **The Player 6.0A (P60A)**
 * to shave kilobytes off disk/RAM and squeeze the replay routine down to a few
 * raster lines per PAL frame. During extraction we losslessly reconstructed the
 * exact 4-channel `M.K.` ProTracker module (`assets/nexus7.mod`).
 *
 * Hardware & Porting Tricks:
 *   1. **Exact PAL Paula Period Math**:
 *      Amiga's Paula audio chip clocks its 4 DMA channels directly from the PAL
 *      master color-carrier crystal (`3,546,894.6 Hz`). A ProTracker period `P`
 *      plays back at `3,546,894.6 / P` samples/sec — so resampling to any modern
 *      browser sample rate (`44.1 kHz` or `48 kHz`) simply steps each channel by
 *      `(PAULA_PAL_CLOCK / period) / sampleRate` with 4-tap Catmull-Rom spline
 *      interpolation to keep high-pitched Amiga leads crisp without harsh aliasing.
 *   2. **Authentic LRRL Panning (with 25% Crossfeed)**:
 *      On real Amiga hardware, Paula's RCA jacks hard-wired channels `0 & 3` to
 *      100% Left and `1 & 2` to 100% Right (`L-R-R-L`). On 1994 CRT speakers
 *      that sounded huge; on modern headphones 100% separation causes ear fatigue,
 *      so we mix `75% / 25%` crossfeed — preserving the iconic Amiga stereo stage
 *      while sounding comfortable on headphones.
 *   3. **The `$6f8` Global Conductor**:
 *      Every 50 Hz PAL VBL interrupt, the player updates `(songPos << 8) | row`
 *      at `$6f8` (`$c(a0)`). Every single demo part polls that 16-bit word to
 *      trigger transitions, title flashes (`$18:04`, `$18:07`), shatter cues
 *      (`$07:33`), and the finale (`$27:3F`). Notice in `seek(pos, row)` we even
 *      replay prior `Fxx` speed commands and prime the sustaining End Screen
 *      ambient drone at `$27:3F` so jumping directly to any stage sounds right!
 *   4. **Zero-File `AudioWorklet` in a Single-File Bundle**:
 *      `buildModPlayerWorkletCode()` serializes `ModPlayer` into a self-contained
 *      `Blob` URL for `AudioWorkletNode`, emitting exact per-VBL `syncWord` ticks
 *      back to the main thread so audio and visuals stay sample-locked with zero
 *      drift — even from a single standalone `.js` file!
 */

export const PAL_VBL_HZ = 50;
const PAULA_PAL_CLOCK = 3546894.6;

const VIBRATO_SINE = new Uint8Array([
  0,   24,  49,  74,  97,  120, 141, 161,
  180, 197, 212, 224, 235, 244, 250, 253,
  255, 253, 250, 244, 235, 224, 212, 197,
  180, 161, 141, 120, 97,  74,  49,  24,
]);

function makeChannel() {
  return {
    sampleIdx: 0,       // 1..31, 0 = none
    pos: 0.0,           // floating-point sample position (exact >32.32 precision)
    step: 0.0,          // sample advance per output frame
    period: 0,
    targetPeriod: 0,
    portaSpeed: 0,
    vibParam: 0,
    vibPos: 0,
    sampleOffsetMem: 0,
    volume: 0,
    effect: 0,
    param: 0,
    active: false,
    lastOut: 0,
    rampDelta: 0,
    rampRem: 0,
  };
}

export class ModPlayer {
  /**
   * @param {Uint8Array} modBytes - Complete `assets/nexus7.mod` binary.
   * @param {number} [sampleRate=44100] - Output audio sample rate in Hz.
   */
  constructor(modBytes, sampleRate) {
    if (sampleRate === undefined) sampleRate = 44100;
    if (modBytes.byteLength <= 1084) {
      throw new Error('MOD file too short');
    }
    const sig = String.fromCharCode(
      modBytes[1080], modBytes[1081], modBytes[1082], modBytes[1083]
    );
    if (sig !== 'M.K.') {
      throw new Error('Expected ProTracker M.K. signature, got "' + sig + '"');
    }

    this.sampleRate = sampleRate;
    this.samplesPerTick = Math.round(sampleRate / PAL_VBL_HZ);
    this.declick = false;

    this.songLen = modBytes[950];
    this.orderList = modBytes.subarray(952, 1080);

    let maxPat = 0;
    for (let i = 0; i < this.songLen; i++) {
      if (this.orderList[i] > maxPat) maxPat = this.orderList[i];
    }
    this.numPats = maxPat + 1;
    const patBytes = this.numPats * 1024;
    this.patData = modBytes.subarray(1084, 1084 + patBytes);

    this.samples = new Array(31);
    let smpOff = 1084 + patBytes;
    for (let i = 0; i < 31; i++) {
      const h = 20 + i * 30;
      const lenWords = (modBytes[h + 22] << 8) | modBytes[h + 23];
      const finetune = modBytes[h + 24] & 0x0F;
      const volume = Math.min(64, modBytes[h + 25]);
      const repOffW = (modBytes[h + 26] << 8) | modBytes[h + 27];
      const repLenW = (modBytes[h + 28] << 8) | modBytes[h + 29];

      const byteLen = lenWords * 2;
      const pcm = new Int8Array(modBytes.buffer, modBytes.byteOffset + smpOff, byteLen);
      smpOff += byteLen;

      const loopStart = repOffW * 2;
      const loopLen = repLenW * 2;
      const hasLoop = repLenW > 1 && (loopStart + loopLen) <= byteLen;

      this.samples[i] = {
        data: pcm,
        volume: volume,
        finetune: finetune,
        loopStart: loopStart,
        loopLen: loopLen,
        hasLoop: hasLoop,
      };
    }

    this.channels = [makeChannel(), makeChannel(), makeChannel(), makeChannel()];
    this.songPos = 0;
    this.row = 0;
    this.tick = 0;
    this.speed = 6;
    this.halted = false;
    this.nextSongPos = -1;
    this.tickSampleRem = 0;

    // Process row 0 tick 0 immediately so audio is ready from sample 0
    this.processRow();
    this.tick = 1;
    this.tickSampleRem = this.samplesPerTick;
  }

  /** Returns `(songPos << 8) | row`, matching `$6f8` (`$c(a0)`) in Nexus 7's VBL handler. */
  syncWord() {
    return ((this.songPos & 0xFF) << 8) | (this.row & 0xFF);
  }

  /** Converts a PAL Amiga Paula period word into output sample step rate. */
  periodToStep(period) {
    if (period === 0) return 0.0;
    return (PAULA_PAL_CLOCK / period) / this.sampleRate;
  }

  /**
   * Jumps playback cleanly to `(pos, row)` while reconstructing active `Fxx` speed.
   * @param {number} pos - Song order position (`0x00..0x27`).
   * @param {number} row - Pattern row (`0x00..0x3F`).
   */
  seek(pos, row) {
    const targetPos = pos < this.songLen ? pos : 0;
    const targetRow = row & 63;

    let activeSpeed = 6;
    let scanPos = 0;
    for (let steps = 0; scanPos < this.songLen && steps < 512; steps++) {
      const pat = this.orderList[scanPos];
      const patBase = pat * 1024;
      const endRow = scanPos === targetPos ? targetRow : 64;
      let jumpTarget = -1;

      for (let r = 0; r < endRow; r++) {
        const rowOff = patBase + r * 16;
        for (let c = 0; c < 4; c++) {
          const o = rowOff + c * 4;
          const eff = this.patData[o + 2] & 0x0F;
          const par = this.patData[o + 3];
          if (eff === 0xF && par >= 1 && par <= 31) {
            activeSpeed = par;
          } else if (eff === 0xB) {
            jumpTarget = par;
          }
        }
        if (jumpTarget >= 0) break;
      }

      if (jumpTarget >= 0 && jumpTarget > scanPos && jumpTarget <= targetPos) {
        scanPos = jumpTarget;
        continue;
      }
      if (scanPos === targetPos) break;
      scanPos += 1;
    }

    this.songPos = targetPos;
    this.row = targetRow;
    this.speed = activeSpeed;
    this.halted = false;
    this.tick = 0;
    this.nextSongPos = -1;
    for (let i = 0; i < 4; i++) {
      this.channels[i] = makeChannel();
    }

    // End-screen jump ($27:3F): prime looping ambient drone voices from row $3E first
    if (targetPos === 0x27 && targetRow === 0x3F) {
      this.row = 0x3E;
      this.processRow();
      this.row = 0x3F;
    }
    this.processRow();
    this.tick = 1;
    this.tickSampleRem = this.samplesPerTick;
  }

  /**
   * Mixes planar floating-point stereo audio (`[-1, +1]`) for Web Audio `AudioWorklet`.
   * @param {Float32Array} outLeft
   * @param {Float32Array} outRight
   * @param {(syncWord: number) => void} [onVbl] - Invoked once per exact 50 Hz PAL VBL tick.
   */
  renderStereoF32(outLeft, outRight, onVbl) {
    const frames = outLeft.length;
    let i = 0;
    while (i < frames) {
      if (this.tickSampleRem <= 0) {
        this.advanceTick();
        this.tickSampleRem = this.samplesPerTick;
        if (onVbl) onVbl(this.syncWord());
      }
      const chunk = Math.min(frames - i, this.tickSampleRem);
      this._mixChunk(outLeft, outRight, null, i, chunk);
      i += chunk;
      this.tickSampleRem -= chunk;
    }
  }

  /**
   * Mixes interleaved 16-bit signed stereo PCM (for Node.js / offline verification).
   * @param {Int16Array} outStereo - Interleaved `[L0, R0, L1, R1, ...]`.
   */
  renderStereoI16(outStereo) {
    const frames = outStereo.length >> 1;
    let i = 0;
    while (i < frames) {
      if (this.tickSampleRem <= 0) {
        this.advanceTick();
        this.tickSampleRem = this.samplesPerTick;
      }
      const chunk = Math.min(frames - i, this.tickSampleRem);
      this._mixChunk(null, null, outStereo, i, chunk);
      i += chunk;
      this.tickSampleRem -= chunk;
    }
  }

  advanceTick() {
    if (this.halted) return;
    if (this.tick >= this.speed) {
      this.tick = 0;
      if (this.nextSongPos >= 0) {
        this.songPos = this.nextSongPos < this.songLen ? this.nextSongPos : 0;
        this.row = 0;
        this.nextSongPos = -1;
      } else {
        this.row += 1;
        if (this.row >= 64) {
          this.row = 0;
          this.songPos += 1;
          if (this.songPos >= this.songLen) {
            this.songPos = 0;
          }
        }
      }
      this.processRow();
    } else {
      this.processTickEffects();
    }
    this.tick += 1;
  }

  processRow() {
    const pat = this.orderList[this.songPos];
    const rowOff = pat * 1024 + this.row * 16;

    for (let chIdx = 0; chIdx < 4; chIdx++) {
      const o = rowOff + chIdx * 4;
      const b0 = this.patData[o];
      const b1 = this.patData[o + 1];
      const b2 = this.patData[o + 2];
      const b3 = this.patData[o + 3];

      const smpNum = (b0 & 0xF0) | (b2 >>> 4);
      const period = ((b0 & 0x0F) << 8) | b1;
      const eff = b2 & 0x0F;
      const par = b3;

      const ch = this.channels[chIdx];
      ch.effect = eff;
      ch.param = par;

      if (smpNum >= 1 && smpNum <= 31) {
        ch.sampleIdx = smpNum;
        ch.volume = this.samples[smpNum - 1].volume;
      }

      const isTonePorta = eff === 0x3 || eff === 0x5;
      if (eff === 0x9 && par !== 0) {
        ch.sampleOffsetMem = par;
      }

      if (period !== 0) {
        if (isTonePorta) {
          ch.targetPeriod = period;
        } else {
          if (this.declick && ch.lastOut !== 0) {
            ch.rampDelta = ch.lastOut;
            ch.rampRem = 32;
          }
          ch.period = period;
          ch.vibPos = 0;
          const startByte = eff === 0x9 ? (ch.sampleOffsetMem << 8) : 0;
          ch.pos = startByte;
          ch.active =
            ch.sampleIdx >= 1 &&
            ch.sampleIdx <= 31 &&
            startByte < this.samples[ch.sampleIdx - 1].data.length;
          ch.step = this.periodToStep(ch.period);
        }
      } else if (ch.period !== 0) {
        ch.step = this.periodToStep(ch.period);
      }

      switch (eff) {
        case 0x3:
          if (par !== 0) ch.portaSpeed = par;
          break;
        case 0x4:
          if ((par & 0xF0) !== 0) ch.vibParam = (ch.vibParam & 0x0F) | (par & 0xF0);
          if ((par & 0x0F) !== 0) ch.vibParam = (ch.vibParam & 0xF0) | (par & 0x0F);
          break;
        case 0xB:
          this.nextSongPos = par;
          break;
        case 0xC: {
          const newVol = Math.min(64, par);
          if (this.declick && newVol === 0 && ch.lastOut !== 0) {
            ch.rampDelta = ch.lastOut;
            ch.rampRem = 32;
          }
          ch.volume = newVol;
          break;
        }
        case 0xE: {
          const sub = par >>> 4;
          const val = par & 0x0F;
          if (sub === 0xA) ch.volume = Math.min(64, ch.volume + val);
          else if (sub === 0xB) ch.volume = Math.max(0, ch.volume - val);
          break;
        }
        case 0xF:
          if (par === 0) {
            // ProTracker / P60A F00: halt sequencer while looping drone plays forever
            this.halted = true;
          } else if (par <= 31) {
            this.speed = par;
          }
          break;
      }
    }
  }

  processTickEffects() {
    for (let chIdx = 0; chIdx < 4; chIdx++) {
      const ch = this.channels[chIdx];
      switch (ch.effect) {
        case 0x1:
          ch.period = Math.max(113, ch.period - ch.param);
          ch.step = this.periodToStep(ch.period);
          break;
        case 0x2:
          ch.period = Math.min(856, ch.period + ch.param);
          ch.step = this.periodToStep(ch.period);
          break;
        case 0x3:
          if (ch.targetPeriod !== 0 && ch.period !== 0) {
            if (ch.period < ch.targetPeriod) {
              ch.period = Math.min(ch.targetPeriod, ch.period + ch.portaSpeed);
            } else if (ch.period > ch.targetPeriod) {
              ch.period = Math.max(ch.targetPeriod, ch.period - ch.portaSpeed);
            }
            ch.step = this.periodToStep(ch.period);
          }
          break;
        case 0x4:
          if (ch.period !== 0) {
            const speed = ch.vibParam >>> 4;
            const depth = ch.vibParam & 0x0F;
            const pos = ch.vibPos & 63;
            const sine = VIBRATO_SINE[pos & 31];
            const delta = (sine * depth) >> 7;
            const effP = pos < 32 ? ch.period + delta : ch.period - delta;
            const clamped = effP < 113 ? 113 : (effP > 856 ? 856 : effP);
            ch.step = this.periodToStep(clamped);
            ch.vibPos = (ch.vibPos + speed) & 0xFF;
          }
          break;
        case 0xA: {
          const up = ch.param >>> 4;
          const down = ch.param & 0x0F;
          if (up > 0) ch.volume = Math.min(64, ch.volume + up);
          else ch.volume = Math.max(0, ch.volume - down);
          break;
        }
        case 0xE: {
          const sub = ch.param >>> 4;
          const val = ch.param & 0x0F;
          if (sub === 0x9 && val > 0 && (this.tick % val) === 0) {
            if (this.declick && ch.lastOut !== 0) {
              ch.rampDelta = ch.lastOut;
              ch.rampRem = 32;
            }
            ch.pos = 0.0;
            ch.active =
              ch.sampleIdx >= 1 &&
              ch.sampleIdx <= 31 &&
              this.samples[ch.sampleIdx - 1].data.length > 0;
          }
          break;
        }
      }
    }
  }

  /** @private */
  _mixChunk(outL, outR, outI16, startFrame, count) {
    const inv32768 = 1.0 / 32768.0;
    for (let f = 0; f < count; f++) {
      let left = 0;
      let right = 0;

      for (let chIdx = 0; chIdx < 4; chIdx++) {
        const ch = this.channels[chIdx];
        let sampleVal = 0;
        let hasAudio = false;
        if (ch.active && ch.sampleIdx !== 0 && ch.step !== 0.0) {
          const smp = this.samples[ch.sampleIdx - 1];
          const data = smp.data;
          const endLimit = smp.hasLoop ? smp.loopStart + smp.loopLen : data.length;
          const idx = ch.pos | 0;
          if (idx >= data.length) {
            ch.active = false;
            if (this.declick && ch.lastOut !== 0) {
              ch.rampDelta = ch.lastOut;
              ch.rampRem = 32;
            }
          } else {
            // 4-tap Catmull-Rom cubic spline interpolation
            let iM1;
            if (idx > 0) {
              iM1 = (smp.hasLoop && idx === smp.loopStart) ? endLimit - 1 : idx - 1;
            } else if (smp.hasLoop && smp.loopStart === 0) {
              iM1 = endLimit - 1;
            } else {
              iM1 = 0;
            }
            const iP1 = (idx + 1 < endLimit) ? idx + 1 : (smp.hasLoop ? smp.loopStart : endLimit - 1);
            const iP2 = (iP1 + 1 < endLimit) ? iP1 + 1 : (smp.hasLoop ? smp.loopStart : endLimit - 1);

            const ym1 = data[iM1];
            const y0 = data[idx];
            const y1 = data[iP1];
            const y2 = data[iP2];
            const t = ch.pos - idx;

            const c0 = y0;
            const c1 = 0.5 * (y1 - ym1);
            const c2 = ym1 - 2.5 * y0 + 2.0 * y1 - 0.5 * y2;
            const c3 = 0.5 * (y2 - ym1) + 1.5 * (y0 - y1);
            const interp = ((c3 * t + c2) * t + c1) * t + c0;
            sampleVal = (interp * ch.volume) | 0;
            hasAudio = true;

            ch.pos += ch.step;
            if (smp.hasLoop) {
              if (ch.pos >= endLimit) {
                const overshoot = ch.pos - endLimit;
                ch.pos = smp.loopStart + (overshoot % smp.loopLen);
              }
            } else if (ch.pos >= data.length) {
              ch.active = false;
              if (this.declick && sampleVal !== 0) {
                ch.rampDelta = sampleVal;
                ch.rampRem = 32;
              }
            }
          }
        }
        if (this.declick) {
          if (ch.rampRem > 0) {
            sampleVal += (ch.rampDelta * ch.rampRem) >> 5;
            ch.rampRem--;
            hasAudio = true;
          }
          ch.lastOut = hasAudio ? sampleVal : 0;
        }
        if (!hasAudio) continue;

        // Amiga Paula LRRL stereo layout with 25% stereo crossfeed
        if (chIdx === 0 || chIdx === 3) {
          left += (sampleVal * 3) >> 2;
          right += sampleVal >> 2;
        } else {
          right += (sampleVal * 3) >> 2;
          left += sampleVal >> 2;
        }
      }

      let l = left * 2;
      let r = right * 2;
      if (l < -32767) l = -32767;
      else if (l > 32767) l = 32767;
      if (r < -32767) r = -32767;
      else if (r > 32767) r = 32767;

      const idxOut = startFrame + f;
      if (outI16 !== null) {
        outI16[idxOut * 2] = l;
        outI16[idxOut * 2 + 1] = r;
      } else {
        outL[idxOut] = l * inv32768;
        outR[idxOut] = r * inv32768;
      }
    }
  }
}

function buildModPlayerPreamble() {
  var vibArr = [];
  for (var i = 0; i < VIBRATO_SINE.length; i++) vibArr.push(VIBRATO_SINE[i]);
  var modSrc = ModPlayer.toString();
  var protoLines = [];
  // When bundled as ES5 (`function ModPlayer`), serialize prototype methods too
  if (modSrc.indexOf('class ') !== 0) {
    var keys = Object.keys(ModPlayer.prototype);
    for (var k = 0; k < keys.length; k++) {
      var name = keys[k];
      if (typeof ModPlayer.prototype[name] === 'function') {
        protoLines.push('ModPlayer.prototype.' + name + ' = ' + ModPlayer.prototype[name].toString() + ';');
      }
    }
  }
  return [
    "'use strict';",
    'var PAL_VBL_HZ = ' + PAL_VBL_HZ + ';',
    'var PAULA_PAL_CLOCK = ' + PAULA_PAL_CLOCK + ';',
    'var VIBRATO_SINE = new Uint8Array([' + vibArr.join(',') + ']);',
    makeChannel.toString(),
    modSrc,
    protoLines.join('\n'),
  ];
}

/**
 * Generates self-contained source code for an off-thread `Worker` that pre-renders
 * stereo PCM chunks for `AudioBufferSourceNode` streaming (eliminates main-thread synthesis stalls).
 * @returns {string}
 */
export function buildModWorkerCode() {
  return buildModPlayerPreamble().concat([
    'var player = null;',
    'var curGen = 0;',
    'function produceChunk(chunkVbls) {',
    '  if (!player) return;',
    '  var frames = player.samplesPerTick * chunkVbls;',
    '  var outL = new Float32Array(frames);',
    '  var outR = new Float32Array(frames);',
    '  var swList = new Int32Array(chunkVbls);',
    '  var idx = 0;',
    '  player.renderStereoF32(outL, outR, function (sw) {',
    '    if (idx < chunkVbls) swList[idx++] = sw;',
    '  });',
    '  self.postMessage({',
    "    type: 'chunk', gen: curGen, vbls: idx, frames: frames,",
    '    lBuf: outL.buffer, rBuf: outR.buffer, swBuf: swList.buffer',
    '  }, [outL.buffer, outR.buffer, swList.buffer]);',
    '}',
    'self.onmessage = function (ev) {',
    '  var msg = ev.data;',
    '  if (!msg) return;',
    "  if (msg.type === 'init') {",
    '    player = new ModPlayer(new Uint8Array(msg.modBuffer), msg.sampleRate);',
    '    player.declick = true;',
    '    curGen = msg.gen | 0;',
    "    if (typeof msg.pos === 'number') player.seek(msg.pos, msg.row || 0);",
    '    if (msg.skipVbls > 0) {',
    '      var dL = new Float32Array(player.samplesPerTick * msg.skipVbls);',
    '      var dR = new Float32Array(dL.length);',
    '      player.renderStereoF32(dL, dR);',
    '    }',
    '    var n = msg.count || 0;',
    '    for (var i = 0; i < n; i++) produceChunk(msg.chunkVbls || 10);',
    "  } else if (msg.type === 'seek' && player) {",
    '    curGen = msg.gen | 0;',
    '    player.seek(msg.pos, msg.row || 0);',
    '    if (msg.skipVbls > 0) {',
    '      var dL2 = new Float32Array(player.samplesPerTick * msg.skipVbls);',
    '      var dR2 = new Float32Array(dL2.length);',
    '      player.renderStereoF32(dL2, dR2);',
    '    }',
    '    var n2 = msg.count || 0;',
    '    for (var j = 0; j < n2; j++) produceChunk(msg.chunkVbls || 10);',
    "  } else if (msg.type === 'more' && player && (msg.gen | 0) === curGen) {",
    '    var n3 = msg.count || 1;',
    '    for (var k = 0; k < n3; k++) produceChunk(msg.chunkVbls || 10);',
    '  }',
    '};',
  ]).join('\n');
}

/**
 * Generates self-contained source code for a Web Audio `AudioWorkletProcessor`
 * wrapping `ModPlayer`. Works identically in both modular ES dev mode and the
 * single-file self-contained JS bundle (loaded via an inline `Blob` URL).
 * @returns {string}
 */
export function buildModPlayerWorkletCode() {
  return buildModPlayerPreamble().concat([
    'class Nexus7ModWorklet extends AudioWorkletProcessor {',
    '  constructor() {',
    '    super();',
    '    this.player = null;',
    '    this.paused = false;',
    '    this.vblBatch = [];',
    '    var self = this;',
    '    this._onVbl = function (sw) { self.vblBatch.push(sw); };',
    '    this.port.onmessage = function (ev) {',
    '      var msg = ev.data;',
    '      if (!msg) return;',
    "      if (msg.type === 'init') {",
    '        self.player = new ModPlayer(new Uint8Array(msg.modBuffer), sampleRate);',
    '        self.player.declick = true;',
    "        if (typeof msg.pos === 'number') self.player.seek(msg.pos, msg.row || 0);",
    '        self.paused = !!msg.paused;',
    "        self.port.postMessage({ type: 'ready', syncWord: self.player.syncWord() });",
    "      } else if (msg.type === 'seek' && self.player) {",
    '        self.player.seek(msg.pos, msg.row || 0);',
    "      } else if (msg.type === 'pause') {",
    '        self.paused = !!msg.paused;',
    '      }',
    '    };',
    '  }',
    '  process(_inputs, outputs) {',
    '    var out = outputs[0];',
    '    if (!out || out.length < 2) return true;',
    '    var L = out[0];',
    '    var R = out[1];',
    '    if (!this.player || this.paused) {',
    '      L.fill(0);',
    '      R.fill(0);',
    '      return true;',
    '    }',
    '    var batch = this.vblBatch;',
    '    batch.length = 0;',
    '    this.player.renderStereoF32(L, R, this._onVbl);',
    '    if (batch.length > 0) {',
    "      this.port.postMessage({ type: 'vbls', syncWords: batch.slice() });",
    '    }',
    '    return true;',
    '  }',
    '}',
    "registerProcessor('nexus7-mod-worklet', Nexus7ModWorklet);",
  ]).join('\n');
}
