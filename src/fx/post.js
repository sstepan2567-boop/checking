// Post-processing is owned by the valley renderer (bloom, god rays, ACES grade, vignette,
// grain, TAA, eye adaptation). This thin wrapper keeps the game's render call signature and
// feeds combat feel (damage pulse, slow-mo tint) and lightning into the composite pass.
export class PostFX {
  constructor(valley) {
    this.valley = valley;
  }
  setQuality(q) { /* quality handled by the valley engine */ }
  setSize(w, h) { /* resize handled by the valley engine */ }
  render(dt, time, night, damage, slow, flash = 0) {
    this.valley.render(dt, { damage, slow, flash });
  }
}
