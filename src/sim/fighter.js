// Pure fighter simulation — no Phaser, no DOM, no clock, no randomness.
// Part of the deterministic lockstep sim (docs/NETCODE.md §3/§4).
//
// A FighterState is plain serializable data. All durations are TICKS (60 Hz),
// converted from the legacy ms values in GAME_CONFIG / ATTACK_DATA via
// msToTicks (which reproduces the exact 60 fps frame counts). Side effects
// (animations, sounds, particles, shake, banners, KO...) are pushed as typed
// events into match.events[]; the presentation layer drains them once per tick.

import { GAME_CONFIG } from '../config.js';
import { getCharacter } from '../data/characters.js';
import { ANIMATIONS } from '../data/animations.js';
import { getAttackHitbox, getHurtboxSpec, getPushboxSpec, getProjectileSpawn } from '../data/hitboxes.js';
import { TICK_MS, msToTicks } from './constants.js';
import { createProjectileState } from './projectile.js';

export const FIGHTER_STATE = {
  IDLE: 'IDLE',
  WALK_FWD: 'WALK_FWD',
  WALK_BACK: 'WALK_BACK',
  CROUCH: 'CROUCH',
  JUMP: 'JUMP',
  ATTACK: 'ATTACK',
  HURT: 'HURT',
  BLOCK: 'BLOCK',
  KNOCKDOWN: 'KNOCKDOWN',
  GETUP: 'GETUP',
  VICTORY: 'VICTORY',
  DEFEAT: 'DEFEAT'
};

// Per-tick input intent flags, written once per tick by the input source
// (local player, AI, or remote peer) before stepMatch() runs.
export function createEmptyInput() {
  return {
    up: false, justUp: false,
    down: false,
    left: false, right: false,
    lightPunch: false, heavyPunch: false, lightKick: false, heavyKick: false,
    fireball: false, uppercut: false, super: false,
    justLightPunch: false, justHeavyPunch: false,
    justLightKick: false, justHeavyKick: false,
    justFireball: false, justUppercut: false, justSuper: false,
  };
}

// Normal attack balance data, indexed by stance and input: damage, stun,
// knockback, hitstop, attack type. Timing (startup/active/recovery) is NOT
// stored here — it is derived from ANIMATIONS[animKey].hitFrames, the same
// table the presentation layer plays, so the hitbox is active exactly while
// the animation shows the limb extended. Hitbox GEOMETRY comes from
// data/hitboxes.js (per-character, derived from the sprite frames).
const RAW_ATTACK_DATA = {
  standing: {
    lightPunch: { animKey: 'light_punch', damage: 6, hitstop: GAME_CONFIG.HITSTOP.LIGHT, hitstun: 200, blockstun: 160, knockbackX: 120, knockbackY: 0, isKnockdown: false, attackType: 'mid' },
    heavyPunch: { animKey: 'heavy_punch', damage: 15, hitstop: GAME_CONFIG.HITSTOP.HEAVY, hitstun: 300, blockstun: 230, knockbackX: 260, knockbackY: 0, isKnockdown: false, attackType: 'mid' },
    lightKick: { animKey: 'light_kick', damage: 7, hitstop: GAME_CONFIG.HITSTOP.LIGHT, hitstun: 210, blockstun: 170, knockbackX: 140, knockbackY: 0, isKnockdown: false, attackType: 'mid' },
    heavyKick: { animKey: 'heavy_kick', damage: 16, hitstop: GAME_CONFIG.HITSTOP.HEAVY, hitstun: 310, blockstun: 240, knockbackX: 280, knockbackY: 0, isKnockdown: false, attackType: 'mid' }
  },
  crouching: {
    lightPunch: { animKey: 'crouch_punch', damage: 5, hitstop: GAME_CONFIG.HITSTOP.LIGHT, hitstun: 180, blockstun: 150, knockbackX: 100, knockbackY: 0, isKnockdown: false, attackType: 'mid' },
    heavyPunch: { animKey: 'crouch_punch', damage: 12, hitstop: GAME_CONFIG.HITSTOP.HEAVY, hitstun: 260, blockstun: 210, knockbackX: 180, knockbackY: 0, isKnockdown: false, attackType: 'mid' },
    lightKick: { animKey: 'crouch_kick', damage: 6, hitstop: GAME_CONFIG.HITSTOP.LIGHT, hitstun: 200, blockstun: 170, knockbackX: 110, knockbackY: 0, isKnockdown: false, attackType: 'low' },
    // the sweep (balayage) gets its own longer animation than the light crouch kick
    heavyKick: { animKey: 'crouch_sweep', damage: 14, hitstop: GAME_CONFIG.HITSTOP.HEAVY, hitstun: 320, blockstun: 240, knockbackX: 250, knockbackY: -220, isKnockdown: true, attackType: 'low' }
  },
  air: {
    lightPunch: { animKey: 'jump_punch', damage: 7, hitstop: GAME_CONFIG.HITSTOP.LIGHT, hitstun: 280, blockstun: 200, knockbackX: 160, knockbackY: 0, isKnockdown: false, attackType: 'overhead' },
    heavyPunch: { animKey: 'jump_punch', damage: 12, hitstop: GAME_CONFIG.HITSTOP.HEAVY, hitstun: 280, blockstun: 200, knockbackX: 160, knockbackY: 0, isKnockdown: false, attackType: 'overhead' },
    lightKick: { animKey: 'jump_kick', damage: 8, hitstop: GAME_CONFIG.HITSTOP.LIGHT, hitstun: 300, blockstun: 220, knockbackX: 200, knockbackY: 0, isKnockdown: false, attackType: 'overhead' },
    heavyKick: { animKey: 'jump_kick', damage: 14, hitstop: GAME_CONFIG.HITSTOP.HEAVY, hitstun: 300, blockstun: 220, knockbackX: 200, knockbackY: 0, isKnockdown: false, attackType: 'overhead' }
  }
};

