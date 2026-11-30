import Phaser from 'phaser';
import { GAME_CONFIG } from '../config.js';
import { CHARACTER_LIST } from '../data/characters.js';
import { soundManager } from '../audio/SoundManager.js';
import { hostOnline, joinOnline } from '../net/online.js';
import { loadRatings } from '../elo.js';
import { STAGE_THEMES } from '../gfx/SpriteGenerator.js';

export class CharacterSelectScene extends Phaser.Scene {
  constructor() {
    super({ key: 'CharacterSelectScene' });
  }

  init(data) {
    this.gameMode = data?.gameMode || 'CPU'; // 'CPU', 'PVP', 'TRAINING', 'ONLINE'
    this.p1Index = 0;
    this.p2Index = CHARACTER_LIST.length - 1;
    this.p1Locked = false;
    this.p2Locked = (this.gameMode !== 'PVP');
    this.p1Skin = 0;
    this.p2Skin = 0;
    this.roundsToWin = data?.roundsToWin ?? GAME_CONFIG.ROUNDS_TO_WIN; // best-of length (BO3 = 2)
    this.stageId = data?.stageId || 'sunset';
  }

  create() {
    this.width = GAME_CONFIG.WIDTH;
    this.height = GAME_CONFIG.HEIGHT;

    // The mode selector is only available here (not mid-battle)
    const modeGroup = document.getElementById('mode-group');
    if (modeGroup) modeGroup.classList.remove('disabled');

    // 1. Background Visuals
    this.createBackground();

    // 2. Header and Mode Badges
    this.createHeader();

    // 3. Fighter Cards & Stat Panels (Left: P1, Right: P2/CPU)
    this.createPlayerCard('p1', 145, 275);
    this.createPlayerCard('p2', this.width - 145, 275);

    // 4. Center Character Select Grid
    this.createRosterGrid();

    // 5. Start Battle Action Button
    this.createStartButton();

    // 5a. Match option pills: best-of length + stage theme (left/right of START)
    this.createMatchOptionPills();

    // 5b. Online room panel (HTML overlay)
    this.setupOnlinePanel();

    // 5d. HTML mode buttons work ONLY on this screen (the mid-battle switcher
    // was removed — BattleScene disables #mode-group while a match runs)
    this.setupHtmlModeButtons();

    // 5c. Local ELO ladder display (top-right)
    const [eloP1, eloP2] = loadRatings();
    this.eloText = this.add.text(this.width - 16, 8, `ELO  P1 ${eloP1} • P2 ${eloP2}`, {
      fontFamily: '"Press Start 2P"',
      fontSize: '8px',
      color: '#f1c40f'
    }).setOrigin(1, 0);
    this.eloText.setAlpha(0.9);

    // 6. Keyboard & Input Handling
    this.setupInputs();

    // Initial visual sync
    this.updatePreview('p1');
    this.updatePreview('p2');
    this.updateCursors();
  }

  createBackground() {
    const W = this.width;
    const H = this.height;

    // Dark cyber arcade background
    this.add.rectangle(0, 0, W, H, 0x0c0b1e).setOrigin(0);

    const graphics = this.add.graphics();
    graphics.lineStyle(1, 0x1e1838, 0.4);

    // Grid lines
    for (let x = 0; x < W; x += 40) {
      graphics.beginPath();
      graphics.moveTo(x, 0);
      graphics.lineTo(x, H);
      graphics.stroke();
    }
    for (let y = 0; y < H; y += 40) {
      graphics.beginPath();
      graphics.moveTo(0, y);
      graphics.lineTo(W, y);
      graphics.stroke();
    }

    // Vignette overlay
    const vig = this.add.graphics();
    vig.fillGradientStyle(0x000000, 0x000000, 0x000000, 0x000000, 0.6, 0.6, 0.9, 0.9);
    vig.fillRect(0, 0, W, H);
  }

