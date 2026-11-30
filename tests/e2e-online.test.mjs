// End-to-end online stack test (docs/NETCODE.md §9.8): real signaling server
// (server/index.js over real WebSockets) + real SignalingClient (src/net) +
// two NetLoops whose game channel is routed through the signaling relay.
// This exercises everything except the WebRTC DataChannel itself (browser-only):
// room create/join, SDP/ICE-shaped relay, and a full lockstep match with
// matching checksums, plus the disconnect path. Run with: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { createSignalingServer } = await import(join(ROOT, 'server', 'index.js'));
const { SignalingClient } = await import(`${ROOT}/src/net/SignalingClient.js`);
const { NetLoop } = await import(`${ROOT}/src/net/NetLoop.js`);
const { encodeInput } = await import(`${ROOT}/src/sim/input.js`);
const { createEmptyInput } = await import(`${ROOT}/src/sim/fighter.js`);
const { INPUT_DELAY_TICKS, CHECKSUM_INTERVAL_TICKS, TICK_MS } = await import(`${ROOT}/src/sim/constants.js`);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// A NetLoop channel whose traffic goes through the signaling relay as
// { game: <encoded peer message> } payloads (the real game path uses the WebRTC
// DataChannel; the relay only carries SDP/ICE in production — here it carries
// the game messages so the full stack can run headless).
function relayChannel(sc, otherPeer) {
  const ch = { onmessage: null, onopen: null, onclose: null };
  sc.on('relay', (msg) => {
    if (msg.from === otherPeer && msg.data && typeof msg.data.game === 'string') {
      ch.onmessage?.(msg.data.game);
    }
  });
  sc.on('peer-left', () => ch.onclose?.());
  sc.on('closed', () => ch.onclose?.());
  ch.send = (str) => sc.relay(otherPeer, { game: str });
  return ch;
}

function scriptedSource(script) {
  return { sample: (m) => encodeInput(script(m.tick)) };
}
const scriptA = (t) => { const i = createEmptyInput(); i.right = t % 200 < 100; if (t % 50 === 10) i.justLightPunch = true; if (t % 90 === 30) i.justFireball = true; return i; };
const scriptB = (t) => { const i = createEmptyInput(); i.left = t % 160 < 80; if (t % 70 === 20) i.justHeavyKick = true; return i; };

async function setupPair() {
  const server = createSignalingServer({ port: 0, sweepMs: 50 });
  await new Promise(res => server.wss.on('listening', res));
  const url = `ws://127.0.0.1:${server.port()}`;

  // host: connect + create room
  const scA = new SignalingClient(url);
  await scA.connect();
  const created = await scA.create();
  assert.ok(created.code);

  // guest: connect + join (register the host's peer-joined listener BEFORE
  // joining — SignalingClient does not queue messages)
  const peerJoined = new Promise(res => scA.on('peer-joined', res));
  const scB = new SignalingClient(url);
  await scB.connect();
  const joined = await scB.join(created.code);
  assert.equal(joined.you, 'p2');
  assert.equal(joined.host, 'p1');

  // exchange a dummy SDP/ICE-shaped blob through the relay, like the WebRTC handshake
  const seen = { a: null, b: null };
  scA.on('relay', (msg) => { if (msg.from === 'p2') seen.a = msg; });
  scB.on('relay', (msg) => { if (msg.from === 'p1') seen.b = msg; });
  scA.relay('p2', { description: { type: 'offer', sdp: 'dummy-offer' } });
  await sleep(20);
  assert.deepEqual(seen.b?.data, { description: { type: 'offer', sdp: 'dummy-offer' } }, 'SDP offer relayed to guest');
  scB.relay('p1', { description: { type: 'answer', sdp: 'dummy-answer' } });
  await sleep(20);
  assert.deepEqual(seen.a?.data, { description: { type: 'answer', sdp: 'dummy-answer' } }, 'SDP answer relayed to host');
  await peerJoined;

  // game channels over the relay + NetLoops
  const events = { desyncA: null, desyncB: null, leftA: 0, leftB: 0 };
  const chA = relayChannel(scA, 'p2');
  const chB = relayChannel(scB, 'p1');
  const a = new NetLoop({
    channel: chA, isHost: true, seed: 4242, p1CharId: 'dragon', p2CharId: 'phoenix',
    localSource: scriptedSource(scriptA),
    onDesync: (tick, l, r) => { events.desyncA = { tick, l, r }; },
    onPeerLeft: () => { events.leftA++; },
  });
  const b = new NetLoop({
    channel: chB, isHost: false,
    localSource: scriptedSource(scriptB),
    onDesync: (tick, l, r) => { events.desyncB = { tick, l, r }; },
    onPeerLeft: () => { events.leftB++; },
  });
  chA.onopen?.(); // host starts on channel open
  await sleep(20); // let the hello + prefill cross
  return { server, scA, scB, a, b, events };
}

test('e2e over real signaling server: full lockstep match, checksums match, no desync', async () => {
  const { server, scA, scB, a, b, events } = await setupPair();
  try {
    assert.ok(a.match && b.match, 'both NetLoops have a match (hello exchanged)');
    assert.equal(b.match.rng, 4242, 'guest adopted the host seed');

    // drive both loops; yield regularly so WebSocket messages get delivered
    for (let i = 0; i < 420; i++) {
      a.update(TICK_MS);
      b.update(TICK_MS);
      if (i % 2 === 0) await sleep(1);
    }
    await sleep(30);

    assert.ok(a.match.tick >= 300 && b.match.tick >= 300, `both advanced (a=${a.match.tick}, b=${b.match.tick})`);
    assert.ok(Math.abs(a.match.tick - b.match.tick) <= INPUT_DELAY_TICKS, 'within the input-delay window');
    // the real invariant: identical state at the same tick (checksums compared live)
    for (const t of [60, 120, 180, 240, 300]) {
      if (a.localHashes.has(t) && b.localHashes.has(t)) {
        assert.equal(a.localHashes.get(t), b.localHashes.get(t), `checksum match at tick ${t}`);
      }
    }
    assert.equal(events.desyncA, null);
    assert.equal(events.desyncB, null);
    assert.equal(events.leftA, 0);
    assert.equal(events.leftB, 0);
  } finally {
    scA.close(); scB.close(); server.close();
  }
}, { timeout: 20000 });

test('e2e disconnect path: guest leaves -> host gets peer-left and its loop stops', async () => {
  const { server, scA, scB, a, b, events } = await setupPair();
  try {
    for (let i = 0; i < 60; i++) { a.update(TICK_MS); b.update(TICK_MS); if (i % 2 === 0) await sleep(1); }
    await sleep(30);
    scB.close(); // guest drops
    await sleep(50);
    assert.equal(events.leftA, 1, 'host notified of peer-left through the server');
    assert.equal(a.update(TICK_MS), 0, 'host loop stopped');
  } finally {
    scA.close(); server.close();
  }
}, { timeout: 20000 });

test('e2e room errors: joining an unknown code rejects with no-room', async () => {
  const server = createSignalingServer({ port: 0, sweepMs: 50 });
  await new Promise(res => server.wss.on('listening', res));
  try {
    const sc = new SignalingClient(`ws://127.0.0.1:${server.port()}`);
    await sc.connect();
    await assert.rejects(() => sc.join('ZZZZ'), /no-room/);
    sc.close();
  } finally {
    server.close();
  }
}, { timeout: 20000 });
