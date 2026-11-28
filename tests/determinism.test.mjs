// Determinism + purity tests for the extracted pure sim (docs/NETCODE.md §3/§9.2).
// Run with: npm test   (node --test "tests/*.test.mjs")
//
// The whole match is now driven headless through stepMatch() — the exact entry
// point online lockstep will use — and we assert: same seed + same inputs =>
// identical state hash and identical event stream, snapshot/restore fidelity,
// and that src/sim/** stays free of Phaser / DOM / clock / unseeded randomness.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

globalThis.window = { addEventListener() {}, removeEventListener() {} };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const { TICK_MS, TICK_RATE, MOTION_WINDOW_TICKS } = await import(`${SRC}/sim/constants.js`);
const { createRNG, nextRandom } = await import(`${SRC}/sim/rng.js`);
const { createMatchState, stepMatch, PHASE } = await import(`${SRC}/sim/match.js`);
const { hashState, snapshot, canonicalStringify, fnv1a } = await import(`${SRC}/sim/serialize.js`);
const { createEmptyInput } = await import(`${SRC}/sim/fighter.js`);
const { AIController } = await import(`${SRC}/systems/AIController.js`);
const { InputManager } = await import(`${SRC}/systems/InputManager.js`);

// ---------------------------------------------------------------- harness --

function rngSourceFor(m) {
  return {
    next: () => {
      const r = nextRandom(m.rng);
      m.rng = r.state;
      return r.value;
    }
  };
}

// Scripted per-tick P1 input (held + just-pressed flags, as a local input
// source would produce them).
function scriptP1(t) {
  const i = createEmptyInput();
  i.right = t < 120 || (t >= 153 && t < 165);
  i.down = t >= 150 && t < 156;
  if (t === 30) i.justLightPunch = true;
  if (t === 60) i.justHeavyPunch = true;
  if (t === 90) i.justFireball = true;
  if (t === 162) i.justLightPunch = true; // QCF+P equivalent (motion is source-side for now)
  if (t === 200) i.justUp = true;
  if (t === 205) i.justLightKick = true;
  i.left = t >= 260 && t < 320;
  if (t === 340) i.justUppercut = true;
  if (t === 400) i.justSuper = true;
  return i;
}

function scriptP2(t) {
  const i = createEmptyInput();
  i.left = (t % 120) < 60;
  if (t % 90 === 0) i.justHeavyKick = true;
  if (t % 200 === 100) i.justFireball = true;
  return i;
}

// Runs a full match headless. useAI: P2 driven by the real AIController (CPU mode).
function run(seed, ticks, { useAI = true, snapshotAt = -1 } = {}) {
  const m = createMatchState({ seed, p1CharId: 'dragon', p2CharId: 'phoenix', mode: useAI ? 'CPU' : 'PVP' });
  const ai = useAI ? new AIController(rngSourceFor(m)) : null;
  let snap = null;
  for (let t = 0; t < ticks; t++) {
    let p1 = createEmptyInput();
    let p2 = createEmptyInput();
    if (m.phase === PHASE.FIGHTING) {
      p1 = scriptP1(t);
      p2 = ai ? ai.update(TICK_MS, m) : scriptP2(t);
    }
    stepMatch(m, p1, p2);
    if (t + 1 === snapshotAt) snap = snapshot(m);
  }
  return { m, snap };
}

// ------------------------------------------------------------------ tests --

const SEED = 0xC0FFEE;
const TICKS = 10000; // 166 s of sim — matches the §10 verification gate scale

test('constants: fixed 60 Hz tick', () => {
  assert.equal(TICK_RATE, 60);
  assert.equal(TICK_MS, 1000 / 60);
});

test('determinism: same seed + inputs, two 10k-tick runs -> identical hash AND identical events', () => {
  const A = run(SEED, TICKS);
  const B = run(SEED, TICKS);
  assert.equal(hashState(A.m), hashState(B.m));
  assert.equal(canonicalStringify(A.m), canonicalStringify(B.m)); // events included
  assert.ok(A.m.events.some(e => e.t === 'hitSpark' || e.t === 'blockSpark'), 'combat produced hit events');
  assert.ok(A.m.events.some(e => e.t === 'anim'), 'anim events produced');
});

test('seed sensitivity: different seed -> different hash', () => {
  const A = run(SEED, TICKS);
  const E = run(SEED + 1, TICKS);
  assert.notEqual(hashState(E.m), hashState(A.m));
});

test('snapshot mid-match -> continuing from the clone gives the identical final state', () => {
  const A = run(SEED, TICKS);
  const { m, snap } = run(SEED, 5000, { snapshotAt: 5000 });
  assert.ok(snap, 'snapshot taken at tick 5000');
  // continue the ORIGINAL from its own snapshot object
  const resumed = snap; // structuredClone of plain data — the sim's own snapshot()
  const ai = new AIController(rngSourceFor(resumed));
  for (let t = 5000; t < TICKS; t++) {
    let p1 = createEmptyInput();
    let p2 = createEmptyInput();
    if (resumed.phase === PHASE.FIGHTING) {
      p1 = scriptP1(t);
      p2 = ai.update(TICK_MS, resumed);
    }
    stepMatch(resumed, p1, p2);
  }
  assert.equal(hashState(resumed), hashState(A.m));
  assert.ok(m.tick === 5000);
});

