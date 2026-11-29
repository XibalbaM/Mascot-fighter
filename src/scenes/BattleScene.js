import Phaser from 'phaser';
import { GAME_CONFIG } from '../config.js';
import { soundManager } from '../audio/SoundManager.js';
import { ParticleManager } from '../entities/ParticleManager.js';
import { LocalInputSource } from '../input/LocalInputSource.js';
import { AISource } from '../ai/AISource.js';
import { CameraController } from '../systems/CameraController.js';
import { TICK_MS, TICK_RATE } from '../sim/constants.js';
import { createMatchState, stepMatch, restartMatch as simRestartMatch } from '../sim/match.js';
import { FighterView } from '../view/FighterView.js';
import { ProjectileView } from '../view/ProjectileView.js';
import { HUD } from '../ui/HUD.js';
import { DebugOverlay } from '../ui/DebugOverlay.js';
import { VirtualControls } from '../ui/VirtualControls.js';

// BattleScene is now a thin presentation layer over the pure sim (src/sim/):
// it owns a fixed-tick accumulator, samples input sources once per tick,
// calls stepMatch(), then drains match.events[] into FX (animations, sounds,
// particles, banners, shake) and syncs the views. All gameplay rules live in
// the sim, which is deterministic and networkable (docs/NETCODE.md).
export class BattleScene extends Phaser.Scene {
  constructor() {
    super({ key: 'BattleScene' });
  }

  init(data) {
    this.p1CharId = data?.p1CharId || 'dragon';
    this.p2CharId = data?.p2CharId || 'phoenix';
    this.gameMode = data?.gameMode || 'CPU'; // 'CPU', 'PVP', 'TRAINING'
    // Match seed: drives the sim RNG (state.rng, used by the AI source).
    // Fixed by default so a local match is deterministic run-to-run;
    // online play overrides it with the host's seed from the hello message.
    this.seed = (data?.seed ?? 0xC0FFEE) >>> 0;
  }

  // Convenience accessors (HUD reads scene.p1/scene.p2)
  get p1() { return this.match?.fighters[0]; }
  get p2() { return this.match?.fighters[1]; }
  get tick() { return this.match?.tick ?? 0; }

  create() {
    this.accum = 0; // fixed-tick accumulator (ms of unconsumed real time)

    // 1. Stage Parallax Setup
    this.createStage();

    // 2. Presentation managers
    this.particleManager = new ParticleManager(this);

    // 3. The deterministic match state + its views
    this.match = createMatchState({
      seed: this.seed,
      p1CharId: this.p1CharId,
      p2CharId: this.p2CharId,
      mode: this.gameMode,
    });
    this.fighterViews = [
      new FighterView(this, this.match.fighters[0]),
      new FighterView(this, this.match.fighters[1]),
    ];
    this.projViews = new Map(); // ProjectileState -> ProjectileView

    // 4. Input sources: local keyboard/pad → bitfields, AI for CPU/TRAINING.
    // In online play the remote peer's bitfields replace one of these sources.
    this.p1Source = new LocalInputSource(this, GAME_CONFIG.P1_KEYS, { virtual: true, hotkeys: true });
    this.p2LocalSource = new LocalInputSource(this, GAME_CONFIG.P2_KEYS);
    this.aiSource = new AISource();

    this.cameraController = new CameraController(this);

    // 5. UI Elements
    this.ui = new HUD(this);
    this.debugOverlay = new DebugOverlay(this);
    this.virtualControls = new VirtualControls(this);

    // Link global HTML buttons to game controls
    this.setupHtmlButtons();

    // Escape key listener to return to character select.
    // Phaser 4 emits per-key events as 'keydown-' + KeyCodes name: ESC, not Escape.
    this.input.keyboard.on('keydown-ESC', () => {
      this.returnToCharSelect();
    });

    // Remove the input sources' window listeners when the scene shuts down,
    // otherwise they accumulate on every visit to the battle scene.
    this.events.once(Phaser.Events.SHUTDOWN, () => {
      this.p1Source?.destroy();
      this.p2LocalSource?.destroy();
    });
  }

