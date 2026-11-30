// Presentation of a ProjectileState: one sprite per live projectile.
// BattleScene keeps a Map projectileState -> ProjectileView and removes views
// when the sim drops the state.

export class ProjectileView {
  constructor(scene, proj) {
    // Cosmetic skin suffix per owner (set by BattleScene.fighterSkins); the sim
    // state itself only knows charId, so this never affects determinism.
    const suffix = scene?.fighterSkins?.[proj.owner] || '';
    this.sprite = scene.add.sprite(proj.x, proj.y, `${proj.charId}${suffix}_projectile_0`);
    this.sprite.setScale(1.8 * proj.direction, 1.8);
    this.sprite.play(`${proj.charId}${suffix}_projectile_fly`);
  }

  sync(p) {
    this.sprite.setPosition(p.x, p.y);
  }

  destroy() {
    this.sprite.destroy();
  }
}