  createHeader() {
    const W = this.width;

    // Title Banner
    this.add.text(W / 2, 28, 'SELECT YOUR FIGHTER', {
      fontFamily: '"Teko", sans-serif',
      fontSize: '44px',
      color: '#ffa502',
      fontStyle: 'bold'
    }).setOrigin(0.5).setStroke('#ff4757', 4).setShadow(0, 0, '#ff4757', 12);

    // Mode Selector Pills
    const modeContainer = this.add.container(W / 2, 68);
    const modes = [
      { key: 'CPU', label: 'P1 vs CPU' },
      { key: 'PVP', label: '2 PLAYERS LOCAL' },
      { key: 'TRAINING', label: 'TRAINING DUMMY' },
      { key: 'ONLINE', label: 'ONLINE' }
    ];

    this.modeButtons = [];
    let startX = -170;

    modes.forEach((m, idx) => {
      const btnBg = this.add.rectangle(startX + idx * 170, 0, 150, 24, 0x1e1f26).setOrigin(0.5);
      btnBg.setStrokeStyle(1.5, 0x57606f);
      btnBg.setInteractive({ useHandCursor: true });

      const btnTxt = this.add.text(startX + idx * 170, 0, m.label, {
        fontFamily: '"Press Start 2P"',
        fontSize: '8px',
        color: '#ced6e0'
      }).setOrigin(0.5);

      btnBg.on('pointerdown', () => {
        soundManager.unlock();
        soundManager.playSelectMove();
        this.gameMode = m.key;
        this.p2Locked = (this.gameMode !== 'PVP');
        this.updateModeUI();
      });

      this.modeButtons.push({ key: m.key, bg: btnBg, txt: btnTxt });
      modeContainer.add([btnBg, btnTxt]);
    });

    this.updateModeUI();
  }

  updateModeUI() {
    this.modeButtons.forEach(btn => {
      const active = (btn.key === this.gameMode);
      btn.bg.setFillStyle(active ? 0xff4757 : 0x1e1f26);
      btn.bg.setStrokeStyle(1.5, active ? 0xffa502 : 0x57606f);
      btn.txt.setColor(active ? '#ffffff' : '#ced6e0');
    });

    // Update P2 badge
    if (this.p2Badge) {
      this.p2Badge.setText(this.gameMode === 'PVP' ? 'PLAYER 2' : (this.gameMode === 'TRAINING' ? 'TRAINING DUMMY' : (this.gameMode === 'ONLINE' ? 'REMOTE PEER' : 'CPU OPPONENT')));
    }

    // Online room panel is only visible in ONLINE mode
    const panel = document.getElementById('online-panel');
    if (panel) panel.style.display = (this.gameMode === 'ONLINE') ? 'block' : 'none';
  }

  setupHtmlModeButtons() {
    const btns = [
      { el: document.getElementById('btn-mode-cpu'), mode: 'CPU' },
      { el: document.getElementById('btn-mode-2p'), mode: 'PVP' },
      { el: document.getElementById('btn-mode-dummy'), mode: 'TRAINING' },
    ];
    const sync = () => btns.forEach(b => b.el?.classList.toggle('active', b.mode === this.gameMode));
    for (const b of btns) {
      if (!b.el) continue;
      b.el.onclick = () => {
        soundManager.unlock();
        soundManager.playSelectMove();
        this.gameMode = b.mode;
        this.p2Locked = (this.gameMode !== 'PVP');
        this.updateModeUI();
        sync();
      };
    }
    sync();
  }

  setupOnlinePanel() {
    this.onlineAction = null; // { type: 'create' } | { type: 'join', code }
    const btnCreate = document.getElementById('btn-online-create');
    const btnJoin = document.getElementById('btn-online-join');
    const codeInput = document.getElementById('online-code');
    if (!btnCreate || !btnJoin) return;

    btnCreate.addEventListener('click', () => {
      soundManager.unlock();
      soundManager.playSelectMove();
      this.onlineAction = { type: 'create' };
      this.setOnlineStatus('will CREATE a room on START (you are P1)');
    });
    btnJoin.addEventListener('click', () => {
      soundManager.unlock();
      soundManager.playSelectMove();
      const code = (codeInput?.value || '').trim().toUpperCase();
      if (code.length !== 4) {
        this.setOnlineStatus('enter the 4-char room code first');
        return;
      }
      this.onlineAction = { type: 'join', code };
      this.setOnlineStatus(`will JOIN room ${code} on START (you are P2)`);
    });
  }

