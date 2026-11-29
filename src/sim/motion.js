// Motion (QCF/DP) detection in ticks, from the numpad direction history
// (docs/NETCODE.md §5). Sim-safe: pure data + integer logic.

import { MOTION_WINDOW_TICKS } from './constants.js';

// Numpad code from held directions + facing (5 = neutral).
export function numpadDir(down, left, right, facing) {
  const fwd = (facing === 1 && right) || (facing === -1 && left);
  const back = (facing === 1 && left) || (facing === -1 && right);

  if (down && fwd) return 3;
  if (down && back) return 1;
  if (down) return 2;
  if (fwd) return 6;
  if (back) return 4;
  return 5;
}

// Push a direction into the history (only on change), capped at the window.
export function recordDirection(st, dir, tick) {
  const h = st.dirHistory;
  if (h.length === 0 || h[h.length - 1].dir !== dir) {
    h.push({ dir, tick });
    if (h.length > MOTION_WINDOW_TICKS) h.shift();
  }
}

// True subsequence match (docs/NETCODE.md §5): the sequence must appear in
// order within the window, but other recorded directions (e.g. a neutral 5
// between two steps of the motion) may sit in between. A plain substring
// match on the change-only history breaks real executions where the player
// releases one direction before pressing the next.
function windowedDirs(st, tick) {
  return st.dirHistory.filter(h => tick - h.tick < MOTION_WINDOW_TICKS).map(h => h.dir);
}

function matchesSubsequence(dirs, seq) {
  let i = 0;
  for (const d of dirs) {
    if (d === seq[i]) i++;
    if (i === seq.length) return true;
  }
  return false;
}

// The last non-neutral direction in the window. This is what disambiguates
// QCF from DP: ending on 6 (forward) is a fireball motion, ending on 3
// (down-forward) is an uppercut — even if the history contains both orders.
function lastNonNeutral(dirs) {
  for (let i = dirs.length - 1; i >= 0; i--) {
    if (dirs[i] !== 5) return dirs[i];
  }
  return 5;
}

function motionMatch(st, tick, seq) {
  const dirs = windowedDirs(st, tick);
  return matchesSubsequence(dirs, seq) && lastNonNeutral(dirs) === seq[seq.length - 1];
}

// QCF: 2 -> 3 -> 6 (Down, Down-Forward, Forward)
export function checkQCF(st, tick) {
  return motionMatch(st, tick, [2, 3, 6]);
}

// DP: 6 -> 2 -> 3 (Forward, Down, Down-Forward)
export function checkDP(st, tick) {
  return motionMatch(st, tick, [6, 2, 3]);
}
