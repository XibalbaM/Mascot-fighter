// Fixed-tick local driver (docs/NETCODE.md §7/§9.4). Owns the real-time
// accumulator and steps the sim in exact 60 Hz ticks. Sim-safe: the wall-clock
// delta is a parameter, never read inside — so it is fully testable headless
// and NetLoop (src/net/) reuses the same accumulator pattern with an input
// barrier on top.

import { TICK_MS } from './constants.js';
import { stepMatch } from './match.js';

export class LocalLoop {
  // match: MatchState. sampleBits(m) -> [p1Bits, p2Bits]: per-tick input
  // sources (LocalInputSource / AISource / later RemoteInputSource).
  // opts.onTick(m): called after every sim tick (e.g. to drain events).
  constructor(match, sampleBits, opts = {}) {
    this.match = match;
    this.sampleBits = sampleBits;
    this.onTick = opts.onTick || null;
    this.accum = 0;
    this.maxDeltaMs = 100;      // clamp a single frame's delta (tab was hidden...)
    this.maxStepsPerFrame = 6;  // ...and cap steps per frame: drop backlog on heavy stalls
  }

  // Advance by real elapsed milliseconds. Returns the number of sim ticks run.
  update(deltaMs) {
    this.accum += Math.min(deltaMs, this.maxDeltaMs);
    let steps = 0;
    while (this.accum >= TICK_MS && steps < this.maxStepsPerFrame) {
      this.accum -= TICK_MS;
      this.stepOnce();
      steps++;
    }
    if (steps === this.maxStepsPerFrame) this.accum = 0; // heavy stall: drop the backlog
    return steps;
  }

  stepOnce() {
    const m = this.match;
    // Sources are sampled (and their press latches drained) EVERY tick, even
    // during round transitions — otherwise latched presses would pile up and
    // fire as one big edge when FIGHTING resumes. stepMatch tracks the real
    // bit stream for edges/buffer/motions but only hands actionable input to
    // the fighters while phase is FIGHTING.
    const [b1, b2] = this.sampleBits(m);
    stepMatch(m, b1, b2);
    if (this.onTick) this.onTick(m);
  }
}
