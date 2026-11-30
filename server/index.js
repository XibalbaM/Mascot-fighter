// Mascot Fighter signaling server — a DUMB WebSocket relay (docs/NETCODE.md §8).
// It only manages rooms and relays SDP/ICE between the two peers of a room;
// it never sees game state. No auth in v1: the 4-char room code is the shared
// secret. No persistence.
//
// Run:  PORT=8080 node index.js     (or: npm start)
//
// The module exports createSignalingServer() so tests can spin it up on an
// ephemeral port; it only listens when executed directly.

import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { MAX_MESSAGE_BYTES } from '../src/sim/constants.js';
import { generateRoomCode, decodeMessage, ProtocolError } from '../src/net/protocol.js';

const DEFAULT_TTL_MS = 10 * 60 * 1000; // rooms idle > 10 min are deleted

export function createSignalingServer({ port = 8080, ttlMs = DEFAULT_TTL_MS, sweepMs = 60_000 } = {}) {
  // code -> { peers: Map('p1'|'p2' -> ws), createdAt, lastActive }
  const rooms = new Map();
  // WS-layer cap is deliberately looser than MAX_MESSAGE_BYTES so oversized
  // messages are DELIVERED to the handler, which replies {t:'error'} before
  // closing (a maxPayload rejection would close without any reply).
  const wss = new WebSocketServer({ port, maxPayload: 1024 * 1024 });

  const send = (ws, msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };
  const sendError = (ws, msg) => send(ws, { t: 'error', msg });

  function leaveRoom(ws) {
    // §8: on leave/close, notify the other peer with peer-left and DELETE the
    // room (a one-peer room is useless).
    const code = ws._room;
    const room = code && rooms.get(code);
    if (!room) return;
    const other = [...room.peers.values()].find(p => p !== ws);
    if (other) send(other, { t: 'peer-left' });
    rooms.delete(code);
    ws._room = null;
    ws._peer = null;
  }

  wss.on('connection', (ws) => {
    ws._room = null;
    ws._peer = null;

    ws.on('message', (raw) => {
      if (raw.byteLength > MAX_MESSAGE_BYTES) {
        sendError(ws, 'bad-message');
        ws.close();
        return;
      }
      let msg;
      try {
        msg = decodeMessage(raw.toString(), 'signal');
      } catch (e) {
        if (e instanceof ProtocolError) {
          sendError(ws, 'bad-message');
          ws.close();
          return;
        }
        throw e;
      }

      const room = ws._room ? rooms.get(ws._room) : null;
      if (room) room.lastActive = Date.now();

      switch (msg.t) {
        case 'create': {
          if (ws._room) { sendError(ws, 'already-in-room'); break; }
          let code = generateRoomCode(Math.random);
          while (rooms.has(code)) code = generateRoomCode(Math.random);
          rooms.set(code, { peers: new Map([['p1', ws]]), createdAt: Date.now(), lastActive: Date.now() });
          ws._room = code;
          ws._peer = 'p1';
          send(ws, { t: 'created', code });
          break;
        }
        case 'join': {
          if (ws._room) { sendError(ws, 'already-in-room'); break; }
          const target = rooms.get(msg.code);
          if (!target) { sendError(ws, 'no-room'); break; }
          if (target.peers.size >= 2) { sendError(ws, 'room-full'); break; }
          target.peers.set('p2', ws);
          target.lastActive = Date.now();
          ws._room = msg.code;
          ws._peer = 'p2';
          send(ws, { t: 'joined', code: msg.code, you: 'p2', host: 'p1' });
          const host = target.peers.get('p1');
          if (host) send(host, { t: 'peer-joined', peer: 'p2' });
          break;
        }
        case 'relay': {
          if (!room) { sendError(ws, 'not-in-room'); break; }
          const target = room.peers.get(msg.to);
          if (!target || target === ws) { sendError(ws, 'bad-target'); break; }
          const data = msg.data;
          if (typeof data !== 'object' || data === null || Array.isArray(data)) { sendError(ws, 'bad-data'); break; }
          if (Buffer.byteLength(JSON.stringify(data)) > MAX_MESSAGE_BYTES) { sendError(ws, 'bad-message'); ws.close(); break; }
          send(target, { t: 'relay', from: ws._peer, data });
          break;
        }
        case 'leave':
          leaveRoom(ws);
          break;
        default:
          sendError(ws, 'bad-message');
      }
    });

    ws.on('close', () => leaveRoom(ws));
    ws.on('error', () => { /* close handler does the cleanup */ });
  });

  // Room TTL sweep (idle rooms are deleted, remaining peers notified)
  const sweeper = setInterval(() => {
    const cutoff = Date.now() - ttlMs;
    for (const [code, room] of rooms) {
      if (room.lastActive < cutoff) {
        for (const peerWs of room.peers.values()) {
          send(peerWs, { t: 'peer-left' });
          try { peerWs.close(); } catch { /* already closed */ }
        }
        rooms.delete(code);
      }
    }
  }, sweepMs);
  sweeper.unref?.();

  return {
    wss,
    rooms,
    port: () => wss.address().port,
    close: () => {
      clearInterval(sweeper);
      for (const room of rooms.values()) {
        for (const peerWs of room.peers.values()) {
          try { peerWs.close(); } catch { /* already closed */ }
        }
      }
      rooms.clear();
      wss.close();
    },
  };
}

// Run directly: PORT env (default 8080), ROOM_TTL_MS env for tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8080);
  const ttlMs = Number(process.env.ROOM_TTL_MS || DEFAULT_TTL_MS);
  const server = createSignalingServer({ port, ttlMs });
  console.log(`[signaling] listening on ws://localhost:${server.port()}  (room TTL ${Math.round(ttlMs / 60000)} min)`);
}
