// Tests for the recette.csv fixes: round projectile hitbox, distance-scaled
// hadouken damage, impact FX at the impact height, no uppercut chains, attack
// windup cue, sweep animation longer than crouch light kick, best-of length,
// ELO math, key remapping merge. Run with: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const { GAME_CONFIG } = await import(`${SRC}/config.js`);
const { ANIMATIONS } = await import(`${SRC}/data/animations.js`);
const { ATTACK_DATA, createFighterState, stepFighter, takeDamage, FIGHTER_STATE } = await import(`${SRC}/sim/fighter.js`);
const { createMatchState, startRound, stepMatch, PHASE } = await import(`${SRC}/sim/match.js`);
const { INPUT_BITS } = await import(`${SRC}/sim/input.js`);
const {
  createProjectileState, stepProjectile, projectileCircle, projectileHitbox,
  hadoukenDistanceFactor, PROJECTILE_RADIUS, HADOUKEN_MIN_FACTOR, HADOUKEN_MAX_FACTOR,
} = await import(`${SRC}/sim/projectile.js`);
const { intersectCircleAABB, intersectCircles } = await import(`${SRC}/sim/combat.js`);
const { expectedScore, applyMatchResult, ELO_START } = await import(`${SRC}/elo.js`);
const { mergeKeyMap, defaultMaps, loadMaps, saveMaps } = await import(`${SRC}/input/KeymapStore.js`);
const { getProjectileSpawn } = await import(`${SRC}/data/hitboxes.js`);

function freshMatch(overrides = {}) {
  return createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP', ...overrides });
}
function toFighting(m) {
  for (let t = 0; t < 70 && m.phase !== PHASE.FIGHTING; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.FIGHTING);
}

// ---------------------------------------------------------- projectile ----

test('projectile hitbox is a circle (round), exposed via projectileCircle', () => {
  const p = createProjectileState(0, 'dragon', 1, 700, 400, 1);
  const c = projectileCircle(p);
  assert.equal(c.cx, 700);
  assert.equal(c.cy, 400);
  assert.equal(c.r, PROJECTILE_RADIUS);
  // AABB wrapper stays consistent (bounding box of the circle)
  const hb = projectileHitbox(p);
  assert.equal(hb.x, c.cx - c.r);
  assert.equal(hb.w, c.r * 2);
  assert.equal(hb.damage, c.damage);
});

test('round hitbox: a diagonal corner touch that an AABB would catch is now a miss', () => {
  // hurtbox body: x in [-26, 53], y in [-92, -8] relative to feet
  const rect = { x: 100 - 26, y: 450 - 92, w: 79, h: 84 };
  // center 10px beyond the top-right corner diagonally: dist = sqrt(200) > r=14
  const cornerMiss = { cx: 100 + 53 + 10, cy: 450 - 92 - 10, r: PROJECTILE_RADIUS };
  assert.equal(intersectCircleAABB(cornerMiss, rect), false, 'diagonal corner is outside the circle');
  // but a center 10px to the right of the right edge (same height) still hits
  const edgeHit = { cx: 100 + 53 + 10, cy: 450 - 40, r: PROJECTILE_RADIUS };
  assert.equal(intersectCircleAABB(edgeHit, rect), true);
  // circle vs circle
  assert.equal(intersectCircles({ cx: 0, cy: 0, r: 14 }, { cx: 27, cy: 0, r: 14 }), true);
  assert.equal(intersectCircles({ cx: 0, cy: 0, r: 14 }, { cx: 29, cy: 0, r: 14 }), false);
});

