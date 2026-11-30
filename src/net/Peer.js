// Peer — RTCPeerConnection + DataChannel wrapper (docs/NETCODE.md §6a).
// Browser-only (uses RTCPeerConnection); the game logic talks to it through
// the plain channel interface NetLoop expects: { send(str), onmessage, onopen, onclose }.
//
// Host = room creator: creates the "game" DataChannel and sends the offer.
// Guest: answers. SDP/ICE are exchanged through the signaling server via the
// onSignal callback (relayed as signaling "relay" messages); the server never
// sees game state.

import { CHANNEL_LABEL } from './protocol.js';

export class Peer {
  // opts: {
  //   onSignal(data),   // local SDP/ICE -> send to the remote peer via signaling
  //   onChannelOpen(),  // the "game" channel is open (host: start the match)
  //   onChannelMessage(msg), // decoded + validated peer message
  //   onChannelClose(),
  // }
  constructor(opts) {
    this.opts = opts;
    this.pc = new RTCPeerConnection();
    this.channel = null;

    this.pc.onicecandidate = (e) => {
      if (e.candidate) opts.onSignal({ candidate: e.candidate.toJSON() });
    };
    this.pc.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(this.pc.connectionState)) {
        opts.onChannelClose();
      }
    };
    // Guest side: the host creates the channel, we receive it
    this.pc.ondatachannel = (e) => {
      this.channel = e.channel;
      this._wireChannel();
    };
  }

  // Host: create the channel + offer, then signal the local description.
  async host() {
    this.channel = this.pc.createDataChannel(CHANNEL_LABEL, { ordered: true, maxRetransmits: 0 });
    this._wireChannel();
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.opts.onSignal({ description: this.pc.localDescription.toJSON() });
  }

  // Both sides: apply a relayed SDP/ICE blob from the signaling server.
  async handleSignal(data) {
    if (data.description) {
      await this.pc.setRemoteDescription(data.description);
      if (data.description.type === 'offer') {
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        this.opts.onSignal({ description: this.pc.localDescription.toJSON() });
      }
    } else if (data.candidate) {
      try {
        await this.pc.addIceCandidate(data.candidate);
      } catch {
        // stale/ICE-restart candidates can fail harmlessly
      }
    }
  }

  _wireChannel() {
    this.channel.onopen = () => this.opts.onChannelOpen();
    // raw string forwarding — NetLoop validates/decodes (and closes on error)
    this.channel.onmessage = (e) => this.opts.onChannelMessage(e.data);
    this.channel.onclose = () => this.opts.onChannelClose();
  }

  // NetLoop-facing channel interface: NetLoop sends already-encoded (and
  // size-capped) strings; Peer forwards them raw. Decoding/validation happens
  // on receive in _wireChannel.
  send(str) {
    if (this.channel && this.channel.readyState === 'open') {
      this.channel.send(str);
    }
  }

  close() {
    try { this.channel?.close(); } catch { /* already closed */ }
    try { this.pc?.close(); } catch { /* already closed */ }
  }
}
