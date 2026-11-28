// Pure projectile simulation (docs/NETCODE.md §4). Plain data + step function.

import { GAME_CONFIG } from '../config.js';
import { TICK_MS, msToTicks } from './constants.js';

export function createProjectileState(ownerIndex, charId, offenseFactor, x, y, direction) {
  return {
    owner: ownerIndex, // fighter index, not a reference (keeps state serializable)
    charId,
    x, y,
    direction, // 1 or -1
    speed: 460,
    // Scaled by the owner's offense stat like melee damage
    damage: Math.max(1, Math.round(16 * (offenseFactor || 1))),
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

export function projectileHitbox(p) {
  if (p.isDead) return null;
  return {
    x: p.x - p.width / 2,
    y: p.y - p.height / 2,
    w: p.width,
    h: p.height,
    damage: p.damage,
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
