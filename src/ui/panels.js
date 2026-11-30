// HTML overlay panels: "Controls" (key remapping) and "How to Play".
// Wired once from main.js; remaps are persisted via KeymapStore and picked up
// by LocalInputSource when the next battle scene is created.

import { loadMaps, saveMaps, resetMaps, REMAPPABLE_ACTIONS } from '../input/KeymapStore.js';

function keyLabel(code) {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num' + code.slice(6);
  if (code.startsWith('Arrow')) return code.slice(5);
  return code;
}

export function initPanels() {
  const btnControls = document.getElementById('btn-controls');
  const btnHelp = document.getElementById('btn-help');
  const controlsPanel = document.getElementById('controls-panel');
  const helpPanel = document.getElementById('help-panel');
  const list = document.getElementById('controls-list');
  const btnReset = document.getElementById('btn-controls-reset');
  if (!btnControls || !controlsPanel || !list) return;

  let listening = null; // { player, action, kbdEl, hintEl }

  const render = () => {
    const maps = loadMaps();
    list.innerHTML = '';
    for (const player of ['P1', 'P2']) {
      for (const { action, label } of REMAPPABLE_ACTIONS) {
        const row = document.createElement('div');
        row.className = 'rebind-row';

        const tag = document.createElement('span');
        tag.className = 'player-tag';
        tag.textContent = player;

        const lbl = document.createElement('span');
        lbl.className = 'action-label';
        lbl.textContent = label;

        const kbd = document.createElement('span');
        kbd.className = 'kbd';
        kbd.textContent = keyLabel(maps[player][action]);
        kbd.style.cursor = 'pointer';
        kbd.title = 'Click to rebind';

        const hint = document.createElement('span');
        hint.className = 'rebind-hint';

        kbd.addEventListener('click', () => {
          if (listening) finishListen(true);
          listening = { player, action, kbdEl: kbd, hintEl: hint };
          kbd.classList.add('rebinding');
          kbd.textContent = '…';
          hint.textContent = 'press a key (Esc cancels)';
        });

        row.append(tag, lbl, kbd, hint);
        list.appendChild(row);
      }
    }
  };

  const finishListen = (cancelled) => {
    if (!listening) return;
    listening.kbdEl.classList.remove('rebinding');
    listening.hintEl.textContent = '';
    listening = null;
    if (!cancelled) render();
  };

  window.addEventListener('keydown', (e) => {
    if (!listening) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'Escape') {
      finishListen(true);
      return;
    }
    const maps = loadMaps();
    maps[listening.player][listening.action] = e.code;
    saveMaps(maps);
    finishListen(false);
  }, true);

  btnControls.addEventListener('click', () => {
    render();
    controlsPanel.classList.toggle('open');
    btnControls.classList.toggle('active', controlsPanel.classList.contains('open'));
    helpPanel?.classList.remove('open');
    btnHelp?.classList.remove('active');
  });

  btnReset?.addEventListener('click', () => {
    resetMaps();
    render();
  });

  btnHelp?.addEventListener('click', () => {
    helpPanel.classList.toggle('open');
    btnHelp.classList.toggle('active', helpPanel.classList.contains('open'));
    controlsPanel?.classList.remove('open');
    btnControls?.classList.remove('active');
  });
}
