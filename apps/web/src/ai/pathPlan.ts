/**
 * Which gear goes on which parallel path. Small models lose track of it while they write a whole
 * rig, but sort it well when that is all they are asked. So a new rig with paths starts with a
 * short list, which is checked against the request and then decides where the gear of the rig is.
 */
import type { BlockKind } from '../engine/blocks/Block'
import { extractJsonObject, MAX_PATHS } from './blueprint'
import type { RigPrompts } from './designRig'
import type { GrammarSchema } from './jsonGrammar'
import { asksForPaths } from './pathsFormat'
import {
  ampMakers,
  ampName,
  ampPlaces,
  digitOf,
  effectsNamed,
  pathsAsked,
  scenesAsked,
  spellOutScenes,
  wantedText,
} from './requestCheck'

/** One piece of gear, in the words of the request. */
export interface PlannedGear {
  name: string
  /** What it is, when the words say so. */
  kinds?: readonly BlockKind[]
}

export interface PathPlan {
  before: PlannedGear[]
  paths: { gear: PlannedGear[]; levelDb?: number }[]
  after: PlannedGear[]
  /** For each scene the request numbers, the paths heard in it, from 1, if it says. */
  scenes: (number[] | undefined)[]
}

const EXAMPLES = [
  [
    'Supro Thunderbolt, split after the amp into two paths, an octaver on one and a ring modulator on the other, then a limiter at the end',
    '{"before":["Supro Thunderbolt"],"paths":[["octaver"],["ring modulator"]],"after":["limiter"]}',
  ],
  [
    'Bass with a gate, split into a clean path with a limiter and wah, and a SansAmp into a Gallien-Krueger 800RB amp. Put a rotary on the whole mix',
    '{"before":["gate"],"paths":[["limiter","wah"],["SansAmp","Gallien-Krueger 800RB amp"]],"after":["rotary"]}',
  ],
  [
    '3 parallel paths: a Matchless DC30, a dry signal, and a Klon into a Trainwreck Express with vibrato that is 3 dB louder. Scene 1 is only the Matchless',
    '{"before":[],"paths":[["Matchless DC30"],[],["Klon","Trainwreck Express","vibrato"]],"after":[]}',
  ],
] as const

const system = (examples: readonly (readonly [string, string])[]) =>
  [
    'You sort the gear in a request for a guitar or bass rig with parallel signal paths. Output only JSON.',
    '"before": gear ahead of the split, shared by all paths.',
    '"paths": one list for each parallel path, in the order of the request, with every amp, pedal and effect on that path. A path with no gear is [].',
    '"after": gear after the paths are mixed together.',
    '"X into Y" is two pieces of gear on the same path. Copy the names from the request. Never add gear it does not name. Write each piece of gear once.',
    ...examples.map(([input, output]) => `\nInput: ${input}\nOutput: ${output}`),
  ].join('\n')

/**
 * The question for a request, or null when it has no paths or more than fit. Which request a
 * small model gets wrong depends on the examples, so a second try has fewer of them.
 */
export function pathPlanPrompts(request: string, again = false): RigPrompts | null {
  if (!asksForPaths(request)) return null
  const [, counted] =
    /\b(\w+)\s+(?:parallel\s+|different\s+|separate\s+)?(?:paths|flows|branches|chains)\b/i.exec(
      request,
    ) ?? []
  if (counted && (digitOf(counted) || Number(counted)) > MAX_PATHS) return null
  const count = pathsAsked(request)
  const gear: GrammarSchema = {
    type: 'array',
    maxItems: 10,
    items: { type: 'string', minLength: 2, maxLength: 40 },
  }
  return {
    system: system(again ? EXAMPLES.slice(1) : EXAMPLES),
    user: `Input: ${request}`,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['before', 'paths', 'after'],
      properties: {
        before: gear,
        paths: { type: 'array', minItems: count ?? 2, maxItems: count ?? MAX_PATHS, items: gear },
        after: gear,
      },
    },
  }
}

