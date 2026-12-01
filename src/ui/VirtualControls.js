import { GAME_CONFIG } from '../config.js';

// True on phones/tablets (and touch-screen laptops): used to show the
// virtual pad ("visual mode") by default instead of hidden.
export function isTouchDevice() {
  return (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
    || ('ontouchstart' in window)
    || (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
}

// Pad scale factor: on small screens the whole canvas is scaled down by CSS,
// which makes fixed-size buttons physically tiny. We compensate by growing
// the pad in game coordinates (capped so the layout always fits the 960x540
// game area). s = 1 on desktop.
function padScale(scene) {
  const W = GAME_CONFIG.WIDTH;
  const H = GAME_CONFIG.HEIGHT;
  let dispW = W, dispH = H;
  const disp = scene?.scale?.displaySize;
  if (disp && disp.width > 0 && disp.height > 0) {
    dispW = disp.width;
    dispH = disp.height;
  } else if (typeof window !== 'undefined' && window.innerWidth > 0) {
    dispW = Math.min(W, window.innerWidth);
    dispH = Math.min(H, window.innerHeight);
  }
  return Math.min(2, Math.max(1, Math.min(W / dispW, H / dispH)));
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

    this.joyPointer = null;
    this.base = null;
    this.knob = null;

    // Track the grabbing pointer scene-wide: the stick must keep following
    // the finger even when it leaves the base circle, until release.
    this.scene.input.on('pointermove', (pointer) => {
      if (this.joyPointer === pointer && this.base) this.moveKnob(pointer);
    });
    this.scene.input.on('pointerup', (pointer) => this.releaseJoy(pointer));
    this.scene.input.on('pointerupoutside', (pointer) => this.releaseJoy(pointer));

    // Rebuild the pad when the canvas display size changes (rotation, resize)
    this._onResize = () => this.layout();
    if (scene.scale?.on) scene.scale.on('resize', this._onResize);

    this.layout();
  }

  toggle() {
    this.visible = !this.visible;
    this.container.setVisible(this.visible);
  }

  // (Re)build all pad controls at the current scale factor.
  layout() {
    const s = padScale(this.scene);
    this.s = s;
    this.container.removeAll(true);
    this.createControls(s);
  }

  createControls(s) {
    const W = GAME_CONFIG.WIDTH;
    const H = GAME_CONFIG.HEIGHT;
    const vInput = this.inputSource.virtualInput;

    // Helper to create a responsive button (all sizes in game px * s)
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
        fontSize: `${Math.max(10, Math.round(10 * s))}px`,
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

    // Joystick (left side): an analog stick quantized to directions.
    // The whole pad container is scrollFactor(0), so the stick center is at
    // fixed game coords (joyX, joyY) and pointer.x/y (canvas coords) can be
    // compared to it directly, camera scroll included.
    const joyX = 110 * s;
    const joyY = H - 90 * s;
    const joyRadius = 55 * s;    // base radius
    const knobRadius = 24 * s;   // stick radius
    const deadzone = 12 * s;     // radial px around the center that count as neutral

    this.base = this.scene.add.circle(joyX, joyY, joyRadius, 0x2f3542, 0.65).setScrollFactor(0);
    this.base.setStrokeStyle(2, 0xffffff, 0.8);
    this.base.setInteractive({ useHandCursor: true });

    this.knob = this.scene.add.circle(joyX, joyY, knobRadius, 0x57606f, 0.9).setScrollFactor(0);
    this.knob.setStrokeStyle(2, 0xffffff, 0.8);

    this.container.add([this.base, this.knob]);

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
    this._setDirs = setDirs;
    this._joy = { x: joyX, y: joyY, radius: joyRadius, knobRadius };

    this.base.on('pointerdown', (pointer) => {
      this.joyPointer = pointer;
      this.base.setFillStyle(0x2f3542, 0.95);
      this.moveKnob(pointer);
    });

    // Action Buttons (Right side - 6 Button Arcade Layout + Super)
    const actX = W - 190 * s;
    const actY = H - 120 * s;
    const bW = 46 * s;
    const bH = 38 * s;
    const gap = 54 * s;

    // Top Row: LP, HP, Fireball
    makeBtn(actX, actY, bW, bH, 'LP', 0x0984e3, () => vInput.lightPunch = true, () => vInput.lightPunch = false);
    makeBtn(actX + gap, actY, bW, bH, 'HP', 0x0984e3, () => vInput.heavyPunch = true, () => vInput.heavyPunch = false);
    makeBtn(actX + gap * 2, actY, bW, bH, 'FB', 0xe17055, () => vInput.fireball = true, () => vInput.fireball = false);

    // Bottom Row: LK, HK, Uppercut
    makeBtn(actX, actY + 46 * s, bW, bH, 'LK', 0x00b894, () => vInput.lightKick = true, () => vInput.lightKick = false);
    makeBtn(actX + gap, actY + 46 * s, bW, bH, 'HK', 0x00b894, () => vInput.heavyKick = true, () => vInput.heavyKick = false);
    makeBtn(actX + gap * 2, actY + 46 * s, bW, bH, 'DP', 0xd63031, () => vInput.uppercut = true, () => vInput.uppercut = false);

    // Super Button (Center Bottom)
    makeBtn(actX + gap, actY + 92 * s, 154 * s, 30 * s, '★ SUPER MOVE ★', 0xf1c40f, () => vInput.super = true, () => vInput.super = false);
  }

  moveKnob(pointer) {
    const { x: joyX, y: joyY, radius: joyRadius, knobRadius } = this._joy;
    let dx = pointer.x - joyX;
    let dy = pointer.y - joyY;
    const dist = Math.hypot(dx, dy);
    const max = joyRadius - knobRadius;
    if (dist > max) {
      dx = (dx / dist) * max;
      dy = (dy / dist) * max;
    }
    this.knob.setPosition(joyX + dx, joyY + dy);
    this._setDirs(dx, dy);
  }

  releaseJoy(pointer) {
    if (this.joyPointer !== pointer) return;
    this.joyPointer = null;
    if (!this.base) return;
    this.base.setFillStyle(0x2f3542, 0.65);
    this.knob.setPosition(this._joy.x, this._joy.y);
    this._setDirs(0, 0);
  }
}
