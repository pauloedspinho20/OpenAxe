/** What a request plainly asks for, to check a generated rig against. No model involved. */
import type { BlockKind } from '../engine/blocks/Block'
import { channelQueriesOf, MAX_PATHS, type BlueprintBlock, type RigBlueprint } from './blueprint'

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
  ['granular delay', /\bgranular\b/i, ['granular-delay']],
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

/** Without the Fender amps that are called a reverb. */
export const withoutReverbAmps = (text: string): string =>
  text.replace(/\b(twin|deluxe|super|princeton|vibrolux) reverb\b/gi, '$1')

/** Without cabs, which share makers with amps. */
const withoutCabs = (text: string): string =>
  text.replace(/\b\w+(\s+(oversized|slant|straight))?\s+(cabs?|cabinets?|\d+x\d+|[124]12)\b/gi, ' ')

/** The request without what it says to leave out, and without cabs. */
export const wantedText = (request: string): string =>
  withoutCabs(
    withoutReverbAmps(request).replace(
      /\b(no|without|not|instead of|remove)\s+(an?\s+|the\s+|any\s+)?[\w-]+/gi,
      ' ',
    ),
  )

/** The makers of the amps a text names. */
export const ampMakers = (text: string): string[] =>
  AMPS.flatMap(([name, pattern]) => (pattern.test(text) ? [name] : []))

/** The makers of the amps in a capture's name: "Peavey 5150 + Mesa 4x12" is no Mesa. */
export function ampMakersIn(query: string): string[] {
  const makers = ampMakers(withoutCabs(query))
  // "JCM800 4x12" still is a Marshall.
  return makers.length > 0 ? makers : ampMakers(query)
}

/** The one amp a request names, by maker and name. Undefined if it names none, or several. */
export function onlyAmpNamed(request: string): { maker: string; gear: string } | undefined {
  const text = wantedText(request)
  const [maker, ...others] = ampMakers(text)
  if (!maker || others.length > 0) return undefined
  return { maker, gear: ampName(text.slice(Math.min(...ampPlaces(text))).split(/[,;.\n]/)[0]!) }
}

/** Where a text first names each amp maker it names. */
export const ampPlaces = (text: string): number[] =>
  AMPS.map(([, pattern]) => text.search(pattern)).filter((at) => at >= 0)

export interface EffectPlace {
  name: string
  kinds: readonly BlockKind[]
  at: number
  /** The words for it, like "hall reverb" or "delay". */
  text: string
}

/** The effects a text names, wanted or not. */
export function effectsNamed(text: string): EffectPlace[] {
  // A granular delay is one effect, not two.
  const plain = withoutReverbAmps(text)
  return EFFECTS.flatMap(([name, pattern, kinds]) => {
    const found = pattern.exec(
      name === 'delay'
        ? plain.replace(/\bgranular( delay)?\b/gi, (m) => ' '.repeat(m.length))
        : plain,
    )
    return found ? [{ name, kinds, at: found.index, text: found[0] }] : []
  })
}

/** Whether scenes will need different amps, which is what channels are for. */
export const asksForSeveralAmps = (request: string): boolean =>
  ampMakers(wantedText(request)).length > 1

const ROLES = /\b(clean|crunch|rhythm|lead|solo)\b/gi

/** The amp's name in a phrase: from its first word that is one, up to what is said about it. */
export function ampName(phrase: string): string {
  const start = Math.min(
    ...AMPS.map(([, pattern]) => phrase.search(pattern)).filter((index) => index >= 0),
  )
  return phrase
    .slice(start)
    .split(
      /\b(?:for|in|on|with|without|into|through|as|at|and|then|that|which|is|scenes?|clean|crunch|rhythm|lead|solo)\b/i,
    )[0]!
    .trim()
    .slice(0, 80)
}

/** "scenes 2 and 3" as "scene 2 scene 3", so that each number is next to the word. */
export const spellOutScenes = (text: string): string =>
  text.replace(/\bscenes?\s+(\d)\s*(?:and|&|,)\s*(?:scene\s+)?(\d)\b/gi, 'scene $1 scene $2')

/** The scenes a phrase is about, from 0: by number, or else by a name like "lead". */
function scenesNamed(phrase: string, sceneNames: readonly string[]): number[] {
  const numbers = [...phrase.matchAll(/\bscene\s+(\w+)/gi)].map(([, word]) => digitOf(word!))
  if (numbers.length > 0) {
    return numbers.map((n) => n - 1).filter((i) => i >= 0 && i < sceneNames.length)
  }
  const roles = (phrase.match(ROLES) ?? []).map((role) => role.toLowerCase())
  return sceneNames.flatMap((name, i) =>
    roles.some((role) => name.toLowerCase().split(/\W+/).includes(role)) ? [i] : [],
  )
}

