// NetLoop lockstep tests over a loopback fake peer (docs/NETCODE.md §9.7:
// "develop against a loopback fake peer first"). Run with: npm test
//
// Two NetLoops connected by an in-memory channel (synchronous delivery, no
// WebRTC): lockstep determinism, input delay, checksum comparison, desync
// detection, disconnect/idle-timeout, rematch, and protocol garbage handling.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const { NetLoop } = await import(`${SRC}/net/NetLoop.js`);
const { encodeInput } = await import(`${SRC}/sim/input.js`);
const { createEmptyInput } = await import(`${SRC}/sim/fighter.js`);
const { hashState } = await import(`${SRC}/sim/serialize.js`);
const { decodeMessage } = await import(`${SRC}/net/protocol.js`);
const { INPUT_DELAY_TICKS, CHECKSUM_INTERVAL_TICKS, TICK_MS } = await import(`${SRC}/sim/constants.js`);

// In-memory channel pair with synchronous delivery.
class LoopbackChannel {
  constructor() {
    this.other = null;
    this.onmessage = null;
    this.onopen = null;
    this.onclose = null;
    this.open = true;
    this.log = []; // encoded strings sent through this end
  }
  pair(other) {
    this.other = other;
    other.other = this;
    this.onopen?.();
    other.onopen?.();
  }
  send(str) {
    this.log.push(str);
    if (this.open && this.other && this.other.open) this.other.onmessage?.(str);
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.onclose?.();
    const o = this.other;
    if (o && o.open) {
      o.open = false;
      o.onclose?.();
    }
  }
  sentTypes() {
    return this.log.map(s => decodeMessage(s, 'peer').t);
  }
}

// Scripted per-tick local input source.
function scriptedSource(script) {
  return { sample: (m) => encodeInput(script(m.tick)) };
}

function scriptA(t) {
  const i = createEmptyInput();
  i.right = t % 200 < 100;
  if (t % 50 === 10) i.justLightPunch = true;
  if (t % 90 === 30) i.justFireball = true;
  return i;
}
function scriptB(t) {
  const i = createEmptyInput();
  i.left = t % 160 < 80;
  if (t % 70 === 20) i.justHeavyKick = true;
  return i;
}

function makePair(seed = 0xBEEF) {
  const events = { a: { desync: null, left: 0 }, b: { desync: null, left: 0 } };
  const ca = new LoopbackChannel();
  const cb = new LoopbackChannel();
  const a = new NetLoop({
    channel: ca, isHost: true, seed, p1CharId: 'dragon', p2CharId: 'phoenix',
    localSource: scriptedSource(scriptA),
    onDesync: (tick, l, r) => { events.a.desync = { tick, l, r }; },
    onPeerLeft: () => { events.a.left++; },
  });
  const b = new NetLoop({
    channel: cb, isHost: false,
    localSource: scriptedSource(scriptB),
    onDesync: (tick, l, r) => { events.b.desync = { tick, l, r }; },
    onPeerLeft: () => { events.b.left++; },
  });
  ca.pair(cb);
  return { a, b, ca, cb, events };
}

function drive(a, b, updates, delta = TICK_MS) {
  for (let i = 0; i < updates; i++) { a.update(delta); b.update(delta); }
}

test('hello handshake: host creates the match and sends hello; guest builds it from hello (seed/chars)', () => {
  const { a, b } = makePair(12345);
  assert.ok(a.match, 'host has a match immediately after channel open');
  assert.ok(b.match, 'guest built its match from hello');
  assert.equal(b.match.rng, 12345, 'guest uses the host seed');
  assert.equal(b.match.fighters[0].charId, 'dragon');
  assert.equal(b.match.fighters[1].charId, 'phoenix');
  assert.equal(b.match.mode, 'online');
  assert.equal(a.localPlayerIndex, 0);
  assert.equal(b.localPlayerIndex, 1);
});

