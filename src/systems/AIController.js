import { createEmptyInput } from '../sim/fighter.js';
import { TICK_MS } from '../sim/constants.js';

// Strategic decisions every ~120 ms, derived from the sim tick (not an
// accumulated timer) so the AI is a pure function of (match state, tick, rng)
// and survives snapshot/restore exactly.
const DECISION_INTERVAL_TICKS = Math.max(1, Math.round(120 / TICK_MS));

// CPU opponent as an input SOURCE: produces one per-tick input object for P2,
// exactly like a local or remote player would. It never touches the sim state
// directly except through the sim RNG (match.rng via rngSource), so a match
// seed fully determines the CPU's behavior — required for deterministic
// replays and lockstep netplay.
//
// (Step 3 of docs/NETCODE.md moves this to ai/AISource.js emitting bitfields.)
export class AIController {
  // rngSource: { next(): number in [0,1) } bound to the match's sim RNG
  constructor(rngSource) {
    this.rngSource = rngSource;
    this.state = 'NEUTRAL'; // NEUTRAL, RETREAT, RUSH, BLOCKING
    this.dummyMode = 'STAND'; // 'STAND', 'CROUCH', 'AUTO_BLOCK'

    // Held directional intent. The returned input is fully rebuilt every tick,
    // so a decision can never get "stuck" (previously `up`/`down` stayed true
    // forever once set).
    this.held = { left: false, right: false, down: false };
  }

  setHeld(left, right, down) {
    this.held.left = !!left;
    this.held.right = !!right;
    this.held.down = !!down;
  }

  roll() {
    return this.rngSource.next();
  }

  // Returns the per-tick input intents for the AI fighter (match.fighters[1]).
  update(dt, match) {
    const aiFighter = match.fighters[1];
    const opponent = match.fighters[0];
    const gameMode = match.mode;
    const inp = createEmptyInput();

    if (gameMode === 'PVP') return inp;

    if (gameMode === 'TRAINING') {
      this.handleTrainingDummy(aiFighter, opponent, inp);
      return inp;
    }

    const distX = Math.abs(aiFighter.x - opponent.x);
    const oppIsAttacking = opponent.state === 'ATTACK';
    const oppIsAirborne = !opponent.isGrounded;

    // React immediately to anti-air or incoming strikes
    if (oppIsAirborne && distX < 160 && aiFighter.isGrounded) {
      // Anti-air Dragon Uppercut!
      if (this.roll() < 0.65) {
        inp.justUppercut = true;
      }
    } else if (oppIsAttacking && distX < 220) {
      if (this.roll() < 0.75) {
        // Hold backward to block!
        const backKey = (aiFighter.facing === 1) ? 'left' : 'right';
        this.setHeld(backKey === 'left', backKey === 'right', opponent.currentAttack?.attackType === 'low');
      }
    } else if (match.tick % DECISION_INTERVAL_TICKS === 0) {
      // Strategic decisions on a fixed tick cadence
      this.makeStrategicDecision(aiFighter, opponent, distX, inp);
    }

    // Apply the held directional intent to the input
    inp.left = this.held.left;
    inp.right = this.held.right;
    inp.down = this.held.down;
    return inp;
  }

  makeStrategicDecision(ai, opp, distX, inp) {
    // Super check: if meter full and in range, unleash!
    if (ai.superMeter >= 100 && distX < 200 && this.roll() < 0.7) {
      this.setHeld(false, false, false);
      inp.justSuper = true;
      return;
    }

    const fwdLeft = ai.facing === -1;
    const fwdRight = ai.facing === 1;

    // Range zones:
    if (distX > 320) {
      // Long distance: Approach or throw projectile
      const roll = this.roll();
      if (roll < 0.45) {
        // Walk forward
        this.setHeld(fwdLeft, fwdRight, false);
      } else if (roll < 0.75) {
        // Fireball!
        this.setHeld(false, false, false);
        inp.justFireball = true;
      } else {
        // Jump in (edge-triggered like a human player)
        this.setHeld(fwdLeft, fwdRight, false);
        inp.justUp = true;
      }
    } else if (distX > 140) {
      // Mid range (Footsies / Poking range)
      const roll = this.roll();
      if (roll < 0.3) {
        // Heavy Kick / Poke
        this.setHeld(false, false, false);
        inp.justHeavyKick = true;
      } else if (roll < 0.5) {
        // Crouch sweep
        this.setHeld(false, false, true);
        inp.justHeavyKick = true;
      } else if (roll < 0.75) {
        // Walk forward into close range
        this.setHeld(fwdLeft, fwdRight, false);
      } else {
        // Step back defensively
        this.setHeld(!fwdLeft, !fwdRight, false);
      }
    } else {
      // Close range (Brawling / Pressure)
      const roll = this.roll();
      if (roll < 0.35) {
        // Fast Light Jab
        this.setHeld(false, false, false);
        inp.justLightPunch = true;
      } else if (roll < 0.6) {
        // Light Kick
        this.setHeld(false, false, false);
        inp.justLightKick = true;
      } else if (roll < 0.75) {
        // Uppercut
        this.setHeld(false, false, false);
        inp.justUppercut = true;
      } else if (roll < 0.9) {
        // Heavy Punch
        this.setHeld(false, false, false);
        inp.justHeavyPunch = true;
      } else {
        // Crouch guard
        this.setHeld(!fwdLeft, !fwdRight, true);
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