/** Letters and digits only, with where each one is in the text. */
function squeeze(text: string): { text: string; at: number[] } {
  const at: number[] = []
  let squeezed = ''
  for (let i = 0; i < text.length; i++) {
    if (!/[a-z0-9]/i.test(text[i]!)) continue
    squeezed += text[i]!.toLowerCase()
    at.push(i)
  }
  return { text: squeezed, at }
}

/** Says nothing about gear. */
const FILLER =
  /^(an?|the|some|one|only|bass|guitar|acoustic|electric|clean|dry|wet|direct|di|signal|sound|tone|rig|paths?|flows?|branch|amps?|pedals?|effects?)$/i
const LEADING = /^(an?|the|some|clean|dry|wet|direct)\s+/i
const DRY = /\b(dry|clean|direct|di|untouched|unprocessed)\b/i

interface Placed extends PlannedGear {
  /** -1 for before the split, the number of paths for after it. */
  group: number
  start: number
  end: number
}

const gearOf = (name: string): PlannedGear => {
  const kinds = effectsNamed(name)[0]?.kinds
  return { name, ...(kinds && ampMakers(name).length === 0 && { kinds }) }
}

/** The names in what the model wrote as one, without words that are not gear. */
function namesIn(written: string): string[] {
  return written.split(/\s*(?:\b(?:with|and|into|plus)\b|[&,[\]])\s*/i).flatMap((part) => {
    let name = part.trim()
    while (LEADING.test(name)) name = name.replace(LEADING, '')
    const said = name.split(/\s+/).every((word) => FILLER.test(word))
    return said || !/[a-z]/i.test(name) || /\bscenes?\b|^\d+ ?db\b/i.test(name) ? [] : [name]
  })
}

/**
 * The plan in a model's reply, or null if it can't be trusted: it lacks gear the request names,
 * or puts two amps in a row. Drops what the request does not name, and what is there twice.
 */