test('lockstep determinism: 600 ticks, both sides identical hash, checksums compared, no desync', () => {
  const { a, b, ca, cb, events } = makePair();
  drive(a, b, 600);
  assert.equal(a.match.tick, 600);
  assert.equal(b.match.tick, 600);
  assert.equal(hashState(a.match), hashState(b.match), 'identical state hash after 600 lockstep ticks');
  assert.equal(events.a.desync, null);
  assert.equal(events.b.desync, null);
  // checksums were sent every 60 ticks and inputs every tick
  assert.ok(ca.sentTypes().filter(t => t === 'checksum').length >= 10, 'checksums sent');
  assert.ok(ca.sentTypes().filter(t => t === 'input').length >= 600);
  assert.ok(cb.sentTypes().includes('hello') === false, 'guest does not send hello');
  assert.ok(ca.sentTypes().includes('hello'));
});

test('input delay: the input sent while stepping tick T is tagged T + INPUT_DELAY_TICKS', () => {
  assert.equal(INPUT_DELAY_TICKS, 2);
  const { a, b, ca } = makePair();
  const inputMsgs = () => ca.log.map(s => decodeMessage(s, 'peer')).filter(m => m.t === 'input');
  assert.deepEqual(inputMsgs().map(m => m.tick), [1, 2], 'prefill covers ticks 1..INPUT_DELAY_TICKS');
  drive(a, b, 2); // a steps ticks 1 and 2
  assert.deepEqual(inputMsgs().map(m => m.tick), [1, 2, 3, 4], 'stepping tick T sends input for T+2');
  // the bits tagged tick 3 were sampled while the sim was at tick 0 (2 ticks of delay)
  assert.equal(inputMsgs()[2].bits, encodeInput(scriptA(0)));
});

test('desync detection: tampering one side trips onDesync at the next checksum tick and stops the loop', () => {
  const { a, b, events } = makePair();
  drive(a, b, 100);
  b.match.fighters[0].x += 0.5; // tamper: hash will differ from tick 120 on
  drive(a, b, 40); // cross the tick-120 checksum
  assert.ok(events.a.desync, 'host detected the desync');
  assert.ok(events.b.desync, 'guest detected the desync');
  assert.equal(events.a.desync.tick, CHECKSUM_INTERVAL_TICKS * 2);
  assert.notEqual(events.a.desync.l, events.a.desync.r);
  assert.equal(a.update(TICK_MS), 0, 'desynced loop stops stepping');
  assert.equal(b.update(TICK_MS), 0);
});

test('disconnect: channel close -> onPeerLeft and the loop stops', () => {
  const { a, b, ca, events } = makePair();
  drive(a, b, 30);
  ca.close();
  assert.equal(events.a.left, 1);
  assert.equal(events.b.left, 1, 'the other end is notified too');
  assert.equal(a.update(TICK_MS), 0);
  assert.equal(b.update(TICK_MS), 0);
});

test('idle timeout: no remote input for > 5 s -> treated as disconnect', () => {
  const c = new LoopbackChannel(); // never paired: sends go nowhere
  let left = 0;
  const a = new NetLoop({
    channel: c, isHost: true, seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix',
    localSource: scriptedSource(() => createEmptyInput()),
    onPeerLeft: () => { left++; },
  });
  c.onopen?.(); // host starts its match
  for (let i = 0; i < 60 && left === 0; i++) a.update(100); // 6 s of real time, no remote
  assert.equal(left, 1, 'idle timeout fired');
  assert.equal(a.update(100), 0);
});

test('rematch: when both sides ask, the sim resets with the same seed and stays in sync', () => {
  const { a, b, events } = makePair(777);
  drive(a, b, 150);
  const hashBefore = hashState(a.match);
  a.requestRematch();
  drive(a, b, 5); // rematch messages cross; the reset fires on the next step
  assert.ok(a.match.tick < 10, `sim restarted (tick ${a.match.tick})`);
  assert.equal(a.match.round, 1);
  assert.deepEqual(a.match.wins, [0, 0]);
  drive(a, b, 130);
  // the two sides may sit up to INPUT_DELAY_TICKS apart (that is the point of
  // lockstep); what must hold is identical state at the SAME tick:
  assert.ok(Math.abs(a.match.tick - b.match.tick) <= INPUT_DELAY_TICKS, `ticks ${a.match.tick} vs ${b.match.tick} within the delay window`);
  for (const t of [60, 120]) {
    assert.ok(a.localHashes.has(t) && b.localHashes.has(t), `both reached checksum tick ${t}`);
    assert.equal(a.localHashes.get(t), b.localHashes.get(t), `identical hash at tick ${t} after rematch`);
  }
  assert.equal(a.match.round, 1);
  assert.deepEqual(a.match.wins, [0, 0]);
  assert.ok(a.match.tick < 150, 'state actually reset (tick restarted)');
  assert.notEqual(hashBefore, a.localHashes.get(60), 'new match diverges from the old one');
  assert.equal(events.a.desync, null);
  assert.equal(events.b.desync, null);
});

