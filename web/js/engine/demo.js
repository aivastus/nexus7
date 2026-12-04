/**
 * ============================================================================
 * Nexus 7 — Master Demo Engine (`DemoEngine`)
 * ============================================================================
 *
 * CODER FOLKLORE — THE `$6F8` MASTER SEQUENCER & RACE-FREE STAGE HANDOFFS
 * ----------------------------------------------------------------------------
 * On the original Amiga 1200, `artifact/nexus7.exe` (`0x15a..0x402`) ran a tiny
 * master conductor loop in Fast RAM: while the 50 Hz PAL VBL interrupt ticked
 * the P60A ProTracker music player and wrote `(songPos << 8) | row` into `$6f8`,
 * the main thread waited for exact sync milestones (`$04:3A`, `$05:00`, `$07:0A`,
 * `$08:00`, `$0A:00`, `$0C:22`, `$0C:3C`, `$0F:00`, `$13:16`, `$18:00`, `$18:0C`,
 * `$20:00`, `$24:00`, `$27:2E`, `$27:3F`), decrunching and launching each part!
 *
 * Porting Tricks That Keep Browser Playback Rock-Solid:
 *   1. **Audio-Thread-Locked 50 Hz VBL Ticks**:
 *      Instead of guessing 50 Hz with `setInterval` (which drifts against Web
 *      Audio hardware clocks), `stepVbl(externalSyncWord)` consumes exact per-VBL
 *      `syncWord` ticks pushed directly from our `AudioWorklet` (or
 *      `ScriptProcessorNode`) whenever `ModPlayer` finishes one `sampleRate / 50`
 *      PAL tick — zero audio/visual drift over the entire 5-minute demo!
 *   2. **Why `render()` Switches on `this.prevStage` (Not `currentStage()`)**:
 *      In live high-refresh playback (60/120 Hz), an audio callback can advance
 *      `syncWord` past a handoff boundary (like `$0A:00`) a millisecond *before*
 *      the next 50 Hz `stepVbl()` resets and steps the incoming part. Switching
 *      `render()` strictly on `this.prevStage` guarantees we NEVER flash an
 *      un-initialized or un-stepped frame on stage transitions!
 */

import { initFixedLut, packAbgr } from './fixed.js';
import { getWideBg } from './wide_bg_wings.js';
import { ModPlayer, PAL_VBL_HZ } from './mod_player.js';
import { Part01Intro } from './part01_intro.js';
import { Part02Voxel } from './part02_voxel.js';
import { Part03Title } from './part03_title.js';
import { Part04Sphere } from './part04_sphere.js';
import { Part05Gouraud } from './part05_gouraud.js';
import { Part06Crack } from './part06_crack.js';
import { Part07Beams } from './part07_beams.js';
import { Part08Void } from './part08_void.js';
import { Part09Warper } from './part09_warper.js';
import { Part10Flash } from './part10_flash.js';
import { Part11Morph } from './part11_morph.js';
import { Part12Plasma } from './part12_plasma.js';
import { Part13Scroller } from './part13_scroller.js';
import { Part14End } from './part14_end.js';

export { PAL_VBL_HZ };

const BLACK_ABGR = packAbgr(0, 0, 0);

/** Exact 16 top-level stage identifiers (18 visual scenes including 8B & 11B). */
export const ActiveStage = Object.freeze({
  PART1_INTRO: 'part1_intro',
  PART2_GLITCH: 'part2_glitch',
  PART2_VOXEL: 'part2_voxel',
  PART3_TITLE: 'part3_title',
  PART4_SPHERE: 'part4_sphere',
  PART5_GOURAUD: 'part5_gouraud',
  PART6_CRACK: 'part6_crack',
  PART7_BEAMS: 'part7_beams',
  PART8_VOID: 'part8_void',
  PART9_WARPER: 'part9_warper',
  PART10_FLASH: 'part10_flash',
  PART11_MORPH: 'part11_morph',
  PART12_PLASMA: 'part12_plasma',
  PART13_SCROLLER: 'part13_scroller',
  PART14_FLY: 'part14_fly',
  PART14_END: 'part14_end',
});

