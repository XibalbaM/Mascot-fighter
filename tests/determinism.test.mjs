// Determinism + input-model tests for the pure sim (docs/NETCODE.md §3/§5/§9.3).
// Run with: npm test   (node --test "tests/*.test.mjs")
//
// The whole match is driven headless through stepMatch(m, p1Bits, p2Bits) —
// the exact entry point online lockstep will use — and the input model is
// tested at the bitfield level: codec round-trip, sim-side edges, press
// buffer (PRESS_BUFFER_TICKS), QCF/DP motions in ticks.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const { TICK_MS, TICK_RATE, PRESS_BUFFER_TICKS, MOTION_WINDOW_TICKS } = await import(`${SRC}/sim/constants.js`);
const { createRNG, nextRandom } = await import(`${SRC}/sim/rng.js`);
const { createMatchState, stepMatch, startRound, restartMatch, PHASE } = await import(`${SRC}/sim/match.js`);
const { hashState, snapshot, canonicalStringify, fnv1a } = await import(`${SRC}/sim/serialize.js`);
const { createFighterState, createEmptyInput } = await import(`${SRC}/sim/fighter.js`);
const { INPUT_BITS, BUTTONS, encodeInput, heldFromBits, createInputState, resolveInput } = await import(`${SRC}/sim/input.js`);
const { AISource } = await import(`${SRC}/ai/AISource.js`);

// ---------------------------------------------------------------- harness --

