// Pure match flow: phases, rounds, timer, KO resolution — all in 60 Hz ticks.
// No Phaser, no DOM, no wall clock. MatchState is plain serializable data
// (docs/NETCODE.md §4); side effects go through state.events[].

import { GAME_CONFIG } from '../config.js';
import { TICK_RATE, msToTicks } from './constants.js';
import {
  createFighterState, createEmptyInput, resetRound, stepFighter,
  triggerDefeat, triggerVictory
} from './fighter.js';
import { stepCombat } from './combat.js';
import { stepProjectile } from './projectile.js';
import { createInputState, resolveInput } from './input.js';

export const PHASE = {
  INTRO: 'INTRO',
  FIGHTING: 'FIGHTING',
  KO: 'KO',
  VICTORY: 'VICTORY',
  MATCH_OVER: 'MATCH_OVER',
  REVIVE: 'REVIVE', // training mode: dummy gets back up
};

// Phase durations in ticks (were ms scheduled with time.delayedCall)
const INTRO_TICKS = msToTicks(1100);
const KO_TICKS = msToTicks(1600);
const VICTORY_TICKS = msToTicks(1500);
const MATCH_OVER_TICKS = msToTicks(3500);
const DRAW_TICKS = msToTicks(2400);
const REVIVE_TICKS = msToTicks(1300);
const NO_PHASE_END = Number.MAX_SAFE_INTEGER;

const START_X_OFFSET = 160;

export function createMatchState({ seed, p1CharId, p2CharId, mode = 'CPU', roundsToWin = GAME_CONFIG.ROUNDS_TO_WIN }) {
  const state = {
    version: 1,
    tick: 0,
    rng: seed >>> 0, // mulberry32 state (see sim/rng.js nextRandom)
    phase: PHASE.INTRO,
    phaseEndTick: 0,
    phasePayload: null, // serializable per-phase data, e.g. { winner, loser, reason }
    round: 1,
    wins: [0, 0],
    roundsToWin, // best-of: first to this many round wins takes the match (BO3 = 2)
    timerTicks: GAME_CONFIG.ROUND_TIME * TICK_RATE,
    hitstopTicks: 0,
    fighters: [
      createFighterState(p1CharId, GAME_CONFIG.STAGE_WIDTH / 2 - START_X_OFFSET, GAME_CONFIG.GROUND_Y, 1, true, 0),
      createFighterState(p2CharId, GAME_CONFIG.STAGE_WIDTH / 2 + START_X_OFFSET, GAME_CONFIG.GROUND_Y, -1, false, 1),
    ],
    projectiles: [],
    pendingKOs: [], // fighter indexes KO'd this tick, resolved together
    inputs: [createInputState(), createInputState()], // per-fighter edge/buffer/motion state
    events: [],     // drained by the presentation layer once per tick
    mode,           // 'CPU' | 'PVP' | 'TRAINING' ('online' later)
    roundToken: 0,  // bumped on every round/match reset to invalidate stale transitions
  };
  startRound(state);
  return state;
}

export function startRound(m) {
  m.roundToken++;
  m.phase = PHASE.INTRO;
  m.phaseEndTick = m.tick + INTRO_TICKS;
  m.phasePayload = null;
  m.timerTicks = GAME_CONFIG.ROUND_TIME * TICK_RATE;
  m.pendingKOs = [];
  // Fresh input state per round: no press/edge/motion buffers across rounds
  m.inputs = [createInputState(), createInputState()];

  // Reset fighter positions
  resetRound(m.fighters[0], GAME_CONFIG.STAGE_WIDTH / 2 - START_X_OFFSET, 1, m);
  resetRound(m.fighters[1], GAME_CONFIG.STAGE_WIDTH / 2 + START_X_OFFSET, -1, m);

  // Destroy leftover projectiles
  m.projectiles = [];

  // Announce Round
  const roundLabel = (m.wins[0] === m.roundsToWin - 1 && m.wins[1] === m.roundsToWin - 1)
    ? 'FINAL ROUND'
    : `ROUND ${m.round}`;
  m.events.push({ t: 'sound', name: 'roundFight' });
  m.events.push({ t: 'banner', text: roundLabel, sub: 'GET READY...', color: '#ff4757', duration: 900 });
}

