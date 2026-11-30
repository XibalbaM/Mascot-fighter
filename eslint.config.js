// Flat eslint config. The sim purity rules (no Phaser/DOM/clock/random in
// src/sim/**) are enforced by tests (tests/determinism.test.mjs scans the
// sources), so eslint here focuses on code quality, not purity.
import js from '@eslint/js';

const browserGlobals = {
  window: 'readonly', document: 'readonly', navigator: 'readonly',
  RTCPeerConnection: 'readonly', WebSocket: 'readonly', URLSearchParams: 'readonly',
  TextEncoder: 'readonly', performance: 'readonly', requestAnimationFrame: 'readonly',
  structuredClone: 'readonly',
};
const nodeGlobals = {
  process: 'readonly', Buffer: 'readonly', console: 'readonly',
  WebSocket: 'readonly', setTimeout: 'readonly', setInterval: 'readonly',
  clearTimeout: 'readonly', clearInterval: 'readonly', queueMicrotask: 'readonly',
  structuredClone: 'readonly', TextEncoder: 'readonly', URL: 'readonly',
};

export default [
  js.configs.recommended,
  {
    ignores: ['dist/', 'node_modules/', 'server/node_modules/'],
  },
  {
    files: ['src/**/*.js', 'eslint.config.js', 'vite.config.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...browserGlobals },
    },
  },
  {
    files: ['tests/**/*.mjs', 'server/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...browserGlobals, ...nodeGlobals },
    },
  },
];
