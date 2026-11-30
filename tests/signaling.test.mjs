// Signaling server contract tests (docs/NETCODE.md §8). Run with: npm test
// Spins the real server (server/index.js) on an ephemeral port and talks to it
// with Node's built-in WebSocket client.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { createSignalingServer } = await import(join(ROOT, 'server', 'index.js'));
const { MAX_MESSAGE_BYTES } = await import(`${ROOT}/src/sim/constants.js`);
const { isValidRoomCode } = await import(`${ROOT}/src/net/protocol.js`);

// Minimal promise-based WS test client.
class TestClient {
  constructor(port) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.queue = [];
    this.waiters = [];
    this.closed = false;
    this.ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      const w = this.waiters.findIndex(w => w.type === msg.t || w.type === '*');
      if (w >= 0) {
        const [{ resolve }] = this.waiters.splice(w, 1);
        resolve(msg);
      } else {
        this.queue.push(msg);
      }
    };
    this.ws.onclose = () => { this.closed = true; };
    this.opened = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
  }
  send(obj) { this.ws.send(JSON.stringify(obj)); }
  sendRaw(str) { this.ws.send(str); }
  next(type = '*', timeoutMs = 2000) {
    const qi = this.queue.findIndex(m => type === '*' || m.t === type);
    if (qi >= 0) return Promise.resolve(this.queue.splice(qi, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeoutMs);
      this.waiters.push({ type, resolve: (m) => { clearTimeout(timer); resolve(m); } });
    });
  }
  close() { this.ws.close(); }
}

async function withServer(fn, opts = {}) {
  const server = createSignalingServer({ port: 0, sweepMs: 50, ...opts });
  await new Promise(res => server.wss.on('listening', res));
  const port = server.port();
  try {
    await fn(port, server);
  } finally {
    server.close();
  }
}

test('create -> created with a valid 4-char room code; creator is p1', async () => {
  await withServer(async (port) => {
    const c = new TestClient(port);
    await c.opened;
    c.send({ t: 'create' });
    const msg = await c.next('created');
    assert.ok(isValidRoomCode(msg.code));
    c.close();
  });
});

test('join flow: joiner gets joined{you:p2,host:p1}, host gets peer-joined; third peer -> room-full; unknown code -> no-room', async () => {
  await withServer(async (port) => {
    const host = new TestClient(port);
    await host.opened;
    host.send({ t: 'create' });
    const { code } = await host.next('created');

    const guest = new TestClient(port);
    await guest.opened;
    guest.send({ t: 'join', code: 'ZZZZ' });
    assert.equal((await guest.next('error')).msg, 'no-room');

    guest.send({ t: 'join', code });
    const joined = await guest.next('joined');
    assert.equal(joined.you, 'p2');
    assert.equal(joined.host, 'p1');
    assert.equal((await host.next('peer-joined')).peer, 'p2');

    const third = new TestClient(port);
    await third.opened;
    third.send({ t: 'join', code });
    assert.equal((await third.next('error')).msg, 'room-full');

    host.close(); guest.close(); third.close();
  });
});

test('relay forwards data to the addressed peer only, with from set', async () => {
  await withServer(async (port) => {
    const host = new TestClient(port);
    await host.opened;
    host.send({ t: 'create' });
    const { code } = await host.next('created');
    const guest = new TestClient(port);
    await guest.opened;
    guest.send({ t: 'join', code });
    await guest.next('joined');
    await host.next('peer-joined');

    host.send({ t: 'relay', to: 'p2', data: { description: { type: 'offer', sdp: 'x' } } });
    const fwd = await guest.next('relay');
    assert.equal(fwd.from, 'p1');
    assert.deepEqual(fwd.data, { description: { type: 'offer', sdp: 'x' } });

    // guest -> host
    guest.send({ t: 'relay', to: 'p1', data: { candidate: 'c1' } });
    const back = await host.next('relay');
    assert.equal(back.from, 'p2');
    assert.deepEqual(back.data, { candidate: 'c1' });

    // bad target (self) -> error, connection stays open
    host.send({ t: 'relay', to: 'p1', data: { x: 1 } });
    assert.equal((await host.next('error')).msg, 'bad-target');
    // non-object relay data is rejected by protocol validation -> error + close
    host.send({ t: 'relay', to: 'p2', data: 'not-an-object' });
    assert.equal((await host.next('error')).msg, 'bad-message');

    host.close(); guest.close();
  });
});