test('hadouken: nerfed at point-blank, stronger with distance travelled', () => {
  const p = createProjectileState(0, 'dragon', 1, 100, 400, 1);
  const d0 = projectileCircle(p).damage;
  assert.equal(d0, p.damage, 'damage at spawn = stored damage');
  assert.equal(hadoukenDistanceFactor(p), HADOUKEN_MIN_FACTOR);
  assert.ok(d0 < 16, 'point-blank damage is nerfed below the old flat 16');

  p.x = 100 + 700; // travelled 700px
  const dMid = projectileCircle(p).damage;
  assert.ok(dMid > d0, 'damage grows with distance');

  p.x = 100 + (GAME_CONFIG.STAGE_WIDTH - 40); // max range
  assert.equal(hadoukenDistanceFactor(p), HADOUKEN_MAX_FACTOR);
  assert.ok(projectileCircle(p).damage > dMid);
  // pure function of state: stepping doesn't change it by itself
  const before = projectileCircle(p).damage;
  stepProjectile(p);
  assert.equal(p.isDead, true, 'dies at the bound');
  assert.equal(projectileCircle(p), null, 'dead projectile has no hitbox');
  assert.ok(before > 0);
});

test('squid fireball spawns at hand height so it can clash with other fireballs', () => {
  const squid = getProjectileSpawn('squid');
  const def = getProjectileSpawn('dragon');
  // circle centers must be within 2r to clash
  assert.ok(Math.abs(squid.y - def.y) <= PROJECTILE_RADIUS * 2,
    `squid spawn y=${squid.y} within clash range of default y=${def.y}`);
});

test('fireball fired in a match still spawns, flies and can be blocked (chip)', () => {
  const m = freshMatch();
  toFighting(m);
  const p2 = m.fighters[1];
  p2.input = { ...p2.input, left: true }; // hold back (p2 faces -1 -> back = right? facing -1, back = right)
  p2.input = { ...p2.input, left: false, right: true };
  const hpBefore = p2.health;
  stepMatch(m, INPUT_BITS.fireball, 0);
  for (let t = 0; t < 200 && m.projectiles.length === 0; t++) stepMatch(m, 0, 0);
  assert.ok(m.projectiles.length > 0, 'projectile spawned');
  for (let t = 0; t < 400 && m.projectiles.length > 0; t++) stepMatch(m, 0, 0);
  assert.ok(p2.health < hpBefore, 'fireball dealt chip damage through the block');
});

// ------------------------------------------------------------- melee FX ----

test('impact spark is placed at the hitbox vertical center (impact height)', () => {
  const m = { events: [], projectiles: [], pendingKOs: [] };
  const attacker = createFighterState('dragon', 400, 450, 1, true, 0);
  const defender = createFighterState('phoenix', 500, 450, -1, false, 1);
  // a low sweep hitbox near the feet
  const hitbox = { x: 440, y: 450 - 14, w: 79, h: 14, damage: 10, hitstop: 5, hitstun: 10, blockstun: 10, knockbackX: 100, knockbackY: 0, attackType: 'low', isKnockdown: false, attacker: 0 };
  takeDamage(defender, hitbox, attacker, m);
  const spark = m.events.find(e => e.t === 'hitSpark');
  assert.ok(spark, 'hitSpark emitted');
  assert.equal(spark.y, hitbox.y + hitbox.h / 2, 'spark at the hitbox center height, not a fixed body height');
});

test('no uppercut chains: SHORYUKEN cannot be cancelled into another SHORYUKEN', () => {
  const m = { events: [], projectiles: [], pendingKOs: [] };
  const f = createFighterState('dragon', 500, 450, 1, true, 0);
  const opp = createFighterState('phoenix', 700, 450, -1, false, 1);
  f.state = FIGHTER_STATE.ATTACK;
  f.isGrounded = true;
  f.canCancelIntoSpecial = true;
  f.currentAttack = { name: 'SHORYUKEN', phase: 'active', timer: 0, active: 1000, recovery: 10, hasHit: true };
  f.input.justUppercut = true;
  stepFighter(f, opp, m);
  assert.equal(f.currentAttack.name, 'SHORYUKEN', 'uppercut does not chain into uppercut');

  // control: a normal attack CAN still cancel into uppercut
  const m2 = { events: [], projectiles: [], pendingKOs: [] };
  const f2 = createFighterState('dragon', 500, 450, 1, true, 0);
  f2.state = FIGHTER_STATE.ATTACK;
  f2.isGrounded = true;
  f2.canCancelIntoSpecial = true;
  f2.currentAttack = { name: 'HEAVY_PUNCH', animKey: 'heavy_punch', phase: 'active', timer: 0, active: 1000, recovery: 10, hasHit: true };
  f2.input.justUppercut = true;
  stepFighter(f2, opp, m2);
  assert.equal(f2.currentAttack.name, 'SHORYUKEN', 'normal attack cancels into uppercut');
});

