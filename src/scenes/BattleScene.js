import Phaser from 'phaser';
import { GAME_CONFIG } from '../config.js';
import { soundManager } from '../audio/SoundManager.js';
import { ParticleManager } from '../entities/ParticleManager.js';
import { LocalInputSource } from '../input/LocalInputSource.js';
import { AISource } from '../ai/AISource.js';
import { CameraController } from '../systems/CameraController.js';
import { LocalLoop } from '../sim/loop.js';
import { createMatchState, restartMatch as simRestartMatch, PHASE } from '../sim/match.js';
import { loadRatings, saveRatings, applyMatchResult } from '../elo.js';
import { FighterView } from '../view/FighterView.js';
import { ProjectileView } from '../view/ProjectileView.js';
import { HUD } from '../ui/HUD.js';
import { DebugOverlay } from '../ui/DebugOverlay.js';
import { VirtualControls, isTouchDevice } from '../ui/VirtualControls.js';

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
    this.gameMode = data?.gameMode || 'CPU'; // 'CPU', 'PVP', 'TRAINING', 'ONLINE'
    // Cosmetic picks from the select screen (local modes; online v1 uses defaults)
    this.p1Skin = data?.p1Skin ?? 0;
    this.p2Skin = data?.p2Skin ?? 0;
    this.stageId = data?.stageId || 'sunset';
    this.roundsToWin = data?.roundsToWin ?? GAME_CONFIG.ROUNDS_TO_WIN;
    // Match win counter (matches won, not rounds) — lives on the scene so it
    // survives in-battle rematches, resets when coming back from the select screen.
    this.matchWins = [0, 0];
    this._prevPhase = null;
    // Online play: a ready NetLoop (see src/net/online.js) drives the match in
    // lockstep; the match state appears when the host's hello arrives.
    this.online = data?.online || null; // { netLoop }
    // Match seed: drives the sim RNG (state.rng, used by the AI source).
    // Fixed by default so a local match is deterministic run-to-run;
    // online play overrides it with the host's seed from the hello message.
    this.seed = (data?.seed ?? 0xC0FFEE) >>> 0;
  }

  currentMatch() {
    return this.online ? this.online.netLoop.match : this.match;
  }

  // Convenience accessors (HUD reads scene.p1/scene.p2)
  get p1() { return this.currentMatch()?.fighters[0]; }
  get p2() { return this.currentMatch()?.fighters[1]; }
  get tick() { return this.currentMatch()?.tick ?? 0; }

  create() {
    // 1. Stage Parallax Setup
    this.createStage();

    // 2. Presentation managers
    this.particleManager = new ParticleManager(this);

    // 3. Input sources: local keyboard/pad → bitfields, AI for CPU/TRAINING.
    // In online play only OUR side's source feeds the NetLoop (host=P1 keys,
    // guest=P2 keys + P1 keys); the remote peer's bitfields arrive over the
    // DataChannel.
    this.p1Source = new LocalInputSource(this, GAME_CONFIG.P1_KEYS, { virtual: true, hotkeys: true });
    // virtual: true so the pad can also drive P2 when we are the online guest
    // (its virtualInput stays all-false in local PVP — the pad targets P1 there).
    // Online guest (P2): the P1 controls (WASD + J/U/K/I/O/L/Space) work on top
    // of the P2 layout, so player 2 can play with the player 1 controls too.
    const isOnlineGuest = !!(this.online && !this.online.netLoop.isHost);
    this.p2LocalSource = new LocalInputSource(this, GAME_CONFIG.P2_KEYS, {
      virtual: true,
      extraKeyMaps: isOnlineGuest ? [GAME_CONFIG.P1_KEYS] : [],
    });
    this.aiSource = new AISource();

    this.cameraController = new CameraController(this);

    if (this.online) {
      // Online: the NetLoop owns the match (created on hello for the guest)
      const nl = this.online.netLoop;
      nl.localSource = nl.isHost ? this.p1Source : this.p2LocalSource;
      nl.onTick = () => this.drainEvents();
      nl.onDesync = () => this.onOnlineDesync();
      nl.onPeerLeft = () => this.onOnlinePeerLeft();
      this.match = null;
      this.fighterSkins = ['', '']; // online v1: default skin both sides
      this.fighterViews = null;
      this.projViews = new Map();
    } else {
      // Local: deterministic match state + views, driven by the LocalLoop
      this.match = createMatchState({
        seed: this.seed,
        p1CharId: this.p1CharId,
        p2CharId: this.p2CharId,
        mode: this.gameMode,
        roundsToWin: this.roundsToWin,
      });
      // Skin suffix per fighter index ('' or '_s2') — cosmetic only, the sim
      // only knows charId, so online peers never desync over skins.
      this.fighterSkins = [this.p1Skin ? '_s2' : '', this.p2Skin ? '_s2' : ''];
      this.fighterViews = [
        new FighterView(this, this.match.fighters[0], this.fighterSkins[0]),
        new FighterView(this, this.match.fighters[1], this.fighterSkins[1]),
      ];
      this.projViews = new Map(); // ProjectileState -> ProjectileView

      // Fixed-tick driver: accumulates real time and steps the sim at exactly
      // 60 Hz. Input sources are picked per tick so the mode buttons can switch
      // P2 between local and AI at runtime.
      this.loop = new LocalLoop(this.match, (m) => [
        this.p1Source.sample(),
        (this.gameMode === 'PVP') ? this.p2LocalSource.sample() : this.aiSource.sample(m),
      ], { onTick: () => this.drainEvents() });
    }

    // 4. UI Elements
    this.ui = new HUD(this);
    this.debugOverlay = new DebugOverlay(this);
    // The pad writes to whichever local source actually feeds the match:
    // p1Source in local modes, netLoop.localSource in online play (the guest
    // plays P2, so its pad must drive p2LocalSource).
    this.virtualControls = new VirtualControls(this, this.online ? this.online.netLoop.localSource : this.p1Source);
    // Visual mode (virtual pad) is ON by default on touch/mobile devices.
    if (isTouchDevice()) this.virtualControls.toggle();

    // Link global HTML buttons to game controls
    this.setupHtmlButtons();

    // Escape key listener to return to character select.
    // Phaser 4 emits per-key events as 'keydown-' + KeyCodes name: ESC, not Escape.
    this.input.keyboard.on('keydown-ESC', () => {
      if (this.online) this.online.netLoop.leave();
      this.returnToCharSelect();
    });

    // Remove the input sources' window listeners when the scene shuts down,
    // otherwise they accumulate on every visit to the battle scene.
    this.events.once(Phaser.Events.SHUTDOWN, () => {
      this.p1Source?.destroy();
      this.p2LocalSource?.destroy();
      if (this.online) this.online.netLoop.leave();
      const modeGroup = document.getElementById('mode-group');
      if (modeGroup) modeGroup.classList.remove('disabled');
    });
  }

  onOnlineDesync() {
    // v1 policy (docs/NETCODE.md §7.4): no resync — banner + back to menu
    this.ui?.showBanner('DESYNC DETECTED', 'RETURNING TO MENU', '#ff4757', 2500);
    this.time.delayedCall(2600, () => this.returnToCharSelect());
  }

  onOnlinePeerLeft() {
    this.ui?.showBanner('CONNECTION LOST', 'RETURNING TO MENU', '#70a1ff', 2500);
    this.time.delayedCall(2600, () => this.returnToCharSelect());
  }

  ensureViews(m) {
    if (this.fighterViews) return;
    this.fighterViews = [
      new FighterView(this, m.fighters[0], this.fighterSkins?.[0] || ''),
      new FighterView(this, m.fighters[1], this.fighterSkins?.[1] || ''),
    ];
  }

  returnToCharSelect() {
    this.scene.start('CharacterSelectScene', {
      gameMode: this.gameMode,
      roundsToWin: this.roundsToWin,
      stageId: this.stageId,
    });
  }

  createStage() {
    const t = this.stageId || 'sunset';
    // Parallax Sky & Skyline
    this.bgSky = this.add.image(0, 0, `stage_${t}_sky`).setOrigin(0, 0);
    this.bgSky.setScrollFactor(0.25, 1.0);

    // Parallax Midground Pagoda / Arena
    this.bgMid = this.add.image(0, 0, `stage_${t}_mid`).setOrigin(0, 0);
    this.bgMid.setScrollFactor(0.65, 1.0);

    // Foreground Floor
    this.floor = this.add.image(0, GAME_CONFIG.GROUND_Y - 4, `stage_${t}_floor`).setOrigin(0, 0);
    this.floor.setDepth(2);
  }

  setupHtmlButtons() {
    // The game-mode selector lives ONLY on the character select screen (the
    // old duplicate that switched mode mid-match is gone): while a battle is
    // running, the mode buttons are disabled and dimmed.
    const modeGroup = document.getElementById('mode-group');
    if (modeGroup) modeGroup.classList.add('disabled');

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
      // reflect the initial state (on by default on touch devices)
      btnTouch.classList.toggle('active', this.virtualControls.visible);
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
    if (this.online) {
      this.online.netLoop.requestRematch(); // both sides must ask (docs/NETCODE.md §7.6)
      return;
    }
    simRestartMatch(this.match);
  }

  update(time, delta) {
    // Fixed-tick simulation: the driver (LocalLoop locally, NetLoop online)
    // only ever advances the sim in exact TICK_MS steps, so the game state is
    // identical at any display refresh rate — the core requirement for
    // deterministic lockstep netcode. Events are drained once per tick via onTick.
    if (this.online) {
      this.online.netLoop.update(delta);
      const m = this.currentMatch();
      if (!m) return; // still connecting (waiting for the host's hello)
      this.ensureViews(m);
      this.syncPresentation(m, delta);
      return;
    }
    this.loop.update(delta);
    this.syncPresentation(this.match, delta);
  }

  // Presentation: sync views from sim state once per rendered frame
  syncPresentation(m, delta) {
    // Match-over bookkeeping: count matches won (not rounds) and update the
    // local ELO ladder once per finished match (local modes only).
    if (m.phase === PHASE.MATCH_OVER && this._prevPhase !== PHASE.MATCH_OVER) {
      const w = m.phasePayload?.winner;
      if (w === 0 || w === 1) {
        this.matchWins[w]++;
        if (!this.online) {
          const ratings = loadRatings();
          const next = applyMatchResult(ratings, w);
          saveRatings(next);
        }
      }
    }
    this._prevPhase = m.phase;

    this.fighterViews[0].sync(m.fighters[0]);
    this.fighterViews[1].sync(m.fighters[1]);
    // Freeze animations exactly while the sim is in hitstop
    const frozen = m.hitstopTicks > 0;
    this.fighterViews[0].setPaused(frozen);
    this.fighterViews[1].setPaused(frozen);
    this.syncProjectileViews();

    const frameDt = Math.min(delta, 50); // clamp to avoid huge camera jumps
    this.cameraController.update(m.fighters[0], m.fighters[1], frameDt);
    this.ui.update(m);
    this.debugOverlay.update(m.fighters[0], m.fighters[1], m.projectiles);
  }

  // The sim never executes side effects: it queues typed events, drained here.
  drainEvents() {
    const m = this.currentMatch();
    if (!m) return;
    this.ensureViews(m);
    const events = m.events;
    for (const e of events) {
      switch (e.t) {
        case 'anim':
          this.fighterViews[e.f].play(e.name, e.frameRate);
          break;
        case 'windup': {
          // Attack preparation cue: brief white flash on the attacker at startup
          const v = this.fighterViews[e.f];
          if (v) {
            v.sprite.setTint(0xffffff);
            this.time.delayedCall(90, () => v.sprite.clearTint());
          }
          break;
        }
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
    const m = this.currentMatch();
    if (!m) return;
    const seen = new Set();
    for (const p of m.projectiles) {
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
