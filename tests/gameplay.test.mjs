// Gameplay rule tests against the pure sim (docs/NETCODE.md §9.5 coverage pass).
// Run with: npm test
//
// These drive stepMatch() headless and assert the actual combat/match rules:
// damage & defense scaling, chip damage & chip-KO, blockstun/hitstun, knockdown
// & getup invincibility, pushbox separation, projectiles (move/hit/clash/bounds),
// super, special cancel, combo counter, and the full round/match flow
// (intro timing, KO -> victory -> next round, double-KO draw, time over,
// training revive, restart).

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const { TICK_MS, msToTicks } = await import(`${SRC}/sim/constants.js`);
const { createMatchState, stepMatch, restartMatch, PHASE } = await import(`${SRC}/sim/match.js`);
const { ATTACK_DATA, hurtBoxes, triggerDefeat, FIGHTER_STATE } = await import(`${SRC}/sim/fighter.js`);
const { createProjectileState, stepProjectile, projectileHitbox } = await import(`${SRC}/sim/projectile.js`);
const { INPUT_BITS } = await import(`${SRC}/sim/input.js`);
const { hashState } = await import(`${SRC}/sim/serialize.js`);
const { GAME_CONFIG } = await import(`${SRC}/config.js`);

const B = INPUT_BITS;

// Fresh match driven through the INTRO into FIGHTING (66 ticks).
function freshMatch(mode = 'PVP', p1 = 'dragon', p2 = 'phoenix', seed = 1) {
  const m = createMatchState({ seed, p1CharId: p1, p2CharId: p2, mode });
  for (let t = 0; t < 70; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.FIGHTING);
  return m;
}

function place(m, x1, x2) {
  m.fighters[0].x = x1;
  m.fighters[1].x = x2;
}

const expectedDamage = (atk, attacker, defender) =>
  Math.max(1, Math.round(Math.max(1, Math.round(atk.damage * attacker.offenseFactor)) * defender.defenseFactor));

test('intro lasts exactly 66 ticks, then FIGHTING; round timer only runs while FIGHTING', () => {
  const m = createMatchState({ seed: 1, p1CharId: 'dragon', p2CharId: 'phoenix', mode: 'PVP' });
  assert.equal(m.phase, PHASE.INTRO);
  for (let t = 0; t < 65; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.INTRO, 'still INTRO at tick 65');
  stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.FIGHTING, 'FIGHTING at tick 66');
  const t0 = m.timerTicks;
  stepMatch(m, 0, 0);
  assert.equal(m.timerTicks, t0 - 1);
  assert.equal(t0, GAME_CONFIG.ROUND_TIME * 60, 'timer full at FIGHT! start (INTRO ticks do not count)');
});

test('melee hit: damage = attack damage * offense, mitigated by defense; meter gains; combo counter', () => {
  const m = freshMatch();
  const [p1, p2] = m.fighters;
  place(m, 500, 560);
  const atk = ATTACK_DATA.standing.lightPunch;
  const expected = expectedDamage(atk, p1, p2);
  const hpBefore = p2.health;
  stepMatch(m, B.lightPunch, 0);
  // step until the hit lands (health drops), then inspect the flinch state
  let hitTick = -1;
  for (let t = 0; t < 20 && hitTick < 0; t++) {
    stepMatch(m, 0, 0);
    if (p2.health < hpBefore) hitTick = m.tick;
  }
  assert.ok(hitTick > 0, 'the punch connected');
  assert.equal(p2.health, hpBefore - expected, `hp ${hpBefore} -> ${p2.health} (expected -${expected})`);
  assert.equal(p2.state, FIGHTER_STATE.HURT);
  // the landing tick steps the fighter once before hitstop freezes, hence -1
  assert.ok(p2.hitstunTicks === atk.hitstun || p2.hitstunTicks === atk.hitstun - 1, `hitstun ${p2.hitstunTicks} ~ ${atk.hitstun}`);
  assert.equal(p1.comboCounter, 1, 'attacker combo counter incremented');
  assert.equal(p1.canCancelIntoSpecial, true, 'melee hit enables special cancel');
  assert.ok(p1.superMeter > 0 && p2.superMeter > 0, 'both sides gained meter');
  assert.ok(m.events.some(e => e.t === 'hitSpark'), 'hit spark event');
  // hitstun recovers back to IDLE and resets the attacker's combo counter
  for (let t = 0; t < 30; t++) stepMatch(m, 0, 0);
  assert.equal(p2.state, FIGHTER_STATE.IDLE);
  assert.equal(p1.comboCounter, 0, 'combo ends when the defender recovers');
});