test('match state is fully serializable (structuredClone round-trip is lossless)', () => {
  const { m } = run(SEED, 600);
  const clone = snapshot(m);
  assert.equal(canonicalStringify(clone), canonicalStringify(m));
  assert.equal(hashState(clone), hashState(m));
});

test('rng: nextRandom is pure, same seed same sequence, state round-trips', () => {
  const r1 = createRNG(42), r2 = createRNG(42);
  assert.deepEqual([r1(), r1(), r1()], [r2(), r2(), r2()]);
  let s = 123;
  const a = nextRandom(s);
  const b = nextRandom(a.state);
  const c = nextRandom(s);
  assert.deepEqual(a, c); // purity: same input state -> same output
  assert.notEqual(a.state, b.state);
  const r3 = createRNG(1); r3();
  const r4 = createRNG(0); r4.setState(r3.state());
  assert.equal(r3(), r4());
});

test('sim purity: src/sim/** has no Phaser/DOM/clock/unseeded-random/banned math', () => {
  const simDir = join(SRC, 'sim');
  const files = readdirSync(simDir).filter(f => f.endsWith('.js'));
  assert.ok(files.length >= 5, `expected the sim modules, got ${files}`);
  const banned = [
    /import\s+[^;]*['"]phaser['"]/,
    /\bwindow\b/, /\bdocument\b/,
    /Date\.now\s*\(/, /performance\.now\s*\(/, /new\s+Date\s*\(/,
    /Math\.random\s*\(/, /Math\.pow\s*\(/,
    /Math\.(sin|cos|tan|sqrt|atan2?)\s*\(/,
    /setTimeout\s*\(/, /setInterval\s*\(/,
  ];
  for (const f of files) {
    let code = readFileSync(join(simDir, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    for (const re of banned) {
      assert.ok(!re.test(code), `src/sim/${f} contains banned pattern ${re}`);
    }
  }
});

test('sim purity: JSON is only used in serialize.js (not in the per-tick hot path)', () => {
  const simDir = join(SRC, 'sim');
  for (const f of readdirSync(simDir).filter(f => f.endsWith('.js'))) {
    if (f === 'serialize.js') continue;
    const code = readFileSync(join(simDir, f), 'utf8');
    assert.ok(!/JSON\.(parse|stringify)/.test(code), `src/sim/${f} uses JSON in the hot path`);
  }
});

test('serialize: canonicalStringify sorts keys, fnv1a is stable', () => {
  assert.equal(canonicalStringify({ b: 1, a: { d: 2, c: [3, 4] } }), '{"a":{"c":[3,4],"d":2},"b":1}');
  assert.equal(fnv1a('hello'), fnv1a('hello'));
  assert.notEqual(fnv1a('hello'), fnv1a('world'));
});

test('input manager: press during hitstop is buffered (tick-based), QCF motion detected in ticks', () => {
  const m = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  const im = new InputManager({}); // scene only used for KeyP/KeyR hotkeys

  // Tick 1: normal update, no keys
  im.update(TICK_MS, m, 'PVP');

  // Simulate a hitstop freeze starting now
  m.hitstopTicks = 10;

  // Press AND release KeyJ while frozen (edge would be lost without the buffer)
  im._onKeyDown({ code: 'KeyJ', repeat: false, preventDefault() {} });
  im._onKeyUp({ code: 'KeyJ' });
  let out = im.update(TICK_MS, m, 'PVP');
  assert.equal(out.p1.justLightPunch, true, 'buffered press during hitstop must register');

  // While frozen, the buffer survives; the FIRST unfrozen tick consumes it
  // (that is the hitstop-buffer behavior), then it is cleared for good.
  m.hitstopTicks = 3;
  out = im.update(TICK_MS, m, 'PVP');
  assert.equal(out.p1.justLightPunch, true, 'buffer still valid inside the window');
  m.hitstopTicks = 0;
  out = im.update(TICK_MS, m, 'PVP');
  assert.equal(out.p1.justLightPunch, true, 'first unfrozen tick consumes the buffered press');
  out = im.update(TICK_MS, m, 'PVP');
  assert.equal(out.p1.justLightPunch, false, 'buffer cleared after being consumed');

  // QCF: down (2), down-forward (3), forward (6), then punch -> fireball
  const seq = [
    { KeyS: true },              // down -> 2
    { KeyS: true, KeyD: true },   // down-forward -> 3
    { KeyS: false, KeyD: true },  // forward -> 6
  ];
  for (const keys of seq) {
    for (const [code, down] of Object.entries(keys)) {
      if (down && !im.keyState[code]) im._onKeyDown({ code, repeat: false, preventDefault() {} });
      if (!down && im.keyState[code]) im._onKeyUp({ code });
    }
    im.update(TICK_MS, m, 'PVP');
  }
  im._onKeyDown({ code: 'KeyJ', repeat: false, preventDefault() {} });
  out = im.update(TICK_MS, m, 'PVP');
  assert.equal(out.p1.justFireball, true, 'QCF + punch must trigger the fireball motion');
  im._onKeyUp({ code: 'KeyJ' });
  im._onKeyUp({ code: 'KeyD' });

  // Motion history is tick-based and capped at the window
  assert.ok(im.p1History.every(e => Number.isInteger(e.tick)));
  assert.ok(im.p1History.length <= MOTION_WINDOW_TICKS);

  im.destroy();
});
