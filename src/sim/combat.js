// Pure combat resolution: pushboxes, melee hit detection (2 phases), projectile
// clashes/hits, hitstop. No Phaser, no clock — hitstop is counted in ticks.

import { GAME_CONFIG } from '../config.js';
import { msToTicks } from './constants.js';
import { FIGHTER_STATE, hurtBoxes, activeHitboxWorld, pushBox, takeDamage } from './fighter.js';
import { projectileCircle } from './projectile.js';

const BLOCK_HITSTOP_TICKS = msToTicks(GAME_CONFIG.HITSTOP.BLOCK);
const CLASH_HITSTOP_TICKS = msToTicks(40);

// Steps combat for one tick. Returns true while the game is frozen in hitstop
// (the expiry tick is not frozen, avoiding one extra frozen tick per hit).
export function stepCombat(m) {
  if (m.hitstopTicks > 0) {
    m.hitstopTicks--;
    return m.hitstopTicks > 0;
  }

  const [p1, p2] = m.fighters;

  // 1. Pushbox Collision (Separation)
  resolvePushboxes(p1, p2);

  // 2. Direct Melee Attack Collisions (2 phases)
  // Phase 1: detect every hit. Nobody takes damage yet, so a fighter's
  // attack is never cancelled before it has been checked.
  const hits = [];
  detectMeleeHit(p1, p2, hits);
  detectMeleeHit(p2, p1, hits);

  // Phase 2: apply the damage once both attacks have been detected
  for (const { attacker, defender, hitbox } of hits) {
    attacker.currentAttack.hasHit = true;
    const result = takeDamage(defender, hitbox, attacker, m);

    // Micro hitstop
    m.hitstopTicks = Math.max(m.hitstopTicks, result.blocked ? BLOCK_HITSTOP_TICKS : hitbox.hitstop);
  }

  // 3. Projectile Collisions
  checkProjectiles(m);

  return false;
}

/**
 * Authentic fighting game pushbox separation with corner handling
 */
function resolvePushboxes(p1, p2) {
  // Skip pushbox separation if either player is airborne or knocked down
  if (!p1.isGrounded || !p2.isGrounded || p1.state === FIGHTER_STATE.KNOCKDOWN || p2.state === FIGHTER_STATE.KNOCKDOWN ||
      p1.state === FIGHTER_STATE.DEFEAT || p2.state === FIGHTER_STATE.DEFEAT) {
    return;
  }

  const b1 = pushBox(p1);
  const b2 = pushBox(p2);

  // AABB overlap check
  const overlapX = (b1.x < b2.x + b2.w) && (b1.x + b1.w > b2.x);
  const overlapY = (b1.y < b2.y + b2.h) && (b1.y + b1.h > b2.y);

  if (overlapX && overlapY) {
    const minX = 70;
    const maxX = GAME_CONFIG.STAGE_WIDTH - 70;

    // Distance to separate
    let diffX;
    if (p1.x < p2.x) {
      diffX = (b1.x + b1.w) - b2.x;
      // P1 is on left, P2 on right
      const p1AtWall = (p1.x <= minX + 10);
      const p2AtWall = (p2.x >= maxX - 10);

      if (p1AtWall && !p2AtWall) {
        p2.x += diffX;
      } else if (p2AtWall && !p1AtWall) {
        p1.x -= diffX;
      } else {
        p1.x -= diffX * 0.5;
        p2.x += diffX * 0.5;
      }
    } else {
      diffX = (b2.x + b2.w) - b1.x;
      // P2 is on left, P1 on right
      const p2AtWall = (p2.x <= minX + 10);
      const p1AtWall = (p1.x >= maxX - 10);

      if (p2AtWall && !p1AtWall) {
        p1.x += diffX;
      } else if (p1AtWall && !p2AtWall) {
        p2.x -= diffX;
      } else {
        p2.x -= diffX * 0.5;
        p1.x += diffX * 0.5;
      }
    }
  }
}

// Phase 1: only detects the hit and stores it. takeDamage is called later in stepCombat().
function detectMeleeHit(attacker, defender, hits) {
  const hitbox = activeHitboxWorld(attacker);
  const attack = attacker.currentAttack;
  if (!hitbox || !attack || attack.hasHit) return;

  const hboxes = hurtBoxes(defender);
  if (!hboxes || hboxes.length === 0) return;

  if (hboxes.some(hb => intersectAABB(hitbox, hb))) {
    hits.push({ attacker, defender, hitbox });
  }
}

function checkProjectiles(m) {
  const projectiles = m.projectiles;
  const [p1, p2] = m.fighters;

  // 1. Projectile vs Projectile Clash (round hitboxes: circle vs circle)
  for (let i = 0; i < projectiles.length; i++) {
    for (let j = i + 1; j < projectiles.length; j++) {
      const pA = projectiles[i];
      const pB = projectiles[j];
      if (!pA.isDead && !pB.isDead && pA.owner !== pB.owner) {
        const cA = projectileCircle(pA);
        const cB = projectileCircle(pB);
        if (cA && cB && intersectCircles(cA, cB)) {
          pA.isDead = true;
          pB.isDead = true;
          m.events.push({ t: 'clash', x: (pA.x + pB.x) / 2, y: (pA.y + pB.y) / 2 });
          m.hitstopTicks = Math.max(m.hitstopTicks, CLASH_HITSTOP_TICKS);
        }
      }
    }
  }

  // 2. Projectile vs Fighters (round hitbox: circle vs AABB hurtboxes)
  for (const proj of projectiles) {
    if (proj.isDead) continue;
    const target = (proj.owner === p1.index) ? p2 : p1;
    const pHitbox = projectileCircle(proj);
    if (!pHitbox) continue;

    const hboxes = hurtBoxes(target);
    for (let i = 0; i < hboxes.length; i++) {
      if (intersectCircleAABB(pHitbox, hboxes[i])) {
        const result = takeDamage(target, pHitbox, m.fighters[proj.owner], m);
        proj.isDead = true;
        m.hitstopTicks = Math.max(m.hitstopTicks, result.blocked ? BLOCK_HITSTOP_TICKS : pHitbox.hitstop);
        break;
      }
    }
  }
}

export function intersectAABB(rectA, rectB) {
  return (
    rectA.x < rectB.x + rectB.w &&
    rectA.x + rectA.w > rectB.x &&
    rectA.y < rectB.y + rectB.h &&
    rectA.y + rectA.h > rectB.y
  );
}

export function intersectCircles(cA, cB) {
  const dx = cA.cx - cB.cx;
  const dy = cA.cy - cB.cy;
  const rr = cA.r + cB.r;
  return dx * dx + dy * dy <= rr * rr;
}

// Closest point on the AABB to the circle center must be within the radius.
export function intersectCircleAABB(c, rect) {
  const nx = Math.max(rect.x, Math.min(c.cx, rect.x + rect.w));
  const ny = Math.max(rect.y, Math.min(c.cy, rect.y + rect.h));
  const dx = c.cx - nx;
  const dy = c.cy - ny;
  return dx * dx + dy * dy <= c.r * c.r;
}
