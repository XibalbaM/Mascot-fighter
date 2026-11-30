// NetLoop — the lockstep driver for online play (docs/NETCODE.md §7).
// Pure module: no DOM, no WebRTC, no clock — the real-time delta is a
// parameter and the peer connection is an injected channel
// ({ send(str), onmessage, onopen, onclose }), so two NetLoops can run
// against a loopback fake channel in Node tests.
//
// Algorithm (pinned §7):
//  1. when stepping tick T, sample local bits and send them as the input for
//     tick T + INPUT_DELAY_TICKS;
//  2. barrier: step T only when local AND remote inputs for T are both known
//     (lockstep stutter if late; > 5 s without progress = disconnect);
//  3. stepMatch(state, p1Bits, p2Bits); every CHECKSUM_INTERVAL_TICKS send a
//     checksum with hashState(state);
//  4. checksum mismatch on a tick we have = desync -> stop + onDesync (v1:
//     no resync, presentation shows a banner and returns to menu);
//  5. peer-left / channel close -> onPeerLeft;
//  6. rematch: when both sides sent it, reset the sim with the same seed/chars.

import { TICK_MS, INPUT_DELAY_TICKS, CHECKSUM_INTERVAL_TICKS } from '../sim/constants.js';
import { createMatchState, stepMatch } from '../sim/match.js';
import { hashState } from '../sim/serialize.js';
import {
  ProtocolError, encodeMessage, decodeMessage,
  makeHello, makeInput, makeChecksum, makePing, makePong, REMATCH, LEAVE
} from './protocol.js';

export class NetLoop {
  // opts: {
  //   channel: { send(str), onmessage?, onopen?, onclose? },
  //   isHost, seed, p1CharId, p2CharId,   // host creates the match + sends hello
  //   localSource: { sample(match) -> bits },
  //   onTick?(match), onDesync?(tick, localHash, remoteHash), onPeerLeft?(),
  // }
  constructor(opts) {
    this.channel = opts.channel;
    this.isHost = !!opts.isHost;
    this.localSource = opts.localSource;
    this.localPlayerIndex = this.isHost ? 0 : 1;
    this.onTick = opts.onTick || null;
    this.onDesync = opts.onDesync || null;
    this.onPeerLeft = opts.onPeerLeft || null;

    this.seed = (opts.seed ?? 0) >>> 0;
    this.p1CharId = opts.p1CharId;
    this.p2CharId = opts.p2CharId;

    this.match = null; // guest creates it on hello
    this.localInputs = new Map();   // tick -> bits (ours, sent INPUT_DELAY_TICKS ahead)
    this.remoteInputs = new Map();  // tick -> bits (received)
    this.localHashes = new Map();   // checksum tick -> hashState
    this.remoteHashes = new Map();  // checksum tick -> received hash
    this.accum = 0;
    this.idleMs = 0;
    this.maxIdleMs = 5000;
    this.maxStepsPerFrame = 6;
    this.desynced = false;
    this.closed = false;
    this.rematchSent = false;
    this.rematchReceived = false;

    this.channel.onmessage = (str) => this._onMessage(str);
    this.channel.onopen = () => { if (this.isHost && !this.match) this._startMatch(); };
    this.channel.onclose = () => this._onClose();
  }

  _startMatch() {
    this.match = createMatchState({
      seed: this.seed,
      p1CharId: this.p1CharId,
      p2CharId: this.p2CharId,
      mode: 'online',
    });
    this._resetBuffers();
    if (this.isHost) {
      this.channel.send(encodeMessage(makeHello(this.seed, [this.p1CharId, this.p2CharId]), 'peer'));
    }
    // Pre-fill the input delay window so the barrier is satisfiable from tick 1
    for (let t = 1; t <= INPUT_DELAY_TICKS; t++) {
      const bits = this.localSource ? this.localSource.sample(this.match) : 0;
      this.localInputs.set(t, bits);
      this.channel.send(encodeMessage(makeInput(t, bits), 'peer'));
    }
  }

  _resetBuffers() {
    this.localInputs.clear();
    this.remoteInputs.clear();
    this.localHashes.clear();
    this.remoteHashes.clear();
    this.accum = 0;
    this.idleMs = 0;
    this.desynced = false;
    this.rematchSent = false;
    this.rematchReceived = false;
  }

  // Advance by real elapsed ms. Returns the number of sim ticks stepped.
  update(deltaMs) {
    if (!this.match || this.desynced || this.closed) return 0;
    this.accum += Math.min(deltaMs, 100);
    this.idleMs += deltaMs;
    if (this.idleMs > this.maxIdleMs) { // nothing arrived for > 5 s -> disconnect
      this._onClose();
      return 0;
    }
    let steps = 0;
    while (this.accum >= TICK_MS && steps < this.maxStepsPerFrame) {
      if (!this._canStep()) break; // lockstep barrier: wait for both inputs[T]
      this.accum -= TICK_MS;
      this._stepOnce();
      steps++;
      this.idleMs = 0;
    }
    if (steps === this.maxStepsPerFrame) this.accum = 0;
    return steps;
  }

