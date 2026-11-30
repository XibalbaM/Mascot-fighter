// Pure projectile simulation (docs/NETCODE.md §4). Plain data + step function.

import { GAME_CONFIG } from '../config.js';
import { TICK_MS, msToTicks } from './constants.js';

// The hadouken's hitbox is a CIRCLE (so jump arcs can clip it cleanly), and its
// damage scales with the distance travelled: slightly nerfed at point-blank,
// stronger the further it flies (recette: "nerf le hadouken et le rendre plus
// fort avec la distance"). Both are pure functions of the projectile state,
// so the sim stays deterministic.
export const PROJECTILE_RADIUS = 14;
export const HADOUKEN_BASE_DAMAGE = 16;
export const HADOUKEN_MIN_FACTOR = 0.85; // at spawn (point-blank nerf)
export const HADOUKEN_MAX_FACTOR = 1.5;  // at max range

export function createProjectileState(ownerIndex, charId, offenseFactor, x, y, direction) {
  const baseDamage = Math.max(1, Math.round(HADOUKEN_BASE_DAMAGE * (offenseFactor || 1)));
  return {
    owner: ownerIndex, // fighter index, not a reference (keeps state serializable)
    charId,
    x, y,
    spawnX: x, // distance travelled is measured from here
    direction, // 1 or -1
    speed: 460,
    // Scaled by the owner's offense stat like melee damage; further scaled by
    // distance in projectileCircle().
    baseDamage,
    damage: Math.max(1, Math.round(baseDamage * HADOUKEN_MIN_FACTOR)), // damage at spawn
    isDead: false,
    width: 36,
    height: 24,
  };
}

export function stepProjectile(p) {
  if (p.isDead) return;
  p.x += p.direction * p.speed * (TICK_MS / 1000);

  // Out of arena bounds
  if (p.x < 20 || p.x > GAME_CONFIG.STAGE_WIDTH - 20) {
    p.isDead = true;
  }
}

// Damage factor from the distance travelled since spawn: MIN at spawn, MAX at
// the far arena bound. Pure function of (x, spawnX) — deterministic.
export function hadoukenDistanceFactor(p) {
  const range = GAME_CONFIG.STAGE_WIDTH - 40;
  const progress = Math.min(1, Math.max(0, Math.abs(p.x - p.spawnX) / range));
  return HADOUKEN_MIN_FACTOR + (HADOUKEN_MAX_FACTOR - HADOUKEN_MIN_FACTOR) * progress;
}

// Round hitbox used for all projectile collisions.
export function projectileCircle(p) {
  if (p.isDead) return null;
  return {
    cx: p.x,
    cy: p.y,
    r: PROJECTILE_RADIUS,
    damage: Math.max(1, Math.round((p.baseDamage ?? p.damage) * hadoukenDistanceFactor(p))),
    hitstop: msToTicks(GAME_CONFIG.HITSTOP.LIGHT),
    hitstun: msToTicks(130),
    blockstun: msToTicks(90),
    knockbackX: 90,
    knockbackY: 0,
    attackType: 'mid',
    isKnockdown: false,
    attacker: p.owner, // fighter index
    isProjectile: true
  };
}

// Axis-aligned bounding box of the circle (kept for the debug overlay).
export function projectileHitbox(p) {
  const c = projectileCircle(p);
  if (!c) return null;
  return {
    x: c.cx - c.r,
    y: c.cy - c.r,
    w: c.r * 2,
    h: c.r * 2,
    damage: c.damage,
    hitstop: c.hitstop,
    hitstun: c.hitstun,
    blockstun: c.blockstun,
    knockbackX: c.knockbackX,
    knockbackY: c.knockbackY,
    attackType: c.attackType,
    isKnockdown: c.isKnockdown,
    attacker: c.attacker,
    isProjectile: true
  };
}
