import { INPUT_BITS } from '../sim/input.js';
import { GAME_CONFIG } from '../config.js';
import { loadMaps, mergeKeyMap } from './KeymapStore.js';

// Local device (keyboard / virtual pad) → 11-bit per-tick bitfields.
// Presentation-side source (docs/NETCODE.md §5): it owns the window listeners
// and samples ONCE PER SIM TICK into `bits`. Edge detection, the press buffer
// and motions are computed sim-side (sim/input.js), so a 60 Hz and a 144 Hz
// client produce the same bit stream for the same physical input.
//
// Key taps shorter than one tick are not lost: keydown latches the bit into
// `latchedBits`, which the next sample() ORs in (the sim sees a 1-tick pulse
// and turns it into an edge + buffered press).
export class LocalInputSource {
  // keyMap: GAME_CONFIG.P1_KEYS or P2_KEYS. opts.virtual: also read the
  // scene's virtual pad (P1 only). opts.hotkeys: handle KeyP/KeyR (P1 only,
  // so they don't fire twice when two sources are alive).
  // opts.extraKeyMaps: additional key maps whose codes ALSO drive the same
  // actions — the online guest gets GAME_CONFIG.P1_KEYS on top of P2_KEYS,
  // so player 2 can use the player 1 controls too.
  constructor(scene, keyMap, { virtual = false, hotkeys = false, extraKeyMaps = [] } = {}) {
    this.scene = scene;
    // Apply persisted remapping (controls menu) over the default key maps.
    // Falls back to reference identity when no explicit mapId is given.
    const maps = loadMaps();
    const resolve = (km) =>
      km === GAME_CONFIG.P1_KEYS ? mergeKeyMap(km, maps.P1)
      : km === GAME_CONFIG.P2_KEYS ? mergeKeyMap(km, maps.P2)
      : km;
    this.keyMap = resolve(keyMap);
    this.useVirtual = virtual;
    this.keyState = {};
    this.latchedBits = 0;

    // key code -> bit (primary + ALT_* fallbacks)
    this.codeToBit = {};
    const map = {
      UP: 'up', DOWN: 'down', LEFT: 'left', RIGHT: 'right',
      LIGHT_PUNCH: 'lightPunch', HEAVY_PUNCH: 'heavyPunch',
      LIGHT_KICK: 'lightKick', HEAVY_KICK: 'heavyKick',
      FIREBALL: 'fireball', UPPERCUT: 'uppercut', SUPER: 'super',
      ALT_LIGHT_PUNCH: 'lightPunch', ALT_HEAVY_PUNCH: 'heavyPunch',
      ALT_LIGHT_KICK: 'lightKick', ALT_HEAVY_KICK: 'heavyKick',
      ALT_FIREBALL: 'fireball', ALT_UPPERCUT: 'uppercut',
    };
    for (const km of [this.keyMap, ...extraKeyMaps.map(resolve)]) {
      for (const [mapKey, bitName] of Object.entries(map)) {
        if (km[mapKey]) this.codeToBit[km[mapKey]] = INPUT_BITS[bitName];
      }
    }

    // Virtual pad state (written by VirtualControls)
    this.virtualInput = {
      up: false, down: false, left: false, right: false,
      lightPunch: false, heavyPunch: false, lightKick: false, heavyKick: false,
      fireball: false, uppercut: false, super: false
    };

    this._onKeyDown = (e) => {
      // Prevent browser scrolling on space/arrows
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault();
      }
      this.keyState[e.code] = true;
      if (!e.repeat) {
        const bit = this.codeToBit[e.code];
        if (bit !== undefined) this.latchedBits |= bit;
      }

      if (hotkeys) {
        // Global hotkeys (KeyH is used by P2 as an alternate heavy kick, so debug uses KeyP)
        if (e.code === 'KeyP') {
          this.scene.debugOverlay?.toggle();
        } else if (e.code === 'KeyR') {
          this.scene.restartMatch?.();
        }
      }
    };

    this._onKeyUp = (e) => {
      this.keyState[e.code] = false;
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
  }

  // Sample the current input into an 11-bit integer. Called exactly once per
  // sim tick by the driver.
  sample() {
    let bits = this.latchedBits;
    this.latchedBits = 0;

    for (const [code, bit] of Object.entries(this.codeToBit)) {
      if (this.keyState[code]) bits |= bit;
    }

    if (this.useVirtual) {
      for (const [name, bit] of Object.entries(INPUT_BITS)) {
        if (this.virtualInput[name]) bits |= bit;
      }
    }

    return bits;
  }

  destroy() {
    if (this._onKeyDown) {
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      this._onKeyDown = null;
      this._onKeyUp = null;
    }
  }
}