/** Ordered list of all 18 selectable scenes for UI/keyboard navigation. */
export const STAGE_MENU = Object.freeze([
  { id: 'part1_intro',   pos: 0x00, row: 0x00, label: '01/18 Opening Credits' },
  { id: 'part2_glitch',  pos: 0x04, row: 0x3A, label: '02/18 Glitch Collapse' },
  { id: 'part2_voxel',   pos: 0x05, row: 0x00, label: '03/18 Voxel Landscape' },
  { id: 'part3_title',   pos: 0x07, row: 0x0A, label: '04/18 Nexus 7 Title' },
  { id: 'part4_sphere',  pos: 0x08, row: 0x00, label: '05/18 Golden-Ring Sphere' },
  { id: 'part5_gouraud', pos: 0x0A, row: 0x00, label: '06/18 Gouraud Pulse' },
  { id: 'part6_crack',   pos: 0x0C, row: 0x22, label: '07/18 Jagged Crack Shutter' },
  { id: 'part7_beams',   pos: 0x0C, row: 0x3C, label: '08/18 Volumetric Beams' },
  { id: 'part8_void',    pos: 0x0F, row: 0x00, label: '09/18 Shade Cluster' },
  { id: 'part8_percept', pos: 0x12, row: 0x32, label: '10/18 Use Your Perception' },
  { id: 'part9_warper',  pos: 0x13, row: 0x16, label: '11/18 Motion Blur' },
  { id: 'part10_flash',  pos: 0x18, row: 0x00, label: '12/18 3-Beat Reveal' },
  { id: 'part11_morph',  pos: 0x18, row: 0x0C, label: '13/18 Natural Motion' },
  { id: 'part11_ball',   pos: 0x1C, row: 0x3C, label: '14/18 Celtic Swirl Ball' },
  { id: 'part12_plasma', pos: 0x20, row: 0x00, label: '15/18 Plasma Zoom' },
  { id: 'part13_scroller', pos: 0x24, row: 0x00, label: '16/18 Raytraced Scroller' },
  { id: 'part14_fly',    pos: 0x27, row: 0x2E, label: '17/18 Flying 3D Triangle' },
  { id: 'part14_end',    pos: 0x27, row: 0x3F, label: '18/18 End Screen' },
]);

export class DemoEngine {
  /**
   * @param {Record<string, Uint8Array>} assets - Map of all 56 extracted asset buffers.
   * @param {number} [sampleRate=44100] - Audio sample rate for the built-in `ModPlayer`.
   */
  constructor(assets, sampleRate) {
    if (sampleRate === undefined) sampleRate = 44100;
    initFixedLut(assets['sin_lut.bin']);
    this.assets = assets;
    this.music = new ModPlayer(assets['nexus7.mod'], sampleRate);

    this.part1 = new Part01Intro(assets);
    this.part2 = new Part02Voxel(assets);
    this.part3 = new Part03Title(assets);
    this.part4 = new Part04Sphere(assets);
    this.part5 = new Part05Gouraud(assets);
    this.part6 = new Part06Crack(assets);
    this.part7 = new Part07Beams(assets);
    this.part8 = new Part08Void(assets);
    this.part9 = new Part09Warper(assets);
    this.part10 = new Part10Flash(assets);
    this.part11 = new Part11Morph(assets);
    this.part12 = new Part12Plasma(assets);
    this.part13 = new Part13Scroller(assets);
    this.part14 = new Part14End(assets);

    this.paused = false;
    this.endReached = false;
    this.wideFlyHoldVbls = 0;
    this.vblCount = 0;
    this.lastSyncWord = 0;
    this.prevStage = ActiveStage.PART1_INTRO;
    this._fb43 = null;
    this._warmScratch = null;
    this._warmedStepsMask = 0;
  }

  _getWarmScratch(minLen) {
    if (!this._warmScratch || this._warmScratch.length < minLen) {
      this._warmScratch = new Uint32Array(minLen);
    }
    return this._warmScratch;
  }