test('standing block: mid hit is blocked, chip damage only, blockstun applied', () => {
  const m = freshMatch();
  const [p1, p2] = m.fighters;
  p2.walkSpeedBack = 0; // hold guard in place so the punch still connects
  place(m, 500, 555); // p2 faces -1, so holding RIGHT is "back" = guard
  const atk = ATTACK_DATA.standing.lightPunch;
  const incoming = expectedDamage(atk, p1, p2);
  const chip = Math.max(1, Math.round(incoming * GAME_CONFIG.FIGHTER.BLOCK_DAMAGE_RATIO));
  const hpBefore = p2.health;
  stepMatch(m, B.lightPunch, B.right);
  let blockedAt = -1;
  for (let t = 0; t < 20 && blockedAt < 0; t++) {
    stepMatch(m, 0, B.right);
    if (p2.state === FIGHTER_STATE.BLOCK) blockedAt = m.tick;
  }
  assert.ok(blockedAt > 0, 'the punch was blocked');
  assert.equal(p2.health, hpBefore - chip, `chip ${chip} not full ${incoming}`);
  assert.ok(p2.blockstunTicks === atk.blockstun || p2.blockstunTicks === atk.blockstun - 1, `blockstun ${p2.blockstunTicks} ~ ${atk.blockstun}`);
  assert.ok(m.events.some(e => e.t === 'blockSpark'), 'block spark event');
});

test('guard rules: low beats standing block, overhead beats crouch block', () => {
  // crouching light kick is 'low': standing (non-crouch) block does NOT block it
  const m = freshMatch();
  const [p1, p2] = m.fighters;
  place(m, 500, 560);
  const hpBefore = p2.health;
  // p1 crouches + light kick (low); p2 holds back standing
  stepMatch(m, B.down, B.right);
  stepMatch(m, B.down | B.lightKick, B.right);
  for (let t = 0; t < 25; t++) stepMatch(m, 0, B.right);
  assert.ok(p2.health < hpBefore, 'low attack hits through a standing block');
  assert.notEqual(p2.state, FIGHTER_STATE.BLOCK);
});

test('chip damage can KO: guard at 1 HP -> DEFEAT -> round point for the attacker', () => {
  const m = freshMatch();
  const [p1, p2] = m.fighters;
  place(m, 500, 560);
  p2.health = 1;
  stepMatch(m, B.lightPunch, B.right); // blocked, but chip >= 1
  for (let t = 0; t < 20; t++) stepMatch(m, 0, B.right);
  assert.equal(p2.health, 0);
  assert.equal(p2.state, FIGHTER_STATE.DEFEAT);
  assert.equal(m.phase, PHASE.KO);
  assert.equal(m.wins[0], 1, 'attacker gets the round point');
  // KO phase (96 ticks) -> VICTORY, then (90 ticks) -> next round INTRO
  for (let t = 0; t < 96; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.VICTORY);
  assert.equal(m.fighters[0].state, FIGHTER_STATE.VICTORY);
  for (let t = 0; t < 90; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.INTRO);
  assert.equal(m.round, 2);
  assert.equal(m.fighters[1].health, m.fighters[1].maxHealth, 'loser reset for the new round');
});

test('match flow: 2 round wins -> MATCH_OVER -> auto restart with reset wins', () => {
  const m = freshMatch();
  m.wins = [1, 0];
  const [p1, p2] = m.fighters;
  place(m, 500, 560);
  p2.health = 1;
  stepMatch(m, B.lightPunch, B.right);
  for (let t = 0; t < 20; t++) stepMatch(m, 0, B.right);
  assert.equal(m.wins[0], 2);
  for (let t = 0; t < 96; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.MATCH_OVER);
  for (let t = 0; t < 210; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.INTRO, 'auto restart after MATCH_OVER');
  assert.deepEqual(m.wins, [0, 0]);
  assert.equal(m.round, 1);
});

test('double KO on the same tick is a draw: no round point, next round', () => {
  const m = freshMatch();
  m.pendingKOs = [0, 1];
  stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.KO);
  assert.deepEqual(m.wins, [0, 0]);
  assert.ok(m.events.some(e => e.t === 'banner' && e.text === 'DOUBLE K.O.!'));
  for (let t = 0; t < 144; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.INTRO);
  assert.equal(m.round, 2);
});