  setOnlineStatus(s) {
    const el = document.getElementById('online-status');
    if (el) el.textContent = s;
  }

  createPlayerCard(playerKey, x, y) {
    const isP1 = (playerKey === 'p1');
    const container = this.add.container(x, y);

    // Card Background Panel
    const cardW = 240;
    const cardH = 360;
    const bg = this.add.rectangle(0, 0, cardW, cardH, 0x120f20, 0.9).setOrigin(0.5);
    bg.setStrokeStyle(2, isP1 ? 0xff4757 : 0x00d2d3, 0.8);
    container.add(bg);

    // Header Badge ("PLAYER 1" / "CPU OPPONENT")
    const badgeBg = this.add.rectangle(0, -cardH / 2 + 16, cardW - 16, 26, isP1 ? 0xff4757 : 0x00d2d3).setOrigin(0.5);
    const badgeTxt = this.add.text(0, -cardH / 2 + 16, isP1 ? 'PLAYER 1' : 'CPU OPPONENT', {
      fontFamily: '"Press Start 2P"',
      fontSize: '11px',
      color: '#ffffff'
    }).setOrigin(0.5);
    container.add([badgeBg, badgeTxt]);
    if (!isP1) this.p2Badge = badgeTxt;

    // Platform for sprite preview
    const platform = this.add.ellipse(0, -50, 110, 22, 0x000000, 0.7);
    platform.setStrokeStyle(1.5, isP1 ? 0xff4757 : 0x00d2d3, 0.6);
    container.add(platform);

    // Animated Sprite Preview (first roster character until updatePreview picks the real one)
    const sprite = this.add.sprite(0, -50, CHARACTER_LIST[0].id + '_idle_0');
    sprite.setScale(isP1 ? 2.4 : -2.4, 2.4);
    sprite.setOrigin(0.51, 1.0);
    container.add(sprite);

    // Character Name
    const nameTxt = this.add.text(0, -10, 'REX', {
      fontFamily: '"Teko", sans-serif',
      fontSize: '38px',
      fontStyle: 'bold',
      color: isP1 ? '#ff4757' : '#00d2d3'
    }).setOrigin(0.5).setStroke('#000', 3);
    container.add(nameTxt);

    // Character Subtitle / Archetype
    const titleTxt = this.add.text(0, 16, 'THE CRIMSON BRAWLER', {
      fontFamily: '"Press Start 2P"',
      fontSize: '8px',
      color: '#ffa502'
    }).setOrigin(0.5);
    container.add(titleTxt);

    // Stats Section Background Box
    const statBoxY = 40;
    const statW = 280;
    const statsBg = this.add.rectangle(0, statBoxY + 54, statW, 116, 0x0a0815, 0.95).setOrigin(0.5);
    statsBg.setStrokeStyle(1, 0x3d3558);
    container.add(statsBg);

    // Stat Bars Definitions: HP, DEFENSE, OFFENSE, SPEED, ATTACK SPEED
    const statDefinitions = [
      { key: 'hp', label: 'HP', max: 130, color: 0x2ed573 },
      { key: 'defense', label: 'DEFENSE', max: 100, color: 0x1e90ff },
      { key: 'offense', label: 'OFFENSE', max: 100, color: 0xff4757 },
      { key: 'speed', label: 'SPEED', max: 100, color: 0xffa502 },
      { key: 'attackSpeed', label: 'ATK SPEED', max: 100, color: 0x00d2d3 }
    ];

    const statRows = {};
    statDefinitions.forEach((s, idx) => {
      const rowY = statBoxY + 12 + idx * 21;

      // Label
      const lbl = this.add.text(-statW / 2 + 12, rowY, s.label, {
        fontFamily: '"Press Start 2P"',
        fontSize: '7.5px',
        color: '#ced6e0'
      }).setOrigin(0, 0.5);

      // Bar Background
      const barX = 14;
      const barW = 100;
      const barH = 10;
      const barBg = this.add.rectangle(barX, rowY, barW, barH, 0x221d36).setOrigin(0, 0.5);
      barBg.setStrokeStyle(1, 0x4b4369);

      // Value Fill Bar
      const fillBar = this.add.rectangle(barX, rowY, 0, barH, s.color).setOrigin(0, 0.5);

      // Numeric Value Text
      const valTxt = this.add.text(barX + barW + 10, rowY, '0', {
        fontFamily: '"Press Start 2P"',
        fontSize: '7px',
        color: '#ffffff'
      }).setOrigin(0, 0.5);

      container.add([lbl, barBg, fillBar, valTxt]);
      statRows[s.key] = { fillBar, valTxt, max: s.max, barW };
    });

    // Special Moves / Description Tag
    const specialTxt = this.add.text(0, cardH / 2 - 20, '', {
      fontFamily: '"Press Start 2P"',
      fontSize: '7px',
      color: '#a4b0be',
      align: 'center'
    }).setOrigin(0.5);
    container.add(specialTxt);

    // Skin toggle hint (second palette per character)
    const skinTxt = this.add.text(0, cardH / 2 - 38, '', {
      fontFamily: '"Press Start 2P"',
      fontSize: '7px',
      color: '#ffa502'
    }).setOrigin(0.5);
    container.add(skinTxt);

    if (isP1) {
      this.p1Card = { container, sprite, nameTxt, titleTxt, specialTxt, statRows, skinTxt };
    } else {
      this.p2Card = { container, sprite, nameTxt, titleTxt, specialTxt, statRows, skinTxt };
    }
  }