test('every attack start emits a windup (preparation cue) event', () => {
  const m = freshMatch();
  toFighting(m);
  stepMatch(m, INPUT_BITS.lightPunch, 0);
  assert.ok(m.events.some(e => e.t === 'windup' && e.f === 0), 'windup event for the attacker');
});

// ------------------------------------------------------------ animation ----

test('sweep (heavy crouch kick) has a longer animation than the light crouch kick', () => {
  assert.equal(ATTACK_DATA.crouching.heavyKick.animKey, 'crouch_sweep');
  assert.equal(ATTACK_DATA.crouching.lightKick.animKey, 'crouch_kick');
  assert.ok(ANIMATIONS.crouch_sweep.frames > ANIMATIONS.crouch_kick.frames, 'sweep anim is longer');
  assert.ok(ANIMATIONS.crouch_sweep.hitFrames[1] < ANIMATIONS.crouch_sweep.frames, 'hitFrames inside the anim');
});

// ------------------------------------------------------------ best-of ------

test('best-of length is configurable per match (roundsToWin)', () => {
  const m = freshMatch();
  assert.equal(m.roundsToWin, GAME_CONFIG.ROUNDS_TO_WIN, 'defaults to BO3 (first to 2)');

  const m5 = freshMatch({ roundsToWin: 3 });
  assert.equal(m5.roundsToWin, 3);
  m5.wins = [2, 1];
  startRound(m5);
  assert.ok(!m5.events.some(e => e.t === 'banner' && e.text === 'FINAL ROUND'), 'not final at 2-1 in BO5');
  m5.wins = [2, 2];
  startRound(m5);
  assert.ok(m5.events.some(e => e.t === 'banner' && e.text === 'FINAL ROUND'), 'final round at 2-2 in BO5');
});

// ---------------------------------------------------------------- elo ------

test('ELO: expected score symmetry and rating update', () => {
  assert.ok(Math.abs(expectedScore(1200, 1200) - 0.5) < 1e-12);
  assert.ok(expectedScore(1400, 1000) > 0.9);
  const [a, b] = applyMatchResult([ELO_START, ELO_START], 0);
  assert.ok(a > ELO_START && b < ELO_START, 'winner gains, loser loses');
  const [c] = applyMatchResult([a, b], 1);
  assert.ok(Math.abs(c - ELO_START) <= Math.abs(a - ELO_START), 'ratings converge back');
  const [e, f] = applyMatchResult([1000, 1000], null); // draw
  assert.equal(e, 1000);
  assert.equal(f, 1000);
});

// ------------------------------------------------------------ keymaps ------

test('keymap remapping: overrides merge over defaults, invalid codes ignored', () => {
  const base = defaultMaps().P1;
  const merged = mergeKeyMap(base, { LIGHT_PUNCH: 'KeyF', UP: 'not a code!!', SUPER: 42 });
  assert.equal(merged.LIGHT_PUNCH, 'KeyF');
  assert.equal(merged.UP, base.UP, 'invalid override ignored');
  assert.equal(merged.SUPER, base.SUPER, 'non-string override ignored');
  assert.equal(merged.DOWN, base.DOWN, 'untouched actions keep defaults');

  // storage round-trip with a fake storage
  const store = new Map();
  const fakeStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  const maps = loadMaps(fakeStorage);
  maps.P2.UP = 'KeyZ';
  saveMaps(maps, fakeStorage);
  const reloaded = loadMaps(fakeStorage);
  assert.equal(reloaded.P2.UP, 'KeyZ');
  assert.equal(reloaded.P1.UP, defaultMaps().P1.UP);
});