// Scripted per-tick P1 intents (held and/or just flags; encodeInput maps both
// to bits, exactly like a LocalInputSource or AISource would).
function scriptP1(t) {
  const i = createEmptyInput();
  i.right = t < 120 || (t >= 153 && t < 165);
  i.down = t >= 150 && t < 156;
  if (t === 30) i.justLightPunch = true;
  if (t === 60) i.justHeavyPunch = true;
  if (t === 90) i.justFireball = true;
  if (t === 162) i.justLightPunch = true;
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

// Runs a match headless through the bitfield interface.
function run(seed, ticks, { useAI = true, snapshotAt = -1 } = {}) {
  const m = createMatchState({ seed, p1CharId: 'dragon', p2CharId: 'phoenix', mode: useAI ? 'CPU' : 'PVP' });
  const ai = useAI ? new AISource() : null;
  let snap = null;
  for (let t = 0; t < ticks; t++) {
    let b1 = 0, b2 = 0;
    if (m.phase === PHASE.FIGHTING) {
      b1 = encodeInput(scriptP1(t));
      b2 = ai ? ai.sample(m) : encodeInput(scriptP2(t));
    }
    stepMatch(m, b1, b2);
    if (t + 1 === snapshotAt) snap = snapshot(m);
  }
  return { m, snap, ai };
}

// Minimal match-like object for resolveInput unit tests.
function fakeMatch() {
  return {
    tick: 0,
    inputs: [createInputState(), createInputState()],
    fighters: [createFighterState('dragon', 0, 450, 1, true, 0), createFighterState('phoenix', 0, 450, -1, false, 1)],
  };
}

// ------------------------------------------------------------------ tests --

const SEED = 0xC0FFEE;
const TICKS = 10000; // 166 s of sim — matches the §10 verification gate scale
const B = INPUT_BITS;

test('constants: fixed 60 Hz tick + pinned input constants', () => {
  assert.equal(TICK_RATE, 60);
  assert.equal(TICK_MS, 1000 / 60);
  assert.equal(PRESS_BUFFER_TICKS, 3);
  assert.equal(MOTION_WINDOW_TICKS, 24);
  assert.equal(BUTTONS.length, 11);
  assert.equal(B.super, 1 << 10);
});

test('codec: encodeInput/heldFromBits round-trip (held and just flags set bits)', () => {
  const inp = createEmptyInput();
  inp.right = true;
  inp.justLightPunch = true;
  const bits = encodeInput(inp);
  assert.equal(bits, B.right | B.lightPunch);
  const held = heldFromBits(bits);
  assert.equal(held.right, true);
  assert.equal(held.lightPunch, true); // bit set regardless of held/just origin
  assert.equal(held.up, false);
  assert.equal(encodeInput(createEmptyInput()), 0);
});

test('edges are computed sim-side from bits (edge tick only, then buffer window)', () => {
  const m = fakeMatch();
  m.tick = 10;
  let inp = resolveInput(m, 0, B.lightPunch);
  assert.equal(inp.justLightPunch, true, 'edge on the press tick');
  assert.equal(inp.lightPunch, true);

  m.tick = 11;
  inp = resolveInput(m, 0, 0); // released next tick
  assert.equal(inp.justLightPunch, true, `buffered within PRESS_BUFFER_TICKS (${PRESS_BUFFER_TICKS})`);

  m.tick = 10 + PRESS_BUFFER_TICKS;
  inp = resolveInput(m, 0, 0);
  assert.equal(inp.justLightPunch, true, 'still valid at the edge of the window');

  m.tick = 10 + PRESS_BUFFER_TICKS + 1;
  inp = resolveInput(m, 0, 0);
  assert.equal(inp.justLightPunch, false, 'buffer expired');

  // Holding a button does not re-trigger after the window
  m.tick = 100;
  resolveInput(m, 0, B.lightPunch);
  m.tick = 100 + PRESS_BUFFER_TICKS + 1;
  inp = resolveInput(m, 0, B.lightPunch);
  assert.equal(inp.justLightPunch, false, 'held button is not a new press');
  assert.equal(inp.lightPunch, true);
});

test('press during hitstop survives via the tick buffer (integration through stepMatch)', () => {
  // Fresh match, both fighters idle; reach FIGHTING, then freeze with hitstop.
  const m = createMatchState({ seed: SEED, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  for (let t = 0; t < 70; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.FIGHTING);
  assert.equal(m.fighters[0].state, 'IDLE');

  m.hitstopTicks = 2; // two frozen ticks
  const pressAt = m.tick + 1; // press on the FIRST frozen tick (stepMatch increments tick first)
  let sawAttack = false;
  for (let t = 0; t < 8; t++) {
    const bits = (m.tick + 1 === pressAt) ? B.lightPunch : 0;
    stepMatch(m, bits, 0);
    if (m.fighters[0].state === 'ATTACK') sawAttack = true;
  }
  assert.ok(sawAttack, 'buffered press during hitstop started an attack after the freeze');

  // resolveInput-level precision: press at tick 50 stays "just" through the window
  const m2 = fakeMatch();
  m2.tick = 50;
  resolveInput(m2, 0, B.heavyPunch); // press at tick 50
  m2.tick = 51; let i2 = resolveInput(m2, 0, 0);
  assert.equal(i2.justHeavyPunch, true);
  m2.tick = 52; i2 = resolveInput(m2, 0, 0);
  assert.equal(i2.justHeavyPunch, true, 'still buffered at tick 52 (freeze tick)');
  m2.tick = 54; i2 = resolveInput(m2, 0, 0);
  assert.equal(i2.justHeavyPunch, false, 'expired after PRESS_BUFFER_TICKS');
});

test('motions are computed sim-side in ticks: QCF -> fireball, DP -> uppercut', () => {
  const m = fakeMatch(); // p1 faces right (facing=1): right = forward
  // QCF: down(2) -> down-fwd(3) -> fwd(6) -> + LP
  m.tick = 100; resolveInput(m, 0, B.down);
  m.tick = 101; resolveInput(m, 0, B.down | B.right);
  m.tick = 102; resolveInput(m, 0, B.right);
  m.tick = 103;
  const inp = resolveInput(m, 0, B.right | B.lightPunch);
  assert.equal(inp.justFireball, true, 'QCF + punch triggers fireball');
  assert.ok(m.inputs[0].dirHistory.every(e => Number.isInteger(e.tick)));
  assert.ok(m.inputs[0].dirHistory.length <= MOTION_WINDOW_TICKS);

  // DP: fwd(6) -> down(2) -> down-fwd(3) -> + HP
  const m2 = fakeMatch();
  m2.tick = 200; resolveInput(m2, 0, B.right);
  m2.tick = 201; resolveInput(m2, 0, B.down);
  m2.tick = 202; resolveInput(m2, 0, B.down | B.right);
  m2.tick = 203;
  const inp2 = resolveInput(m2, 0, B.down | B.right | B.heavyPunch);
  assert.equal(inp2.justUppercut, true, 'DP + punch triggers uppercut');

  // Raw fireball button still works without a motion
  const m3 = fakeMatch();
  m3.tick = 300;
  const inp3 = resolveInput(m3, 0, B.fireball);
  assert.equal(inp3.justFireball, true);
});

test('motions are a SUBSEQUENCE match: neutral gaps between steps do not break them (regression)', () => {
  // Real executions release one direction before pressing the next, which
  // records a neutral (5) between the steps: 6,5,2,5,3 must still be a DP.
  const m = fakeMatch();
  m.tick = 100; resolveInput(m, 0, B.right);            // 6
  m.tick = 101; resolveInput(m, 0, 0);                  // 5
  m.tick = 102; resolveInput(m, 0, B.down);             // 2
  m.tick = 103; resolveInput(m, 0, 0);                  // 5
  m.tick = 104; resolveInput(m, 0, B.down | B.right);   // 3
  m.tick = 105;
  const inp = resolveInput(m, 0, B.lightPunch);
  assert.equal(inp.justUppercut, true, 'DP with neutral gaps must trigger uppercut');

  const m2 = fakeMatch();
  m2.tick = 200; resolveInput(m2, 0, B.down);            // 2
  m2.tick = 201; resolveInput(m2, 0, 0);                 // 5
  m2.tick = 202; resolveInput(m2, 0, B.down | B.right);  // 3
  m2.tick = 203; resolveInput(m2, 0, B.right);           // 6
  m2.tick = 204;
  const inp2 = resolveInput(m2, 0, B.lightPunch);
  assert.equal(inp2.justFireball, true, 'QCF with neutral gaps must trigger fireball');
});

test('motion disambiguation: the last non-neutral direction decides QCF vs DP', () => {
  // 6,5,2,3,6 then punch: history contains both orders as subsequences, but
  // the last non-neutral direction is 6 (forward) -> QCF, not DP.
  const m = fakeMatch();
  m.tick = 100; resolveInput(m, 0, B.right);            // 6
  m.tick = 101; resolveInput(m, 0, 0);                  // 5
  m.tick = 102; resolveInput(m, 0, B.down);             // 2
  m.tick = 103; resolveInput(m, 0, B.down | B.right);   // 3
  m.tick = 104; resolveInput(m, 0, B.right);            // 6
  m.tick = 105;
  const inp = resolveInput(m, 0, B.lightPunch);
  assert.equal(inp.justFireball, true, 'ending on forward = QCF');
  assert.equal(inp.justUppercut, false, 'must not also fire DP');

  // Same steps but ending on down-forward (3) -> DP, not QCF
  const m2 = fakeMatch();
  m2.tick = 200; resolveInput(m2, 0, B.right);           // 6
  m2.tick = 201; resolveInput(m2, 0, B.down);            // 2
  m2.tick = 202; resolveInput(m2, 0, B.down | B.right);  // 3
  m2.tick = 203;
  const inp2 = resolveInput(m2, 0, B.down | B.right | B.lightPunch); // punch while still on 3
  assert.equal(inp2.justUppercut, true, 'ending on down-forward = DP');
  assert.equal(inp2.justFireball, false, 'must not also fire QCF');
});

test('no input carryover across rounds: key held through a round transition is not a fresh press', () => {
  const m = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  for (let t = 0; t < 70; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.FIGHTING);

  // Simulate a new round starting; the player keeps holding O the whole time
  startRound(m);
  assert.equal(m.phase, PHASE.INTRO);
  let sawFireballEdge = false;
  for (let t = 0; t < 200; t++) {
    stepMatch(m, B.fireball, 0); // O held through INTRO and into FIGHTING
    if (m.phase === PHASE.FIGHTING && m.fighters[0].input.justFireball) sawFireballEdge = true;
  }
  assert.equal(sawFireballEdge, false, 'held O through the round screen must not fire a Hadouken');
  assert.equal(m.fighters[0].currentAttack?.name, undefined, 'no attack started from the held key');

  // But a press in the last PRESS_BUFFER_TICKS of the transition MAY buffer (by design)
  const m2 = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  startRound(m2);
  let bufferedFired = false;
  for (let t = 0; t < 200; t++) {
    // press O only during the final 2 ticks of INTRO
    const bits = (m2.phase === PHASE.INTRO && m2.phaseEndTick - m2.tick <= 2) ? B.fireball : 0;
    stepMatch(m2, bits, 0);
    if (m2.phase === PHASE.FIGHTING && m2.fighters[0].currentAttack?.name === 'HADOUKEN') bufferedFired = true;
  }
  assert.ok(bufferedFired, 'a press within the buffer window at FIGHT! may fire (by design)');
});

test('round points sync to fighters (HUD win dots) and reset on match restart', () => {
  const m = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  for (let t = 0; t < 70; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.FIGHTING);

  // Stage a KO: p2 at 1 HP right in front of p1, p1 throws a heavy punch
  m.fighters[1].x = m.fighters[0].x + 75;
  m.fighters[1].health = 1;
  for (let t = 0; t < 120 && m.phase === PHASE.FIGHTING; t++) {
    stepMatch(m, t === 0 ? B.heavyPunch : 0, 0);
  }
  assert.equal(m.phase, PHASE.KO, 'p2 should be KO\'d');
  assert.equal(m.wins[0], 1, 'match wins recorded');
  assert.equal(m.fighters[0].wins, 1, 'fighter wins synced (HUD reads this)');

  // Play through to the next round: wins persist
  for (let t = 0; t < 300 && m.phase !== PHASE.FIGHTING; t++) stepMatch(m, 0, 0);
  assert.equal(m.round, 2);
  assert.equal(m.fighters[0].wins, 1, 'wins persist across rounds');

  restartMatch(m);
  assert.deepEqual(m.wins, [0, 0]);
  assert.equal(m.fighters[0].wins, 0, 'fighter wins reset on match restart');
  assert.equal(m.fighters[1].wins, 0);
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
  const A = run(SEED, TICKS, { useAI: false }); // PVP scripted: match state alone is the full state
  const { snap } = run(SEED, 5000, { useAI: false, snapshotAt: 5000 });
  assert.ok(snap, 'snapshot taken at tick 5000');
  const resumed = snap; // structuredClone of plain data — the sim's own snapshot()
  for (let t = 5000; t < TICKS; t++) {
    let b1 = 0, b2 = 0;
    if (resumed.phase === PHASE.FIGHTING) {
      b1 = encodeInput(scriptP1(t));
      b2 = encodeInput(scriptP2(t));
    }
    stepMatch(resumed, b1, b2);
  }
  assert.equal(hashState(resumed), hashState(A.m));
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
  const c = nextRandom(s);
  assert.deepEqual(a, c); // purity: same input state -> same output
  assert.notEqual(a.state, nextRandom(a.state).state);
  const r3 = createRNG(1); r3();
  const r4 = createRNG(0); r4.setState(r3.state());
  assert.equal(r3(), r4());
});

test('sim purity: src/sim/** has no Phaser/DOM/clock/unseeded-random/banned math/layering leaks', () => {
  const simDir = join(SRC, 'sim');
  const files = readdirSync(simDir).filter(f => f.endsWith('.js'));
  assert.ok(files.length >= 7, `expected the sim modules, got ${files}`);
  const banned = [
    /import\s+[^;]*['"]phaser['"]/,
    /\bwindow\b/, /\bdocument\b/,
    /Date\.now\s*\(/, /performance\.now\s*\(/, /new\s+Date\s*\(/,
    /Math\.random\s*\(/, /Math\.pow\s*\(/,
    /Math\.(sin|cos|tan|sqrt|atan2?)\s*\(/,
    /setTimeout\s*\(/, /setInterval\s*\(/,
    // layering: the sim may only import sim/, config.js, data/
    /from\s+['"]\.\.\/(input|ai|view|scenes|ui|systems|entities|audio|gfx)\//,
  ];
  for (const f of files) {
    const code = readFileSync(join(simDir, f), 'utf8')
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