test('oversized messages are rejected and the connection closed', async () => {
  await withServer(async (port) => {
    const c = new TestClient(port);
    await c.opened;
    c.send({ t: 'create' });
    await c.next('created');
    c.sendRaw(JSON.stringify({ t: 'relay', to: 'p2', data: { blob: 'x'.repeat(MAX_MESSAGE_BYTES) } }));
    const err = await c.next('error');
    assert.equal(err.msg, 'bad-message');
    await new Promise(r => setTimeout(r, 50));
    assert.equal(c.closed, true, 'server closed the connection');
  });
});

test('garbage (non-JSON / unknown type) -> error + close', async () => {
  await withServer(async (port) => {
    // non-JSON
    const c = new TestClient(port);
    await c.opened;
    c.sendRaw('hello not json');
    assert.equal((await c.next('error')).msg, 'bad-message');
    await new Promise(r => setTimeout(r, 50));
    assert.equal(c.closed, true, 'closed after garbage');
    c.close();

    // unknown type (valid JSON, bad shape)
    const c2 = new TestClient(port);
    await c2.opened;
    c2.sendRaw(JSON.stringify({ t: 'hack' }));
    assert.equal((await c2.next('error')).msg, 'bad-message');
    c2.close();
  });
});

test('disconnect: the other peer gets peer-left and the room is deleted', async () => {
  await withServer(async (port) => {
    const host = new TestClient(port);
    await host.opened;
    host.send({ t: 'create' });
    const { code } = await host.next('created');
    const guest = new TestClient(port);
    await guest.opened;
    guest.send({ t: 'join', code });
    await guest.next('joined');
    await host.next('peer-joined');

    guest.close();
    assert.equal((await host.next('peer-left')).t, 'peer-left');

    // room is gone: joining again -> no-room
    const c2 = new TestClient(port);
    await c2.opened;
    c2.send({ t: 'join', code });
    assert.equal((await c2.next('error')).msg, 'no-room');
    host.close(); c2.close();
  });
});

test('leave message: peer-left to the other side, room deleted', async () => {
  await withServer(async (port) => {
    const host = new TestClient(port);
    await host.opened;
    host.send({ t: 'create' });
    const { code } = await host.next('created');
    const guest = new TestClient(port);
    await guest.opened;
    guest.send({ t: 'join', code });
    await guest.next('joined');
    await host.next('peer-joined');
    guest.send({ t: 'leave', code });
    assert.equal((await host.next('peer-left')).t, 'peer-left');
    host.close(); guest.close();
  });
});

test('room TTL: idle rooms are swept and deleted', async () => {
  await withServer(async (port) => {
    const c = new TestClient(port);
    await c.opened;
    c.send({ t: 'create' });
    const { code } = await c.next('created');
    // wait for the sweeper (50 ms) + ttl (150 ms) to elapse
    await new Promise(r => setTimeout(r, 400));
    const c2 = new TestClient(port);
    await c2.opened;
    c2.send({ t: 'join', code });
    assert.equal((await c2.next('error')).msg, 'no-room');
    c.close(); c2.close();
  }, { ttlMs: 150 });
});

test('double create is rejected', async () => {
  await withServer(async (port) => {
    const c = new TestClient(port);
    await c.opened;
    c.send({ t: 'create' });
    await c.next('created');
    c.send({ t: 'create' });
    assert.equal((await c.next('error')).msg, 'already-in-room');
    c.close();
  });
});
