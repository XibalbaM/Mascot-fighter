import { GAME_CONFIG } from '../config.js';
import { TICK_MS, MOTION_WINDOW_TICKS } from '../sim/constants.js';
import { createEmptyInput } from '../sim/fighter.js';

// Local keyboard / virtual-pad → per-tick input intents.
// This is the presentation-side input source: it samples the held keys ONCE
// PER SIM TICK (update is called exactly once per tick by BattleScene) and
// returns plain input objects that BattleScene passes to stepMatch().
// Edges/press-buffer/motions are tick-based, never wall-clock.
//
// (Step 3 of docs/NETCODE.md turns this into input/LocalInputSource.js emitting
// 11-bit bitfields; the sim then computes edges/buffer/motions itself.)
export class InputManager {
  constructor(scene) {
    this.scene = scene;
    this.keyState = {};
    this.prevKeyState = {};

    // Sim tick counter, incremented once per update() call (one call = one
    // 60 Hz sim tick). All buffering below is tick-based, never wall-clock.
    this.tick = 0;

    // Presses made while the game is frozen by a hitstop are kept here
    // (key code -> tick of the press) so they are not lost.
    this.pressBuffer = {};
    this.bufferTicks = Math.ceil(300 / TICK_MS); // legacy 300 ms window, in ticks

    // Motion input history buffers for P1 and P2
    this.p1History = [];
    this.p2History = [];

    // Touch / Virtual controls state
    this.virtualInput = {
      up: false,
      down: false,
      left: false,
      right: false,
      lightPunch: false,
      heavyPunch: false,
      lightKick: false,
      heavyKick: false,
      fireball: false,
      uppercut: false,
      super: false
    };

    this.prevVirtualInput = { ...this.virtualInput };

    this.setupListeners();
  }

  setupListeners() {
    // Handlers are stored so destroy() can remove them: BattleScene is
    // re-created on every match, and without this the window listeners
    // would pile up and fire the hotkeys once per past match.
    this._onKeyDown = (e) => {
      // Prevent browser scrolling on space/arrows
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault();
      }
      this.keyState[e.code] = true;
      if (!e.repeat) {
        this.pressBuffer[e.code] = this.tick;
      }

      // Global hotkeys (KeyH is used by P2 as an alternate heavy kick, so debug uses KeyP)
      if (e.code === 'KeyP') {
        this.scene.debugOverlay?.toggle();
      } else if (e.code === 'KeyR') {
        this.scene.restartMatch?.();
      }
    };

    this._onKeyUp = (e) => {
      this.keyState[e.code] = false;
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
  }

  destroy() {
    if (this._onKeyDown) {
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      this._onKeyDown = null;
      this._onKeyUp = null;
    }
  }

  // Called exactly once per sim tick (dt = TICK_MS). Returns the per-tick
  // input intents for both local players: { p1, p2 } (p2 only in PVP mode).
  update(dt, match, gameMode) {
    this.tick++;

    const p1 = this.samplePlayer1(match.fighters[0].facing);
    const p2 = (gameMode === 'PVP') ? this.samplePlayer2(match.fighters[1].facing) : null;

    // While a hitstop freezes the fighters, keep the "just pressed" information:
    // the presses are then seen on the first tick where the fighters update again.
    const frozen = match.hitstopTicks > 0;
    if (!frozen) {
      this.pressBuffer = {};
      // Save previous state for justPressed edge detection
      this.prevKeyState = { ...this.keyState };
      this.prevVirtualInput = { ...this.virtualInput };
    }

    return { p1, p2 };
  }

  isDown(code) {
    return !!this.keyState[code];
  }

  justPressed(code) {
    const t = this.pressBuffer[code];
    const buffered = t !== undefined && (this.tick - t) < this.bufferTicks;
    return (!!this.keyState[code] && !this.prevKeyState[code]) || buffered;
  }

  justPressedVirtual(name) {
    return !!this.virtualInput[name] && !this.prevVirtualInput[name];
  }

