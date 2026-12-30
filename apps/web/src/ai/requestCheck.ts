/** What a request plainly asks for, to check a generated rig against. No model involved. */
import type { BlockKind } from '../engine/blocks/Block'
import type { RigBlueprint } from './blueprint'
import { channelQueriesOf } from './rigChannels'

/** Amps by maker, with the models people name on their own. */
const AMPS: readonly [name: string, pattern: RegExp][] = [
  ['Peavey/EVH 5150', /\b(5150\w*|6505\+?|peavey|evh)\b/i],
  ['Marshall', /\b(marshall|jcm ?\d+|jtm ?45|plexi|dsl ?\d+)\b/i],
  ['Fender', /\b(fender|twin reverb|deluxe reverb|bassman|princeton)\b/i],
  ['Mesa Boogie', /\b(mesa|boogie|(dual |triple )?rectifier)\b/i],
  ['Vox', /\b(vox|ac ?(15|30))\b/i],
  ['Soldano', /\b(soldano|slo ?-?100)\b/i],
  ['Ampeg', /\b(ampeg|svt)\b/i],
  ['Bogner', /\bbogner\b/i],
  ['Diezel', /\bdiezel\b/i],
  ['ENGL', /\bengl\b/i],
  ['Friedman', /\bfriedman\b/i],
  ['Hiwatt', /\bhiwatt\b/i],
  ['Orange', /\borange\b/i],
]

/** Effects by the words for them, and the blocks that are one. */
const EFFECTS: readonly [name: string, pattern: RegExp, kinds: readonly BlockKind[]][] = [
  ['delay', /\b(delay|echo|slapback)\b/i, ['delay', 'granular-delay', 'space']],
  ['reverb', /\breverb\b/i, ['reverb', 'space']],
  ['chorus', /\bchorus\b/i, ['chorus']],
  ['flanger', /\bflanger\b/i, ['flanger']],
  ['phaser', /\bphaser\b/i, ['phaser']],
  ['tremolo', /\btremolo\b/i, ['tremolo']],
  ['compressor', /\bcompress(or|ion)\b/i, ['compressor']],
  ['noise gate', /\b(noise )?gate\b/i, ['noise-gate']],
  ['EQ', /\b(eq|equali[sz]er)\b/i, ['eq']],
]

/** The request without what it says to leave out, and without cabs, which share makers with amps. */
const wantedText = (request: string): string =>
  request
    .replace(/\b(no|without|not|instead of|remove)\s+(an?\s+|the\s+|any\s+)?[\w-]+/gi, ' ')
    .replace(/\b(twin|deluxe) reverb\b/gi, '$1')
    .replace(/\b\w+(\s+(oversized|slant|straight))?\s+(cabs?|cabinets?|\d+x\d+|[124]12)\b/gi, ' ')

const ampsNamed = (text: string): string[] =>
  AMPS.flatMap(([name, pattern]) => (pattern.test(text) ? [name] : []))

/** Whether scenes will need different amps, which is what channels are for. */
export const asksForSeveralAmps = (request: string): boolean =>
  ampsNamed(wantedText(request)).length > 1

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']

/** How many scenes the request counts or numbers, 0 if it does neither. */
function scenesAsked(request: string): number {
  const counts = [...request.matchAll(/\b(\w+)\s+scenes\b|\bscene\s+(\w+)/gi)].map((m) => {
    const word = (m[1] ?? m[2])!.toLowerCase()
    return /^\d$/.test(word) ? Number(word) : NUMBER_WORDS.indexOf(word) + 1
  })
  return Math.min(8, Math.max(0, ...counts))
}

/** What a new rig lacks of the gear, effects and scenes its request names. */
export function missingFromRig(request: string, rig: RigBlueprint): string[] {
  const text = wantedText(request)
  const gear = rig.blocks.flatMap((b) => Object.values(channelQueriesOf(b))).join(' | ')
  const kinds = new Set(rig.blocks.map((b) => b.kind))
  const present = ampsNamed(gear)
  const scenes = scenesAsked(request)
  return [
    ...ampsNamed(text).filter((name) => !present.includes(name)),
    ...EFFECTS.flatMap(([name, pattern, are]) =>
      pattern.test(text) && !are.some((kind) => kinds.has(kind)) && !pattern.test(gear)
        ? [name]
        : [],
    ),
    ...(scenes > rig.scenes.length ? [`${scenes} scenes`] : []),
  ]
}