  syncWord() {
    return this.lastSyncWord;
  }

  /** Exact master sequencer music-sync handoffs from `artifact/nexus7.exe` (`0x15a..0x402`). */
  stageForSyncWord(sw) {
    if (this.endReached) return ActiveStage.PART14_END;
    if (sw < 0x043A) return ActiveStage.PART1_INTRO;
    if (sw < 0x0500) return ActiveStage.PART2_GLITCH;
    if (sw < 0x070A) return ActiveStage.PART2_VOXEL;
    if (sw < 0x0800) return ActiveStage.PART3_TITLE;
    if (sw < 0x0A00) return ActiveStage.PART4_SPHERE;
    if (sw < 0x0C22) return ActiveStage.PART5_GOURAUD;
    if (sw < 0x0C3C) return ActiveStage.PART6_CRACK;
    if (sw < 0x0F00) return ActiveStage.PART7_BEAMS;
    if (sw < 0x1316) return ActiveStage.PART8_VOID;
    if (sw < 0x1800) return ActiveStage.PART9_WARPER;
    if (sw < 0x180C) return ActiveStage.PART10_FLASH;
    if (sw < 0x2000) return ActiveStage.PART11_MORPH;
    if (sw < 0x2400) return ActiveStage.PART12_PLASMA;
    if (sw < 0x272E) return ActiveStage.PART13_SCROLLER;
    if (sw < 0x273F) return ActiveStage.PART14_FLY;
    return ActiveStage.PART14_END;
  }

  currentStage() {
    return this.stageForSyncWord(this.lastSyncWord);
  }

  activePartLabel() {
    switch (this.prevStage) {
      case ActiveStage.PART1_INTRO: return '01/18: Opening Credits (DLTA Vortex)';
      case ActiveStage.PART2_GLITCH: return '02/18: Glitch Collapse ($04:3A)';
      case ActiveStage.PART2_VOXEL: return '03/18: Voxel Landscape + Logo ($05:00)';
      case ActiveStage.PART3_TITLE: return '04/18: Nexus 7 Title ($07:0A)';
      case ActiveStage.PART4_SPHERE: return '05/18: Golden-Ring Sphere ($08:00)';
      case ActiveStage.PART5_GOURAUD:
        return this.part5.useMesh2
          ? '06/18: Gouraud Pulse — Mesh 2 ($0A:00)'
          : '06/18: Gouraud Pulse — Torus ($0A:00)';
      case ActiveStage.PART6_CRACK: return '07/18: Jagged Crack Shutter ($0C:22)';
      case ActiveStage.PART7_BEAMS: return '08/18: Volumetric Light Beams ($0C:3C)';
      case ActiveStage.PART6_CRACK:
        return this.wideLoW > 320;
      case ActiveStage.PART8_VOID:
        return this.part8.inPhaseB
          ? '10/18: Use Your Perception ($12:32)'
          : '09/18: Shade Cluster ($0F:00)';
      case ActiveStage.PART9_WARPER: return '11/18: Motion Blur ($13:16)';
      case ActiveStage.PART10_FLASH: return '12/18: 3-Beat Title Reveal ($18:00)';
      case ActiveStage.PART11_MORPH:
        return this.part11.isSpherePhase
          ? '14/18: Celtic Swirl Ball ($1C:3C)'
          : '13/18: Natural Motion (3D Lamp) ($18:0C)';
      case ActiveStage.PART12_PLASMA: return '15/18: Plasma Zoom ($20:00)';
      case ActiveStage.PART13_SCROLLER: return '16/18: Raytraced Scroller ($24:00)';
      case ActiveStage.PART14_FLY: return '17/18: Flying 3D Triangle ($27:2E)';
      case ActiveStage.PART14_END: return '18/18: End Screen (Nexus 7)';
      default: return 'Nexus 7';
    }
  }

