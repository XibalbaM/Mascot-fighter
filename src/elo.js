// Local ELO ladder between the two players (persisted in localStorage).
// The rating math is a pure function (unit-tested); storage access is guarded
// so the module also loads in Node (tests) where localStorage doesn't exist.

export const ELO_K = 32;
export const ELO_START = 1200;

// Standard ELO expected score of A against B.
export function expectedScore(ratingA, ratingB) {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

// scoreA: 1 = player A won the match, 0 = player B won, 0.5 = draw.
// Returns the new [ratingA, ratingB] pair.
export function applyMatchResult([ratingA, ratingB], winner, k = ELO_K) {
  const scoreA = winner === 0 ? 1 : winner === 1 ? 0 : 0.5;
  const eA = expectedScore(ratingA, ratingB);
  const eB = 1 - eA;
  return [
    Math.round(ratingA + k * (scoreA - eA)),
    Math.round(ratingB + k * ((1 - scoreA) - eB)),
  ];
}

const STORAGE_KEY = 'mascot-fighter-elo-v1';

export function loadRatings(storage) {
  const store = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  if (store) {
    try {
      const raw = store.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length === 2 && parsed.every(Number.isFinite)) {
          return [parsed[0], parsed[1]];
        }
      }
    } catch { /* corrupted storage -> defaults */ }
  }
  return [ELO_START, ELO_START];
}

export function saveRatings(ratings, storage) {
  const store = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  if (store) {
    try { store.setItem(STORAGE_KEY, JSON.stringify(ratings)); } catch { /* ignore */ }
  }
}