/**
 * The amp a request names for each scene, by scene from 0: "a JCM 900 for scene 2", or "a Plexi
 * for the crunch" when a scene has that name. Leaves out what can be read in two ways.
 */
export function ampsByScene(
  request: string,
  sceneNames: readonly string[],
): Map<number, { maker: string; gear: string }> {
  const found = new Map<number, { maker: string; gear: string }>()
  const unclear = new Set<number>()
  const phrases = spellOutScenes(wantedText(request))
    .split(/[,;.\n]+/)
    .flatMap((part) => (ampMakers(part).length > 1 ? part.split(/\band\b/i) : [part]))
  for (const phrase of phrases) {
    const makers = ampMakers(phrase)
    if (makers.length !== 1) continue
    for (const scene of scenesNamed(phrase, sceneNames)) {
      const before = found.get(scene)
      if (before && before.maker !== makers[0]) unclear.add(scene)
      found.set(scene, { maker: makers[0]!, gear: ampName(phrase) })
    }
  }
  for (const scene of unclear) found.delete(scene)
  return found
}

/** Words that say where an effect is not wanted. Such a phrase is left to the model. */
const NEGATION =
  /\b(no|not|without|never|off|except|but|unless|remove|less|instead|mute|bypass|disable)\b|n't\b/i

export interface EffectRequest {
  kinds: readonly BlockKind[]
  /** The scenes to hear it in, from 0. */
  scenes: number[]
  /** Whether it is for those scenes alone, as in "delay only on the lead". */
  only: boolean
}

/**
 * The effects a request names for some scenes, or for all of them when it says nothing about
 * scenes. Leaves out what can be read in two ways.
 */
export function effectsByScene(request: string, sceneNames: readonly string[]): EffectRequest[] {
  const text = spellOutScenes(withoutReverbAmps(request))
  const isScene = (part: string) => scenesNamed(part, sceneNames).length > 0
  const isGear = (part: string) =>
    ampMakers(part).length > 0 || EFFECTS.some(([, pattern]) => pattern.test(part))
  const phrases = text.split(/[,;.\n]+/).flatMap((sentence) =>
    // "Delay for scene 1 and chorus for scene 2" is two, "delay and chorus for scene 1" is one.
    sentence.split(/\band\b/i).reduce<string[]>((parts, part) => {
      const last = parts.at(-1)
      if (last === undefined || (isScene(last) && isScene(part) && isGear(part))) {
        return [...parts, part]
      }
      return [...parts.slice(0, -1), `${last} and ${part}`]
    }, []),
  )
  const found = phrases.flatMap((phrase): EffectRequest[] => {
    const scenes = scenesNamed(phrase, sceneNames)
    if (scenes.length === 0 || NEGATION.test(phrase)) return []
    const only =
      /\bonly\s+(on|in|for|during)\b/i.test(phrase) ||
      /\b(scene \w+|clean|crunch|rhythm|lead|solo) only\b/i.test(phrase)
    return EFFECTS.flatMap(([, pattern, kinds]) =>
      pattern.test(phrase) ? [{ kinds, scenes, only }] : [],
    )
  })
  if (found.length > 0 || /\bscenes?\b/i.test(request)) return found
  const all = sceneNames.map((_, i) => i)
  return namedEffects(request).flatMap(({ kinds, forScene }) =>
    forScene ? [] : [{ kinds, scenes: all, only: false }],
  )
}

/** Whether a rig has an effect, as a block or as a capture of one. An amp can be a "Deluxe Reverb". */
export const hasEffect = (
  blocks: readonly BlueprintBlock[],
  kinds: readonly BlockKind[],
  pattern: RegExp,
): boolean =>
  blocks.some(
    (b) =>
      kinds.includes(b.kind) ||
      (!['amp', 'amp-cab', 'cab'].includes(b.kind) &&
        Object.values(channelQueriesOf(b)).some((query) => pattern.test(query))),
  )

export interface NamedEffect {
  kinds: readonly BlockKind[]
  pattern: RegExp
  /** The word that says which one, like "hall" or "slapback". */
  word: string | undefined
  /** It is asked for in one scene. */
  forScene: boolean
}