  resetStage(stage) {
    switch (stage) {
      case ActiveStage.PART1_INTRO: break;
      case ActiveStage.PART2_GLITCH: this.part2.glitchVbl = 0; break;
      case ActiveStage.PART2_VOXEL: this.part2.reset(); break;
      case ActiveStage.PART3_TITLE: this.part3.reset(); break;
      case ActiveStage.PART4_SPHERE: this.part4.reset(); break;
      case ActiveStage.PART5_GOURAUD: this.part5.reset(); break;
      case ActiveStage.PART6_CRACK: this.part6.reset(); break;
      case ActiveStage.PART7_BEAMS: this.part7.reset(); break;
      case ActiveStage.PART6_CRACK:
        return this.wideLoW > 320;
      case ActiveStage.PART8_VOID: this.part8.reset(); break;
      case ActiveStage.PART9_WARPER: this.part9.reset(); break;
      case ActiveStage.PART10_FLASH: this.part10.reset(); break;
      case ActiveStage.PART11_MORPH: this.part11.reset(); break;
      case ActiveStage.PART12_PLASMA: this.part12.reset(); break;
      case ActiveStage.PART13_SCROLLER: this.part13.reset(); break;
      case ActiveStage.PART14_FLY: this.part14.resetFly(); break;
      case ActiveStage.PART14_END: this.part14.reset(); break;
    }
  }

  /**
   * Jumps directly to any stage (or special subpart `'part8_percept'` / `'part11_ball'`)
   * and returns `{ pos, row }` so an external AudioWorklet can seek in lockstep.
   */
  jumpToStage(stageId) {
    if (stageId === 'part8_percept') {
      this.endReached = false;
      this.music.seek(0x12, 0x32);
      this.lastSyncWord = 0x1232;
      this.part8.reset();
      this.part8.inPhaseB = true;
      this.prevStage = ActiveStage.PART8_VOID;
      return { pos: 0x12, row: 0x32 };
    }
    if (stageId === 'part11_ball') {
      this.endReached = false;
      this.music.seek(0x1C, 0x3C);
      this.lastSyncWord = 0x1C3C;
      this.part11.reset();
      this.part11.isSpherePhase = true;
      this.prevStage = ActiveStage.PART11_MORPH;
      return { pos: 0x1C, row: 0x3C };
    }

    const targets = {
      part1_intro: [0x00, 0x00],
      part2_glitch: [0x04, 0x3A],
      part2_voxel: [0x05, 0x00],
      part3_title: [0x07, 0x0A],
      part4_sphere: [0x08, 0x00],
      part5_gouraud: [0x0A, 0x00],
      part6_crack: [0x0C, 0x22],
      part7_beams: [0x0C, 0x3C],
      part8_void: [0x0F, 0x00],
      part9_warper: [0x13, 0x16],
      part10_flash: [0x18, 0x00],
      part11_morph: [0x18, 0x0C],
      part12_plasma: [0x20, 0x00],
      part13_scroller: [0x24, 0x00],
      part14_fly: [0x27, 0x2E],
      part14_end: [0x27, 0x3F],
    };
    const target = targets[stageId] || [0, 0];
    const pos = target[0];
    const row = target[1];

    this.endReached = stageId === ActiveStage.PART14_END;
    this.wideFlyHoldVbls = 0;
    this.music.seek(pos, row);
    this.lastSyncWord = (pos << 8) | row;

    if (stageId === ActiveStage.PART1_INTRO) {
      this.part1.reset();
    } else if (stageId === ActiveStage.PART2_GLITCH && this.part1.vblTick < 128) {
      for (let i = 0; i < 128; i++) this.part1.stepVbl();
    }

    this.resetStage(stageId);
    this.prevStage = this.stageForSyncWord(this.lastSyncWord);
    return { pos: pos, row: row };
  }