// Derive attack phase windows (ms) from the animation's hitFrames:
// startup = frames before the first hit frame, active = the hit frames,
// recovery = frames after the last hit frame. Total = the anim duration, so
// the sim's attack ends exactly when the animation ends.
function animWindowsMs(animKey) {
  const a = ANIMATIONS[animKey];
  if (!a || !a.hitFrames) throw new Error(`attack anim "${animKey}" is missing from ANIMATIONS or has no hitFrames`);
  const frameMs = 1000 / a.frameRate;
  return {
    startup: a.hitFrames[0] * frameMs,
    active: (a.hitFrames[1] - a.hitFrames[0] + 1) * frameMs,
    recovery: Math.max(0, (a.frames - 1 - a.hitFrames[1])) * frameMs,
  };
}

const DURATION_KEYS = ['hitstop', 'hitstun', 'blockstun'];

export const ATTACK_DATA = Object.fromEntries(
  Object.entries(RAW_ATTACK_DATA).map(([stance, table]) => [
    stance,
    Object.fromEntries(Object.entries(table).map(([key, data]) => {
      const w = animWindowsMs(data.animKey);
      return [key, {
        ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, DURATION_KEYS.includes(k) ? msToTicks(v) : v])),
        startup: msToTicks(w.startup),
        active: msToTicks(w.active),
        recovery: msToTicks(w.recovery),
      }];
    }))
  ])
);

// Special move windows, derived the same way (special_hadouken's hitFrames
// start at the release frame, where the projectile spawns).
const HADOUKEN_W = animWindowsMs('special_hadouken');
const SHORYUKEN_W = animWindowsMs('special_shoryuken');

// Input priority when several attack buttons are pressed on the same tick
const ATTACK_PRIORITY = ['lightPunch', 'heavyPunch', 'lightKick', 'heavyKick'];

// Pre-computed tick durations (were ms compared against wall-clock timers)
const HEAVY_HITSTOP_TICKS = msToTicks(GAME_CONFIG.HITSTOP.HEAVY);
const SUPER_HITSTOP_TICKS = msToTicks(GAME_CONFIG.HITSTOP.SUPER);
const KNOCKDOWN_TICKS = msToTicks(700);
const GETUP_TICKS = msToTicks(400);
const GETUP_INVINCIBILITY_TICKS = msToTicks(600);
const KNOCKDOWN_BOUNCE_WINDOW_TICKS = msToTicks(50);
const BLOCKSTUN_DEFAULT_TICKS = msToTicks(160);
const HITSTUN_DEFAULT_TICKS = msToTicks(220);
const UPPERCUT_INVINCIBILITY_TICKS = msToTicks(160);
const SUPER_INVINCIBILITY_TICKS = msToTicks(300);
const MIN_STARTUP_TICKS = msToTicks(30);
const MIN_RECOVERY_TICKS = msToTicks(40);

const PER_TICK_DELTA = TICK_MS / 1000; // the sim only ever steps one 60 Hz tick

