// Presentation of a FighterState: sprite + shadow. All animation/position
// changes are driven by the sim (anim events) and by syncing from state each
// frame — this class contains no gameplay logic.

import { GAME_CONFIG } from '../config.js';

export class FighterView {
  constructor(scene, fighterState) {
    this.charId = fighterState.charId;
    this.sprite = scene.add.sprite(fighterState.x, fighterState.y, `${this.charId}_idle_0`);
    this.sprite.setScale(GAME_CONFIG.FIGHTER.SCALE);
    this.sprite.setOrigin(0.5, 1.0);
    this.sprite.play(`${this.charId}_idle`);

    // Shadow on the ground (depth above the floor so it stays visible)
    this.shadow = scene.add.ellipse(fighterState.x, GAME_CONFIG.GROUND_Y, 48, 12, 0x000000, 0.45).setDepth(3);
  }

  play(name, frameRate) {
    const key = `${this.charId}_${name}`;
    if (this.sprite.anims.currentAnim?.key !== key) {
      // Attack anims carry a frameRate scaled by the fighter's attackSpeedFactor
      // (sent by the sim in the anim event) so the displayed frame stays in
      // sync with the sim's attack windows.
      if (frameRate) this.sprite.play({ key, frameRate }, true);
      else this.sprite.play(key, true);
    }
  }

  // Hitstop freeze: pause the animation exactly while the sim is frozen,
  // so the hitbox-active frames match what is displayed.
  setPaused(p) {
    const a = this.sprite.anims;
    if (p && !a.isPaused) a.pause();
    else if (!p && a.isPaused) a.resume();
  }

  // Copy the visual-relevant parts of the sim state onto the sprites.
  sync(f) {
    this.sprite.setPosition(f.x, f.y);
    this.sprite.setScale(GAME_CONFIG.FIGHTER.SCALE * f.facing, GAME_CONFIG.FIGHTER.SCALE);
    this.shadow.setPosition(f.x, f.groundY);
    // Shadow scales with jump height
    const jumpDist = Math.max(0, f.groundY - f.y);
    const shadowScale = Math.max(0.3, 1 - (jumpDist / 300));
    this.shadow.setScale(shadowScale);
    this.shadow.setAlpha(0.45 * shadowScale);
    // Flash during invincibility — blink derived from the tick-based timer,
    // never from the wall clock
    if (f.invincibilityTicks > 0) {
      this.sprite.setAlpha(Math.floor(f.invincibilityTicks / 4) % 2 === 0 ? 0.4 : 1.0);
    } else {
      this.sprite.setAlpha(1.0);
    }
  }

  destroy() {
    this.sprite.destroy();
    this.shadow.destroy();
  }
}
