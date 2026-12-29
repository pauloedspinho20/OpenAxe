/**
 * Strength of a pick attack that landed on this frame, or 0. `onset` jumps up
 * on an attack and then decays, so an attack is any rise: a fixed threshold
 * would miss soft picking, and fast picking that never lets it fall back.
 */
export function newAttack(onset: number, previous: number): number {
  return onset > previous + 0.02 ? onset : 0
}
