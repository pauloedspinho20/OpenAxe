/** What a piece of gear is and whether a block is it, from its name. */
import type { BlockKind } from '../engine/blocks/Block'
import { channelQueriesOf, type BlueprintBlock } from './blueprint'
import type { PlannedGear } from './pathPlan'
import { ampMakers, ampMakersIn } from './requestCheck'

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

/** Pedals people write without a capital, and the words for the kinds. */
export const PEDALS =
  /\b(muff|screamer|ts-?\d+|rat|klon|centaur|metal zone|fuzz|overdrive|distortion|boost|booster|od-?\d|ds-?\d|sd-?\d|hm-?\d|mt-?\d)\b/i

/** Pedals that share a name with an amp's maker. */
const MAKER_PEDALS =
  /\b(wah|bluesbreaker|blues breaker|guv'?nor|shredmaster|blender|tone ?bender)\b/i

/** Whether a pedal's name is really an amp's: "Peavey 5150", but not "Marshall Bluesbreaker". */
export const isAmpName = (name: string): boolean =>
  ampMakersIn(name).length > 0 && !PEDALS.test(name) && !MAKER_PEDALS.test(name)