  createRosterGrid() {
    const W = this.width;

    const cols = 4;

    const slotSpacing = 80;
    const rowSpacing = 76;
    const shelfW = 380;
    const shelfH = 135;

    const container = this.add.container(W / 2, 415);

    // Background shelf
    const shelfBg = this.add.rectangle(0, 0, shelfW, shelfH, 0x120f24, 0.9).setOrigin(0.5);
    shelfBg.setStrokeStyle(2, 0x57606f);
    container.add(shelfBg);

    const title = this.add.text(0, -shelfH / 2 + 12, 'ROSTER SELECTION', {
      fontFamily: '"Press Start 2P"',
      fontSize: '8px',
      color: '#ffa502'
    }).setOrigin(0.5);
    container.add(title);

    this.portraitSlots = [];

    const startX = -((cols - 1) * slotSpacing) / 2;
    const startY = -rowSpacing / 2 + 10;

    CHARACTER_LIST.forEach((char, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const slotX = startX + col * slotSpacing;
      const slotY = startY + row * rowSpacing;

      // Portrait Image
      const img = this.add.image(slotX, slotY, `portrait_${char.id}`).setOrigin(0.5);
      img.setDisplaySize(64, 64);
      img.setInteractive({ useHandCursor: true });

      img.on('pointerdown', () => {
        soundManager.unlock();
        if (!this.p1Locked) {
          this.p1Index = idx;
          soundManager.playSelectMove();
          this.updatePreview('p1');
          this.updateCursors();
        } else if (this.gameMode === 'PVP' && !this.p2Locked) {
          this.p2Index = idx;
          soundManager.playSelectMove();
          this.updatePreview('p2');
          this.updateCursors();
        } else {
          // If in CPU/Training mode, allow clicking to set opponent
          this.p2Index = idx;
          soundManager.playSelectMove();
          this.updatePreview('p2');
          this.updateCursors();
        }
      });

      container.add(img);
      this.portraitSlots.push({ idx, col, row, x: slotX, y: slotY, charId: char.id, img });
    });

    // P1 Selector Box (Red/Gold Frame) - tag inside the top-left corner
    this.p1Cursor = this.add.rectangle(0, 0, 70, 70).setOrigin(0.5);
    this.p1Cursor.setStrokeStyle(3, 0xff4757);
    const p1Tag = this.add.text(-35, -35, 'P1', {
      fontFamily: '"Press Start 2P"',
      fontSize: '8px',
      color: '#ffffff',
      backgroundColor: '#ff4757',
      padding: { x: 3, y: 2 }
    });
    this.p1CursorContainer = this.add.container(0, 0, [this.p1Cursor, p1Tag]);
    container.add(this.p1CursorContainer);

    // P2 Selector Box (Blue/Cyan Frame) - tag inside the top-right corner
    this.p2Cursor = this.add.rectangle(0, 0, 70, 70).setOrigin(0.5);
    this.p2Cursor.setStrokeStyle(3, 0x00d2d3);
    const p2Tag = this.add.text(35 - 22, -35, 'P2', {
      fontFamily: '"Press Start 2P"',
      fontSize: '8px',
      color: '#ffffff',
      backgroundColor: '#00d2d3',
      padding: { x: 3, y: 2 }
    });
    this.p2CursorContainer = this.add.container(0, 0, [this.p2Cursor, p2Tag]);
    container.add(this.p2CursorContainer);
  }