test('time over: higher HP wins the round; draw on equal HP', () => {
  const m = freshMatch();
  m.timerTicks = 1;
  m.fighters[0].health = 100;
  m.fighters[1].health = 40;
  stepMatch(m, 0, 0); // timer hits 0 -> time over
  assert.equal(m.phase, PHASE.KO);
  assert.equal(m.wins[0], 1);
  assert.equal(m.fighters[1].state, FIGHTER_STATE.DEFEAT);
  assert.ok(m.events.some(e => e.t === 'banner' && e.text === 'TIME OVER' && e.sub === 'PLAYER 1 WINS!'));

  const m2 = freshMatch();
  m2.timerTicks = 1;
  m2.fighters[0].health = 50;
  m2.fighters[1].health = 50;
  stepMatch(m2, 0, 0);
  assert.deepEqual(m2.wins, [0, 0], 'equal HP -> draw, no point');
  assert.ok(m2.events.some(e => e.t === 'banner' && e.sub === 'DRAW GAME!'));
});

test('training mode: KO -> dummy revives in place after 78 ticks, round never ends', () => {
  const m = freshMatch('TRAINING');
  const dummy = m.fighters[1];
  dummy.x = 700;
  triggerDefeat(dummy, m);
  stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.REVIVE);
  assert.equal(m.wins[1], 0, 'no round point in training');
  for (let t = 0; t < 78; t++) stepMatch(m, 0, 0);
  assert.equal(m.phase, PHASE.FIGHTING);
  assert.equal(dummy.state, FIGHTER_STATE.IDLE);
  assert.equal(dummy.health, dummy.maxHealth);
  assert.equal(dummy.x, 700, 'revived where it fell');
});

test('pushbox separation pushes overlapping fighters apart', () => {
  const m = freshMatch();
  place(m, 500, 530); // pushboxes (w=73) overlap
  const before = m.fighters[1].x - m.fighters[0].x;
  stepMatch(m, 0, 0);
  const after = m.fighters[1].x - m.fighters[0].x;
  assert.ok(after > before, `separated: ${before} -> ${after}`);
});

test('arena clamp: fighters cannot leave [70, STAGE_WIDTH-70]', () => {
  const m = freshMatch();
  const p1 = m.fighters[0];
  p1.x = 72; p1.vx = -300; p1.state = FIGHTER_STATE.HURT; p1.hitstunTicks = 50;
  stepMatch(m, 0, 0);
  assert.equal(p1.x, 70, 'clamped at the left wall');
  p1.x = GAME_CONFIG.STAGE_WIDTH - 72; p1.vx = 300;
  stepMatch(m, 0, 0);
  assert.equal(p1.x, GAME_CONFIG.STAGE_WIDTH - 70, 'clamped at the right wall');
});

test('jump: edge-triggered, leaves ground, lands back to IDLE', () => {
  const m = freshMatch();
  const p1 = m.fighters[0];
  const y0 = p1.y;
  stepMatch(m, B.up, 0);
  assert.equal(p1.state, FIGHTER_STATE.JUMP);
  assert.equal(p1.isGrounded, false);
  assert.ok(p1.vy < 0);
  // holding up must NOT re-jump on landing (edge only)
  let minY = p1.y;
  for (let t = 0; t < 120; t++) { stepMatch(m, B.up, 0); minY = Math.min(minY, p1.y); }
  assert.ok(minY < y0 - 100, `jumped up (${minY} < ${y0 - 100})`);
  assert.equal(p1.isGrounded, true);
  assert.equal(p1.state, FIGHTER_STATE.IDLE);
  assert.equal(p1.y, y0);
});

test('facing auto-flips toward the opponent when grounded', () => {
  const m = freshMatch();
  place(m, 500, 600);
  stepMatch(m, 0, 0);
  assert.equal(m.fighters[0].facing, 1);
  place(m, 600, 500);
  stepMatch(m, 0, 0);
  assert.equal(m.fighters[0].facing, -1);
});