  returnToCharSelect() {
    this.scene.start('CharacterSelectScene', { gameMode: this.gameMode });
  }

  createStage() {
    // Parallax Sky & Skyline
    this.bgSky = this.add.image(0, 0, 'stage_sky').setOrigin(0, 0);
    this.bgSky.setScrollFactor(0.25, 1.0);

    // Parallax Midground Pagoda / Arena
    this.bgMid = this.add.image(0, 0, 'stage_mid').setOrigin(0, 0);
    this.bgMid.setScrollFactor(0.65, 1.0);

    // Foreground Floor
    this.floor = this.add.image(0, GAME_CONFIG.GROUND_Y - 4, 'stage_floor').setOrigin(0, 0);
    this.floor.setDepth(2);
  }

  setupHtmlButtons() {
    const btnCpu = document.getElementById('btn-mode-cpu');
    const btn2p = document.getElementById('btn-mode-2p');
    const btnDummy = document.getElementById('btn-mode-dummy');
    const btnHitboxes = document.getElementById('btn-hitboxes');
    const btnScanlines = document.getElementById('btn-scanlines');
    const btnTouch = document.getElementById('btn-touch');
    const btnReset = document.getElementById('btn-reset');
    const btnCharSelect = document.getElementById('btn-char-select');

    if (btnCharSelect) {
      btnCharSelect.onclick = () => {
        this.returnToCharSelect();
      };
    }

    const setModeActive = (activeBtn) => {
      [btnCpu, btn2p, btnDummy].forEach(b => b?.classList.remove('active'));
      activeBtn?.classList.add('active');
    };

    const setMode = (mode, banner, sub, color) => {
      this.gameMode = mode;
      this.match.mode = mode;
      this.ui.showBanner(banner, sub, color, 800);
    };

    if (btnCpu) {
      btnCpu.onclick = () => {
        setModeActive(btnCpu);
        setMode('CPU', 'MODE: P1 vs CPU', '', '#ffa502');
      };
    }

    if (btn2p) {
      btn2p.onclick = () => {
        setModeActive(btn2p);
        setMode('PVP', 'MODE: 2 PLAYERS', 'LOCAL MATCH', '#2ed573');
      };
    }

    if (btnDummy) {
      btnDummy.onclick = () => {
        setModeActive(btnDummy);
        setMode('TRAINING', 'MODE: TRAINING DUMMY', 'INFINITE HEALTH', '#70a1ff');
      };
    }

    if (btnHitboxes) {
      btnHitboxes.onclick = () => {
        this.debugOverlay.toggle();
        btnHitboxes.classList.toggle('active', this.debugOverlay.visible);
      };
    }

    if (btnScanlines) {
      btnScanlines.onclick = () => {
        const scanlines = document.getElementById('scanlines');
        scanlines?.classList.toggle('off');
        btnScanlines.classList.toggle('active', !scanlines?.classList.contains('off'));
      };
    }

    if (btnTouch) {
      btnTouch.onclick = () => {
        this.virtualControls.toggle();
        btnTouch.classList.toggle('active', this.virtualControls.visible);
      };
    }

    if (btnReset) {
      btnReset.onclick = () => {
        this.restartMatch();
      };
    }
  }

  restartMatch() {
    simRestartMatch(this.match);
  }

  // Per-tick input sampling: each source returns an 11-bit bitfield.
  // Called exactly once per sim tick, ALWAYS (even during round transitions):
  // sources must be drained every tick or latched presses would pile up and
  // fire as one big edge when FIGHTING resumes. stepMatch decides when the
  // bits become actionable.
  sampleBits() {
    const m = this.match;
    const p1Bits = this.p1Source.sample();
    const p2Bits = (this.gameMode === 'PVP') ? this.p2LocalSource.sample() : this.aiSource.sample(m);
    return [p1Bits, p2Bits];
  }

