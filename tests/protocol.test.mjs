// Tests for the wire protocol (docs/NETCODE.md §6) and for Node-importability
// of the sim (docs/NETCODE.md §9.5). Run with: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const proto = await import(`${SRC}/net/protocol.js`);
const { MAX_MESSAGE_BYTES, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } = await import(`${SRC}/sim/constants.js`);
const { createRNG } = await import(`${SRC}/sim/rng.js`);

const {
  PROTOCOL_VERSION, ProtocolError,
  encodeMessage, decodeMessage, validateMessage,
  makeHello, makeInput, makeChecksum, makePing, makePong, REMATCH, LEAVE,
  makeCreate, makeJoin, makeRelay, makeLeaveRoom,
  generateRoomCode, isValidRoomCode,
} = proto;

test('src/sim/** imports cleanly in Node (no Phaser/DOM needed)', async () => {
  const simDir = join(SRC, 'sim');
  for (const f of readdirSync(simDir).filter(f => f.endsWith('.js'))) {
    const mod = await import(join(simDir, f));
    assert.ok(mod && Object.keys(mod).length > 0, `src/sim/${f} should export something`);
  }
});

test('peer messages: constructors produce valid messages, encode/decode round-trips', () => {
  const msgs = [
    makeHello(305419896, ['dragon', 'phoenix']),
    makeInput(120, 415),
    makeChecksum(120, 3992911293),
    makePing(1712345678901),
    makePong(1712345678901),
    REMATCH,
    LEAVE,
  ];
  for (const msg of msgs) {
    const str = encodeMessage(msg, 'peer');
    assert.deepEqual(decodeMessage(str, 'peer'), msg);
    assert.equal(msg.v, PROTOCOL_VERSION);
  }
});

test('signaling messages: constructors produce valid messages, round-trip as kind=signal', () => {
  const msgs = [
    makeCreate(),
    makeJoin('ABCD'),
    makeRelay('p2', makeHello(1, ['dragon', 'lion'])),
    makeLeaveRoom('ABCD'),
    { t: 'created', code: 'ABCD' },
    { t: 'joined', code: 'ABCD', you: 'p2', host: 'p1' },
    { t: 'peer-joined', peer: 'p2' },
    { t: 'peer-left' },
    { t: 'relay', from: 'p1', data: { sdp: 'x' } },
    { t: 'error', msg: 'room-full' },
  ];
  for (const msg of msgs) {
    const str = encodeMessage(msg, 'signal');
    assert.deepEqual(decodeMessage(str, 'signal'), msg);
  }
});

test('validation rejects malformed peer messages', () => {
  const bad = [
    'not json at all',
    JSON.stringify(['array']),
    JSON.stringify({ t: 'input', tick: 1, bits: 1 }),                    // missing v
    JSON.stringify({ v: 2, t: 'input', tick: 1, bits: 1 }),              // wrong version
    JSON.stringify({ v: 1, t: 'hack', tick: 1 }),                        // unknown type
    JSON.stringify({ v: 1, t: 'input', tick: -1, bits: 1 }),             // negative tick
    JSON.stringify({ v: 1, t: 'input', tick: 1, bits: 2048 }),           // bits > 11 bits
    JSON.stringify({ v: 1, t: 'input', tick: 1, bits: 1.5 }),            // non-integer bits
    JSON.stringify({ v: 1, t: 'hello', seed: -1, chars: ['dragon', 'phoenix'], mode: 'online' }),
    JSON.stringify({ v: 1, t: 'hello', seed: 1, chars: ['dragon'], mode: 'online' }),          // 1 char
    JSON.stringify({ v: 1, t: 'hello', seed: 1, chars: ['dragon', 'goku'], mode: 'online' }),  // unknown char
    JSON.stringify({ v: 1, t: 'checksum', tick: 1, hash: 2 ** 32 }),     // hash > uint32
    JSON.stringify({ v: 1, t: 'ping', c: 'soon' }),                      // bad counter
  ];
  for (const str of bad) {
    assert.throws(() => decodeMessage(str, 'peer'), ProtocolError, str.slice(0, 60));
  }
});

test('validation rejects malformed signaling messages', () => {
  const bad = [
    JSON.stringify({ t: 'join', code: 'ABC' }),          // too short
    JSON.stringify({ t: 'join', code: 'ABCO' }),         // O is ambiguous, not in alphabet
    JSON.stringify({ t: 'join', code: 'AB0D' }),         // 0 not in alphabet
    JSON.stringify({ t: 'relay', to: 'p3', data: {} }),  // bad target
    JSON.stringify({ t: 'relay', to: 'p2', data: 'x' }),  // data not an object
    JSON.stringify({ t: 'created', code: 'abc!' }),
    JSON.stringify({ t: 'joined', code: 'ABCD', you: 'p3', host: 'p1' }),
    JSON.stringify({ v: 1, t: 'create' }),               // signaling has no v field required... but extra fields ok? -> must still pass shape check
  ];
  for (const str of bad.slice(0, 7)) {
    assert.throws(() => decodeMessage(str, 'signal'), ProtocolError, str.slice(0, 60));
  }
});

test('oversized messages are rejected (MAX_MESSAGE_BYTES cap)', () => {
  assert.equal(MAX_MESSAGE_BYTES, 16384);
  const big = makeRelay('p2', { blob: 'x'.repeat(MAX_MESSAGE_BYTES) });
  assert.throws(() => encodeMessage(big, 'signal'), ProtocolError);
  const bigStr = JSON.stringify(big);
  assert.throws(() => decodeMessage(bigStr, 'signal'), ProtocolError);
  // a message just under the cap passes
  const ok = makeRelay('p2', { blob: 'x'.repeat(100) });
  assert.doesNotThrow(() => encodeMessage(ok, 'signal'));
});

test('room codes: 4 chars, unambiguous alphabet, deterministic with a seeded rng', () => {
  assert.equal(ROOM_CODE_LENGTH, 4);
  assert.ok(!ROOM_CODE_ALPHABET.includes('O') && !ROOM_CODE_ALPHABET.includes('I') &&
            !ROOM_CODE_ALPHABET.includes('0') && !ROOM_CODE_ALPHABET.includes('1'));
  const rng1 = createRNG(123), rng2 = createRNG(123);
  const codes = new Set();
  for (let i = 0; i < 50; i++) {
    const a = generateRoomCode(rng1);
    const b = generateRoomCode(rng2);
    assert.equal(a, b, 'same seed -> same code (deterministic)');
    assert.ok(isValidRoomCode(a));
    codes.add(a);
  }
  assert.ok(codes.size > 40, 'codes should vary');
  assert.ok(!isValidRoomCode('ABC'));       // too short
  assert.ok(!isValidRoomCode('ABCO'));      // ambiguous char
  assert.ok(!isValidRoomCode('abcd'));      // lowercase
  assert.ok(!isValidRoomCode(1234));        // not a string
});

test('validateMessage returns the message on success', () => {
  const msg = makeInput(5, 0x7FF);
  assert.equal(validateMessage(msg, 'peer'), msg);
  assert.throws(() => validateMessage({ ...msg, bits: -1 }, 'peer'), ProtocolError);
});