  samplePlayer1(facing) {
    const k = GAME_CONFIG.P1_KEYS;
    const v = this.virtualInput;
    const inp = createEmptyInput();

    inp.up = this.isDown(k.UP) || v.up;
    inp.down = this.isDown(k.DOWN) || v.down;
    inp.left = this.isDown(k.LEFT) || v.left;
    inp.right = this.isDown(k.RIGHT) || v.right;

    // Attacks
    inp.lightPunch = this.isDown(k.LIGHT_PUNCH) || v.lightPunch;
    inp.heavyPunch = this.isDown(k.HEAVY_PUNCH) || v.heavyPunch;
    inp.lightKick = this.isDown(k.LIGHT_KICK) || v.lightKick;
    inp.heavyKick = this.isDown(k.HEAVY_KICK) || v.heavyKick;
    inp.fireball = this.isDown(k.FIREBALL) || v.fireball;
    inp.uppercut = this.isDown(k.UPPERCUT) || v.uppercut;
    inp.super = this.isDown(k.SUPER) || v.super;

    const justLP = this.justPressed(k.LIGHT_PUNCH) || this.justPressedVirtual('lightPunch');
    const justHP = this.justPressed(k.HEAVY_PUNCH) || this.justPressedVirtual('heavyPunch');
    const justLK = this.justPressed(k.LIGHT_KICK) || this.justPressedVirtual('lightKick');
    const justHK = this.justPressed(k.HEAVY_KICK) || this.justPressedVirtual('heavyKick');
    const justFB = this.justPressed(k.FIREBALL) || this.justPressedVirtual('fireball');
    const justDP = this.justPressed(k.UPPERCUT) || this.justPressedVirtual('uppercut');
    const justSP = this.justPressed(k.SUPER) || this.justPressedVirtual('super');

    // Motion input buffer tracking (Quarter circle forward: ↓ ↘ → + P)
    this.recordDirection(this.p1History, inp.down, inp.left, inp.right, facing);
    const motionFireball = (justLP || justHP) && this.checkQCF(this.p1History);
    const motionUppercut = (justLP || justHP) && this.checkDP(this.p1History);

    inp.justUp = this.justPressed(k.UP) || this.justPressedVirtual('up');
    inp.justLightPunch = justLP;
    inp.justHeavyPunch = justHP;
    inp.justLightKick = justLK;
    inp.justHeavyKick = justHK;
    inp.justFireball = justFB || motionFireball;
    inp.justUppercut = justDP || motionUppercut;
    inp.justSuper = justSP;

    return inp;
  }

  samplePlayer2(facing) {
    const k = GAME_CONFIG.P2_KEYS;
    const inp = createEmptyInput();

    inp.up = this.isDown(k.UP);
    inp.down = this.isDown(k.DOWN);
    inp.left = this.isDown(k.LEFT);
    inp.right = this.isDown(k.RIGHT);

    inp.lightPunch = this.isDown(k.LIGHT_PUNCH) || this.isDown(k.ALT_LIGHT_PUNCH);
    inp.heavyPunch = this.isDown(k.HEAVY_PUNCH) || this.isDown(k.ALT_HEAVY_PUNCH);
    inp.lightKick = this.isDown(k.LIGHT_KICK) || this.isDown(k.ALT_LIGHT_KICK);
    inp.heavyKick = this.isDown(k.HEAVY_KICK) || this.isDown(k.ALT_HEAVY_KICK);
    inp.fireball = this.isDown(k.FIREBALL) || this.isDown(k.ALT_FIREBALL);
    inp.uppercut = this.isDown(k.UPPERCUT) || this.isDown(k.ALT_UPPERCUT);
    inp.super = this.isDown(k.SUPER);

    const justLP = this.justPressed(k.LIGHT_PUNCH) || this.justPressed(k.ALT_LIGHT_PUNCH);
    const justHP = this.justPressed(k.HEAVY_PUNCH) || this.justPressed(k.ALT_HEAVY_PUNCH);
    const justLK = this.justPressed(k.LIGHT_KICK) || this.justPressed(k.ALT_LIGHT_KICK);
    const justHK = this.justPressed(k.HEAVY_KICK) || this.justPressed(k.ALT_HEAVY_KICK);
    const justFB = this.justPressed(k.FIREBALL) || this.justPressed(k.ALT_FIREBALL);
    const justDP = this.justPressed(k.UPPERCUT) || this.justPressed(k.ALT_UPPERCUT);
    const justSP = this.justPressed(k.SUPER);

    this.recordDirection(this.p2History, inp.down, inp.left, inp.right, facing);
    const motionFireball = (justLP || justHP) && this.checkQCF(this.p2History);
    const motionUppercut = (justLP || justHP) && this.checkDP(this.p2History);

    inp.justUp = this.justPressed(k.UP);
    inp.justLightPunch = justLP;
    inp.justHeavyPunch = justHP;
    inp.justLightKick = justLK;
    inp.justHeavyKick = justHK;
    inp.justFireball = justFB || motionFireball;
    inp.justUppercut = justDP || motionUppercut;
    inp.justSuper = justSP;

    return inp;
  }

  recordDirection(history, down, left, right, facing) {
    const fwd = (facing === 1 && right) || (facing === -1 && left);
    const back = (facing === 1 && left) || (facing === -1 && right);

    let dir = 5; // Numpad 5 = neutral
    if (down && fwd) dir = 3;
    else if (down && back) dir = 1;
    else if (down) dir = 2;
    else if (fwd) dir = 6;
    else if (back) dir = 4;

    if (history.length === 0 || history[history.length - 1].dir !== dir) {
      history.push({ dir, tick: this.tick });
      if (history.length > MOTION_WINDOW_TICKS) history.shift();
    }
  }

  checkQCF(history) {
    // Looks for 2 -> 3 -> 6 (Down -> Down-Forward -> Forward) within the motion window
    const recent = history.filter(h => this.tick - h.tick < MOTION_WINDOW_TICKS).map(h => h.dir);
    return recent.join('').includes('236');
  }

  checkDP(history) {
    // Looks for 6 -> 2 -> 3 (Forward -> Down -> Down-Forward) within the motion window
    const recent = history.filter(h => this.tick - h.tick < MOTION_WINDOW_TICKS).map(h => h.dir);
    return recent.join('').includes('623');
  }
}
