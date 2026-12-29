/** What a request plainly asks for, to check a generated rig against. No model involved. */
import type { BlockKind } from '../engine/blocks/Block'
import { channelQueriesOf, type RigBlueprint } from './blueprint'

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

/** The makers of the amps a text names. */
export const ampMakers = (text: string): string[] =>
  AMPS.flatMap(([name, pattern]) => (pattern.test(text) ? [name] : []))

/** Whether scenes will need different amps, which is what channels are for. */
export const asksForSeveralAmps = (request: string): boolean =>
  ampMakers(wantedText(request)).length > 1

const ROLES = /\b(clean|crunch|rhythm|lead|solo)\b/gi

/** The amp's name in a phrase: from its first word that is one, up to what is said about it. */
function ampName(phrase: string): string {
  const start = Math.min(
    ...AMPS.map(([, pattern]) => phrase.search(pattern)).filter((index) => index >= 0),
  )
  return phrase
    .slice(start)
    .split(
      /\b(?:for|in|on|with|into|as|at|and|then|is|scenes?|clean|crunch|rhythm|lead|solo)\b/i,
    )[0]!
    .trim()
    .slice(0, 80)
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
  const phrases = wantedText(request)
    .replace(/\bscenes?\s+(\d)\s*(?:and|&|,)\s*(?:scene\s+)?(\d)\b/gi, 'scene $1 scene $2')
    .split(/[,;.\n]+/)
    .flatMap((part) => (ampMakers(part).length > 1 ? part.split(/\band\b/i) : [part]))
  for (const phrase of phrases) {
    const makers = ampMakers(phrase)
    if (makers.length !== 1) continue
    const numbers = [...phrase.matchAll(/\bscene\s+(\w+)/gi)].map(([, word]) => sceneNumber(word!))
    const roles = (phrase.match(ROLES) ?? []).map((role) => role.toLowerCase())
    const scenes =
      numbers.length > 0
        ? numbers.map((n) => n - 1)
        : sceneNames.flatMap((name, i) =>
            roles.some((role) => name.toLowerCase().split(/\W+/).includes(role)) ? [i] : [],
          )
    for (const scene of scenes) {
      if (scene < 0 || scene >= sceneNames.length) continue
      const before = found.get(scene)
      if (before && before.maker !== makers[0]) unclear.add(scene)
      found.set(scene, { maker: makers[0]!, gear: ampName(phrase) })
    }
  }
  for (const scene of unclear) found.delete(scene)
  return found
}

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']

/** "2" or "two", 0 for any other word. */
const sceneNumber = (word: string): number =>
  /^\d$/.test(word) ? Number(word) : NUMBER_WORDS.indexOf(word.toLowerCase()) + 1

/** How many scenes the request counts or numbers, 0 if it does neither. */
function scenesAsked(request: string): number {
  const counts = [...request.matchAll(/\b(\w+)\s+scenes\b|\bscene\s+(\w+)/gi)].map((m) =>
    sceneNumber((m[1] ?? m[2])!),
  )
  return Math.min(8, Math.max(0, ...counts))
}

/** What a new rig lacks of the gear, effects and scenes its request names. */
export function missingFromRig(request: string, rig: RigBlueprint): string[] {
  const text = wantedText(request)
  const gear = rig.blocks.flatMap((b) => Object.values(channelQueriesOf(b))).join(' | ')
  const kinds = new Set(rig.blocks.map((b) => b.kind))
  // An amp on a channel no scene chooses is as good as missing.
  const played = rig.scenes.flatMap((scene) =>
    rig.blocks
      .filter((b) => scene.on.includes(b.id))
      .map((b) => channelQueriesOf(b)[scene.channels?.[b.id] ?? 'A'] ?? ''),
  )
  const present = ampMakers(played.join(' | '))
  const scenes = scenesAsked(request)
  return [
    ...ampMakers(text).filter((name) => !present.includes(name)),
    ...EFFECTS.flatMap(([name, pattern, are]) =>
      pattern.test(text) && !are.some((kind) => kinds.has(kind)) && !pattern.test(gear)
        ? [name]
        : [],
    ),
    ...(scenes > rig.scenes.length ? [`${scenes} scenes`] : []),
  ]
}
