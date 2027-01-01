import type { Gear } from '../../tone3000/types'
import type { EffectKind } from '../../effects/Effect'

export type { EffectParams } from '../../effects/Effect'

/**
 * Every placeable grid block kind: the 10 synthetic effects, `mixer`,
 * the Tone3000 gear categories (`amp`/`amp-cab`/`pedal`/
 * `outboard`/`space`/`cab`) - these 6 gear kinds are named to match
 * Tone3000's own `Gear` enum exactly (see tone3000/types.ts), so a block's
 * `kind` doubles as the gear filter for browsing. Only `cab` is a genuinely
 * different asset type (an IR, convolved); the other 5 are all NAM model
 * captures, structurally identical.
 *
 * The Send/Return kinds (issue #274, #566) are routing relays, not effects:
 * a Send is input-only and hops its signal implicitly (no cable) to every
 * Return linked to it, which is output-only. They carry no DSP params, bypass
 * or asset - only the `relayLink` param (see engine/blocks/relays.ts).
 *
 * 'synth' is the Mono Synth (epic #588): played from MIDI or from the input's
 * pitch. Its UI is effects/synthConfig.ts plus the details dialog's SynthPanel.
 *
 * 'poly-synth' is the P-Synth, its eight-voice sibling: two oscillators a voice.
 *
 * 'fm-synth' (epic #854): sixteen voices of six operators.
 *
 * 'looper' (epic #710): only one fits in a rig (see engine/blocks/onePerRig.ts).
 */
export type BlockKind =
  EffectKind | Gear | 'mixer' | 'send' | 'return' | 'synth' | 'poly-synth' | 'fm-synth' | 'looper'
