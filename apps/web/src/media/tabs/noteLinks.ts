import type { model } from '@coderline/alphatab'

/**
 * alphaTab derives ties, hammer/pull slurs and slide targets into object links
 * (and beat-level flags) in `finish()`, but never clears them again. Turning an
 * effect OFF therefore has to unlink both ends before the score is refreshed,
 * or `chain()` re-links it (and a tie even rewrites the fret).
 */

export function unlinkTie(n: model.Note): void {
  const origin = n.tieOrigin
  if (origin && origin.tieDestination === n) origin.tieDestination = null
  n.tieOrigin = null
  n.isTieDestination = false
  n.bendOrigin = null
}

function unlinkEffectSlur(n: model.Note): void {
  const dest = n.effectSlurDestination
  if (dest && dest.effectSlurOrigin === n) dest.effectSlurOrigin = null
  n.effectSlurDestination = null
  const origin = n.effectSlurOrigin
  if (origin && origin.effectSlurDestination === n) origin.effectSlurDestination = null
  n.effectSlurOrigin = null
  const beat = n.beat
  if (!beat.notes.some((x) => x.effectSlurDestination || x.effectSlurOrigin)) {
    beat.effectSlurDestination = null
    beat.effectSlurOrigin = null
  }
}

export function unlinkHammerPull(n: model.Note): void {
  const dest = n.hammerPullDestination
  if (dest && dest.hammerPullOrigin === n) dest.hammerPullOrigin = null
  n.hammerPullDestination = null
  n.isHammerPullOrigin = false
  unlinkEffectSlur(n)
}

export function unlinkSlide(n: model.Note): void {
  const target = n.slideTarget
  if (target && target.slideOrigin === n) target.slideOrigin = null
  n.slideTarget = null
  unlinkEffectSlur(n)
}

/** `beat.isLetRing` is aggregated from its notes and never cleared by `finish()`. */
export function refreshBeatLetRing(beat: model.Beat): void {
  beat.isLetRing = beat.notes.some((x) => x.isLetRing)
}