export function createFighterState(charId, x, y, facing, isPlayer1, index) {
  const charConfig = getCharacter(charId);
  const stats = charConfig.stats;
  const maxHealth = stats.hp || GAME_CONFIG.FIGHTER.MAX_HEALTH;
  const defenseFactor = Math.max(0.65, 1.0 - ((stats.defense - 50) * 0.005));
  const offenseFactor = Math.max(0.7, 1.0 + ((stats.offense - 50) * 0.004));
  const speedFactor = Math.max(0.7, 1.0 + ((stats.speed - 50) * 0.005));
  const attackSpeedFactor = Math.max(0.75, 1.0 + ((stats.attackSpeed - 50) * 0.005));

  return {
    index,
    charId,
    isPlayer1,
    name: charConfig.name,
    avatarColor: charConfig.avatarColor || '#ff4757',
    specialColor: charConfig.palette?.specialColor || '#ffa502',
    facing,
    x, y,
    vx: 0, vy: 0,
    lungeVx: 0, // decaying forward impulse of heavy attacks (separate from vx)
    groundY: GAME_CONFIG.GROUND_Y,
    maxHealth,
    health: maxHealth,
    superMeter: 0,
    maxSuper: GAME_CONFIG.FIGHTER.MAX_SUPER,
    wins: 0,
    defenseFactor,
    offenseFactor,
    speedFactor,
    attackSpeedFactor,
    walkSpeedFwd: GAME_CONFIG.FIGHTER.WALK_SPEED_FWD * speedFactor,
    walkSpeedBack: GAME_CONFIG.FIGHTER.WALK_SPEED_BACK * speedFactor,
    state: FIGHTER_STATE.IDLE,
    isGrounded: true,
    isCrouching: false,
    isBlocking: false,
    isInvincible: false,
    currentAttack: null,
    activeHitbox: null,
    comboCounter: 0,
    canCancelIntoSpecial: false,
    stateTicks: 0,
    hitstunTicks: 0,
    blockstunTicks: 0,
    invincibilityTicks: 0,
    input: createEmptyInput(),
    width: GAME_CONFIG.FIGHTER.WIDTH,
    height: GAME_CONFIG.FIGHTER.HEIGHT,
  };
}

export function resetRound(f, x, facing, m) {
  f.x = x;
  f.y = f.groundY;
  f.vx = 0;
  f.vy = 0;
  f.facing = facing;
  f.health = f.maxHealth;
  f.isGrounded = true;
  f.isCrouching = false;
  f.isBlocking = false;
  f.isInvincible = false;
  f.currentAttack = null;
  f.activeHitbox = null;
  f.hitstunTicks = 0;
  f.blockstunTicks = 0;
  f.invincibilityTicks = 0;
  f.stateTicks = 0;
  f.comboCounter = 0;
  f.canCancelIntoSpecial = false;
  f.lungeVx = 0;
  f.state = FIGHTER_STATE.IDLE;
  f.input = createEmptyInput();
  pushAnim(m, f, 'idle');
}

// One deterministic 60 Hz step of a fighter. `opp` is the other FighterState.
export function stepFighter(f, opp, m) {
  // Timers (ticks)
  if (f.hitstunTicks > 0) {
    f.hitstunTicks--;
    if (f.hitstunTicks <= 0) recoverFromHit(f, opp, m);
  }
  if (f.blockstunTicks > 0) {
    f.blockstunTicks--;
    if (f.blockstunTicks <= 0) recoverFromBlock(f, m);
  }
  if (f.invincibilityTicks > 0) {
    f.invincibilityTicks--;
    if (f.invincibilityTicks <= 0) f.isInvincible = false;
  }

  // Facing updates (grounded non-attacking fighters face opponent)
  if (opp && f.isGrounded && f.state !== FIGHTER_STATE.ATTACK &&
      f.state !== FIGHTER_STATE.HURT && f.state !== FIGHTER_STATE.KNOCKDOWN &&
      f.state !== FIGHTER_STATE.GETUP && f.state !== FIGHTER_STATE.DEFEAT) {
    f.facing = f.x < opp.x ? 1 : -1;
  }

  handleStateLogic(f, opp, m);
  applyPhysics(f, m);
}

function handleStateLogic(f, opp, m) {
  switch (f.state) {
    case FIGHTER_STATE.IDLE:
    case FIGHTER_STATE.WALK_FWD:
    case FIGHTER_STATE.WALK_BACK:
    case FIGHTER_STATE.CROUCH:
      handleGroundedInputs(f, m);
      break;

    case FIGHTER_STATE.JUMP:
      handleAirborneInputs(f, m);
      break;

    case FIGHTER_STATE.ATTACK:
      handleAttackUpdate(f, m);
      break;

    case FIGHTER_STATE.KNOCKDOWN:
      f.stateTicks++;
      if (f.stateTicks > KNOCKDOWN_TICKS) {
        f.state = FIGHTER_STATE.GETUP;
        f.stateTicks = 0;
        f.isInvincible = true;
        f.invincibilityTicks = GETUP_INVINCIBILITY_TICKS;
        pushAnim(m, f, 'getup');
      }
      break;

    case FIGHTER_STATE.GETUP:
      f.stateTicks++;
      if (f.stateTicks > GETUP_TICKS) {
        f.state = FIGHTER_STATE.IDLE;
        pushAnim(m, f, 'idle');
      }
      break;

    case FIGHTER_STATE.VICTORY:
    case FIGHTER_STATE.DEFEAT:
      f.vx = 0;
      break;
  }
}