  // Best-of length (BO3/BO5) and stage theme pills, flanking the START button.
  createMatchOptionPills() {
    const W = this.width;
    const btnY = 505;

    const makePillGroup = (cx, options, current, onPick) => {
      const pills = [];
      options.forEach((opt, i) => {
        const bg = this.add.rectangle(cx + i * 78, btnY, 72, 24, 0x1e1f26).setOrigin(0.5);
        bg.setStrokeStyle(1.5, 0x57606f);
        bg.setInteractive({ useHandCursor: true });
        const txt = this.add.text(cx + i * 78, btnY, opt.label, {
          fontFamily: '"Press Start 2P"',
          fontSize: '8px',
          color: '#ced6e0'
        }).setOrigin(0.5);
        bg.on('pointerdown', () => {
          soundManager.unlock();
          soundManager.playSelectMove();
          onPick(opt.value);
          this.refreshMatchOptionPills(pills, opt.value);
        });
        pills.push({ bg, txt, value: opt.value });
      });
      this.refreshMatchOptionPills(pills, current);
      return pills;
    };

    this.boPills = makePillGroup(W / 2 - 265, [
      { label: 'BO3', value: 2 },
      { label: 'BO5', value: 3 },
    ], this.roundsToWin, (v) => { this.roundsToWin = v; });

    this.stagePills = makePillGroup(W / 2 + 265, Object.values(STAGE_THEMES).map(t => ({
      label: t.label, value: t.id,
    })), this.stageId, (v) => { this.stageId = v; });
  }

  refreshMatchOptionPills(pills, current) {
    for (const p of pills) {
      const active = p.value === current;
      p.bg.setFillStyle(active ? 0xff4757 : 0x1e1f26);
      p.bg.setStrokeStyle(1.5, active ? 0xffa502 : 0x57606f);
      p.txt.setColor(active ? '#ffffff' : '#ced6e0');
    }
  }

  createStartButton() {
    const W = this.width;
    const btnY = 505;

    this.startBtn = this.add.rectangle(W / 2, btnY, 280, 38, 0xff4757).setOrigin(0.5);
    this.startBtn.setStrokeStyle(2, 0xffa502);
    this.startBtn.setInteractive({ useHandCursor: true });

    this.startTxt = this.add.text(W / 2, btnY, '★ START BATTLE ★', {
      fontFamily: '"Teko", sans-serif',
      fontSize: '28px',
      color: '#ffffff',
      fontStyle: 'bold'
    }).setOrigin(0.5).setStroke('#000', 3);

    // Pulsing effect
    this.tweens.add({
      targets: [this.startBtn, this.startTxt],
      scaleX: 1.05,
      scaleY: 1.05,
      yoyo: true,
      repeat: -1,
      duration: 700,
      ease: 'Sine.easeInOut'
    });

    this.startBtn.on('pointerdown', () => {
      this.confirmStart();
    });
  }