  /**
   * Advances the active visual part by one 50 Hz PAL VBL tick.
   * @param {number} [externalSyncWord] - Optional `(songPos << 8) | row` from Web Audio thread.
   */
  stepVbl(externalSyncWord) {
    if (this.paused) return;
    this.vblCount++;

    const sw = externalSyncWord !== undefined ? externalSyncWord : this.music.syncWord();
    this.lastSyncWord = sw;
    const isWide = !!(this.wideEnabled || this.wideLoW > 320);

    let stage;
    if (
      isWide &&
      this.prevStage === ActiveStage.PART13_SCROLLER &&
      this.part13.flatMode &&
      !this.part13.scrollExited
    ) {
      // Wait for widescreen scroller to roll completely off left edge before Part 14
      stage = ActiveStage.PART13_SCROLLER;
    } else if (
      isWide &&
      this.prevStage === ActiveStage.PART13_SCROLLER &&
      this.part13.flatMode &&
      this.part13.scrollExited &&
      sw >= 0x272E
    ) {
      // Launch complete Flying 3D Triangle sequence even if music already halted at $27:3F
      this.wideFlyHoldVbls = 95;
      stage = ActiveStage.PART14_FLY;
    } else if (
      isWide &&
      this.prevStage === ActiveStage.PART14_FLY &&
      (this.wideFlyHoldVbls > 0 || sw < 0x273F)
    ) {
      if (this.wideFlyHoldVbls > 0) this.wideFlyHoldVbls--;
      stage = ActiveStage.PART14_FLY;
    } else {
      if (sw >= 0x273F) this.endReached = true;
      stage = this.stageForSyncWord(sw);
    }
    if (stage !== this.prevStage) {
      this.resetStage(stage);
      this.prevStage = stage;
    }

    switch (stage) {
      case ActiveStage.PART1_INTRO: this.part1.stepVbl(); break;
      case ActiveStage.PART2_GLITCH: this.part2.stepGlitchVbl(); break;
      case ActiveStage.PART2_VOXEL: this.part2.stepVoxelVbl(sw); break;
      case ActiveStage.PART3_TITLE: this.part3.stepVbl(sw); break;
      case ActiveStage.PART4_SPHERE: this.part4.stepVbl(); break;
      case ActiveStage.PART5_GOURAUD: this.part5.stepVbl(); break;
      case ActiveStage.PART6_CRACK: this.part6.stepVbl(); break;
      case ActiveStage.PART7_BEAMS: this.part7.stepVbl(); break;
      case ActiveStage.PART6_CRACK:
        return this.wideLoW > 320;
      case ActiveStage.PART8_VOID: this.part8.stepVbl(sw); break;
      case ActiveStage.PART9_WARPER: this.part9.stepVbl(sw); break;
      case ActiveStage.PART10_FLASH: this.part10.stepVbl(sw); break;
      case ActiveStage.PART11_MORPH: this.part11.stepVbl(sw); break;
      case ActiveStage.PART12_PLASMA: this.part12.stepVbl(); break;
      case ActiveStage.PART13_SCROLLER: this.part13.stepVbl(); break;
      case ActiveStage.PART14_FLY: this.part14.stepFlyVbl(); break;
      case ActiveStage.PART14_END: this.part14.stepVbl(); break;
    }
  }

