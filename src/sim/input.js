// Per-tick input bitfields + sim-side edge / press-buffer resolution
// (docs/NETCODE.md §5). The sim receives only 11-bit integers per tick; edges,
// the hitstop press buffer and motions are computed HERE, in ticks, so two
// peers fed the same bit stream produce the exact same input stream.
// Sim-safe: no Phaser, no DOM, no clock.

import { PRESS_BUFFER_TICKS } from './constants.js';
import { recordDirection, numpadDir, checkQCF, checkDP } from './motion.js';
import { createEmptyInput } from './fighter.js';

// Bit layout (pinned in docs/NETCODE.md §5)
export const INPUT_BITS = {
  up: 1 << 0,
  down: 1 << 1,
  left: 1 << 2,
  right: 1 << 3,
  lightPunch: 1 << 4,
  heavyPunch: 1 << 5,
  lightKick: 1 << 6,
  heavyKick: 1 << 7,
  fireball: 1 << 8,
  uppercut: 1 << 9,
  super: 1 << 10,
};

export const BUTTONS = Object.keys(INPUT_BITS); // held-button names

const justName = (name) => 'just' + name.charAt(0).toUpperCase() + name.slice(1);

// Encode an input-intent object (held flags and/or just* flags — used by both
// LocalInputSource with held+latched presses and AISource with just-pulses)
// into an 11-bit integer. Any truthy flag for a button sets its bit.
export function encodeInput(inp) {
  let bits = 0;
  for (const name of BUTTONS) {
    if (inp[name] || inp[justName(name)]) bits |= INPUT_BITS[name];
  }
  return bits;
}

// Held state of a bitfield (used by sources/tests).
export function heldFromBits(bits) {
  const held = {};
  for (const name of BUTTONS) held[name] = (bits & INPUT_BITS[name]) !== 0;
  return held;
}

// Per-fighter input state, part of MatchState (serializable — snapshotted).
export function createInputState() {
  return {
    prevBits: 0,     // bits of the previous tick (edge detection)
    pressTick: {},   // bit -> tick of its last edge (press buffer)
    dirHistory: [],  // [{ dir, tick }] numpad history for motions
  };
}

// Resolve one tick of raw bits into the fighter's input intents.
// just(b) = edge this tick, or a buffered press within PRESS_BUFFER_TICKS
// (this is what keeps presses made during hitstop alive).
export function resolveInput(m, idx, bits) {
  const st = m.inputs[idx];
  const f = m.fighters[idx];
  const inp = createEmptyInput();

  for (const name of BUTTONS) {
    const b = INPUT_BITS[name];
    inp[name] = (bits & b) !== 0;
    const edge = inp[name] && (st.prevBits & b) === 0;
    if (edge) st.pressTick[b] = m.tick;
    const buffered = st.pressTick[b] !== undefined && (m.tick - st.pressTick[b]) <= PRESS_BUFFER_TICKS;
    inp[justName(name)] = edge || buffered;
  }

  // Motions (QCF/DP) from the numpad history, in ticks. A punch press that
  // completes a motion triggers the corresponding special (as before).
  const dir = numpadDir(inp.down, inp.left, inp.right, f.facing);
  recordDirection(st, dir, m.tick);
  if (inp.justLightPunch || inp.justHeavyPunch) {
    if (checkQCF(st, m.tick)) inp.justFireball = true;
    if (checkDP(st, m.tick)) inp.justUppercut = true;
  }

  st.prevBits = bits;
  return inp;
}
