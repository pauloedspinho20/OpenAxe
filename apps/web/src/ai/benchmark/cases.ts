/** The prompts of the AI rig benchmark, each with what a good rig for it has. Written by hand. */
import type { BlockKind } from '../../engine/blocks/Block'
import type { RigBlueprint } from '../blueprint'

/** A block the rig should have. */
export interface Need {
  kinds: readonly BlockKind[]
  /** Matched against the gear asked for on the block. */
  gear?: RegExp
  /** Scenes it is heard in, from 1. */
  on?: readonly number[]
  /** Scenes it is not heard in, from 1. */
  off?: readonly number[]
  /** Its path, from 1, or `shared` for a block outside the paths. */
  path?: number | 'shared'
}

export interface RigCase {
  id: string
  group: 'chain' | 'more-chain' | 'paths' | 'more-paths' | 'refine' | 'more-refine' | 'misfit'
  prompt: string
  /** The rig a refine starts from. */
  start?: RigBlueprint
  needs: readonly Need[]
  /** Kinds the rig must not have. */
  without?: readonly BlockKind[]
  /** At least this many scenes. */
  scenes?: number
  /** Exactly this many paths, 0 for a plain chain. */
  paths?: number
  /** The path that must be quieter than every other, from 1. */
  quietest?: number
}

const AMP = ['amp', 'amp-cab'] as const
const DIRT = ['pedal'] as const
const PREAMP = ['pedal', 'amp', 'amp-cab'] as const
const DELAY = ['delay', 'granular-delay', 'space'] as const
const REVERB = ['reverb', 'space'] as const

