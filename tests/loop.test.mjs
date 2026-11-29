// Tests for the fixed-tick LocalLoop driver (docs/NETCODE.md §9.4).
// Run with: npm test
//
// The headline property: the sim state after N ticks is IDENTICAL no matter
// what real-time frame deltas drove the loop (60 Hz vs 144 Hz vs jitter),
// because inputs are sampled once per sim tick and every step is exactly
// TICK_MS. That is what makes lockstep netcode possible.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const { TICK_MS } = await import(`${SRC}/sim/constants.js`);
const { createMatchState, PHASE } = await import(`${SRC}/sim/match.js`);
const { LocalLoop } = await import(`${SRC}/sim/loop.js`);
const { hashState } = await import(`${SRC}/sim/serialize.js`);
const { encodeInput } = await import(`${SRC}/sim/input.js`);
const { createEmptyInput } = await import(`${SRC}/sim/fighter.js`);
const { AISource } = await import(`${SRC}/ai/AISource.js`);

// Deterministic per-tick input script for P1 (keyed off the sim tick, so it is
// independent of the frame pattern driving the loop).
function scriptP1(t) {
  const i = createEmptyInput();
  i.right = t < 100;
  if (t === 40) i.justLightPunch = true;
  if (t === 70) i.justHeavyKick = true;
  if (t === 120) i.justFireball = true;
  i.down = t >= 140 && t < 146;
  i.right = (t >= 143 && t < 155) || t < 100;
  if (t === 152) i.justLightPunch = true; // QCF+P
  if (t === 200) i.justUp = true;
  if (t === 205) i.justLightKick = true;
  i.left = t >= 260 && t < 300;
  if (t === 330) i.justUppercut = true;
  return i;
}

// Drive a match through a LocalLoop with a given frame-delta pattern until the
// sim has run `targetTicks` ticks. P2 is the real AISource (seeded by the match).
function runWithDeltas(seed, targetTicks, deltaPattern) {
  const m = createMatchState({ seed, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'CPU' });
  const ai = new AISource();
  let drained = 0;
  const loop = new LocalLoop(m, (mm) => [encodeInput(scriptP1(mm.tick)), ai.sample(mm)], {
    onTick: (mm) => { drained += mm.events.length; mm.events.length = 0; }
  });
  let frame = 0;
  while (m.tick < targetTicks) {
    // finish exactly on the target tick (stepOnce) so different frame patterns
    // don't overshoot by different amounts
    if (targetTicks - m.tick < loop.maxStepsPerFrame) loop.stepOnce();
    else loop.update(deltaPattern(frame++));
  }
  return { m, hash: hashState(m), drained };
}

const TARGET = 1200;

test('frame-rate independence: 60 Hz vs 144 Hz vs jittered deltas -> identical hash', () => {
  const at60 = runWithDeltas(0xC0FFEE, TARGET, () => 1000 / 60);          // 60 Hz display
  const at144 = runWithDeltas(0xC0FFEE, TARGET, () => 1000 / 144);        // 144 Hz display
  const jitter = [8.3, 25.1, 12.7, 16.6, 9.4, 33.2, 11.1, 14.9];          // irregular frames
  const jittered = runWithDeltas(0xC0FFEE, TARGET, (f) => jitter[f % jitter.length]);

  assert.equal(at144.hash, at60.hash, '144 Hz must produce the same state as 60 Hz');
  assert.equal(jittered.hash, at60.hash, 'jittered frames must produce the same state as 60 Hz');
  assert.equal(at60.m.tick, TARGET);
  assert.ok(at60.drained > 0, 'onTick drained sim events every tick');
});

test('accumulator: ~1 step per 60 Hz frame, 2 steps per 30 fps frame, capped on stalls', () => {
  const m = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  const loop = new LocalLoop(m, () => [0, 0]);

  assert.equal(loop.update(1000 / 60), 1, 'one 16.67 ms frame -> one tick');
  assert.equal(loop.update(1000 / 30), 2, 'one 33.3 ms frame -> two ticks');
  assert.equal(loop.update(5), 0, 'small frame accumulates without stepping');
  assert.equal(loop.update(500), 6, 'huge stall is clamped and capped at maxStepsPerFrame');
  assert.equal(loop.accum, 0, 'backlog dropped after a heavy stall');

  // Steady state: 144 Hz frames step 0 or 1 tick, averaging exactly 60/s
  const m2 = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  const loop2 = new LocalLoop(m2, () => [0, 0]);
  let steps = 0;
  for (let f = 0; f < 1440; f++) steps += loop2.update(1000 / 144); // 10 s at 144 Hz
  assert.ok(Math.abs(steps - 600) <= 1, `10 s at 144 Hz must run ~600 ticks (got ${steps})`);
});

test('loop only steps in whole ticks: sim dt is always exactly TICK_MS', () => {
  const m = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  const seen = [];
  const loop = new LocalLoop(m, () => [0, 0], {
    onTick: (mm) => seen.push(mm.tick)
  });
  for (let f = 0; f < 100; f++) loop.update(1000 / 144);
  // ticks are consecutive integers starting at 1 — no partial steps possible
  assert.deepEqual(seen, seen.map((_, i) => i + 1));
});

test('loop integrates with the match flow: rounds progress identically under any frame pattern', () => {
  const a = runWithDeltas(42, 3000, () => 1000 / 60);
  const b = runWithDeltas(42, 3000, (f) => (f % 3 === 0 ? 50 : 0.1)); // bursty pattern
  assert.equal(a.hash, b.hash);
  assert.equal(a.m.round, b.m.round);
  assert.deepEqual(a.m.wins, b.m.wins);
});