  skinSuffix(playerKey) {
    const idx = playerKey === 'p1' ? this.p1Index : this.p2Index;
    const char = CHARACTER_LIST[idx] || CHARACTER_LIST[0];
    const skin = playerKey === 'p1' ? this.p1Skin : this.p2Skin;
    return (skin && char.paletteAlt) ? '_s2' : '';
  }

  updatePreview(playerKey) {
    const isP1 = (playerKey === 'p1');
    const idx = isP1 ? this.p1Index : this.p2Index;
    const char = CHARACTER_LIST[idx] || CHARACTER_LIST[0];
    const card = isP1 ? this.p1Card : this.p2Card;
    const suffix = this.skinSuffix(playerKey);

    // Name & Title
    card.nameTxt.setText(char.name);
    card.nameTxt.setColor(char.avatarColor || (isP1 ? '#ff4757' : '#00d2d3'));
    card.titleTxt.setText(char.title);
    card.specialTxt.setText(char.specials.join(' • '));
    card.skinTxt.setText(char.paletteAlt ? `SKIN ${suffix ? 2 : 1}/2 [${isP1 ? 'Q' : 'E'}]` : '');

    // Sprite Animation
    card.sprite.setTexture(`${char.id}${suffix}_idle_0`);
    card.sprite.play(`${char.id}${suffix}_idle`, true);

    // Roster portrait follows the skin too
    const slot = this.portraitSlots?.[idx];
    if (slot) slot.img.setTexture(`portrait_${char.id}${suffix}`);

    // Animate Stat Bars (HP, Defense, Offense, Speed, Attack Speed)
    Object.keys(card.statRows).forEach(statKey => {
      const row = card.statRows[statKey];
      const val = char.stats[statKey] || 0;
      const targetWidth = row.barW * Math.min(1.0, (val / row.max));

      row.valTxt.setText(`${val}`);

      this.tweens.add({
        targets: row.fillBar,
        width: targetWidth,
        duration: 300,
        ease: 'Cubic.easeOut'
      });
    });
  }

  updateCursors() {
    const p1Slot = this.portraitSlots[this.p1Index];
    if (p1Slot) {
      this.p1CursorContainer.setPosition(p1Slot.x, p1Slot.y);
    }

    const p2Slot = this.portraitSlots[this.p2Index];
    if (p2Slot) {
      this.p2CursorContainer.setPosition(p2Slot.x, p2Slot.y);
    }
  }

