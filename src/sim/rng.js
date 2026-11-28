// mulberry32 — small seeded PRNG (docs/NETCODE.md §3).
// The whole state is one 32-bit integer, so it is serializable and can live
// inside the sim snapshot (state.rng). Math.imul is exact integer math, so the
// output sequence is identical on every IEEE-754 platform.
// Sim-safe: no Phaser, no DOM, no clock.

// Pure step: takes the 32-bit state, returns { value, state }. Used by the sim
// so the RNG state can live inside the serializable MatchState (state.rng).
export function nextRandom(state) {
  state = (state + 0x6D2B79F5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { value: ((t ^ (t >>> 14)) >>> 0) / 4294967296, state };
}

// Closure convenience for non-simulated uses (tests, tooling).
export function createRNG(seed) {
  let state = seed >>> 0;

  const rng = () => {
    const r = nextRandom(state);
    state = r.state;
    return r.value;
  };

  rng.state = () => state;
  rng.setState = (s) => { state = s >>> 0; };
  return rng;
}