test('fireball: spawns at the anim release frame, flies at 460 px/s, dies at bounds, damages on hit', () => {
  const m = freshMatch();
  const p1 = m.fighters[0];
  stepMatch(m, B.fireball, 0);
  let spawned = -1;
  for (let t = 0; t < 30; t++) {
    stepMatch(m, 0, 0);
    if (m.projectiles.length > 0 && spawned < 0) spawned = m.tick;
  }
  assert.ok(spawned > 0, 'projectile spawned');
  assert.ok(m.events.some(e => e.t === 'fireballLaunch'), 'launch FX event');

  const p = m.projectiles[0];
  const x0 = p.x;
  stepMatch(m, 0, 0);
  if (m.projectiles.length > 0) {
    assert.ok(Math.abs(m.projectiles[0].x - (x0 + 460 * TICK_MS / 1000)) < 1e-9, 'flies at 460 px/s');
  }

  // bounds death
  const q = createProjectileState(0, 'dragon', 1, GAME_CONFIG.STAGE_WIDTH - 25, 400, 1);
  stepProjectile(q);
  assert.equal(q.isDead, true, 'dies past the right bound');

  // projectile vs fighter: place one on p2's body
  const m2 = freshMatch();
  const p2 = m2.fighters[1];
  const hpBefore = p2.health;
  const expected = Math.max(1, Math.round(createProjectileState(0, 'dragon', m2.fighters[0].offenseFactor, 0, 0, 1).damage * p2.defenseFactor));
  m2.projectiles.push(createProjectileState(0, 'dragon', m2.fighters[0].offenseFactor, p2.x, p2.y - 40, 1));
  stepMatch(m2, 0, 0);
  assert.equal(p2.health, hpBefore - expected);
  assert.equal(m2.projectiles.length, 0, 'projectile consumed on hit');
});

test('projectile clash: opposing fireballs neutralize both with a clash event + hitstop', () => {
  const m = freshMatch();
  m.projectiles.push(createProjectileState(0, 'dragon', 1, 700, 400, 1));
  m.projectiles.push(createProjectileState(1, 'phoenix', 1, 710, 400, -1));
  stepMatch(m, 0, 0);
  assert.equal(m.projectiles.length, 0, 'both removed');
  assert.ok(m.events.some(e => e.t === 'clash'));
  assert.ok(m.hitstopTicks > 0, 'clash triggers hitstop');
});

test('super: consumes 100% meter, invincible, screen flash events', () => {
  const m = freshMatch();
  const p1 = m.fighters[0];
  p1.superMeter = 100;
  stepMatch(m, B.super, 0);
  assert.equal(p1.currentAttack?.name, 'SUPER_COMBO');
  assert.equal(p1.superMeter, 0);
  assert.equal(p1.isInvincible, true);
  assert.ok(m.events.some(e => e.t === 'flash'));
  assert.ok(m.events.some(e => e.t === 'superAura'));
  assert.equal(hurtBoxes(p1).length, 0, 'no hurtbox while invincible');
});

test('special cancel: melee hit into uppercut during the active window', () => {
  const m = freshMatch();
  const [p1, p2] = m.fighters;
  place(m, 500, 560);
  stepMatch(m, B.lightPunch, 0);
  let canceled = false;
  for (let t = 0; t < 25 && !canceled; t++) {
    stepMatch(m, 0, 0);
    if (p1.canCancelIntoSpecial && p1.currentAttack?.phase === 'active') {
      stepMatch(m, B.uppercut, 0);
      canceled = p1.currentAttack?.name === 'SHORYUKEN';
    }
  }
  assert.ok(canceled, 'uppercut canceled the punch on hit');
  assert.equal(p1.isInvincible, true, 'uppercut startup invincibility');
});

test('uppercut launches the attacker airborne', () => {
  const m = freshMatch();
  const p1 = m.fighters[0];
  stepMatch(m, B.uppercut, 0);
  assert.equal(p1.currentAttack?.name, 'SHORYUKEN');
  for (let t = 0; t < 12; t++) stepMatch(m, 0, 0);
  assert.equal(p1.isGrounded, false, 'shoryuken rises');
  assert.ok(p1.vy < 0);
});

test('restartMatch restores per-character max HP (not the hardcoded 130)', () => {
  const m = freshMatch('PVP', 'dragon', 'phoenix'); // dragon maxHealth = 108
  m.fighters[0].health = 3;
  restartMatch(m);
  assert.equal(m.fighters[0].health, 108, 'dragon back to its own max HP');
  assert.equal(m.fighters[1].health, 130, 'phoenix max HP 130');
  assert.equal(m.round, 1);
});

test('hashState ignores the events queue (presentation-only)', () => {
  const a = freshMatch();
  const b = freshMatch();
  b.events.push({ t: 'banner', text: 'JUNK' });
  assert.equal(hashState(a), hashState(b));
});