function handleGroundedInputs(f, m) {
  // 1. Attack / Special move priority checks
  if (checkAttackTriggers(f, m)) return;

  // 2. Jumping (edge-triggered: holding up doesn't bunny-hop)
  if (f.input.justUp && f.isGrounded) {
    initiateJump(f, m);
    return;
  }

  // 3. Crouching
  if (f.input.down) {
    f.isCrouching = true;
    f.vx = 0;
    if (f.state !== FIGHTER_STATE.CROUCH) {
      f.state = FIGHTER_STATE.CROUCH;
      pushAnim(m, f, 'crouch');
    }
    return;
  } else {
    f.isCrouching = false;
  }

  // 4. Walking & Guarding
  const moveLeft = f.input.left;
  const moveRight = f.input.right;

  if (moveLeft || moveRight) {
    const movingForward = (f.facing === 1 && moveRight) || (f.facing === -1 && moveLeft);

    if (movingForward) {
      f.vx = f.facing * f.walkSpeedFwd;
      if (f.state !== FIGHTER_STATE.WALK_FWD) {
        f.state = FIGHTER_STATE.WALK_FWD;
        pushAnim(m, f, 'walk_fwd');
      }
    } else {
      // Walking backwards = Auto-guard ready!
      f.vx = -f.facing * f.walkSpeedBack;
      if (f.state !== FIGHTER_STATE.WALK_BACK) {
        f.state = FIGHTER_STATE.WALK_BACK;
        pushAnim(m, f, 'walk_back');
      }
    }
  } else {
    f.vx = 0;
    if (f.state !== FIGHTER_STATE.IDLE) {
      f.state = FIGHTER_STATE.IDLE;
      pushAnim(m, f, 'idle');
    }
  }
}

function initiateJump(f, m) {
  f.isGrounded = false;
  f.state = FIGHTER_STATE.JUMP;
  f.vy = GAME_CONFIG.FIGHTER.JUMP_FORCE;

  if (f.input.right) {
    f.vx = (f.facing === 1 ? GAME_CONFIG.FIGHTER.WALK_SPEED_FWD : GAME_CONFIG.FIGHTER.WALK_SPEED_BACK) * 1.15;
  } else if (f.input.left) {
    f.vx = (f.facing === -1 ? GAME_CONFIG.FIGHTER.WALK_SPEED_FWD : GAME_CONFIG.FIGHTER.WALK_SPEED_BACK) * -1.15;
  } else {
    f.vx = 0;
  }

  pushAnim(m, f, 'jump_up');
  m.events.push({ t: 'sound', name: 'whoosh', pitch: 1.2 });
  m.events.push({ t: 'dust', x: f.x, y: f.groundY });
}

function handleAirborneInputs(f, m) {
  // Air attack triggers (jump-ins are overheads)
  if (f.input.justLightPunch || f.input.justHeavyPunch) {
    startAttack(f, 'air', f.input.justHeavyPunch ? 'heavyPunch' : 'lightPunch', m);
  } else if (f.input.justLightKick || f.input.justHeavyKick) {
    startAttack(f, 'air', f.input.justHeavyKick ? 'heavyKick' : 'lightKick', m);
  }
}

function checkAttackTriggers(f, m) {
  // Super Move Check (Requires 100% EX / Super)
  if (f.input.justSuper && f.superMeter >= 100) {
    executeSuperMove(f, m);
    return true;
  }

  // Special: Fireball (Hadouken)
  if (f.input.justFireball) {
    startSpecialFireball(f, m);
    return true;
  }

  // Special: Uppercut (Shoryuken)
  if (f.input.justUppercut) {
    startSpecialUppercut(f, m);
    return true;
  }

  // Normal attacks come from the ATTACK_DATA table, picked by stance
  const stance = f.isCrouching ? 'crouching' : 'standing';
  for (const key of ATTACK_PRIORITY) {
    const justFlag = 'just' + key.charAt(0).toUpperCase() + key.slice(1);
    if (f.input[justFlag]) {
      startAttack(f, stance, key, m);
      return true;
    }
  }

  return false;
}

function startAttack(f, stance, key, m) {
  const data = ATTACK_DATA[stance][key];
  f.state = FIGHTER_STATE.ATTACK;
  const scaledDamage = Math.max(1, Math.round(data.damage * f.offenseFactor));
  const scaledStartup = Math.max(MIN_STARTUP_TICKS, Math.round(data.startup / f.attackSpeedFactor));
  const scaledRecovery = Math.max(MIN_RECOVERY_TICKS, Math.round(data.recovery / f.attackSpeedFactor));

  f.currentAttack = {
    ...data,
    hitbox: getAttackHitbox(f.charId, stance, key), // per-character geometry
    damage: scaledDamage,
    startup: scaledStartup,
    recovery: scaledRecovery,
    phase: 'startup', // startup -> active -> recovery
    timer: 0,
    hasHit: false,
  };
  f.activeHitbox = null;
  f.canCancelIntoSpecial = false;

  // Slight forward step for grounded heavy attacks: a short decaying impulse
  // (lungeVx) instead of a persistent vx, so the fighter doesn't slide
  // through the whole attack animation
  if (f.isGrounded) {
    f.vx = 0;
    f.lungeVx = data.animKey.includes('heavy') ? f.facing * (60 * f.speedFactor) : 0;
  }

  pushAnim(m, f, data.animKey);
  m.events.push({ t: 'sound', name: 'whoosh', pitch: data.animKey.includes('heavy') ? 0.9 : 1.3 });
  m.events.push({ t: 'windup', f: f.index }); // preparation cue shown during startup
}