  update(time, delta) {
    // Fixed-tick simulation: the sim only ever advances in exact TICK_MS steps,
    // so the game state is identical at any display refresh rate (60/144/240 Hz)
    // — the core requirement for deterministic lockstep netcode.
    this.accum += Math.min(delta, 100);
    let steps = 0;
    while (this.accum >= TICK_MS && steps < 6) {
      this.accum -= TICK_MS;
      this.simTick();
      steps++;
    }
    if (steps === 6) this.accum = 0; // heavy stall: drop the backlog instead of spiraling

    // Presentation: sync views from sim state once per rendered frame
    const m = this.match;
    this.fighterViews[0].sync(m.fighters[0]);
    this.fighterViews[1].sync(m.fighters[1]);
    this.syncProjectileViews();

    const frameDt = Math.min(delta, 50); // clamp to avoid huge camera jumps
    this.cameraController.update(m.fighters[0], m.fighters[1], frameDt);
    this.ui.update(m.fighters[0], m.fighters[1], m.timerTicks / TICK_RATE);
    this.debugOverlay.update(m.fighters[0], m.fighters[1], m.projectiles);
  }

  // One deterministic 60 Hz simulation step + event drain.
  simTick() {
    const [p1Bits, p2Bits] = this.sampleBits();
    stepMatch(this.match, p1Bits, p2Bits);
    this.drainEvents();
  }

  // The sim never executes side effects: it queues typed events, drained here.
  drainEvents() {
    const events = this.match.events;
    for (const e of events) {
      switch (e.t) {
        case 'anim':
          this.fighterViews[e.f].play(e.name);
          break;
        case 'sound':
          this.playSound(e);
          break;
        case 'dust':
          this.particleManager.spawnDust(e.x, e.y);
          break;
        case 'hitSpark':
          this.particleManager.spawnHitSpark(e.x, e.y);
          break;
        case 'blockSpark':
          this.particleManager.spawnBlockSpark(e.x, e.y);
          break;
        case 'superAura':
          this.particleManager.spawnSuperAura(e.x, e.y, e.color);
          break;
        case 'fireballLaunch':
          this.particleManager.spawnFireballLaunch(e.x, e.y, e.dir, e.color);
          break;
        case 'damageText':
          this.ui.showDamageText(e.x, e.y, e.amount, e.combo);
          break;
        case 'shake':
          this.cameras.main.shake(e.duration, e.intensity);
          break;
        case 'flash':
          this.cameras.main.flash(200, 255, 255, 255);
          break;
        case 'banner':
          this.ui.showBanner(e.text, e.sub, e.color, e.duration);
          break;
        case 'clash':
          soundManager.playBlock();
          this.particleManager.spawnHitSpark(e.x, e.y);
          break;
      }
    }
    events.length = 0;
  }

  playSound(e) {
    switch (e.name) {
      case 'whoosh': soundManager.playWhoosh(e.pitch); break;
      case 'fireball': soundManager.playFireball(); break;
      case 'uppercut': soundManager.playUppercut(); break;
      case 'superFlash': soundManager.playSuperFlash(); break;
      case 'block': soundManager.playBlock(); break;
      case 'lightHit': soundManager.playLightHit(); break;
      case 'heavyHit': soundManager.playHeavyHit(); break;
      case 'ko': soundManager.playKO(); break;
      case 'roundFight': soundManager.playRoundFight(); break;
    }
  }

  syncProjectileViews() {
    const seen = new Set();
    for (const p of this.match.projectiles) {
      seen.add(p);
      let v = this.projViews.get(p);
      if (!v) {
        v = new ProjectileView(this, p);
        this.projViews.set(p, v);
      }
      v.sync(p);
    }
    for (const [p, v] of this.projViews) {
      if (!seen.has(p)) {
        v.destroy();
        this.projViews.delete(p);
      }
    }
  }
}
