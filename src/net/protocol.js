// Wire protocol (docs/NETCODE.md §6) — pinned message schemas + validation.
// Pure module: no Phaser, no DOM, no clock — importable and testable in Node.
// Every message is a JSON object with `v` (protocol version) and `t` (type).
// Anything invalid or larger than MAX_MESSAGE_BYTES is rejected.

import { MAX_MESSAGE_BYTES, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../sim/constants.js';
import { CHARACTERS } from '../data/characters.js';

export const PROTOCOL_VERSION = 1;
export const CHANNEL_LABEL = 'game'; // the single ordered reliable DataChannel

export class ProtocolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProtocolError';
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isUint = (v) => Number.isInteger(v) && v >= 0;
const isUint32 = (v) => Number.isInteger(v) && v >= 0 && v <= 0xFFFFFFFF;
const isBits = (v) => Number.isInteger(v) && v >= 0 && v <= 0x7FF; // 11 bits

// ---------------------------------------------------------------- peer (P2P) --
// DataChannel messages, client <-> client.

const PEER_TYPES = ['hello', 'input', 'checksum', 'ping', 'pong', 'rematch', 'leave'];

function validatePeerMessage(msg) {
  if (!isPlainObject(msg)) return 'not an object';
  if (msg.v !== PROTOCOL_VERSION) return 'bad version';
  if (typeof msg.t !== 'string' || !PEER_TYPES.includes(msg.t)) return 'unknown type';
  switch (msg.t) {
    case 'hello':
      if (!isUint32(msg.seed)) return 'bad seed';
      if (!Array.isArray(msg.chars) || msg.chars.length !== 2 || msg.chars.some(c => !CHARACTERS[c])) return 'bad chars';
      if (msg.mode !== 'online') return 'bad mode';
      return null;
    case 'input':
      if (!isUint(msg.tick)) return 'bad tick';
      if (!isBits(msg.bits)) return 'bad bits';
      return null;
    case 'checksum':
      if (!isUint(msg.tick)) return 'bad tick';
      if (!isUint32(msg.hash)) return 'bad hash';
      return null;
    case 'ping':
    case 'pong':
      if (typeof msg.c !== 'number' || !Number.isFinite(msg.c)) return 'bad counter';
      return null;
    case 'rematch':
    case 'leave':
      return null;
    default:
      return 'unknown type';
  }
}

// ------------------------------------------------------------ signaling (WS) --
// Client <-> signaling server messages (server/ relays these blindly).

const SIGNALING_TYPES = ['create', 'join', 'relay', 'leave', 'created', 'joined', 'peer-joined', 'peer-left', 'error'];

export function isValidRoomCode(code) {
  return typeof code === 'string' && code.length === ROOM_CODE_LENGTH &&
    [...code].every(c => ROOM_CODE_ALPHABET.includes(c));
}

function validateSignalingMessage(msg) {
  if (!isPlainObject(msg)) return 'not an object';
  if (typeof msg.t !== 'string' || !SIGNALING_TYPES.includes(msg.t)) return 'unknown type';
  switch (msg.t) {
    case 'create':
    case 'peer-left':
      return null;
    case 'join':
      if (!isValidRoomCode(msg.code)) return 'bad code';
      return null;
    case 'leave':
      return msg.code === undefined || isValidRoomCode(msg.code) ? null : 'bad code';
    case 'relay': {
      // C→S relay has `to`, S→C relay has `from` (docs/NETCODE.md §6b)
      if (msg.to !== undefined && msg.from !== undefined) return 'both to and from';
      if (msg.to !== undefined) {
        if (msg.to !== 'p1' && msg.to !== 'p2') return 'bad target';
      } else if (msg.from !== undefined) {
        if (msg.from !== 'p1' && msg.from !== 'p2') return 'bad source';
      } else {
        return 'missing to/from';
      }
      if (!isPlainObject(msg.data)) return 'bad data';
      return null;
    }
    case 'created':
      if (!isValidRoomCode(msg.code)) return 'bad code';
      return null;
    case 'joined':
      if (!isValidRoomCode(msg.code)) return 'bad code';
      if (msg.you !== 'p1' && msg.you !== 'p2') return 'bad you';
      if (msg.host !== 'p1' && msg.host !== 'p2') return 'bad host';
      return null;
    case 'peer-joined':
      if (msg.peer !== 'p1' && msg.peer !== 'p2') return 'bad peer';
      return null;
    case 'error':
      if (typeof msg.msg !== 'string') return 'bad msg';
      return null;
    default:
      return 'unknown type';
  }
}

// ------------------------------------------------------------------ codec ----

// Validate a decoded message. kind: 'peer' (DataChannel) | 'signal' (WebSocket).
export function validateMessage(msg, kind) {
  const err = kind === 'signal' ? validateSignalingMessage(msg) : validatePeerMessage(msg);
  if (err) throw new ProtocolError(`${kind} message invalid: ${err}`);
  return msg;
}

export function encodeMessage(msg, kind = 'peer') {
  validateMessage(msg, kind);
  const str = JSON.stringify(msg);
  if (new TextEncoder().encode(str).length > MAX_MESSAGE_BYTES) {
    throw new ProtocolError('message exceeds MAX_MESSAGE_BYTES');
  }
  return str;
}

// Parse + validate a raw string. Throws ProtocolError on anything invalid.
export function decodeMessage(str, kind = 'peer') {
  if (typeof str !== 'string') throw new ProtocolError('not a string');
  if (new TextEncoder().encode(str).length > MAX_MESSAGE_BYTES) {
    throw new ProtocolError('message exceeds MAX_MESSAGE_BYTES');
  }
  let msg;
  try {
    msg = JSON.parse(str);
  } catch {
    throw new ProtocolError('not JSON');
  }
  return validateMessage(msg, kind);
}

// ------------------------------------------------------------- constructors --
// Peer (DataChannel) messages:
export const makeHello = (seed, chars, mode = 'online') => ({ v: PROTOCOL_VERSION, t: 'hello', seed, chars, mode });
export const makeInput = (tick, bits) => ({ v: PROTOCOL_VERSION, t: 'input', tick, bits });
export const makeChecksum = (tick, hash) => ({ v: PROTOCOL_VERSION, t: 'checksum', tick, hash });
export const makePing = (c) => ({ v: PROTOCOL_VERSION, t: 'ping', c });
export const makePong = (c) => ({ v: PROTOCOL_VERSION, t: 'pong', c });
export const REMATCH = { v: PROTOCOL_VERSION, t: 'rematch' };
export const LEAVE = { v: PROTOCOL_VERSION, t: 'leave' };

// Signaling (WebSocket) messages:
export const makeCreate = () => ({ t: 'create' });
export const makeJoin = (code) => ({ t: 'join', code });
export const makeRelay = (to, data) => ({ t: 'relay', to, data });
export const makeLeaveRoom = (code) => ({ t: 'leave', code });

// -------------------------------------------------------------- room codes --

// 4-char code from an unambiguous alphabet. rand: () => [0,1) (injectable so
// tests and the server can be deterministic — pass a seeded mulberry32).
export function generateRoomCode(rand) {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[Math.floor(rand() * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}