export function readPathPlan(reply: string, request: string): PathPlan | null {
  let written: { before?: unknown; paths?: unknown; after?: unknown }
  try {
    written = JSON.parse(extractJsonObject(reply)) as typeof written
  } catch {
    return null
  }
  const names = (raw: unknown) =>
    (Array.isArray(raw) ? raw : [])
      .filter((item): item is string => typeof item === 'string')
      .flatMap(namesIn)
  const shared = names(written.before)
  const asked = pathsAsked(request)
  const lists = (Array.isArray(written.paths) ? written.paths : [])
    .map(names)
    // Not told how many paths there are, models also write the shared gear as one.
    .filter((list) => asked || !list.length || !list.every((name) => shared.includes(name)))
  const count = lists.length
  if (count < 2 || count > MAX_PATHS || (asked ?? count) !== count) return null

  const text = squeeze(request)
  // In the order the request first names them, which a scene can turn around.
  const firstAt = (list: readonly string[]) =>
    Math.min(...list.map((name) => text.text.indexOf(squeeze(name).text)).filter((at) => at >= 0))
  if (lists.every((list) => Number.isFinite(firstAt(list)))) {
    lists.sort((a, b) => firstAt(a) - firstAt(b))
  }
  const taken: [number, number][] = []
  /** The next place the request has a name that no other gear took. */
  const place = (name: string, group: number, from: number): Placed | null => {
    const { text: wanted } = squeeze(name)
    for (const start of [from, 0]) {
      let i = text.text.indexOf(wanted, start)
      while (i >= 0) {
        const [first, last] = [text.at[i]!, text.at[i + wanted.length - 1]!]
        if (!taken.some(([a, b]) => first <= b && last >= a)) {
          taken.push([first, last])
          return { ...gearOf(name), group, start: first, end: last + 1 }
        }
        i = text.text.indexOf(wanted, i + 1)
      }
    }
    return null
  }
  // Paths first: models also list the gear of the paths as shared.
  let from = 0
  const placed = [
    ...lists.map((list, i) => [list, i] as const),
    [shared, -1] as const,
    [names(written.after), count] as const,
  ].flatMap(([list, group]) =>
    list.flatMap((name) => {
      const gear = place(name, group, group < 0 ? 0 : from)
      if (gear && group >= 0) from = text.at.findLastIndex((at) => at < gear.end) + 1
      return gear ?? []
    }),
  )
  // A name the model garbled: it knows more than can be read.
  const inRequest = (name: string) => text.text.includes(squeeze(name).text)
  const words = request.toLowerCase().split(/[^a-z0-9]+/)
  const garbled = lists
    .flat()
    .filter((name) => !inRequest(name))
    .some((name) => name.split(/\W+/).some((w) => w.length > 2 && words.includes(w.toLowerCase())))
  if (garbled) return null

  for (const gear of overlooked(request, placed)) placed.push(gear)
  placed.sort((a, b) => a.start - b.start)
  for (const [i, gear] of placed.entries()) {
    const last = placed[i - 1]
    // "Blend a Vox with a Bogner" is two paths all the same.
    const twoAmps = last && [last, gear].every((g) => ampMakers(g.name).length > 0)
    if (last && !twoAmps && JOINED.test(request.slice(last.end, gear.start))) {
      gear.group = last.group
    }
    if (AFTER_MIX.test(request.slice(gear.end))) gear.group = count
  }

  const wanted = wantedText(request)
  const listed = placed.map((g) => g.name).join(' | ')
  const lacks =
    ampMakers(wanted).some((maker) => !ampMakers(listed).includes(maker)) ||
    effectsNamed(wanted).some(({ name }) => !effectsNamed(listed).some((e) => e.name === name))
  const inGroup = (group: number) => placed.filter((g) => g.group === group)
  const ampsIn = (group: number) =>
    inGroup(group).filter((g) => ampMakers(g.name).length > 0).length
  const paths = lists
    .map((_, i) => inGroup(i))
    .filter((gear, i) => asked || gear.length > 0 || lists[i]!.length === 0)
  const dry = paths.filter((gear) => gear.length === 0).length
  if (
    lacks ||
    paths.length < 2 ||
    dry > (DRY.test(request) ? 1 : 0) ||
    lists.some((_, i) => ampsIn(-1) + ampsIn(i) + ampsIn(count) > 1)
  ) {
    return null
  }

  const plain = ({ name, kinds }: Placed): PlannedGear => ({ name, ...(kinds && { kinds }) })
  return {
    before: inGroup(-1).map(plain),
    paths: paths.map((gear) => {
      const levelDb = levelAfter(request, gear, placed)
      return { gear: gear.map(plain), ...(levelDb !== undefined && { levelDb }) }
    }),
    after: inGroup(count).map(plain),
    scenes: scenePaths(request, paths),
  }
}

/** Between two pieces of gear on the same path. */
const JOINED = /^\s*((amp|preamp|pedal|combo)\s+)?(into|through|with)\s+(an?\s+|the\s+)?(\w+\s+)?$/i

/** Right behind gear that is after the mix. */
const AFTER_MIX =
  /^\s*(pedal\s+)?((after|behind)\s+(both|all|everything|them|(the\s+)?(mix|blend))|(at|on)\s+the\s+(end|whole|mix))\b/i

/** Gear the plan lacks, where the request says "into" or "with" it right after other gear. */
function overlooked(request: string, placed: readonly Placed[]): Placed[] {
  const wanted = wantedText(request)
  const listed = placed.map((g) => g.name).join(' | ')
  const makers = ampMakers(listed)
  const starts = [
    ...ampPlaces(request)
      .map((at) => ({ at, name: ampName(request.slice(at).split(/[,;.]/)[0]!) }))
      .filter(({ name }) => ampMakers(name).some((m) => !makers.includes(m))),
    ...effectsNamed(request)
      .filter(({ name }) => !effectsNamed(listed).some((e) => e.name === name))
      .filter(({ name }) => effectsNamed(wanted).some((e) => e.name === name))
      .map(({ at, text }) => ({ at, name: text })),
  ]
  return starts.flatMap(({ at, name }) => {
    const last = placed.filter((g) => g.end <= at).toSorted((a, b) => b.end - a.end)[0]
    const between = last && request.slice(last.end, at)
    if (!between || !JOINED.test(between)) {
      return []
    }
    return [{ ...gearOf(name), group: last.group, start: at, end: at + name.length }]
  })
}