function startSpecialFireball(f, m) {
  f.state = FIGHTER_STATE.ATTACK;
  f.canCancelIntoSpecial = false;
  f.currentAttack = {
    name: 'HADOUKEN',
    animKey: 'special_hadouken',
    phase: 'startup',
    // windows derived from the anim's hitFrames: the projectile releases at
    // the first hit frame (the anim's release frame)
    startup: Math.max(msToTicks(50), Math.round(msToTicks(HADOUKEN_W.startup) / f.attackSpeedFactor)),
    active: Math.max(1, Math.round(msToTicks(HADOUKEN_W.active) / f.attackSpeedFactor)),
    recovery: Math.max(msToTicks(60), Math.round(msToTicks(HADOUKEN_W.recovery) / f.attackSpeedFactor)),
    timer: 0,
    hasFiredProjectile: false,
  };
  f.vx = 0;
  f.activeHitbox = null;
  pushAnim(m, f, 'special_hadouken');
  m.events.push({ t: 'sound', name: 'fireball' });
  m.events.push({ t: 'windup', f: f.index });
}

function startSpecialUppercut(f, m) {
  f.state = FIGHTER_STATE.ATTACK;
  f.canCancelIntoSpecial = false;
  f.currentAttack = {
    name: 'SHORYUKEN',
    animKey: 'special_shoryuken',
    phase: 'startup',
    startup: Math.max(msToTicks(30), Math.round(msToTicks(SHORYUKEN_W.startup) / f.attackSpeedFactor)),
    active: Math.max(1, Math.round(msToTicks(SHORYUKEN_W.active) / f.attackSpeedFactor)),
    recovery: Math.max(msToTicks(70), Math.round(msToTicks(SHORYUKEN_W.recovery) / f.attackSpeedFactor)),
    timer: 0,
    damage: Math.max(1, Math.round(22 * f.offenseFactor)),
    hitstop: HEAVY_HITSTOP_TICKS,
    hitstun: msToTicks(360),
    blockstun: msToTicks(260),
    knockbackX: 240,
    knockbackY: -340,
    attackType: 'mid',
    isKnockdown: true,
    hasHit: false,
    hitbox: getAttackHitbox(f.charId, 'special', 'shoryuken')
  };
  f.isInvincible = true;
  f.invincibilityTicks = UPPERCUT_INVINCIBILITY_TICKS; // Dragon punch invincibility on startup!
  pushAnim(m, f, 'special_shoryuken');
  m.events.push({ t: 'sound', name: 'uppercut' });
  m.events.push({ t: 'windup', f: f.index });
}

function executeSuperMove(f, m) {
  f.superMeter = 0;
  f.state = FIGHTER_STATE.ATTACK;
  f.canCancelIntoSpecial = false;
  f.currentAttack = {
    name: 'SUPER_COMBO',
    animKey: 'special_shoryuken',
    phase: 'startup',
    startup: Math.max(msToTicks(40), Math.round(msToTicks(SHORYUKEN_W.startup) / f.attackSpeedFactor)),
    active: Math.max(1, Math.round(msToTicks(SHORYUKEN_W.active) / f.attackSpeedFactor)),
    recovery: Math.max(msToTicks(70), Math.round(msToTicks(SHORYUKEN_W.recovery) / f.attackSpeedFactor)),
    timer: 0,
    damage: Math.max(1, Math.round(42 * f.offenseFactor)),
    hitstop: SUPER_HITSTOP_TICKS,
    hitstun: msToTicks(420),
    blockstun: msToTicks(280),
    knockbackX: 380,
    knockbackY: -400,
    attackType: 'mid',
    isKnockdown: true,
    hasHit: false,
    isSuper: true,
    hitbox: getAttackHitbox(f.charId, 'special', 'super')
  };

  // Super Flash effects
  m.events.push({ t: 'sound', name: 'superFlash' });
  m.events.push({ t: 'flash' });
  m.events.push({ t: 'superAura', x: f.x, y: f.y, color: parseInt(f.specialColor.replace('#', ''), 16) });
  f.isInvincible = true;
  f.invincibilityTicks = SUPER_INVINCIBILITY_TICKS;

  // Surge forward
  f.vx = f.facing * 340;
  pushAnim(m, f, 'special_shoryuken');
  m.events.push({ t: 'windup', f: f.index });
}

