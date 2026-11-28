// Snapshot / hash helpers for the deterministic sim (docs/NETCODE.md §3).
// Sim-safe: no Phaser, no DOM, no clock. JSON.stringify is used here only,
// outside the per-tick hot path (hashing runs every CHECKSUM_INTERVAL_TICKS).

// Canonical JSON: object keys sorted recursively, so equal states always
// stringify identically regardless of key insertion order.
export function canonicalStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalStringify).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonicalStringify(v[k])).join(',') + '}';
}

// FNV-1a 32-bit over a string — small, fast, deterministic across platforms.
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// MatchState is plain data, so a snapshot is a structuredClone.
export function snapshot(state) {
  return structuredClone(state);
}

// Desync check hash. The events queue is presentation-only and drained by the
// view, so it is excluded (both peers drain identically anyway).
export function hashState(state) {
  return fnv1a(canonicalStringify({ ...state, events: [] }));
}