  setupInputs() {
    const cols = 4;
    const rows = Math.ceil(CHARACTER_LIST.length / cols);

    const navigate = (currentIndex, delta, isVertical) => {
      const col = currentIndex % cols;
      const row = Math.floor(currentIndex / cols);
      let target;
      if (isVertical) {
        target = ((row + delta + rows) % rows) * cols + col;
      } else {
        target = row * cols + ((col + delta + cols) % cols);
      }
      return Math.min(CHARACTER_LIST.length - 1, Math.max(0, target));
    };

    this.input.keyboard.on('keydown', (e) => {
      soundManager.unlock();

      // P1 Navigation (W=up, S=down, A=left, D=right)
      let p1Moved = false;
      if (e.code === 'KeyW' || e.key === 'w' || e.key === 'W') {
        this.p1Index = navigate(this.p1Index, -1, true);
        p1Moved = true;
      } else if (e.code === 'KeyS' || e.key === 's' || e.key === 'S') {
        this.p1Index = navigate(this.p1Index, 1, true);
        p1Moved = true;
      } else if (e.code === 'KeyA' || e.key === 'a' || e.key === 'A') {
        this.p1Index = navigate(this.p1Index, -1, false);
        p1Moved = true;
      } else if (e.code === 'KeyD' || e.key === 'd' || e.key === 'D') {
        this.p1Index = navigate(this.p1Index, 1, false);
        p1Moved = true;
      }

      if (p1Moved) {
        soundManager.playSelectMove();
        this.updatePreview('p1');
        this.updateCursors();
      }

      // P2 Navigation (ArrowUp=up, ArrowDown=down, ArrowLeft=left, ArrowRight=right)
      let p2Moved = false;
      if (e.code === 'ArrowUp' || e.key === 'ArrowUp') {
        this.p2Index = navigate(this.p2Index, -1, true);
        p2Moved = true;
      } else if (e.code === 'ArrowDown' || e.key === 'ArrowDown') {
        this.p2Index = navigate(this.p2Index, 1, true);
        p2Moved = true;
      } else if (e.code === 'ArrowLeft' || e.key === 'ArrowLeft') {
        this.p2Index = navigate(this.p2Index, -1, false);
        p2Moved = true;
      } else if (e.code === 'ArrowRight' || e.key === 'ArrowRight') {
        this.p2Index = navigate(this.p2Index, 1, false);
        p2Moved = true;
      }

      if (p2Moved) {
        soundManager.playSelectMove();
        this.updatePreview('p2');
        this.updateCursors();
      }

      // Confirm / Start Battle (Space / Enter / KeyJ)
      if (e.code === 'Space' || e.code === 'Enter' || e.code === 'KeyJ') {
        this.confirmStart();
      }

      // Skin toggle per player (second palette per character)
      if (e.code === 'KeyQ') {
        this.p1Skin = (this.p1Skin + 1) % 2;
        soundManager.playSelectMove();
        this.updatePreview('p1');
      } else if (e.code === 'KeyE') {
        this.p2Skin = (this.p2Skin + 1) % 2;
        soundManager.playSelectMove();
        this.updatePreview('p2');
      }
    });
  }

  confirmStart() {
    if (this.gameMode === 'ONLINE') {
      this.startOnline();
      return;
    }
    soundManager.unlock();
    soundManager.playSelectConfirm();

    const p1Char = CHARACTER_LIST[this.p1Index].id;
    const p2Char = CHARACTER_LIST[this.p2Index].id;

    // Flash screen and transition to BattleScene
    this.cameras.main.flash(300, 255, 255, 255);

    this.time.delayedCall(350, () => {
      this.scene.start('BattleScene', {
        p1CharId: p1Char,
        p2CharId: p2Char,
        gameMode: this.gameMode,
        p1Skin: this.p1Skin,
        p2Skin: this.p2Skin,
        stageId: this.stageId,
        roundsToWin: this.roundsToWin,
      });
    });
  }

  // Online flow: room create/join + WebRTC handshake via the signaling server,
  // then hand the ready NetLoop to BattleScene (docs/NETCODE.md §6–§8).
  // v1: the host picks the matchup (chars travel in the hello message).
  async startOnline() {
    soundManager.unlock();
    soundManager.playSelectConfirm();

    const p1Char = CHARACTER_LIST[this.p1Index].id;
    const p2Char = CHARACTER_LIST[this.p2Index].id;
    const action = this.onlineAction || { type: 'create' };

    this.setOnlineStatus('connecting to signaling server…');
    try {
      if (action.type === 'join') {
        const { netLoop } = await joinOnline({
          code: action.code,
          onStatus: () => this.setOnlineStatus(`joined room ${action.code}, waiting for host…`),
        });
        this.setOnlineStatus('connected!');
        this.scene.start('BattleScene', { online: { netLoop }, gameMode: 'ONLINE' });
      } else {
        // presentation-side seed (the sim RNG is seeded from it via hello)
        const seed = (Math.random() * 0xFFFFFFFF) >>> 0;
        const { netLoop } = await hostOnline({
          p1CharId: p1Char,
          p2CharId: p2Char,
          seed,
          onStatus: (c) => this.setOnlineStatus(`ROOM CODE: ${c} — share it with player 2`),
        });
        this.setOnlineStatus('peer connected!');
        this.scene.start('BattleScene', { online: { netLoop }, gameMode: 'ONLINE' });
      }
    } catch (e) {
      this.setOnlineStatus('error: ' + (e?.message || String(e)));
    }
  }
}