function handleAttackUpdate(f, m) {
  if (!f.currentAttack) {
    f.state = f.isGrounded ? FIGHTER_STATE.IDLE : FIGHTER_STATE.JUMP;
    return;
  }

  const atk = f.currentAttack;
  atk.timer++;

  if (atk.phase === 'startup') {
    if (atk.timer >= atk.startup) {
      atk.phase = 'active';
      atk.timer = 0;

      // Activate hitbox
      if (atk.hitbox) {
        f.activeHitbox = {
          ...atk.hitbox,
          damage: atk.damage,
          hitstop: atk.hitstop,
          hitstun: atk.hitstun,
          blockstun: atk.blockstun,
          knockbackX: atk.knockbackX,
          knockbackY: atk.knockbackY,
          attackType: atk.attackType,
          isKnockdown: atk.isKnockdown,
          isSuper: atk.isSuper,
          attacker: f.index
        };
      }

      // Fire projectile if fireball — at the anim's release frame (first hit
      // frame), from the character's hand position in data/hitboxes.js
      if (atk.name === 'HADOUKEN' && !atk.hasFiredProjectile) {
        atk.hasFiredProjectile = true;
        const sp = getProjectileSpawn(f.charId);
        const spawnX = f.x + f.facing * sp.x;
        const spawnY = f.y + sp.y;
        m.projectiles.push(createProjectileState(f.index, f.charId, f.offenseFactor, spawnX, spawnY, f.facing));
        m.events.push({
          t: 'fireballLaunch', x: spawnX, y: spawnY, dir: f.facing,
          color: parseInt(f.specialColor.replace('#', ''), 16)
        });
      }

      // Uppercut rising launch
      if (atk.name === 'SHORYUKEN') {
        f.isGrounded = false;
        f.vy = -560;
        f.vx = f.facing * 140;
      }
    }
  } else if (atk.phase === 'active') {
    // Cancel on hit (Super / Special cancel combo routing!)
    if (f.canCancelIntoSpecial) {
      if (f.input.justSuper && f.superMeter >= 100) {
        executeSuperMove(f, m);
        return;
      }
      // No uppercut chains: a shoryuken can never be cancelled into another
      // shoryuken (even with a faster character), it must be a fresh grounded hit.
      if (f.input.justUppercut && f.isGrounded && atk.name !== 'SHORYUKEN') {
        startSpecialUppercut(f, m);
        return;
      }
      if (f.input.justFireball && atk.name !== 'HADOUKEN') {
        startSpecialFireball(f, m);
        return;
      }
    }

    if (atk.timer >= atk.active) {
      atk.phase = 'recovery';
      atk.timer = 0;
      f.activeHitbox = null; // Hitbox becomes inactive during recovery
    }
  } else if (atk.phase === 'recovery') {
    if (atk.timer >= atk.recovery) {
      f.currentAttack = null;
      f.activeHitbox = null;
      f.canCancelIntoSpecial = false;
      f.lungeVx = 0;

      if (f.isGrounded) {
        f.state = f.isCrouching ? FIGHTER_STATE.CROUCH : FIGHTER_STATE.IDLE;
        pushAnim(m, f, f.isCrouching ? 'crouch' : 'idle');
      } else {
        f.state = FIGHTER_STATE.JUMP;
        pushAnim(m, f, 'jump_up');
      }
    }
  }
}

// Vertical center of a world hitbox: round projectiles carry cy, melee boxes y+h/2.
function sparkYOf(hitbox) {
  return hitbox.cy !== undefined ? hitbox.cy : hitbox.y + (hitbox.h || 0) / 2;
}