test('ping/pong: ping every 120 ticks is answered with pong', () => {
  const { a, b, ca, cb } = makePair();
  drive(a, b, 130);
  assert.ok(ca.sentTypes().includes('ping'), 'host pinged');
  assert.ok(cb.sentTypes().includes('pong'), 'guest ponged');
});

test('garbage on the channel closes the connection (protocol validation)', () => {
  const { a, b, cb, events } = makePair();
  drive(a, b, 10);
  cb.other.onmessage?.('this is not json');
  assert.equal(events.a.left, 1, 'host closed on invalid message');
});

// Channel with one-way latency (setTimeout delivery) to simulate network RTT.
class LatencyChannel {
  constructor(delayMs) {
    this.delay = delayMs;
    this.other = null;
    this.onmessage = null;
    this.onopen = null;
    this.onclose = null;
    this.open = true;
  }
  pair(o) {
    this.other = o;
    o.other = this;
    queueMicrotask(() => { this.onopen?.(); o.onopen?.(); });
  }
  send(str) {
    const o = this.other;
    if (!o) return;
    setTimeout(() => { if (this.open && o.open) o.onmessage?.(str); }, this.delay);
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.onclose?.();
    const o = this.other;
    if (o && o.open) { o.open = false; setTimeout(() => o.onclose?.(), this.delay); }
  }
}

test('50 ms RTT: lockstep stays in sync with INPUT_DELAY_TICKS=2 (the delay covers the RTT)', { timeout: 20000 }, async () => {
  // 25 ms one-way = 50 ms RTT, the §10 gate scenario
  const ca = new LatencyChannel(25);
  const cb = new LatencyChannel(25);
  const events = { desync: 0 };
  const a = new NetLoop({
    channel: ca, isHost: true, seed: 31337, p1CharId: 'dragon', p2CharId: 'phoenix',
    localSource: scriptedSource(scriptA),
    onDesync: () => { events.desync++; },
  });
  const b = new NetLoop({
    channel: cb, isHost: false,
    localSource: scriptedSource(scriptB),
    onDesync: () => { events.desync++; },
  });
  ca.pair(cb);
  await new Promise(r => setTimeout(r, 0));

  // Drive with REAL elapsed time (like a browser rAF): the sim clock tracks
  // wall time, and the 25 ms one-way latency (50 ms RTT) applies to messages.
  let last = Date.now();
  for (let i = 0; i < 400; i++) {
    await new Promise(r => setTimeout(r, 5));
    const now = Date.now();
    const dt = now - last;
    last = now;
    a.update(dt);
    b.update(dt);
  }

  // ~2.4 s of real time -> ~144 ticks at 60 Hz; allow stutter from the RTT
  assert.ok(a.match.tick >= 100 && b.match.tick >= 100, `both advanced in real time under 50 ms RTT (a=${a.match.tick}, b=${b.match.tick})`);
  assert.ok(Math.abs(a.match.tick - b.match.tick) <= INPUT_DELAY_TICKS + 3, 'within the delay window + small stutter');
  for (const t of [60, 120]) {
    if (a.localHashes.has(t) && b.localHashes.has(t)) {
      assert.equal(a.localHashes.get(t), b.localHashes.get(t), `hash match at tick ${t} over 50 ms RTT`);
    }
  }
  assert.equal(events.desync, 0, 'no desync under latency');
});