/** How loud a path is, when that is said right after its gear: "that is 6 dB quieter". */
function levelAfter(
  request: string,
  gear: readonly Placed[],
  placed: readonly Placed[],
): number | undefined {
  const end = gear.at(-1)?.end
  if (end === undefined) return undefined
  const next = Math.min(request.length, ...placed.map((g) => g.start).filter((at) => at >= end))
  const said = request.slice(end, next).split(/[,;.]/)[0]!
  const found =
    /(?:(\d+(?:\.\d+)?) ?dB )?(?:a (?:bit|little) )?(quieter|lower|softer|down|louder|higher)\b/i.exec(
      said,
    )
  if (!found) return undefined
  const [, db, way] = found
  const up = /louder|higher/i.test(way!)
  return Math.max(-24, Math.min(6, Number(db ?? 3) * (up ? 1 : -1)))
}

const ORDINALS = ['first', 'second', 'third', 'fourth']

/** The paths each numbered scene plays, where the request says it plainly. */
function scenePaths(request: string, paths: readonly Placed[][]): PathPlan['scenes'] {
  const labels = paths.map((gear, i) => {
    const before = paths[i - 1]?.at(-1)?.end ?? 0
    // "one clean with a compressor": what a path is called comes before its gear.
    const said = gear[0] ? request.slice(before, gear[0].start) : 'dry clean'
    const named = said.match(/\b(clean|dry|wet)\b/gi) ?? []
    const words = gear.flatMap((g) => g.name.split(/[^\w-]+/)).filter((w) => !FILLER.test(w))
    return [...named, ...words].map((w) => w.toLowerCase()).filter((w) => w.length > 1)
  })
  const heard = Array.from({ length: scenesAsked(request) }, (): number[] | undefined => undefined)
  for (const clause of spellOutScenes(request).split(/[,;.\n]+|\band\b(?=\s+scene)/i)) {
    const numbers = [...clause.matchAll(/\bscene\s+(\w+)/gi)].map(([, word]) => digitOf(word!))
    const said = clause.replace(/\bscene\s+\w+/gi, ' ').toLowerCase()
    if (numbers.length === 0 || /\b(off|no|not|mutes?|muted|without|except|but)\b/.test(said)) {
      continue
    }
    const all = /\b(both|all|every|everything|full|together)\b/.test(said)
    if (!all && !/\b(only|just|alone|solo)\b/.test(said)) continue
    const words = said.split(/[^\w-]+/)
    const played = labels.flatMap((label, i) =>
      all ||
      words.includes(ORDINALS[i]!) ||
      new RegExp(`\\bpath ${i + 1}\\b`).test(said) ||
      label.some((word) => words.includes(word))
        ? [i + 1]
        : [],
    )
    if (played.length === 0 || (!all && played.length === paths.length)) continue
    for (const n of numbers) if (n >= 1 && n <= heard.length) heard[n - 1] = played
  }
  return heard
}

/** The plan as part of the request for the whole rig. */
export function describePlan({ before, paths, after }: PathPlan): string {
  const list = (gear: readonly PlannedGear[]) => gear.map((g) => g.name).join(', ') || 'nothing'
  return [
    'The gear is sorted already. Put it exactly here:',
    `- before: ${list(before)}`,
    ...paths.map(({ gear }, i) => `- path ${i + 1}: ${list(gear)}`),
    `- after: ${list(after)}`,
  ].join('\n')
}