// Returns { blocked, damage, ko } — damage is what was actually dealt (chip on block).
export function takeDamage(f, hitbox, attacker, m) {
  if (f.isInvincible || f.state === FIGHTER_STATE.KNOCKDOWN || f.state === FIGHTER_STATE.DEFEAT) {
    return { blocked: false, damage: 0 };
  }

  // Check if defender is blocking:
  // Standing block: holding Back while standing blocks High / Mid attacks (not Low)
  // Crouching block: holding Down-Back blocks Mid / Low attacks (not Overhead)
  const isHoldingBack = (f.facing === 1 && f.input.left) || (f.facing === -1 && f.input.right);
  // Guard only from a "free" state (not while attacking, hurt, airborne, getting up...).
  // BLOCK is included so the next hits of a string are blocked during the blockstun.
  const canGuardState = f.state === FIGHTER_STATE.IDLE
                     || f.state === FIGHTER_STATE.WALK_FWD
                     || f.state === FIGHTER_STATE.WALK_BACK
                     || f.state === FIGHTER_STATE.CROUCH
                     || f.state === FIGHTER_STATE.BLOCK;
  let isGuarding = false;

  if (isHoldingBack && f.isGrounded && f.input.left !== f.input.right && canGuardState) {
    if (hitbox.attackType === 'low' && f.isCrouching) {
      isGuarding = true; // Crouching blocks Low!
    } else if (hitbox.attackType === 'overhead' && !f.isCrouching) {
      isGuarding = true; // Standing blocks Overhead!
    } else if (hitbox.attackType === 'mid') {
      isGuarding = true; // Mid is blocked both standing and crouching!
    }
  }

  // Compute damage mitigated by character's defense stat
  const incomingDamage = Math.max(1, Math.round(hitbox.damage * f.defenseFactor));

  if (isGuarding) {
    // Guard successful!
    const chipDamage = Math.max(1, Math.round(incomingDamage * GAME_CONFIG.FIGHTER.BLOCK_DAMAGE_RATIO));
    f.health = Math.max(0, f.health - chipDamage);

    if (f.health <= 0) {
      triggerDefeat(f, m);
      return { blocked: true, damage: incomingDamage, ko: true };
    }

    // Block pushback & stun
    f.vx = -f.facing * (hitbox.knockbackX * 0.7);
    f.state = FIGHTER_STATE.BLOCK;
    f.blockstunTicks = hitbox.blockstun || BLOCKSTUN_DEFAULT_TICKS;
    f.currentAttack = null;
    f.activeHitbox = null;

    pushAnim(m, f, f.isCrouching ? 'block_low' : 'block_high');
    m.events.push({ t: 'sound', name: 'block' });
    m.events.push({ t: 'blockSpark', x: f.x + f.facing * 20, y: sparkYOf(hitbox) });

    // Build small defensive meter
    gainSuper(f, 3);

    return { blocked: true, damage: chipDamage };
  }

  // Full Hit connected!
  f.health = Math.max(0, f.health - incomingDamage);

  // Meter gains
  gainSuper(f, Math.round(incomingDamage * 0.5));
  if (attacker) {
    gainSuper(attacker, Math.round(incomingDamage * 0.8));
    if (!hitbox.isProjectile) attacker.canCancelIntoSpecial = true; // Enables combo canceling (melee hits only)!
    attacker.comboCounter++;
  }

  const heavy = hitbox.hitstop >= HEAVY_HITSTOP_TICKS;
  m.events.push({ t: 'sound', name: heavy ? 'heavyHit' : 'lightHit' });
  m.events.push({ t: 'shake', duration: heavy ? 160 : 80, intensity: heavy ? 0.015 : 0.006 });

  // Impact FX at the actual impact point (the hitbox's vertical center —
  // circles carry cy, melee boxes y + h/2), not at a fixed body height.
  const sparkX = hitbox.isProjectile ? (hitbox.cx ?? hitbox.x) : (f.x + (attacker ? attacker.x : f.x)) / 2;
  m.events.push({ t: 'hitSpark', x: sparkX, y: sparkYOf(hitbox) });
  m.events.push({ t: 'damageText', x: f.x, y: sparkYOf(hitbox) - 30, amount: incomingDamage, combo: attacker ? attacker.comboCounter : 1 });

  // Knockdown or Hitstun
  if (f.health <= 0) {
    triggerDefeat(f, m);
    return { blocked: false, damage: incomingDamage, ko: true };
  }

  if (hitbox.isKnockdown || !f.isGrounded) {
    // Knockdown launch
    f.state = FIGHTER_STATE.KNOCKDOWN;
    f.stateTicks = 0;
    f.isGrounded = false;
    f.vx = -f.facing * hitbox.knockbackX;
    f.vy = hitbox.knockbackY || -260;
    f.currentAttack = null;
    f.activeHitbox = null;
    pushAnim(m, f, 'knockdown');
  } else {
    // Ground hit flinch
    f.state = FIGHTER_STATE.HURT;
    f.hitstunTicks = hitbox.hitstun || HITSTUN_DEFAULT_TICKS;
    f.vx = -f.facing * hitbox.knockbackX;
    f.currentAttack = null;
    f.activeHitbox = null;
    pushAnim(m, f, f.isCrouching ? 'hurt_low' : 'hurt_high');
  }

  return { blocked: false, damage: hitbox.damage, ko: false };
}

export function triggerDefeat(f, m) {
  f.health = 0;
  f.state = FIGHTER_STATE.DEFEAT;
  f.isGrounded = false;
  f.vx = -f.facing * 280;
  f.vy = -300;
  f.currentAttack = null;
  f.activeHitbox = null;
  pushAnim(m, f, 'knockdown');
  m.events.push({ t: 'sound', name: 'ko' });
  if (!m.pendingKOs.includes(f.index)) {
    m.pendingKOs.push(f.index);
  }
}

export function triggerVictory(f, m) {
  f.state = FIGHTER_STATE.VICTORY;
  f.vx = 0;
  f.vy = 0;
  f.currentAttack = null;
  f.activeHitbox = null;
  pushAnim(m, f, 'victory');
}

export function gainSuper(f, amount) {
  f.superMeter = Math.min(f.maxSuper, f.superMeter + amount);
}

