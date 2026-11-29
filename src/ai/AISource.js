import { encodeInput } from '../sim/input.js';
import { createEmptyInput } from '../sim/fighter.js';
import { nextRandom } from '../sim/rng.js';
import { TICK_MS } from '../sim/constants.js';

// CPU opponent as an input SOURCE (docs/NETCODE.md §5): produces one 11-bit
// bitfield per tick for P2, exactly like a local or remote player would.
// All randomness comes from the sim RNG state (match.rng), so a match seed
// fully determines the CPU's behavior. Strategic decisions run on a fixed
// tick cadence derived from match.tick — no accumulated wall-clock timer —
// so the source is a pure function of (match state, tick).
export class AISource {
  constructor() {
    this.dummyMode = 'STAND'; // 'STAND', 'CROUCH', 'AUTO_BLOCK'
    // Held directional intent, rebuilt every sample; persisted between
    // decisions so the AI keeps walking/blocking until it re-decides.
    this.held = { left: false, right: false, down: false };
  }

  setHeld(left, right, down) {
    this.held.left = !!left;
    this.held.right = !!right;
    this.held.down = !!down;
  }

  // Draw from the sim RNG (state lives in match.rng — snapshotted/hashed).
  roll(m) {
    const r = nextRandom(m.rng);
    m.rng = r.state;
    return r.value;
  }

  // Returns the per-tick bitfield for the AI fighter (match.fighters[1]).
  sample(m) {
    const aiFighter = m.fighters[1];
    const opponent = m.fighters[0];
    const inp = createEmptyInput();

    if (m.mode === 'PVP') return 0;

    if (m.mode === 'TRAINING') {
      this.handleTrainingDummy(aiFighter, opponent, inp);
      return encodeInput(inp);
    }

    const distX = Math.abs(aiFighter.x - opponent.x);
    const oppIsAttacking = opponent.state === 'ATTACK';
    const oppIsAirborne = !opponent.isGrounded;

    // React immediately to anti-air or incoming strikes
    if (oppIsAirborne && distX < 160 && aiFighter.isGrounded) {
      // Anti-air Dragon Uppercut!
      if (this.roll(m) < 0.65) {
        inp.justUppercut = true;
      }
    } else if (oppIsAttacking && distX < 220) {
      if (this.roll(m) < 0.75) {
        // Hold backward to block!
        const backKey = (aiFighter.facing === 1) ? 'left' : 'right';
        this.setHeld(backKey === 'left', backKey === 'right', opponent.currentAttack?.attackType === 'low');
      }
    } else if (m.tick % DECISION_INTERVAL_TICKS === 0) {
      // Strategic decisions on a fixed tick cadence
      this.makeStrategicDecision(aiFighter, opponent, distX, inp, m);
    }

    // Apply the held directional intent
    inp.left = this.held.left;
    inp.right = this.held.right;
    inp.down = this.held.down;
    return encodeInput(inp);
  }

  makeStrategicDecision(ai, opp, distX, inp, m) {
    // Super check: if meter full and in range, unleash!
    if (ai.superMeter >= 100 && distX < 200 && this.roll(m) < 0.7) {
      this.setHeld(false, false, false);
      inp.justSuper = true;
      return;
    }

    const fwdLeft = ai.facing === -1;
    const fwdRight = ai.facing === 1;

    // Range zones:
    if (distX > 320) {
      // Long distance: Approach or throw projectile
      const roll = this.roll(m);
      if (roll < 0.45) {
        this.setHeld(fwdLeft, fwdRight, false); // Walk forward
      } else if (roll < 0.75) {
        this.setHeld(false, false, false);
        inp.justFireball = true; // Fireball!
      } else {
        this.setHeld(fwdLeft, fwdRight, false);
        inp.justUp = true; // Jump in (edge-triggered like a human player)
      }
    } else if (distX > 140) {
      // Mid range (Footsies / Poking range)
      const roll = this.roll(m);
      if (roll < 0.3) {
        this.setHeld(false, false, false);
        inp.justHeavyKick = true; // Heavy Kick / Poke
      } else if (roll < 0.5) {
        this.setHeld(false, false, true);
        inp.justHeavyKick = true; // Crouch sweep
      } else if (roll < 0.75) {
        this.setHeld(fwdLeft, fwdRight, false); // Walk forward into close range
      } else {
        this.setHeld(!fwdLeft, !fwdRight, false); // Step back defensively
      }
    } else {
      // Close range (Brawling / Pressure)
      const roll = this.roll(m);
      if (roll < 0.35) {
        this.setHeld(false, false, false);
        inp.justLightPunch = true; // Fast Light Jab
      } else if (roll < 0.6) {
        this.setHeld(false, false, false);
        inp.justLightKick = true;
      } else if (roll < 0.75) {
        this.setHeld(false, false, false);
        inp.justUppercut = true;
      } else if (roll < 0.9) {
        this.setHeld(false, false, false);
        inp.justHeavyPunch = true;
      } else {
        this.setHeld(!fwdLeft, !fwdRight, true); // Crouch guard
      }
    }
  }

  handleTrainingDummy(dummy, opponent, inp) {
    // Dummy holds position or auto blocks
    this.setHeld(false, false, this.dummyMode === 'CROUCH');
    inp.left = this.held.left;
    inp.right = this.held.right;
    inp.up = false;
    inp.down = this.held.down;

    if (this.dummyMode === 'AUTO_BLOCK' && opponent.state === 'ATTACK') {
      const blockKey = (dummy.facing === 1) ? 'left' : 'right';
      inp[blockKey] = true;
      inp.down = (opponent.currentAttack?.attackType === 'low');
    }
  }
}

// Strategic decisions every ~120 ms, derived from the sim tick.
const DECISION_INTERVAL_TICKS = Math.max(1, Math.round(120 / TICK_MS));
