/** What a piece of gear is and whether a block is it, from its name. */
import type { BlockKind } from '../engine/blocks/Block'
import { channelQueriesOf, type BlueprintBlock } from './blueprint'
import type { PlannedGear } from './pathPlan'
import { ampMakers } from './requestCheck'

export const isAmp = (kind: BlockKind) => kind === 'amp' || kind === 'amp-cab'
export const isGear = (kind: BlockKind) =>
  isAmp(kind) || ['pedal', 'outboard', 'space'].includes(kind)

/** Words that many pieces of gear share. */
const COMMON =
  /^(amp|amps|bass|guitar|pedal|preamp|fuzz|distortion|overdrive|drive|boost|combo|head|tone)$/i
export const wordsOf = (name: string): string[] => name.toLowerCase().match(/[a-z0-9]+/g) ?? []
export const queryOf = (block: BlueprintBlock) => Object.values(channelQueriesOf(block)).join(' ')

/** How much of a name a block's capture has, from 0 to 1. */
export function likeness(name: string, block: BlueprintBlock): number {
  const words = wordsOf(name).filter((word) => !COMMON.test(word))
  const query = wordsOf(queryOf(block))
  // "Dark Glass" is also "Darkglass", and "JCM800" is "JCM 800".
  const squeezed = query.join('')
  const has = (word: string) => query.includes(word) || (word.length > 3 && squeezed.includes(word))
  return words.length > 0 ? words.filter(has).length / words.length : 0
}

/** Blocks by the words for them that the effects a request can be checked for don't include. */
const OTHER_KINDS: readonly [RegExp, BlockKind][] = [
  [/\b(wah|filter)\b/i, 'filter'],
  [/\b(octaver?|pitch|harmoni[sz]er)\b/i, 'pitch-shifter'],
  [/\bring mod/i, 'ring-mod'],
  [/\b(rotary|leslie)\b/i, 'rotary'],
  [/\blimiter\b/i, 'compressor'],
  [/\b(cab|cabinet|\d+x\d+)\b/i, 'cab'],
  [/\bamp\b/i, 'amp-cab'],
]

export function kindOf({ name, kinds }: PlannedGear): BlockKind {
  if (kinds) return kinds[0]!
  if (/\b(cab|cabinet)\b/i.test(name)) return 'cab'
  if (ampMakers(name).length > 0) return 'amp-cab'
  return OTHER_KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? 'pedal'
}
