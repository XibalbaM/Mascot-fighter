import { GAME_CONFIG } from '../config.js';

// True on phones/tablets (and touch-screen laptops): used to show the
// virtual pad ("visual mode") by default instead of hidden.
export function isTouchDevice() {
  return (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
    || ('ontouchstart' in window)
    || (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
}

export class VirtualControls {
  // inputSource: the LocalInputSource whose virtualInput the pad writes to
  // (p1Source locally; the online guest's p2LocalSource — see BattleScene).
  constructor(scene, inputSource = scene.p1Source) {
    this.scene = scene;
    this.inputSource = inputSource;
    this.visible = false;
    this.container = scene.add.container(0, 0);
    this.container.setScrollFactor(0);
    this.container.setDepth(150);
    this.container.setVisible(false);

    this.createControls();
  }

  toggle() {
    this.visible = !this.visible;
    this.container.setVisible(this.visible);
  }

  createControls() {
    const H = GAME_CONFIG.HEIGHT;
    const vInput = this.inputSource.virtualInput;

    // Helper to create responsive button
    const makeBtn = (x, y, w, h, label, color, onDown, onUp) => {
      // scrollFactor(0) on the CHILDREN too: the renderer uses the container's
      // scrollFactor for container children, but the input hit-test uses the
      // child's own — with a scrolled battle camera the mismatch offsets the
      // hit point by the camera scroll and the pad never registers a press.
      const bg = this.scene.add.rectangle(x, y, w, h, color, 0.65).setOrigin(0.5).setScrollFactor(0);
      bg.setStrokeStyle(2, 0xffffff, 0.8);
      bg.setInteractive({ useHandCursor: true });

      const txt = this.scene.add.text(x, y, label, {
        fontFamily: '"Press Start 2P"',
        fontSize: '10px',
        color: '#ffffff'
      }).setOrigin(0.5).setScrollFactor(0);

      bg.on('pointerdown', () => {
        bg.setFillStyle(color, 0.95);
        onDown();
      });

      const release = () => {
        bg.setFillStyle(color, 0.65);
        onUp();
      };

      bg.on('pointerup', release);
      bg.on('pointerout', release);

      this.container.add([bg, txt]);
    };

    // Joystick (left side): an analog stick quantized to the 4 directions.
    // The whole pad container is scrollFactor(0), so the stick center is at
    // fixed game coords (joyX, joyY) and pointer.x/y (canvas coords) can be
    // compared to it directly, camera scroll included.
    const joyX = 110;
    const joyY = H - 90;
    const joyRadius = 55;    // base radius
    const knobRadius = 24;   // stick radius
    const deadzone = 12;     // radial px around the center that count as neutral

    const base = this.scene.add.circle(joyX, joyY, joyRadius, 0x2f3542, 0.65).setScrollFactor(0);
    base.setStrokeStyle(2, 0xffffff, 0.8);
    base.setInteractive({ useHandCursor: true });

    const knob = this.scene.add.circle(joyX, joyY, knobRadius, 0x57606f, 0.9).setScrollFactor(0);
    knob.setStrokeStyle(2, 0xffffff, 0.8);

    this.container.add([base, knob]);

    // 8-way quantization from a radial deadzone: a diagonal push lands in a
    // diagonal sector and presses BOTH keys (combos like down-forward, and a
    // smoother feel — no per-axis dead gap at 45°).
    const setDirs = (dx, dy) => {
      if (Math.hypot(dx, dy) < deadzone) {
        vInput.up = vInput.down = vInput.left = vInput.right = false;
        return;
      }
      const sector = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)); // -4..4, +y = down
      vInput.right = sector >= -1 && sector <= 1;
      vInput.down = sector >= 1 && sector <= 3;
      vInput.left = Math.abs(sector) >= 3;
      vInput.up = sector <= -1 && sector >= -3;
    };

    let joyPointer = null; // pointer currently holding the stick

    const moveKnob = (pointer) => {
      let dx = pointer.x - joyX;
      let dy = pointer.y - joyY;
      const dist = Math.hypot(dx, dy);
      const max = joyRadius - knobRadius;
      if (dist > max) {
        dx = (dx / dist) * max;
        dy = (dy / dist) * max;
      }
      knob.setPosition(joyX + dx, joyY + dy);
      setDirs(dx, dy);
    };

    const releaseJoy = (pointer) => {
      if (joyPointer !== pointer) return;
      joyPointer = null;
      base.setFillStyle(0x2f3542, 0.65);
      knob.setPosition(joyX, joyY);
      setDirs(0, 0);
    };

    base.on('pointerdown', (pointer) => {
      joyPointer = pointer;
      base.setFillStyle(0x2f3542, 0.95);
      moveKnob(pointer);
    });

    // Track the grabbing pointer scene-wide: the stick must keep following
    // the finger even when it leaves the base circle, until release.
    this.scene.input.on('pointermove', (pointer) => {
      if (joyPointer === pointer) moveKnob(pointer);
    });
    this.scene.input.on('pointerup', releaseJoy);
    this.scene.input.on('pointerupoutside', releaseJoy);

    // Action Buttons (Right side - 6 Button Arcade Layout + Super)
    const actX = GAME_CONFIG.WIDTH - 190;
    const actY = H - 120;
    const bW = 46;
    const bH = 38;

    // Top Row: LP, HP, Fireball
    makeBtn(actX, actY, bW, bH, 'LP', 0x0984e3, () => vInput.lightPunch = true, () => vInput.lightPunch = false);
    makeBtn(actX + 54, actY, bW, bH, 'HP', 0x0984e3, () => vInput.heavyPunch = true, () => vInput.heavyPunch = false);
    makeBtn(actX + 108, actY, bW, bH, 'FB', 0xe17055, () => vInput.fireball = true, () => vInput.fireball = false);

    // Bottom Row: LK, HK, Uppercut
    makeBtn(actX, actY + 46, bW, bH, 'LK', 0x00b894, () => vInput.lightKick = true, () => vInput.lightKick = false);
    makeBtn(actX + 54, actY + 46, bW, bH, 'HK', 0x00b894, () => vInput.heavyKick = true, () => vInput.heavyKick = false);
    makeBtn(actX + 108, actY + 46, bW, bH, 'DP', 0xd63031, () => vInput.uppercut = true, () => vInput.uppercut = false);

    // Super Button (Center Bottom)
    makeBtn(actX + 54, actY + 92, 154, 30, '★ SUPER MOVE ★', 0xf1c40f, () => vInput.super = true, () => vInput.super = false);
  }
}