function recoverFromHit(f, opp, m) {
  // The combo belongs to the attacker: it ends when the defender recovers
  if (opp) opp.comboCounter = 0;
  f.comboCounter = 0;
  f.state = f.isCrouching ? FIGHTER_STATE.CROUCH : FIGHTER_STATE.IDLE;
  pushAnim(m, f, f.isCrouching ? 'crouch' : 'idle');
}

function recoverFromBlock(f, m) {
  f.state = f.isCrouching ? FIGHTER_STATE.CROUCH : FIGHTER_STATE.IDLE;
  pushAnim(m, f, f.isCrouching ? 'crouch' : 'idle');
}

function applyPhysics(f, m) {
  const delta = PER_TICK_DELTA;

  // Gravity
  if (!f.isGrounded) {
    f.vy += GAME_CONFIG.FIGHTER.GRAVITY * delta;
    f.y += f.vy * delta;

    if (f.y >= f.groundY) {
      f.y = f.groundY;
      f.vy = 0;
      f.isGrounded = true;

      if (f.state === FIGHTER_STATE.JUMP) {
        f.state = FIGHTER_STATE.IDLE;
        pushAnim(m, f, 'idle');
        m.events.push({ t: 'dust', x: f.x, y: f.groundY });
      } else if (f.state === FIGHTER_STATE.KNOCKDOWN && f.stateTicks < KNOCKDOWN_BOUNCE_WINDOW_TICKS) {
        // Bounce on knockdown ground impact
        f.vy = -120;
        f.isGrounded = false;
        m.events.push({ t: 'dust', x: f.x, y: f.groundY });
      }
    }
  }

  // Horizontal friction on hit/knockback: per-tick constant (the sim only
  // advances in whole 60 Hz ticks, so this is frame-rate independent by
  // construction — no Math.pow in the sim path).
  if (f.state === FIGHTER_STATE.HURT || f.state === FIGHTER_STATE.BLOCK || f.state === FIGHTER_STATE.KNOCKDOWN) {
    f.vx *= 0.88;
  }

  f.x += f.vx * delta;

  // Decaying forward impulse of heavy attacks (per-tick decay constant)
  if (f.lungeVx !== 0) {
    f.x += f.lungeVx * delta;
    f.lungeVx *= 0.85;
    if (Math.abs(f.lungeVx) < 2) f.lungeVx = 0;
  }

  // Arena Boundaries clamp
  const minX = 70;
  const maxX = GAME_CONFIG.STAGE_WIDTH - 70;
  if (f.x < minX) {
    f.x = minX;
    f.vx = 0;
  } else if (f.x > maxX) {
    f.x = maxX;
    f.vx = 0;
  }
}

// ------------------------------------------------------------- view hooks --
// Pure box queries shared by the combat system and the debug overlay.

export function pushBox(f) {
  // Per-character pushbox spec (data/hitboxes.js), centered on the feet
  const spec = getPushboxSpec(f.charId);
  const h = f.isCrouching ? spec.crouchH : spec.h;
  return {
    x: f.x - spec.w / 2,
    y: f.y - h,
    w: spec.w,
    h
  };
}

export function hurtBoxes(f) {
  if (f.isInvincible || f.state === FIGHTER_STATE.KNOCKDOWN || f.state === FIGHTER_STATE.GETUP ||
      f.state === FIGHTER_STATE.DEFEAT || f.state === FIGHTER_STATE.VICTORY) {
    return [];
  }

  // Per-character hurtbox spec (data/hitboxes.js), relative to the feet origin
  const spec = getHurtboxSpec(f.charId);
  const list = f.isCrouching ? spec.crouch : spec.standing;
  return list.map(b => ({ name: b.name, x: f.x + b.x, y: f.y + b.y, w: b.w, h: b.h }));
}

export function activeHitboxWorld(f) {
  if (!f.activeHitbox) return null;
  const hb = f.activeHitbox;
  const worldX = f.facing === 1 ? (f.x + hb.x) : (f.x - hb.x - hb.w);
  const worldY = f.y + hb.y;
  return {
    x: worldX,
    y: worldY,
    w: hb.w,
    h: hb.h,
    damage: hb.damage,
    hitstop: hb.hitstop,
    hitstun: hb.hitstun,
    blockstun: hb.blockstun,
    knockbackX: hb.knockbackX,
    knockbackY: hb.knockbackY,
    attackType: hb.attackType,
    isKnockdown: hb.isKnockdown,
    isSuper: hb.isSuper,
    attacker: hb.attacker
  };
}

function pushAnim(m, f, name) {
  // Attack anims (those with hitFrames) play faster with the fighter's
  // attackSpeedFactor — matching the sim, which scales attack windows by the
  // same factor. This keeps the displayed frame and the hitbox window in sync.
  const a = ANIMATIONS[name];
  const frameRate = a ? a.frameRate * (a.hitFrames ? f.attackSpeedFactor : 1) : undefined;
  m.events.push({ t: 'anim', f: f.index, name, frameRate });
}