export function restartMatch(m) {
  m.wins = [0, 0];
  for (const f of m.fighters) {
    f.health = f.maxHealth; // per-character max HP (was hardcoded MAX_HEALTH=130, wrong e.g. for dragon=108)
    f.superMeter = 0;
    f.wins = 0;
  }
  m.round = 1;
  startRound(m);
}

// Round points live both in m.wins (pinned MatchState shape) and on the
// fighter (HUD/debug read fighter.wins) — keep them in sync.
function addWin(m, idx) {
  m.wins[idx]++;
  m.fighters[idx].wins = m.wins[idx];
}

// One deterministic 60 Hz step. p1Bits/p2Bits are the per-tick 11-bit input
// bitfields (docs/NETCODE.md §5) — locally sampled, AI-generated, or received
// from the remote peer. Edges, press buffer and motions are resolved sim-side.
export function stepMatch(m, p1Bits, p2Bits) {
  m.tick++;

  // 1. Inputs: the input state (edges/press buffer/motions) tracks the REAL
  // bit stream every tick — including during round transitions — so a key
  // held through a round change is not re-registered as a fresh press when
  // FIGHTING resumes. Fighters only receive actionable input during FIGHTING.
  const r1 = resolveInput(m, 0, p1Bits);
  const r2 = resolveInput(m, 1, p2Bits);
  m.fighters[0].input = m.phase === PHASE.FIGHTING ? r1 : createEmptyInput();
  m.fighters[1].input = m.phase === PHASE.FIGHTING ? r2 : createEmptyInput();

  // 2. Round timer (training mode never runs out of time)
  if (m.phase === PHASE.FIGHTING) {
    m.timerTicks--;
    if (m.timerTicks <= 0) {
      if (m.mode === 'TRAINING') {
        m.timerTicks = GAME_CONFIG.ROUND_TIME * TICK_RATE;
      } else {
        handleTimeOver(m);
      }
    }
  }

  // 3. Combat System & Collisions
  const isFrozen = stepCombat(m);

  // Every KO triggered by this tick's collisions is resolved together:
  // one KO = a winner, two KOs on the same tick = DRAW.
  resolvePendingKOs(m);

  // If game is in hitstop freeze, fighters pause movement!
  if (!isFrozen) {
    stepFighter(m.fighters[0], m.fighters[1], m);
    stepFighter(m.fighters[1], m.fighters[0], m);

    for (let i = m.projectiles.length - 1; i >= 0; i--) {
      const p = m.projectiles[i];
      stepProjectile(p);
      if (p.isDead) {
        m.projectiles.splice(i, 1);
      }
    }
  }

  // 4. Phase transitions (tick-based, replaces time.delayedCall)
  if (m.tick >= m.phaseEndTick) {
    advancePhase(m);
  }
}

