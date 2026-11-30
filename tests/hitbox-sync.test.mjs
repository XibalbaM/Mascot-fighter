// Hitbox <-> animation sync tests (the invariant: an attack's hitbox is active
// exactly while the animation displays its hitFrames, and geometry comes from
// data/hitboxes.js). Run with: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const { ANIMATIONS } = await import(`${SRC}/data/animations.js`);
const { getAttackHitbox, getHurtboxSpec, getPushboxSpec, getProjectileSpawn } = await import(`${SRC}/data/hitboxes.js`);
const { ATTACK_DATA, createFighterState, hurtBoxes, pushBox, activeHitboxWorld } = await import(`${SRC}/sim/fighter.js`);
const { msToTicks } = await import(`${SRC}/sim/constants.js`);
const { createMatchState, stepMatch, PHASE } = await import(`${SRC}/sim/match.js`);
const { INPUT_BITS } = await import(`${SRC}/sim/input.js`);

test('every attack window is derived exactly from ANIMATIONS hitFrames', () => {
  for (const [stance, table] of Object.entries(ATTACK_DATA)) {
    for (const [key, data] of Object.entries(table)) {
      const a = ANIMATIONS[data.animKey];
      assert.ok(a, `anim ${data.animKey} (${stance}.${key}) exists`);
      assert.ok(a.hitFrames, `anim ${data.animKey} has hitFrames`);
      const frameMs = 1000 / a.frameRate;
      assert.equal(data.startup, msToTicks(a.hitFrames[0] * frameMs), `${stance}.${key} startup = hitFrames[0] frames`);
      assert.equal(data.active, msToTicks((a.hitFrames[1] - a.hitFrames[0] + 1) * frameMs), `${stance}.${key} active = hit frame count`);
      assert.equal(data.recovery, msToTicks(Math.max(0, (a.frames - 1 - a.hitFrames[1])) * frameMs), `${stance}.${key} recovery = trailing frames`);
      // the attack lasts exactly as long as the animation (± ceil rounding)
      const total = data.startup + data.active + data.recovery;
      const animTotal = msToTicks(a.frames * frameMs);
      assert.ok(Math.abs(total - animTotal) <= 2, `${stance}.${key}: attack ${total} ticks ~= anim ${animTotal} ticks`);
    }
  }
});

test('per-character hitbox geometry comes from data/hitboxes.js', () => {
  // palmtree has a whip fist far from the body
  assert.deepEqual(getAttackHitbox('palmtree', 'standing', 'lightPunch'), { x: 86, y: -132, w: 31, h: 26 });
  // default humanoid rig for characters without overrides
  assert.deepEqual(getAttackHitbox('dragon', 'standing', 'lightPunch'), { x: 4, y: -86, w: 77, h: 20 });
  // specials
  assert.equal(getAttackHitbox('squid', 'special', 'shoryuken').x, -13);
  assert.equal(getAttackHitbox('phoenix', 'special', 'super').x, 20); // default super
  // hurtboxes / pushboxes / projectile spawns
  assert.equal(getHurtboxSpec('squid').standing[0].name, 'mantle');
  assert.equal(getPushboxSpec('palmtree').w, 48);
  assert.equal(getProjectileSpawn('squid').y, -76); // hand height: low enough to clash with other fireballs
  assert.equal(getProjectileSpawn('dragon').x, 92); // default
});

test('sim hurtbox/pushbox use the per-character specs in world coordinates', () => {
  const f = createFighterState('palmtree', 500, 450, 1, true, 0);
  const pb = pushBox(f);
  assert.equal(pb.w, 48);
  assert.equal(pb.x, 500 - 24);
  assert.equal(pb.y, 450 - 150);
  const hb = hurtBoxes(f);
  assert.equal(hb[0].name, 'crown');
  assert.equal(hb[0].x, 500 + (-119));
  assert.equal(hb[0].y, 450 + (-277));
  // crouch switches to the crouch spec
  f.isCrouching = true;
  assert.equal(pushBox(f).h, 100);
  assert.equal(hurtBoxes(f)[0].name, 'crown');
});

test('integration: active hitbox in world coords matches the per-char geometry while the anim is in its hitFrames', () => {
  const m = createMatchState({ seed: 1, p1CharId: 'palmtree', p2CharId: 'phoenix', mode: 'PVP' });
  for (let t = 0; t < 70; t++) stepMatch(m, 0, 0); // reach FIGHTING
  const f = m.fighters[0];
  assert.equal(m.phase, PHASE.FIGHTING);

  // press LP -> standing light punch (palmtree whip fist)
  stepMatch(m, INPUT_BITS.lightPunch, 0);
  assert.equal(f.state, 'ATTACK');
  assert.equal(f.currentAttack.animKey, 'light_punch');

  // step until the attack is active, then check the hitbox window
  let activeAt = -1, endedAt = -1;
  for (let t = 0; t < 30; t++) {
    stepMatch(m, 0, 0);
    if (f.currentAttack?.phase === 'active' && activeAt < 0) activeAt = m.tick;
    if (!f.currentAttack && endedAt < 0) endedAt = m.tick;
  }
  const atk = ATTACK_DATA.standing.lightPunch;
  assert.ok(activeAt > 0 && endedAt > activeAt, 'attack went active then ended');
  // palmtree attackSpeedFactor is 1.0, so windows are unscaled: active+recovery ticks from active start to attack end
  assert.equal(endedAt - activeAt, atk.active + atk.recovery, 'active+recovery windows match anim hitFrames');
  // while active, the world hitbox equals feet origin + per-char box (facing 1)
  stepMatch(m, 0, 0); // no-op safe
  const box = getAttackHitbox('palmtree', 'standing', 'lightPunch');
  // re-drive to active state for the world check
  const m2 = createMatchState({ seed: 1, p1CharId: 'palmtree', p2CharId: 'phoenix', mode: 'PVP' });
  for (let t = 0; t < 70; t++) stepMatch(m2, 0, 0);
  const f2 = m2.fighters[0];
  stepMatch(m2, INPUT_BITS.lightPunch, 0);
  let world = null;
  for (let t = 0; t < 30 && !world; t++) {
    stepMatch(m2, 0, 0);
    if (f2.currentAttack?.phase === 'active') world = activeHitboxWorld(f2);
  }
  assert.ok(world, 'reached active phase');
  assert.equal(world.x, f2.x + box.x);
  assert.equal(world.y, f2.y + box.y);
  assert.equal(world.w, box.w);
  assert.equal(world.h, box.h);
});

test('anim events carry frameRate = anim rate * attackSpeedFactor for attack anims', () => {
  const m = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  for (let t = 0; t < 70; t++) stepMatch(m, 0, 0);
  const f = m.fighters[0]; // dragon attackSpeed 76 -> factor 1.13
  stepMatch(m, INPUT_BITS.lightPunch, 0);
  const animEvent = m.events.find(e => e.t === 'anim' && e.name === 'light_punch');
  assert.ok(animEvent, 'anim event emitted');
  assert.ok(Math.abs(animEvent.frameRate - ANIMATIONS.light_punch.frameRate * f.attackSpeedFactor) < 1e-9);
  // non-attack anims (e.g. idle at round start) carry the plain rate
  const m2 = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  const idleEvent = m2.events.find(e => e.t === 'anim' && e.name === 'idle');
  assert.equal(idleEvent.frameRate, ANIMATIONS.idle.frameRate);
});
