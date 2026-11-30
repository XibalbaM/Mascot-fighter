// SignalingClient — WebSocket client to the dumb relay server (docs/NETCODE.md §8).
// Browser-only (uses WebSocket). The server only relays SDP/ICE and room
// membership; it never sees game state.
//
// Usage:
//   const sc = new SignalingClient(url);
//   await sc.connect();
//   const { code } = await sc.create();            // or await sc.join('ABCD')
//   sc.on('peer-joined', ...); sc.on('relay', (msg) => peer.handleSignal(msg.data));
//   sc.on('peer-left', ...);
//   sc.relay('p2', { description });               // send SDP/ICE to the other peer

import { encodeMessage, decodeMessage, makeCreate, makeJoin, makeRelay, makeLeaveRoom, ProtocolError } from './protocol.js';

export class SignalingClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.handlers = new Map(); // type -> [cb]
  }

  on(type, cb) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(cb);
    return this;
  }

  _emit(type, msg) {
    for (const cb of this.handlers.get(type) || []) cb(msg);
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('signaling connect failed'));
      this.ws.onclose = () => this._emit('closed', {});
      this.ws.onmessage = (e) => {
        try {
          const msg = decodeMessage(e.data, 'signal');
          this._emit(msg.t, msg);
        } catch (err) {
          if (err instanceof ProtocolError) this.close();
          else throw err;
        }
      };
    });
  }

  // Wait for a one-shot reply of the given type; rejects on server "error".
  _waitFor(type) {
    return new Promise((resolve, reject) => {
      const onMsg = (msg) => {
        this._off('error', onErr);
        if (msg.t === 'error') reject(new Error(msg.msg));
        else if (msg.t === type) resolve(msg);
      };
      const onErr = (msg) => {
        this._off(type, onMsg);
        reject(new Error(msg.msg || 'error'));
      };
      this.on(type, onMsg);
      this.on('error', onErr);
    });
  }

  _off(type, cb) {
    const arr = this.handlers.get(type);
    if (arr) {
      const i = arr.indexOf(cb);
      if (i >= 0) arr.splice(i, 1);
    }
  }

  create() {
    this.ws.send(encodeMessage(makeCreate(), 'signal'));
    return this._waitFor('created');
  }

  join(code) {
    this.ws.send(encodeMessage(makeJoin(code), 'signal'));
    return this._waitFor('joined');
  }

  // Relay an arbitrary JSON object (SDP/ICE) to the other peer in the room.
  relay(to, data) {
    this.ws.send(encodeMessage(makeRelay(to, data), 'signal'));
  }

  leave(code) {
    this.ws.send(encodeMessage(makeLeaveRoom(code), 'signal'));
  }

  close() {
    try { this.ws?.close(); } catch { /* already closed */ }
  }
}