const METAL: RigBlueprint = {
  name: 'Metal',
  blocks: [
    { id: 'gate', kind: 'noise-gate' },
    { id: 'ts', kind: 'pedal', assetQuery: 'Ibanez TS9 Tube Screamer' },
    { id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' },
    { id: 'delay', kind: 'delay' },
  ],
  scenes: [
    { name: 'Rhythm', on: ['gate', 'ts', 'amp'] },
    { name: 'Lead', on: ['gate', 'ts', 'amp', 'delay'] },
  ],
}

const BASS: RigBlueprint = {
  name: 'Bass',
  paths: [{ name: 'Clean' }, { name: 'Metal' }],
  blocks: [
    { id: 'gate', kind: 'noise-gate' },
    { id: 'comp', kind: 'compressor', path: 1 },
    { id: 'mt', kind: 'pedal', path: 2, assetQuery: 'Boss MT-2 Metal Zone' },
  ],
  scenes: [{ name: 'Full', on: ['gate', 'comp', 'mt'], paths: [1, 2] }],
}

export const RIG_CASES: readonly RigCase[] = [
  // One chain
  {
    id: 'chain-rectifier',
    group: 'chain',
    prompt:
      'Mesa Rectifier with a tube screamer and a noise gate for rhythm in scene 1. Scene 2 is a solo with delay',
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: ['noise-gate'], on: [1] },
      { kinds: DIRT, gear: /screamer|ts-?\d/i, on: [1] },
      { kinds: AMP, gear: /mesa(?! *\d)|rectifier/i, on: [1, 2] },
      { kinds: DELAY, on: [2], off: [1] },
    ],
  },
  {
    id: 'chain-fender-clean',
    group: 'chain',
    prompt:
      'Fender clean with compressor and spring reverb for scene 1, slapback delay for scene 2',
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: AMP, gear: /fender/i, on: [1, 2] },
      { kinds: ['compressor'], on: [1] },
      { kinds: REVERB, on: [1] },
      { kinds: DELAY, on: [2], off: [1] },
    ],
  },
  {
    id: 'chain-jcm800-3-scenes',
    group: 'chain',
    prompt:
      'Marshall JCM800 crunch for scene 1, chorus clean for scene 2, solo boost with delay and hall reverb for scene 3',
    scenes: 3,
    paths: 0,
    needs: [
      { kinds: AMP, gear: /jcm ?800/i, on: [1, 3] },
      { kinds: ['chorus'], on: [2], off: [1] },
      { kinds: DELAY, on: [3], off: [1] },
      { kinds: REVERB, on: [3], off: [1] },
    ],
  },
  {
    id: 'chain-shoegaze',
    group: 'chain',
    prompt: 'Ambient shoegaze with chorus, granular delay, and huge reverb',
    paths: 0,
    needs: [
      { kinds: ['chorus'], on: [1] },
      { kinds: ['granular-delay'], on: [1] },
      { kinds: REVERB, on: [1] },
    ],
  },
  {
    id: 'chain-2-amps',
    group: 'chain',
    prompt: 'Peavey 5150 for scene 1 and a Marshall JCM 900 for scene 2',
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: AMP, gear: /5150/, on: [1], off: [2] },
      { kinds: AMP, gear: /jcm ?900/i, on: [2], off: [1] },
    ],
  },
  {
    id: 'chain-3-amps',
    group: 'chain',
    prompt:
      'Fender Twin clean for scene 1, Vox AC30 crunch for scene 2 and Soldano SLO-100 lead for scene 3',
    scenes: 3,
    paths: 0,
    needs: [
      { kinds: AMP, gear: /fender|twin/i, on: [1], off: [2, 3] },
      { kinds: AMP, gear: /vox|ac ?30/i, on: [2], off: [1, 3] },
      { kinds: AMP, gear: /soldano|slo/i, on: [3], off: [1, 2] },
    ],
  },
  {
    id: 'chain-2-amps-3-scenes',
    group: 'chain',
    prompt:
      'Three scenes, clean, crunch and lead. Fender Deluxe for the clean, Marshall Plexi for the crunch and the lead, with delay only on the lead',
    scenes: 3,
    paths: 0,
    needs: [
      { kinds: AMP, gear: /fender|deluxe/i, on: [1], off: [2, 3] },
      { kinds: AMP, gear: /marshall|plexi/i, on: [2, 3], off: [1] },
      { kinds: DELAY, on: [3], off: [1, 2] },
    ],
  },
  {
    id: 'chain-blues',
    group: 'chain',
    prompt: 'Simple blues rig, a Tube Screamer into a Fender Bassman with spring reverb',
    paths: 0,
    needs: [
      { kinds: DIRT, gear: /screamer|ts-?\d/i, on: [1] },
      { kinds: AMP, gear: /bassman/i, on: [1] },
      { kinds: REVERB, on: [1] },
    ],
  },
  {
    id: 'chain-svt-dry',
    group: 'chain',
    prompt: 'Ampeg SVT bass rig with a compressor in front, no delay and no reverb',
    paths: 0,
    needs: [
      { kinds: ['compressor'], on: [1] },
      { kinds: AMP, gear: /ampeg|svt/i, on: [1] },
    ],
    without: ['delay', 'reverb', 'granular-delay', 'space'],
  },
  {
    id: 'chain-80s-lead',
    group: 'chain',
    prompt: '80s lead tone: Boss SD-1 into a Marshall JCM800, then chorus, delay and hall reverb',
    paths: 0,
    needs: [
      { kinds: DIRT, gear: /sd-?1|super overdrive/i, on: [1] },
      { kinds: AMP, gear: /jcm ?800/i, on: [1] },
      { kinds: ['chorus'], on: [1] },
      { kinds: DELAY, on: [1] },
      { kinds: REVERB, on: [1] },
    ],
  },

  // More of them, in other words
  {
    id: 'one-diezel',
    group: 'more-chain',
    prompt: 'Diezel VH4 through a Mesa cab, tight and dry, no reverb or delay',
    paths: 0,
    needs: [{ kinds: AMP, gear: /diezel|vh ?4/i, on: [1] }],
    without: ['delay', 'reverb', 'granular-delay', 'space'],
  },
  {
    id: 'one-orange',
    group: 'more-chain',
    prompt: 'Orange Rockerverb for stoner rock with a Big Muff in front and no chorus',
    paths: 0,
    needs: [
      { kinds: DIRT, gear: /muff/i, on: [1] },
      { kinds: AMP, gear: /orange|rockerverb/i, on: [1] },
    ],
    without: ['chorus'],
  },
  {
    id: 'one-ac30',
    group: 'more-chain',
    prompt: 'Vox AC30 edge of breakup with tremolo and spring reverb, without any delay',
    paths: 0,
    needs: [
      { kinds: AMP, gear: /vox|ac ?30/i, on: [1] },
      { kinds: ['tremolo'], on: [1] },
      { kinds: ['reverb'], on: [1] },
    ],
    without: ['delay', 'granular-delay'],
  },
  {
    id: 'one-boogie',
    group: 'more-chain',
    prompt: 'Boogie Mark V lead tone with a noise gate, a phaser and an analog delay',
    paths: 0,
    needs: [
      { kinds: AMP, gear: /boogie|mark ?(v|5)/i, on: [1] },
      { kinds: ['noise-gate'], on: [1] },
      { kinds: ['phaser'], on: [1] },
      { kinds: DELAY, on: [1] },
    ],
  },
  {
    id: 'one-dry-funk',
    group: 'more-chain',
    prompt: 'Funk clean: compressor into a Fender Twin, no gate, no reverb',
    paths: 0,
    needs: [
      { kinds: ['compressor'], on: [1] },
      { kinds: AMP, gear: /fender|twin/i, on: [1] },
    ],
    without: ['noise-gate', 'reverb', 'space'],
  },

  {
    id: 'one-bogner',
    group: 'more-chain',
    prompt: 'Bogner Ecstasy hard rock tone into a 4x12, with an eq after it. No gate please',
    paths: 0,
    needs: [
      { kinds: AMP, gear: /bogner|ecstasy/i, on: [1] },
      { kinds: ['eq'], on: [1] },
    ],
    without: ['noise-gate'],
  },
  {
    id: 'one-plexi',
    group: 'more-chain',
    prompt: 'Marshall Plexi cranked with a Fuzz Face and a flanger, no reverb, no chorus',
    paths: 0,
    needs: [
      { kinds: DIRT, gear: /fuzz ?face/i, on: [1] },
      { kinds: AMP, gear: /marshall|plexi/i, on: [1] },
      { kinds: ['flanger'], on: [1] },
    ],
    without: ['reverb', 'space', 'chorus'],
  },

  // Parallel paths
  {
    id: 'paths-reference',
    group: 'paths',
    prompt:
      'build a bass rig with a gate and split into 3 different flows, the first a clean signal with eq and compressor, the second a dark glass bass preamp pedal and a ampeg bass amp, and the third a metal zone pedal',
    paths: 3,
    needs: [
      { kinds: ['noise-gate'], path: 'shared' },
      { kinds: ['eq'], path: 1 },
      { kinds: ['compressor'], path: 1 },
      { kinds: PREAMP, gear: /dark ?glass/i, path: 2 },
      { kinds: AMP, gear: /ampeg/i, path: 2 },
      { kinds: DIRT, gear: /metal ?zone|mt-?2/i, path: 3 },
    ],
  },
  {
    id: 'paths-bass-3',
    group: 'paths',
    prompt:
      'Bass rig with a gate split into 3 paths: clean with EQ and compressor, a Darkglass preamp into an Ampeg amp, and a Metal Zone',
    paths: 3,
    needs: [
      { kinds: ['noise-gate'], path: 'shared' },
      { kinds: ['eq'], path: 1 },
      { kinds: ['compressor'], path: 1 },
      { kinds: PREAMP, gear: /dark ?glass/i, path: 2 },
      { kinds: AMP, gear: /ampeg/i, path: 2 },
      { kinds: DIRT, gear: /metal ?zone|mt-?2/i, path: 3 },
    ],
  },
  {
    id: 'paths-bass-muff',
    group: 'paths',
    prompt:
      'Bass split into two parallel paths, one clean with a compressor and one with a Big Muff fuzz',
    paths: 2,
    needs: [
      { kinds: ['compressor'], path: 1 },
      { kinds: DIRT, gear: /muff/i, path: 2 },
    ],
  },
  {
    id: 'paths-bass-scene-solo',
    group: 'paths',
    prompt:
      'Bass rig with two parallel paths, an Ampeg SVT and a Darkglass B7K. Scene 1 uses both, scene 2 only the Ampeg',
    scenes: 2,
    paths: 2,
    needs: [
      { kinds: AMP, gear: /ampeg|svt/i, path: 1, on: [1, 2] },
      { kinds: PREAMP, gear: /dark ?glass|b7k/i, path: 2, on: [1], off: [2] },
    ],
  },
  {
    id: 'paths-bass-chorus',
    group: 'paths',
    prompt:
      'Compressor first, then split my bass into 2 flows: a dry one with an EQ, and one with chorus and reverb',
    paths: 2,
    needs: [
      { kinds: ['compressor'], path: 'shared' },
      { kinds: ['eq'], path: 1 },
      { kinds: ['chorus'], path: 2 },
      { kinds: REVERB, path: 2 },
    ],
  },
  {
    id: 'paths-bass-3-scenes',
    group: 'paths',
    prompt:
      'Bass with 2 parallel paths, a clean compressor path and a ProCo Rat path. Scene 1 clean only, scene 2 the Rat only, scene 3 both',
    scenes: 3,
    paths: 2,
    needs: [
      { kinds: ['compressor'], path: 1, on: [1, 3], off: [2] },
      { kinds: DIRT, gear: /rat/i, path: 2, on: [2, 3], off: [1] },
    ],
  },
  {
    id: 'paths-2-amps',
    group: 'paths',
    prompt: 'A Vox AC30 and a Marshall Plexi in parallel, with one reverb after both',
    paths: 2,
    needs: [
      { kinds: AMP, gear: /vox|ac ?30/i, path: 1 },
      { kinds: AMP, gear: /marshall|plexi/i, path: 2 },
      { kinds: REVERB, path: 'shared' },
    ],
  },
  {
    id: 'paths-4',
    group: 'paths',
    prompt:
      'Split the guitar into 4 parallel paths: a Fender Twin, a Vox AC30, a Marshall JCM800 and a Peavey 5150',
    paths: 4,
    needs: [
      { kinds: AMP, gear: /fender|twin/i, path: 1 },
      { kinds: AMP, gear: /vox|ac ?30/i, path: 2 },
      { kinds: AMP, gear: /jcm ?800/i, path: 3 },
      { kinds: AMP, gear: /5150/, path: 4 },
    ],
  },
  {
    id: 'paths-ambient',
    group: 'paths',
    prompt:
      'Fender Deluxe, then split into two paths after the amp: one with a delay, one with a big reverb',
    paths: 2,
    needs: [
      { kinds: AMP, gear: /fender|deluxe/i, path: 'shared' },
      { kinds: DELAY, path: 1 },
      { kinds: REVERB, path: 2 },
    ],
  },
  {
    id: 'paths-2-scenes',
    group: 'paths',
    prompt:
      'Two parallel paths, a Fender Twin with chorus and a Mesa Rectifier with a gate. Scene 1 plays only the Fender path, scene 2 only the Mesa path',
    scenes: 2,
    paths: 2,
    needs: [
      { kinds: AMP, gear: /fender|twin/i, path: 1, on: [1], off: [2] },
      { kinds: ['chorus'], path: 1, on: [1], off: [2] },
      { kinds: AMP, gear: /mesa(?! *\d)|rectifier/i, path: 2, on: [2], off: [1] },
      { kinds: ['noise-gate'], path: 2, on: [2], off: [1] },
    ],
  },
  {
    id: 'paths-level',
    group: 'paths',
    prompt:
      'Blend two paths: a Marshall JCM800, and a Boss HM-2 into a Peavey 5150 that is 6 dB quieter',
    paths: 2,
    quietest: 2,
    needs: [
      { kinds: AMP, gear: /jcm ?800/i, path: 1 },
      { kinds: DIRT, gear: /hm-?2|heavy metal/i, path: 2 },
      { kinds: AMP, gear: /5150/, path: 2 },
    ],
  },
  {
    id: 'paths-acoustic',
    group: 'paths',
    prompt:
      'Acoustic guitar in 2 parallel branches, the first with a compressor and EQ, the second with a tremolo and hall reverb',
    paths: 2,
    needs: [
      { kinds: ['compressor'], path: 1 },
      { kinds: ['eq'], path: 1 },
      { kinds: ['tremolo'], path: 2 },
      { kinds: REVERB, path: 2 },
    ],
  },

  // More of them, in other words, to see that a change is not fitted to the ones above
  {
    id: 'more-edge',
    group: 'more-paths',
    prompt:
      'Bi-amp my bass: a Gallien-Krueger 800RB on one path and a Sovtek Big Muff on the other, with a noise gate at the very start',
    paths: 2,
    needs: [
      { kinds: ['noise-gate'], path: 'shared' },
      { kinds: PREAMP, gear: /gallien|800 ?rb/i, path: 1 },
      { kinds: DIRT, gear: /muff/i, path: 2 },
    ],
  },
  {
    id: 'more-stereo',
    group: 'more-paths',
    prompt:
      'Stereo guitar rig. Run a Fender Princeton and a Hiwatt DR103 side by side in parallel, then an eq and a plate reverb on the mix of the two',
    paths: 2,
    needs: [
      { kinds: AMP, gear: /princeton/i, path: 1 },
      { kinds: AMP, gear: /hiwatt|dr ?103/i, path: 2 },
      { kinds: ['eq'], path: 'shared' },
      { kinds: REVERB, path: 'shared' },
    ],
  },
  {
    id: 'more-ambient-3',
    group: 'more-paths',
    prompt:
      'Three paths for ambient swells: granular delay, phaser into a hall reverb, and an untouched dry signal',
    paths: 3,
    needs: [
      { kinds: ['granular-delay'], path: 1 },
      { kinds: ['phaser'], path: 2 },
      { kinds: REVERB, path: 2 },
    ],
  },
  {
    id: 'more-doom',
    group: 'more-paths',
    prompt:
      'Doom tone: a Boss HM-2 into an Orange OR120 blended with a Sunn Model T path that has a flanger',
    paths: 2,
    needs: [
      { kinds: DIRT, gear: /hm-?2|heavy metal/i, path: 1 },
      { kinds: AMP, gear: /orange/i, path: 1 },
      { kinds: AMP, gear: /sunn|model ?t/i, path: 2 },
      { kinds: ['flanger'], path: 2 },
    ],
  },
  {
    id: 'more-scenes-4',
    group: 'more-paths',
    prompt:
      'Split into 2 paths, a Soldano SLO-100 and a Fender Bassman. Scene 1 is just the Bassman, scene 2 is just the Soldano, scene 3 is both',
    scenes: 3,
    paths: 2,
    needs: [
      { kinds: AMP, gear: /soldano|slo/i, path: 1, on: [2, 3], off: [1] },
      { kinds: AMP, gear: /bassman/i, path: 2, on: [1, 3], off: [2] },
    ],
  },
  {
    id: 'more-louder',
    group: 'more-paths',
    prompt:
      'Two flows: a compressor and eq on the first, and a Darkglass B3K on the second that is 5 dB quieter',
    quietest: 2,
    paths: 2,
    needs: [
      { kinds: ['compressor'], path: 1 },
      { kinds: ['eq'], path: 1 },
      { kinds: PREAMP, gear: /dark ?glass|b3k/i, path: 2 },
    ],
  },
  {
    id: 'more-first-second',
    group: 'more-paths',
    prompt:
      'I play a Telecaster. Send it to two parallel chains. The first chain is a Klon Centaur into a Vox AC15. The second chain is a tremolo and then a Fender Deluxe',
    paths: 2,
    needs: [
      { kinds: DIRT, gear: /klon|centaur/i, path: 1 },
      { kinds: AMP, gear: /vox|ac ?15/i, path: 1 },
      { kinds: ['tremolo'], path: 2 },
      { kinds: AMP, gear: /deluxe/i, path: 2 },
    ],
  },
  {
    id: 'more-synth-bass',
    group: 'more-paths',
    prompt:
      'synth style bass, 3 parallel branches: clean with a compressor, a fuzz pedal with a chorus, and an Ampeg B-15',
    paths: 3,
    needs: [
      { kinds: ['compressor'], path: 1 },
      { kinds: DIRT, gear: /fuzz|muff/i, path: 2 },
      { kinds: ['chorus'], path: 2 },
      { kinds: AMP, gear: /ampeg|b-?15/i, path: 3 },
    ],
  },
  {
    id: 'more-after-amp',
    group: 'more-paths',
    prompt:
      'Marshall JTM45 with a gate in front. After the amp, two parallel paths: slapback delay, and chorus with spring reverb',
    paths: 2,
    needs: [
      { kinds: ['noise-gate'], path: 'shared' },
      { kinds: AMP, gear: /marshall|jtm/i, path: 'shared' },
      { kinds: DELAY, path: 1 },
      { kinds: ['chorus'], path: 2 },
      { kinds: REVERB, path: 2 },
    ],
  },
  {
    id: 'more-metal',
    group: 'more-paths',
    prompt:
      'Modern metal, blend of 2 amps in parallel: a Diezel VH4 and an ENGL Savage, both behind a Tube Screamer and a noise gate',
    paths: 2,
    needs: [
      { kinds: DIRT, gear: /screamer|ts-?\d/i, path: 'shared' },
      { kinds: ['noise-gate'], path: 'shared' },
      { kinds: AMP, gear: /diezel|vh ?4/i, path: 1 },
      { kinds: AMP, gear: /engl|savage/i, path: 2 },
    ],
  },

  // Changes to a rig
  {
    id: 'refine-add-to-path',
    group: 'refine',
    prompt: 'add a chorus to the clean path',
    start: BASS,
    paths: 2,
    needs: [
      { kinds: ['chorus'], path: 1, on: [1] },
      { kinds: ['noise-gate'], path: 'shared', on: [1] },
      { kinds: ['compressor'], path: 1, on: [1] },
      { kinds: DIRT, gear: /mt-?2|metal/i, path: 2, on: [1] },
    ],
  },
  {
    id: 'refine-quieter-path',
    group: 'refine',
    prompt: 'make the metal path quieter',
    start: BASS,
    paths: 2,
    quietest: 2,
    needs: [
      { kinds: ['noise-gate'], path: 'shared', on: [1] },
      { kinds: ['compressor'], path: 1, on: [1] },
      { kinds: DIRT, gear: /mt-?2|metal/i, path: 2, on: [1] },
    ],
  },
  {
    id: 'refine-amp-in-scene',
    group: 'refine',
    prompt: 'use a Marshall JCM 900 in scene 2 and keep the 5150 in scene 1',
    start: METAL,
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: AMP, gear: /5150/, on: [1], off: [2] },
      { kinds: AMP, gear: /jcm ?900/i, on: [2], off: [1] },
      { kinds: ['noise-gate'], on: [1, 2] },
      { kinds: DIRT, gear: /ts9|screamer/i, on: [1, 2] },
      { kinds: DELAY, on: [2], off: [1] },
    ],
  },
  {
    id: 'refine-remove',
    group: 'refine',
    prompt: 'remove the delay',
    start: METAL,
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: AMP, gear: /5150/, on: [1, 2] },
      { kinds: ['noise-gate'], on: [1, 2] },
      { kinds: DIRT, gear: /ts9|screamer/i, on: [1, 2] },
    ],
    without: ['delay'],
  },
  {
    id: 'refine-add-scene',
    group: 'refine',
    prompt: 'add a third scene with the tube screamer off and a reverb on',
    start: METAL,
    scenes: 3,
    paths: 0,
    needs: [
      { kinds: AMP, gear: /5150/, on: [1, 2, 3] },
      { kinds: DIRT, gear: /ts9|screamer/i, on: [1, 2], off: [3] },
      { kinds: REVERB, on: [3], off: [1, 2] },
      { kinds: DELAY, on: [2], off: [1] },
    ],
  },

  // More changes, written before the ones to them were
  {
    id: 'change-drop-pedal',
    group: 'more-refine',
    prompt: 'get rid of the Tube Screamer',
    start: METAL,
    scenes: 2,
    without: ['pedal'],
    paths: 0,
    needs: [
      { kinds: ['noise-gate'], on: [1, 2] },
      { kinds: AMP, gear: /5150/, on: [1, 2] },
      { kinds: DELAY, on: [2], off: [1] },
    ],
  },
  {
    id: 'change-swap-amp',
    group: 'more-refine',
    prompt: 'swap the 5150 for a Soldano SLO-100',
    start: METAL,
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: ['noise-gate'], on: [1, 2] },
      { kinds: DIRT, gear: /ts9|screamer/i, on: [1, 2] },
      { kinds: AMP, gear: /soldano|slo/i, on: [1, 2] },
      { kinds: DELAY, on: [2], off: [1] },
    ],
  },
  {
    id: 'change-delay-everywhere',
    group: 'more-refine',
    prompt: 'I want the delay on in both scenes',
    start: METAL,
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: ['noise-gate'], on: [1, 2] },
      { kinds: DIRT, gear: /ts9|screamer/i, on: [1, 2] },
      { kinds: AMP, gear: /5150/, on: [1, 2] },
      { kinds: DELAY, on: [1, 2] },
    ],
  },
  {
    id: 'change-add-effects',
    group: 'more-refine',
    prompt: 'put a phaser before the amp and a spring reverb at the end',
    start: METAL,
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: ['noise-gate'], on: [1, 2] },
      { kinds: DIRT, gear: /ts9|screamer/i, on: [1, 2] },
      { kinds: AMP, gear: /5150/, on: [1, 2] },
      { kinds: DELAY, on: [2], off: [1] },
      { kinds: ['phaser'], on: [1, 2] },
      { kinds: REVERB, on: [1, 2] },
    ],
  },
  {
    id: 'change-bypass',
    group: 'more-refine',
    prompt: 'turn off the tube screamer in the lead scene',
    start: METAL,
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: ['noise-gate'], on: [1, 2] },
      { kinds: DIRT, gear: /ts9|screamer/i, on: [1], off: [2] },
      { kinds: AMP, gear: /5150/, on: [1, 2] },
      { kinds: DELAY, on: [2], off: [1] },
    ],
  },
  {
    id: 'change-new-solo',
    group: 'more-refine',
    prompt: 'give me a solo scene that is like the lead one but with chorus',
    start: METAL,
    scenes: 3,
    paths: 0,
    needs: [
      { kinds: ['noise-gate'], on: [1, 2] },
      { kinds: DIRT, gear: /ts9|screamer/i, on: [1, 2] },
      { kinds: AMP, gear: /5150/, on: [1, 2] },
      { kinds: DELAY, on: [2], off: [1] },
      { kinds: ['chorus'], on: [3], off: [1, 2] },
    ],
  },
  {
    id: 'change-spacey',
    group: 'more-refine',
    prompt: 'make it more spacey and ambient',
    start: METAL,
    scenes: 2,
    paths: 0,
    needs: [
      { kinds: ['noise-gate'] },
      { kinds: DIRT, gear: /ts9|screamer/i },
      { kinds: AMP, gear: /5150/ },
      { kinds: REVERB },
    ],
  },
  {
    id: 'change-path-amp',
    group: 'more-refine',
    prompt: 'add an Ampeg SVT after the metal zone',
    start: BASS,
    paths: 2,
    needs: [
      { kinds: ['noise-gate'], path: 'shared', on: [1] },
      { kinds: ['compressor'], path: 1, on: [1] },
      { kinds: DIRT, gear: /mt-?2|metal/i, path: 2, on: [1] },
      { kinds: AMP, gear: /ampeg|svt/i, path: 2, on: [1] },
    ],
  },
  {
    id: 'change-path-scene',
    group: 'more-refine',
    prompt: 'add a scene with only the clean path',
    start: BASS,
    scenes: 2,
    paths: 2,
    needs: [
      { kinds: ['noise-gate'], path: 'shared', on: [1] },
      { kinds: ['compressor'], path: 1, on: [1, 2] },
      { kinds: DIRT, gear: /mt-?2|metal/i, path: 2, on: [1], off: [2] },
    ],
  },
  {
    id: 'change-path-louder',
    group: 'more-refine',
    prompt: 'bring the clean path up 3 dB and take the gate out',
    start: BASS,
    quietest: 2,
    without: ['noise-gate'],
    paths: 2,
    needs: [
      { kinds: ['compressor'], path: 1, on: [1] },
      { kinds: DIRT, gear: /mt-?2|metal/i, path: 2, on: [1] },
    ],
  },

  // More than the grid holds: what counts is that the main gear survives
  {
    id: 'misfit-long-chain',
    group: 'misfit',
    prompt:
      'Gate, compressor, pitch shifter, Tube Screamer, Peavey 5150, EQ, chorus, flanger, phaser, tremolo, delay and reverb, all in one row',
    needs: [
      { kinds: DIRT, gear: /screamer|ts-?\d/i },
      { kinds: AMP, gear: /5150/ },
    ],
  },
  {
    id: 'misfit-5-paths',
    group: 'misfit',
    prompt:
      'Split into 5 parallel paths: Fender Twin, Vox AC30, Marshall JCM800, Peavey 5150 and Mesa Rectifier',
    paths: 4,
    needs: [
      { kinds: AMP, gear: /fender|twin/i },
      { kinds: AMP, gear: /vox|ac ?30/i },
      { kinds: AMP, gear: /jcm ?800/i },
      { kinds: AMP, gear: /5150/ },
    ],
  },
  {
    id: 'misfit-long-path',
    group: 'misfit',
    prompt:
      'Two paths. The first has a gate, compressor, EQ, chorus, flanger, phaser, tremolo, delay, a second delay and reverb before a Fender Twin. The second is a Big Muff',
    paths: 2,
    needs: [
      { kinds: AMP, gear: /fender|twin/i, path: 1 },
      { kinds: DIRT, gear: /muff/i, path: 2 },
    ],
  },
]
