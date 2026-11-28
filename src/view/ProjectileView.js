// Presentation of a ProjectileState: one sprite per live projectile.
// BattleScene keeps a Map projectileState -> ProjectileView and removes views
// when the sim drops the state.

export class ProjectileView {
  constructor(scene, proj) {
    this.sprite = scene.add.sprite(proj.x, proj.y, `${proj.charId}_projectile_0`);
    this.sprite.setScale(1.8 * proj.direction, 1.8);
    this.sprite.play(`${proj.charId}_projectile_fly`);
  }

  sync(p) {
    this.sprite.setPosition(p.x, p.y);
  }

  destroy() {
    this.sprite.destroy();
  }
}