  /**
   * Renders the current frame into a little-endian Canvas2D `Uint32Array` (`0xAABBGGRR`).
   * Uses `this.prevStage` (last reset + stepped stage) so high-refresh renders never flash
   * an un-stepped stage between audio callbacks and the next 50 Hz VBL tick.
   *
   * When rendered into a 16:9 widescreen framebuffer (`848×256` HIRES or `424×256` LoRes),
   * effects with native widescreen math (e.g. Part 2 Voxel Landscape) draw edge-to-edge,
   * while fixed 4:3 artwork renders centered with crisp black pillarboxes (zero stretching).
   */
  render(outFb, width, height, alpha = 0) {
    if (this.prevStage === ActiveStage.PART2_VOXEL) {
      this.part2.renderVoxel(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART3_TITLE) {
      this.part3.render(outFb, width, height);
      return;
    }
    if (this.prevStage === ActiveStage.PART4_SPHERE) {
      this.part4.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART5_GOURAUD) {
      this.part5.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART6_CRACK) {
      this.part6.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART7_BEAMS) {
      this.part7.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART8_VOID) {
      this.part8.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART9_WARPER) {
      this.part9.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART10_FLASH) {
      this.part10.render(outFb, width, height);
      return;
    }
    if (this.prevStage === ActiveStage.PART11_MORPH) {
      this.part11.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART12_PLASMA) {
      this.part12.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART13_SCROLLER) {
      this.part13.render(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART14_FLY) {
      this.part14.renderFly(outFb, width, height, alpha);
      return;
    }
    if (this.prevStage === ActiveStage.PART14_END) {
      this.part14.render(outFb, width, height);
      return;
    }
    if (width === 640 || width === 320) {
      this._renderStage(outFb, width, height, alpha);
      return;
    }

    const coreW = (this.wideLoW > 320 && width === this.wideLoW)
      ? 320
      : (width >= 640 ? 640 : 320);
    const need = coreW * height;
    if (!this._fb43 || this._fb43.length !== need) {
      this._fb43 = new Uint32Array(need);
    }
    const coreFb = this._fb43;
    this._renderStage(coreFb, coreW, height, alpha);

    const padX = (width - coreW) >> 1;
    const rightStart = padX + coreW;
    for (let y = 0; y < height; y++) {
      const dstRow = y * width;
      const srcRow = y * coreW;
      outFb.fill(BLACK_ABGR, dstRow, dstRow + padX);
      outFb.set(coreFb.subarray(srcRow, srcRow + coreW), dstRow + padX);
      outFb.fill(BLACK_ABGR, dstRow + rightStart, dstRow + width);
    }
  }

  _renderStage(outFb, width, height, alpha = 0) {
    switch (this.prevStage) {
      case ActiveStage.PART1_INTRO: this.part1.render(outFb, width, height); break;
      case ActiveStage.PART2_GLITCH: this.part2.renderGlitch(this.part1, outFb, width, height); break;
      case ActiveStage.PART2_VOXEL: this.part2.renderVoxel(outFb, width, height, alpha); break;
      case ActiveStage.PART3_TITLE: this.part3.render(outFb, width, height); break;
      case ActiveStage.PART4_SPHERE: this.part4.render(outFb, width, height, alpha); break;
      case ActiveStage.PART5_GOURAUD: this.part5.render(outFb, width, height, alpha); break;
      case ActiveStage.PART6_CRACK: this.part6.render(outFb, width, height); break;
      case ActiveStage.PART7_BEAMS: this.part7.render(outFb, width, height, alpha); break;
      case ActiveStage.PART8_VOID: this.part8.render(outFb, width, height, alpha); break;
      case ActiveStage.PART9_WARPER: this.part9.render(outFb, width, height, alpha); break;
      case ActiveStage.PART10_FLASH: this.part10.render(outFb, width, height); break;
      case ActiveStage.PART11_MORPH: this.part11.render(outFb, width, height, alpha); break;
      case ActiveStage.PART12_PLASMA: this.part12.render(outFb, width, height, alpha); break;
      case ActiveStage.PART13_SCROLLER: this.part13.render(outFb, width, height, alpha); break;
      case ActiveStage.PART14_FLY: this.part14.renderFly(outFb, width, height, alpha); break;
      case ActiveStage.PART14_END: this.part14.render(outFb, width, height); break;
    }
  }

  /** Enables/disables GPU hardware-sprite separation for HIRES labels in LoRes mode. */
  /** Enables GPU hardware sprite overlay mode for Part 01, Part 09, Part 11B, and Part 12. */
  setHardwareSpriteMode(enabled) {
    this.part1.suppressText = !!enabled;
    this.part9.suppressSprite = !!enabled;
    this.part11.suppressSphereSprite = !!enabled;
    this.part12.suppressSprite = !!enabled;
  }

  /** Enables browser presentation polish (5-scanline Voxel logo margin for iPad status bar + edge-to-edge 4:3 Motion Blur). */
  setWebDisplayEnhancements(enabled) {
    const on = !!enabled;
    this.part2.logoTopY = on ? 5 : 0;
    this.part9.fullWidth43 = on;
  }

  /** Sets active widescreen LoRes width (`0` for 4:3, or multiple-of-8 `> 320`, e.g. `424` 16:9 / `520` 19.5:9). */
  setWideWidth(loW) {
    const w = (loW && loW > 320) ? (loW | 0) : 0;
    const on = w > 320;
    this.wideLoW = w;
    this.part2.wideLoW = w;
    this.part3.wideLoW = w;
    this.part4.wideLoW = w;
    this.part5.wideLoW = w;
    this.part6.wideLoW = w;
    this.part6.wideEnabled = on;
    this.part7.wideLoW = w;
    this.part8.wideLoW = w;
    this.part9.wideLoW = w;
    this.part9.wideEnabled = on;
    this.part10.wideLoW = w;
    this.part11.wideLoW = w;
    this.part12.wideLoW = w;
    this.part12.wideEnabled = on;
    this.part13.wideLoW = w;
    this.part13.wideEnabled = on;
    this.part14.wideLoW = w;
  }

  /** Enables/disables stateful 16:9 widescreen buffers (backwards-compatible wrapper). */
  setWidescreenHint(enabled) {
    this.setWideWidth(enabled ? 424 : 0);
  }

  /**
   * Incrementally pre-warms lazy widescreen lookup/texture buffers in tiny non-blocking slices
   * so stage transitions (notably Part 09 768×768 synth) never stall TV/browser playback.
   * Returns `true` when the requested step is complete.
   * @param {number} stepIdx - `0` (Part 09 time-sliced texture), `1`, `2`, `3`
   * @returns {boolean}
   */
  prepareWideStep(stepIdx) {
    if ((this._warmedStepsMask & (1 << stepIdx)) !== 0) return true;
    const loW = this.wideLoW > 320 ? this.wideLoW : 320;
    const isWide = loW > 320;
    const padLo = (loW - 320) >>> 1;
    const scratch = this._getWarmScratch(loW * 2 * 256);
    switch (stepIdx) {
      case 0:
        if (!isWide && !this.part9.fullWidth43) {
          this._warmedStepsMask |= 1;
          return true;
        }
        if (!this.part9.stepWideTexBuild()) return false;
        this.part9._ensureWideBuffers(loW);
        this._warmedStepsMask |= 1;
        return true;
      case 1:
        this.part11.warmup(loW, padLo, scratch);
        if (isWide) getWideBg(this.part11.bg11b, 'part11b', loW);
        this.part5.warmup(loW, scratch);
        this._warmedStepsMask |= 2;
        return true;
      case 2:
        if (isWide) {
          this.part14._ensureWideBuffers(loW);
          this.part13._ensureWideBuffers(loW);
        }
        this.part7.warmup(loW, scratch);
        this._warmedStepsMask |= 4;
        return true;
      case 3:
        this.part8.warmup(loW, true, scratch);
        this.part6.warmup(loW, isWide, scratch);
        if (isWide) {
          this.part12._ensureWideBuffers(loW);
          getWideBg(this.part4.bgPixels, 'part04', loW);
          this.part2._ensureWideCols(loW >>> 2);
        }
        this._warmedStepsMask |= 8;
        return true;
      default:
        return true;
    }
  }

  /** Pre-warms Part 04 Golden-Ring Sphere caches & JIT while Nexus 7 Title or blackout sits idle. */
  preparePart4() {
    if ((this._warmedStepsMask & 16) !== 0) return;
    const loW = this.wideLoW > 320 ? this.wideLoW : 320;
    this.part4.warmup(this._getWarmScratch(loW * 2 * 256));
    this._warmedStepsMask |= 16;
  }

  /** Pre-warms one slice (`0..16`) of Part 01 Opening Credits during the pre-playback hold. */
  warmupPart1Slice(sliceIdx, width, height, scratchFb) {
    return this.part1.warmupSlice(sliceIdx, width, height, scratchFb);
  }

  /** Secretly updates the End Screen footer year in Roman numerals without interrupting playback. */
  setEndScreenEasterEggYear(year) {
    this.part14.setEasterEggYear(year);
  }

  /** Returns true when the current stage has continuous 60/120 Hz sub-VBL motion. */
  isInterpolatedStage() {
    switch (this.prevStage) {
      case ActiveStage.PART1_INTRO:
        return this.part1.suppressText && this.part1.vblTick >= 0x190 && !this.part1.creditsDone &&
          (this.part1.wordTick <= 0x80 || this.part1.wordTick >= 0xF2);
      case ActiveStage.PART2_VOXEL:
        return this.part2.hasPrevVoxel && !this.part2.flashWhite;
      case ActiveStage.PART4_SPHERE:
        return this.part4.hasPrevSphere;
      case ActiveStage.PART5_GOURAUD:
        return this.part5.hasPrevGouraud;
      case ActiveStage.PART6_CRACK:
        return this.part6.hasPrevCrack;
      case ActiveStage.PART7_BEAMS:
        return this.part7.hasPrevBeams;
      case ActiveStage.PART8_VOID:
        return this.part8.inPhaseB ? !this.part8.pbHidden : this.part8.hasPrevVoid;
      case ActiveStage.PART9_WARPER:
        return !this.part9.suppressSprite && this.part9.displayOn &&
          this.part9.sprVisible && this.part9.prevSprVisible &&
          this.part9.sprHx !== this.part9.prevSprHx;
      case ActiveStage.PART11_MORPH:
        return this.part11.isSpherePhase && this.part11.hasPrevSpherePos;
      case ActiveStage.PART12_PLASMA:
        return !this.part12.done && !this.part12.suppressSprite;
      case ActiveStage.PART13_SCROLLER:
        return this.part13.vbl > 4;
      case ActiveStage.PART14_FLY:
        return this.part14.hasPrevFly && this.part14.prevProjZ !== this.part14.curProjZ;
      default:
        return false;
    }
  }

  /** Returns true when the current stage has authentic Amiga HIRES (`640+` wide) detail. */
  isHiresStage() {
    switch (this.prevStage) {
      case ActiveStage.PART1_INTRO:
      case ActiveStage.PART2_GLITCH:
      case ActiveStage.PART2_VOXEL:
      case ActiveStage.PART6_CRACK:
      case ActiveStage.PART8_VOID:
      case ActiveStage.PART10_FLASH:
      case ActiveStage.PART14_END:
        return true;
      case ActiveStage.PART9_WARPER:
      case ActiveStage.PART12_PLASMA:
        // LoRes playfield + HIRES GPU hardware sprite when `hwSpriteActive` is engaged!
        return !this.part9.suppressSprite;
      default:
        return false;
    }
  }

  /** Returns active HIRES hardware sprite (`"MOTION BLUR"` / `"PLASMA ZOOM"`) for GPU overlay. */
  getHardwareSprite(alpha = 0) {
    if (this.prevStage === ActiveStage.PART9_WARPER) return this.part9.getHardwareSprite(alpha);
    if (this.prevStage === ActiveStage.PART12_PLASMA) return this.part12.getHardwareSprite(alpha);
    return null;
  }

  /** Returns active Part 01 GPU glyph sprite descriptor for hardware text compositing. */
  getPart1Sprites(alpha = 0) {
    if (this.prevStage === ActiveStage.PART1_INTRO) return this.part1.getTextSprites(alpha);
    return null;
  }

  /** Returns active Part 11B Celtic Swirl whole-ball GPU sprite descriptor. */
  getPart11SphereSprite(alpha = 0) {
    if (this.prevStage === ActiveStage.PART11_MORPH && this.part11.suppressSphereSprite) {
      return this.part11.getSphereSprite(alpha);
    }
    return null;
  }

  /** Returns Part 13 Raytraced Scroller floating-point 3D geometry & ribbon state for WebGL 3D. */
  getPart13GlState(alpha = 0) {
    if (this.prevStage === ActiveStage.PART13_SCROLLER) {
      return this.part13.getGlFrameState(alpha, this.wideLoW > 320 ? this.wideLoW : 320);
    }
    return null;
  }
}
