// LocalInputSource key-map tests (docs/NETCODE.md §5). Run with: npm test
//
// LocalInputSource owns window listeners, so the tests stub `window` before
// importing the module, then drive keydown/keyup through the captured
// handlers. Covers the online-guest case: the P2 source built with
// extraKeyMaps: [GAME_CONFIG.P1_KEYS] must answer BOTH key layouts, while a
// plain P2 source (local PVP) must ignore the P1 keys.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

// Minimal window stub: capture listeners so tests can fire key events.
const listeners = { keydown: [], keyup: [] };
globalThis.window = {
  addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
  removeEventListener: (type, fn) => {
    listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
  },
};

const { LocalInputSource } = await import(`${SRC}/input/LocalInputSource.js`);
const { INPUT_BITS } = await import(`${SRC}/sim/input.js`);
const { GAME_CONFIG } = await import(`${SRC}/config.js`);

const fakeScene = { debugOverlay: null, restartMatch() {} };

function keydown(code) {
  for (const fn of [...listeners.keydown]) fn({ code, repeat: false, preventDefault() {} });
}
function keyup(code) {
  for (const fn of [...listeners.keyup]) fn({ code, repeat: false });
}

// The online guest: P2 layout + P1 layout on the same source.
function makeGuestSource() {
  return new LocalInputSource(fakeScene, GAME_CONFIG.P2_KEYS, {
    virtual: true,
    extraKeyMaps: [GAME_CONFIG.P1_KEYS],
  });
}

test('online guest source answers the P2 layout', () => {
  const src = makeGuestSource();
  keydown('ArrowUp');
  assert.equal(src.sample(), INPUT_BITS.up);
  keyup('ArrowUp');
  keydown('Numpad1');
  assert.equal(src.sample(), INPUT_BITS.lightPunch);
  keyup('Numpad1');
  keydown('KeyB'); // P2 ALT_LIGHT_PUNCH fallback
  assert.equal(src.sample(), INPUT_BITS.lightPunch);
  keyup('KeyB');
  keydown('Enter'); // P2 SUPER
  assert.equal(src.sample(), INPUT_BITS.super);
  keyup('Enter');
  src.destroy();
});

test('online guest source answers the P1 controls too', () => {
  const src = makeGuestSource();
  keydown('KeyW');
  assert.equal(src.sample(), INPUT_BITS.up);
  keyup('KeyW');

  keydown('KeyD');
  keydown('KeyJ');
  assert.equal(src.sample(), INPUT_BITS.right | INPUT_BITS.lightPunch);
  keyup('KeyD');
  keyup('KeyJ');

  keydown('Space'); // P1 SUPER
  assert.equal(src.sample(), INPUT_BITS.super);
  keyup('Space');

  keydown('KeyL'); // P1 UPPERCUT
  assert.equal(src.sample(), INPUT_BITS.uppercut);
  keyup('KeyL');

  assert.equal(src.sample(), 0); // everything released
  src.destroy();
});

test('P1 and P2 codes for the same action combine (held on one, tap on the other)', () => {
  const src = makeGuestSource();
  keydown('ArrowLeft');   // P2 LEFT held
  keydown('KeyU');        // P1 HEAVY_PUNCH tap
  keyup('KeyU');
  // one sample sees both: held P2 bit + latched P1 bit
  assert.equal(src.sample(), INPUT_BITS.left | INPUT_BITS.heavyPunch);
  // next sample: only the still-held P2 bit remains
  assert.equal(src.sample(), INPUT_BITS.left);
  keyup('ArrowLeft');
  assert.equal(src.sample(), 0);
  src.destroy();
});

test('plain P2 source (local PVP) ignores the P1 keys', () => {
  const src = new LocalInputSource(fakeScene, GAME_CONFIG.P2_KEYS, { virtual: true });
  keydown('KeyW');
  keydown('KeyJ');
  keydown('Space');
  assert.equal(src.sample(), 0);
  keyup('KeyW');
  keyup('KeyJ');
  keyup('Space');
  keydown('ArrowUp');
  assert.equal(src.sample(), INPUT_BITS.up);
  keyup('ArrowUp');
  src.destroy();
});

test('sub-tick taps are latched into the next sample, held keys persist', () => {
  const src = makeGuestSource();
  keydown('KeyO'); // P1 FIREBALL, released before any sample
  keyup('KeyO');
  assert.equal(src.sample(), INPUT_BITS.fireball); // tap not lost
  assert.equal(src.sample(), 0);

  keydown('ArrowRight');
  assert.equal(src.sample(), INPUT_BITS.right); // held
  assert.equal(src.sample(), INPUT_BITS.right); // still held
  keyup('ArrowRight');
  assert.equal(src.sample(), 0);
  src.destroy();
});

test('destroy() removes the window listeners', () => {
  const before = listeners.keydown.length;
  const src = makeGuestSource();
  assert.equal(listeners.keydown.length, before + 1);
  src.destroy();
  assert.equal(listeners.keydown.length, before);
  keydown('KeyW'); // no listener left: nothing latched on any source
  const other = makeGuestSource();
  assert.equal(other.sample(), 0);
  other.destroy();
});