function advancePhase(m) {
  switch (m.phase) {
    case PHASE.INTRO:
      m.events.push({ t: 'sound', name: 'roundFight' });
      m.events.push({ t: 'banner', text: 'FIGHT!', sub: '', color: '#ffa502', duration: 600 });
      m.phase = PHASE.FIGHTING;
      m.phaseEndTick = NO_PHASE_END;
      break;

    case PHASE.KO: {
      const { winner, reason } = m.phasePayload;
      if (reason === 'ko') {
        triggerVictory(m.fighters[winner], m);
        if (m.wins[winner] >= m.roundsToWin) {
          // Match Over!
          m.phase = PHASE.MATCH_OVER;
          m.phasePayload = { winner };
          m.phaseEndTick = m.tick + MATCH_OVER_TICKS;
          m.events.push({ t: 'banner', text: `${m.fighters[winner].name} WINS!`, sub: 'CHAMPION!', color: '#ffa502', duration: 3000 });
        } else {
          // Next round after the victory pose
          m.phase = PHASE.VICTORY;
          m.phasePayload = { winner };
          m.phaseEndTick = m.tick + VICTORY_TICKS;
        }
      } else {
        // 'timeover' | 'doubleko': nobody scores on a draw; next round or match restart
        if (m.wins[0] >= m.roundsToWin || m.wins[1] >= m.roundsToWin) {
          restartMatch(m);
        } else {
          m.round++;
          startRound(m);
        }
      }
      break;
    }

    case PHASE.VICTORY:
      m.round++;
      startRound(m);
      break;

    case PHASE.REVIVE: {
      // Training mode: the dummy gets back up where it fell
      const loser = m.fighters[m.phasePayload.loser];
      resetRound(loser, loser.x, loser.facing, m);
      m.phase = PHASE.FIGHTING;
      m.phaseEndTick = NO_PHASE_END;
      break;
    }

    case PHASE.MATCH_OVER:
      restartMatch(m);
      break;
  }
}

function resolvePendingKOs(m) {
  if (m.pendingKOs.length === 0) return;
  if (m.phase !== PHASE.FIGHTING) return; // e.g. time-over defeat already handled

  const losers = m.pendingKOs;
  m.pendingKOs = [];

  // Both fighters KO'd on the same tick: DRAW (no round point for anyone)
  if (losers.length >= 2) {
    m.events.push({ t: 'banner', text: 'DOUBLE K.O.!', sub: 'DRAW GAME!', color: '#70a1ff', duration: 2000 });
    m.phase = PHASE.KO;
    m.phasePayload = { winner: null, reason: 'doubleko' };
    m.phaseEndTick = m.tick + DRAW_TICKS;
    return;
  }

  const loser = losers[0];
  const winner = 1 - loser;

  // Training mode: the dummy gets back up where it fell, the round never ends
  if (m.mode === 'TRAINING') {
    m.events.push({ t: 'banner', text: 'K.O.!', sub: 'DUMMY GETS BACK UP', color: '#70a1ff', duration: 1200 });
    m.phase = PHASE.REVIVE;
    m.phasePayload = { loser };
    m.phaseEndTick = m.tick + REVIVE_TICKS;
    return;
  }

  addWin(m, winner);

  const winnerFighter = m.fighters[winner];
  const isPerfect = (winnerFighter.health === winnerFighter.maxHealth);
  m.events.push({ t: 'banner', text: 'K.O.!', sub: isPerfect ? 'PERFECT VICTORY!' : '', color: '#ff4757', duration: 1500 });

  m.phase = PHASE.KO;
  m.phasePayload = { winner, loser, reason: 'ko' };
  m.phaseEndTick = m.tick + KO_TICKS;
}

function handleTimeOver(m) {
  if (m.phase !== PHASE.FIGHTING) return;

  const [f0, f1] = m.fighters;
  let winner = null;
  if (f0.health > f1.health) winner = 0;
  else if (f1.health > f0.health) winner = 1;

  if (winner !== null) {
    addWin(m, winner);
    triggerDefeat(m.fighters[1 - winner], m); // pendingKO ignored: phase already left FIGHTING
  }

  m.events.push({ t: 'sound', name: 'ko' });
  m.events.push({
    t: 'banner',
    text: 'TIME OVER',
    sub: winner === 0 ? 'PLAYER 1 WINS!' : winner === 1 ? 'PLAYER 2 WINS!' : 'DRAW GAME!',
    color: winner === null ? '#70a1ff' : '#ffa502',
    duration: 2000
  });

  m.phase = PHASE.KO;
  m.phasePayload = { winner, reason: 'timeover' };
  m.phaseEndTick = m.tick + DRAW_TICKS;
}