  _canStep() {
    const next = this.match.tick + 1;
    return this.localInputs.has(next) && this.remoteInputs.has(next);
  }

  _stepOnce() {
    const T = this.match.tick + 1;

    // 1. sample local input for tick T + INPUT_DELAY_TICKS and send it now
    const futureBits = this.localSource ? this.localSource.sample(this.match) : 0;
    const futureTick = T + INPUT_DELAY_TICKS;
    this.localInputs.set(futureTick, futureBits);
    this.channel.send(encodeMessage(makeInput(futureTick, futureBits), 'peer'));

    // 2/3. barrier is satisfied: step with both inputs
    const b1 = this.localPlayerIndex === 0 ? this.localInputs.get(T) : this.remoteInputs.get(T);
    const b2 = this.localPlayerIndex === 0 ? this.remoteInputs.get(T) : this.localInputs.get(T);
    stepMatch(this.match, b1, b2);
    this.localInputs.delete(T);
    this.remoteInputs.delete(T);

    // checksum every CHECKSUM_INTERVAL_TICKS
    if (T % CHECKSUM_INTERVAL_TICKS === 0) {
      const hash = hashState(this.match);
      this.localHashes.set(T, hash);
      this.channel.send(encodeMessage(makeChecksum(T, hash), 'peer'));
    }
    this._flushRemoteChecksums();

    // RTT ping ~2/s
    if (T % 120 === 0) {
      this.channel.send(encodeMessage(makePing(T), 'peer'));
    }

    if (this.onTick) this.onTick(this.match);

    // 6. rematch when both sides asked
    if (this.rematchSent && this.rematchReceived) this._doRematch();
  }

  _flushRemoteChecksums() {
    for (const [tick, remoteHash] of this.remoteHashes) {
      if (tick <= this.match.tick) {
        this.remoteHashes.delete(tick);
        this._compareChecksum(tick, remoteHash);
      }
    }
  }

  _compareChecksum(tick, remoteHash) {
    const localHash = this.localHashes.get(tick);
    if (localHash === undefined) return; // not a checksum tick
    if (localHash !== remoteHash && !this.desynced) {
      this.desynced = true; // v1 policy: stop, no resync
      if (this.onDesync) this.onDesync(tick, localHash, remoteHash);
    }
  }

  _onMessage(str) {
    if (this.closed) return;
    let msg;
    try {
      msg = decodeMessage(str, 'peer');
    } catch (e) {
      if (e instanceof ProtocolError) { this._onClose(); return; }
      throw e;
    }
    switch (msg.t) {
      case 'hello':
        // The host sends hello once per match (initial + every rematch), over
        // an ordered reliable channel — the guest (re)builds its match from it.
        if (!this.isHost) {
          this.seed = msg.seed;
          this.p1CharId = msg.chars[0];
          this.p2CharId = msg.chars[1];
          this._startMatch();
        }
        break;
      case 'input':
        this.remoteInputs.set(msg.tick, msg.bits);
        break;
      case 'checksum':
        this.remoteHashes.set(msg.tick, msg.hash);
        if (this.match && msg.tick <= this.match.tick) this._compareChecksum(msg.tick, msg.hash);
        break;
      case 'ping':
        this.channel.send(encodeMessage(makePong(msg.c), 'peer'));
        break;
      case 'pong':
        break; // RTT display can be added by the presentation layer
      case 'rematch':
        this.rematchReceived = true;
        if (!this.rematchSent) this.requestRematch();
        break;
      case 'leave':
        this._onClose();
        break;
    }
  }

  // Ask for a rematch; when both sides have asked, the sim resets (same seed).
  requestRematch() {
    if (this.rematchSent || this.closed) return;
    this.rematchSent = true;
    this.channel.send(encodeMessage(REMATCH, 'peer'));
  }

  _doRematch() {
    // Only the host resets and re-announces: it sends a fresh hello, and the
    // guest (re)builds its match on hello (ordered reliable channel, so it
    // arrives exactly once per match). The guest just clears its buffers here;
    // if the hello lands first, the guest's _startMatch clears the flags.
    this._resetBuffers();
    if (this.isHost) {
      this._startMatch();
    }
  }

  leave() {
    if (this.closed) return;
    try { this.channel.send(encodeMessage(LEAVE, 'peer')); } catch { /* closing anyway */ }
    this._onClose();
  }

  _onClose() {
    if (this.closed) return;
    this.closed = true;
    if (this.onPeerLeft) this.onPeerLeft();
  }
}
