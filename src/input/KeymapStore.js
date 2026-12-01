// User key remapping ("menu de sélection des contrôles"). Defaults come from
// GAME_CONFIG; overrides are persisted in localStorage and merged back over
// the defaults, so an unknown/corrupt entry can never break the game.
// Storage access is guarded — this module must also load in Node (tests).

import { GAME_CONFIG } from '../config.js';

const STORAGE_KEY = 'mascot-fighter-keymaps-v1';

// The remappable actions and their default key codes.
export const REMAPPABLE_ACTIONS = [
  { action: 'UP', label: 'Up / Jump' },
  { action: 'DOWN', label: 'Down / Crouch' },
  { action: 'LEFT', label: 'Left' },
  { action: 'RIGHT', label: 'Right' },
  { action: 'LIGHT_PUNCH', label: 'Light Punch' },
  { action: 'HEAVY_PUNCH', label: 'Heavy Punch' },
  { action: 'LIGHT_KICK', label: 'Light Kick' },
  { action: 'HEAVY_KICK', label: 'Heavy Kick (Sweep)' },
  { action: 'FIREBALL', label: 'Hadouken' },
  { action: 'UPPERCUT', label: 'Uppercut' },
  { action: 'SUPER', label: 'Super' },
];

export function defaultMaps() {
  return {
    P1: { ...GAME_CONFIG.P1_KEYS },
    P2: { ...GAME_CONFIG.P2_KEYS },
  };
}

function isValidCode(code) {
  return typeof code === 'string' && /^[A-Za-z0-9]+$/.test(code) && code.length <= 20;
}

// Merge stored overrides over a base map. Only known remappable actions are
// applied; ALT_* fallbacks are never overridden (they coexist with customs).
export function mergeKeyMap(baseMap, overrides) {
  const merged = { ...baseMap };
  if (!overrides || typeof overrides !== 'object') return merged;
  for (const { action } of REMAPPABLE_ACTIONS) {
    const code = overrides[action];
    if (isValidCode(code)) merged[action] = code;
  }
  return merged;
}

export function loadMaps(storage) {
  const store = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  const maps = defaultMaps();
  if (store) {
    try {
      const raw = store.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (parsed.P1) maps.P1 = mergeKeyMap(maps.P1, parsed.P1);
          if (parsed.P2) maps.P2 = mergeKeyMap(maps.P2, parsed.P2);
        }
      }
    } catch { /* corrupted storage -> defaults */ }
  }
  return maps;
}

export function saveMaps(maps, storage) {
  const store = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  if (store) {
    try { store.setItem(STORAGE_KEY, JSON.stringify(maps)); } catch { /* ignore */ }
  }
}

export function resetMaps(storage) {
  const store = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  if (store) {
    try { store.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  }
  return defaultMaps();
}