/** The effects a request plainly wants, leaving out any near a "no" or an "off". */
export function namedEffects(request: string): NamedEffect[] {
  const wanted = withoutReverbAmps(request)
    .split(/[;.\n]+/)
    .flatMap((sentence) => {
      // "Chorus off in scene 2" is about what comes before the word too.
      if (/\b(off|except|but|unless|mute|bypass|disable)\b/i.test(sentence)) return []
      return sentence.slice(0, NEGATION.exec(sentence)?.index).split(',')
    })
  return EFFECTS.flatMap(([, pattern, kinds]) => {
    const phrase = wanted.find((part) => pattern.test(part))
    if (!phrase) return []
    const [match] = pattern.exec(phrase)!
    const before = new RegExp(`(\\w+)\\s+${match}\\b`, 'i').exec(phrase)?.[1]
    return [
      {
        kinds,
        pattern,
        word: (match.toLowerCase() === 'slapback' ? match : before)?.toLowerCase(),
        forScene:
          /\bscenes?\s+(\d|one|two|three|four|five|six|seven|eight)\b/i.test(phrase) ||
          /\b(on|in|for) (the )?(clean|crunch|rhythm|lead|solo)\b/i.test(phrase),
      },
    ]
  })
}

/** The kinds of effect a request wants nowhere in the rig: "no delay, chorus or reverb". */
export function unwantedKinds(request: string): BlockKind[] {
  const text = withoutReverbAmps(request)
  const wanted = namedEffects(text).flatMap((e) => e.kinds)
  const said = [...text.matchAll(/\b(?:no|without)\s+([^.;\n]+)/gi)].flatMap(([, rest]) => {
    // Off in one scene is not off everywhere.
    if (/\b(scenes?|clean|crunch|rhythm|lead|solo|paths?)\b/i.test(rest!)) return []
    const names: string[] = []
    for (const part of rest!.split(/\s*(?:,|\band\b|\bor\b|&)\s*/i)) {
      const name = part.replace(/^(or |and )?(no |without )?(any |an? |the )?/i, '').trim()
      // Up to the first part that is about something else.
      if (name && (effectsNamed(name).length !== 1 || name.split(/\s+/).length > 2)) break
      if (name) names.push(name)
    }
    return names
  })
  return said.flatMap((name) => effectsNamed(name)[0]!.kinds).filter((k) => !wanted.includes(k))
}

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']

/** "2" or "two", 0 for any other word. */
export const digitOf = (word: string): number =>
  /^\d$/.test(word) ? Number(word) : NUMBER_WORDS.indexOf(word.toLowerCase()) + 1

/** How many scenes the request counts or numbers, 0 if it does neither. */
export function scenesAsked(request: string): number {
  const counts = [...request.matchAll(/\b(\w+)\s+scenes\b|\bscene\s+(\w+)/gi)].map((m) =>
    digitOf((m[1] ?? m[2])!),
  )
  return Math.min(8, Math.max(0, ...counts))
}

/** How many parallel paths the request counts, as many as fit, or undefined if it does not. */
export function pathsAsked(request: string): number | undefined {
  const [, word] =
    /\b(\d|\w+)\s+(?:(?:different|separate|parallel|signal|independent)\s+){0,2}(?:paths|flows|chains|branches|signals|ways)\b/i.exec(
      request,
    ) ?? []
  const count = word ? digitOf(word) : 0
  return count >= 2 ? Math.min(MAX_PATHS, count) : undefined
}

/** What a new rig lacks of the gear, effects and scenes its request names. */
export function missingFromRig(request: string, rig: RigBlueprint): string[] {
  const text = wantedText(request)
  // An amp on a channel no scene chooses is as good as missing.
  const played = rig.scenes.flatMap((scene) =>
    rig.blocks
      .filter((b) => scene.on.includes(b.id))
      .map((b) => channelQueriesOf(b)[scene.channels?.[b.id] ?? 'A'] ?? ''),
  )
  const present = played.flatMap(ampMakersIn)
  const scenes = scenesAsked(request)
  const paths = pathsAsked(request) ?? 0
  return [
    ...ampMakers(text).filter((name) => !present.includes(name)),
    ...EFFECTS.flatMap(([name, pattern, are]) =>
      pattern.test(text) && !hasEffect(rig.blocks, are, pattern) ? [name] : [],
    ),
    ...(scenes > rig.scenes.length ? [`${scenes} scenes`] : []),
    ...(paths > (rig.paths?.length ?? 0) ? [`${paths} paths`] : []),
  ]
}
