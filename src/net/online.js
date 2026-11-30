// Online session helpers: tie SignalingClient + Peer (WebRTC) + NetLoop
// together (docs/NETCODE.md §6–§8). Browser-only.
//
// Flow: host creates a room (gets a 4-char code) → guest joins with the code →
// SDP/ICE are relayed through the signaling server → the host sends the WebRTC
// offer → DataChannel "game" opens → NetLoop starts (host sends hello{seed,chars}).
//
// The local input source is assigned by BattleScene (netLoop.localSource),
// which knows whether this peer is P1 (host) or P2 (guest).

import { SignalingClient } from './SignalingClient.js';
import { Peer } from './Peer.js';
import { NetLoop } from './NetLoop.js';

// VITE_SIGNALING_URL at build time, default localhost; ?signaling= overrides.
export function signalingUrl() {
  const q = new URLSearchParams(window.location.search).get('signaling');
  return q || import.meta.env.VITE_SIGNALING_URL || 'ws://localhost:8080';
}

function makeChannel() {
  // NetLoop-facing channel interface: { send(str), onmessage, onopen, onclose }
  return { send: () => {}, onmessage: null, onopen: null, onclose: null };
}

// Host a room. p1CharId/p2CharId are the matchup (the host picks both in v1 —
// they travel in the hello message). Returns { netLoop, peer, sc, code }.
export async function hostOnline({ p1CharId, p2CharId, seed, onTick, onDesync, onPeerLeft, onStatus }) {
  const sc = new SignalingClient(signalingUrl());
  await sc.connect();
  const { code } = await sc.create();
  onStatus?.(code);

  const channel = makeChannel();
  const peer = new Peer({
    onSignal: (data) => sc.relay('p2', data),
    onChannelOpen: () => channel.onopen?.(),
    onChannelMessage: (raw) => channel.onmessage?.(raw),
    onChannelClose: () => channel.onclose?.(),
  });
  channel.send = (str) => peer.send(str);

  // register BEFORE joining completes: SignalingClient does not queue messages
  const peerJoined = new Promise((res) => sc.on('peer-joined', res));
  sc.on('relay', (msg) => { if (msg.from === 'p2') peer.handleSignal(msg.data); });
  sc.on('peer-left', () => channel.onclose?.());

  const netLoop = new NetLoop({
    channel, isHost: true, seed, p1CharId, p2CharId,
    onTick, onDesync, onPeerLeft,
  });

  await peerJoined;   // guest is in the room
  await peer.host();  // create channel + offer (relayed to the guest)
  return { netLoop, peer, sc, code };
}

// Join a room as P2. The match (seed/chars) arrives in the host's hello.
export async function joinOnline({ code, onTick, onDesync, onPeerLeft, onStatus }) {
  const sc = new SignalingClient(signalingUrl());
  await sc.connect();
  const joined = await sc.join(code); // { you: 'p2', host: 'p1' }
  onStatus?.(joined.code);

  const channel = makeChannel();
  const peer = new Peer({
    onSignal: (data) => sc.relay('p1', data),
    onChannelOpen: () => channel.onopen?.(),
    onChannelMessage: (raw) => channel.onmessage?.(raw),
    onChannelClose: () => channel.onclose?.(),
  });
  channel.send = (str) => peer.send(str);

  sc.on('relay', (msg) => { if (msg.from === 'p1') peer.handleSignal(msg.data); });
  sc.on('peer-left', () => channel.onclose?.());

  const netLoop = new NetLoop({
    channel, isHost: false,
    onTick, onDesync, onPeerLeft,
  });
  return { netLoop, peer, sc, joined };
}
