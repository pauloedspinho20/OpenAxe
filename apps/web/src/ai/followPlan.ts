/** Puts the gear of a generated rig on the paths its plan says (`pathPlan.ts`). */
import type { BlockKind } from '../engine/blocks/Block'
import {
  channelQueriesOf,
  describeMisfit,
  type BlueprintBlock,
  type BlueprintScene,
  type RigBlueprint,
} from './blueprint'
import type { PathPlan, PlannedGear } from './pathPlan'
import { ampMakers, effectsNamed } from './requestCheck'
import { freeId, newEffect, orderOf } from './rigEffects'

const isAmp = (kind: BlockKind) => kind === 'amp' || kind === 'amp-cab'
const isGear = (kind: BlockKind) => isAmp(kind) || ['pedal', 'outboard', 'space'].includes(kind)

/** Words that many pieces of gear share. */
const COMMON =
  /^(amp|amps|bass|guitar|pedal|preamp|fuzz|distortion|overdrive|drive|boost|combo|head|tone)$/i
const wordsOf = (name: string): string[] => name.toLowerCase().match(/[a-z0-9]+/g) ?? []
const queryOf = (block: BlueprintBlock) => Object.values(channelQueriesOf(block)).join(' ')

/** How much of a name a block's capture has, from 0 to 1. */
function likeness(name: string, block: BlueprintBlock): number {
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

function kindOf({ name, kinds }: PlannedGear): BlockKind {
  if (kinds) return kinds[0]!
  if (/\b(cab|cabinet)\b/i.test(name)) return 'cab'
  if (ampMakers(name).length > 0) return 'amp-cab'
  return OTHER_KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? 'pedal'
}

/**
 * The rig with each piece of planned gear in its place, taking the model's block for it where
 * there is one. Gear the request does not name is dropped, other effects stay if they fit.
 */
export function followPlan(rig: RigBlueprint, plan: PathPlan, request: string): RigBlueprint {
  const fixed = arrange(rig, plan, request, true)
  return describeMisfit(fixed) ? arrange(rig, plan, request, false) : fixed
}

function arrange(
  rig: RigBlueprint,
  plan: PathPlan,
  request: string,
  keepExtras: boolean,
): RigBlueprint {
  const split = rig.blocks.findIndex((b) => b.path !== undefined)
  const last = plan.paths.length + 1
  /** 0 is before the split, then the paths from 1, then after the mix. */
  const sections = [plan.before, ...plan.paths.map((p) => p.gear), plan.after]
  const sectionOf = (block: BlueprintBlock) =>
    block.path ?? (split >= 0 && rig.blocks.indexOf(block) > split ? last : 0)

  const free = new Set(rig.blocks)
  const find = (gear: PlannedGear, section: number): BlueprintBlock | undefined => {
    const score = (b: BlueprintBlock) => {
      // An effect is a block of its own, not a capture of a pedal.
      if (gear.kinds) return gear.kinds.includes(b.kind) && !isGear(b.kind) ? 1 : 0
      if (b.kind === 'cab' && kindOf(gear) !== 'cab') return 0
      if (isAmp(b.kind) && ampMakers(gear.name).some((m) => ampMakers(queryOf(b)).includes(m))) {
        return Math.max(0.1, likeness(gear.name, b))
      }
      return likeness(gear.name, b)
    }
    return [...free]
      .map((block) => ({ block, score: score(block), here: sectionOf(block) === section }))
      .filter((b) => b.score > 0)
      .toSorted((a, b) => Number(b.here) - Number(a.here) || b.score - a.score)[0]?.block
  }

  const made: BlueprintBlock[] = []
  const isNew = new Set<string>()
  const build = (gear: PlannedGear, section: number): BlueprintBlock => {
    const found = find(gear, section)
    if (found) {
      free.delete(found)
      if (sectionOf(found) !== section) isNew.add(found.id)
      const { assetQuery, channelQueries, ...rest } = found
      if (!isGear(found.kind) && found.kind !== 'cab') return found
      // An amp model it did not ask for, or a pedal written as an amp.
      const kind = isAmp(found.kind) === isAmp(kindOf(gear)) ? found.kind : kindOf(gear)
      return likeness(gear.name, found) === 1
        ? {
            ...rest,
            kind,
            ...(assetQuery && { assetQuery }),
            ...(channelQueries && { channelQueries }),
          }
        : { ...rest, kind, assetQuery: gear.name }
    }
    const kind = kindOf(gear)
    const others = [...rig.blocks, ...made]
    const block: BlueprintBlock =
      isGear(kind) || kind === 'cab'
        ? { id: freeId(kind, others), kind, assetQuery: gear.name }
        : newEffect(kind, wordsOf(gear.name), others)
    made.push(block)
    isNew.add(block.id)
    return block
  }
  const planned = sections.map((gear, section) => gear.map((g) => build(g, section)))

  const named = new Set(effectsNamed(request).flatMap((e) => e.kinds))
  const namesAmp =
    ampMakers(request).length > 0 || sections.flat().some((g) => kindOf(g) === 'amp-cab')
  const hasAmp = (section: number) =>
    [0, section, last].some((at) => planned[at]!.some((b) => isAmp(b.kind)))
  const isExtra = (block: BlueprintBlock, section: number): boolean => {
    if (block.kind === 'cab') return planned[section]!.some((b) => b.kind === 'amp')
    // An amp for a request that names none, but not one after another amp or in a dry path.
    if (isAmp(block.kind)) {
      return (
        keepExtras &&
        !namesAmp &&
        !hasAmp(section) &&
        sections[section]!.length > 0 &&
        sections.flat().every((g) => likeness(g.name, block) === 0)
      )
    }
    return (
      keepExtras &&
      !isGear(block.kind) &&
      !named.has(block.kind) &&
      (section === 0 || sections[section]!.length > 0)
    )
  }
  const blocks = planned.flatMap((own, section) => {
    // "A Rectifier with a gate" has the gate in front all the same.
    const amp = own.findIndex((b) => isAmp(b.kind))
    const late = own.filter((b, i) => amp >= 0 && i > amp && orderOf(b.kind) < orderOf('amp'))
    let chain = own.filter((b) => !late.includes(b))
    chain = chain.toSpliced(chain.indexOf(own[amp]!), 0, ...late)
    for (const block of free) {
      if (sectionOf(block) !== section || !isExtra(block, section)) continue
      const at = chain.findLastIndex((b) => orderOf(b.kind) <= orderOf(block.kind)) + 1
      chain = chain.toSpliced(at, 0, block)
    }
    return chain.map(({ path: _, ...block }): BlueprintBlock =>
      section > 0 && section < last ? { ...block, path: section } : block,
    )
  })

  const paths = plan.paths.map(({ gear, levelDb }, i) => {
    const { name = `Path ${i + 1}`, ...mix } = rig.paths?.[i] ?? {}
    const isAbout = (other: readonly PlannedGear[]) =>
      other.some((g) => wordsOf(g.name).some((word) => wordsOf(name).includes(word)))
    const strange =
      !isAbout(gear) && gear[0] && plan.paths.some((p, at) => at !== i && isAbout(p.gear))
    return {
      ...mix,
      name: strange ? gear[0]!.name.slice(0, 32) : name,
      ...(levelDb !== undefined && { levelDb }),
    }
  })
  return { ...rig, paths, blocks, scenes: scenesFor({ ...rig, paths, blocks }, rig, plan, isNew) }
}

/** The scenes the request asks for, each with its paths. */
function scenesFor(
  { paths = [], blocks }: RigBlueprint,
  before: RigBlueprint,
  plan: PathPlan,
  isNew: ReadonlySet<string>,
): BlueprintScene[] {
  const all = paths.map((_, i) => i + 1)
  const pathWas = new Map(before.blocks.map((b) => [b.id, b.path]))
  const ids = new Set(blocks.map((b) => b.id))
  const keep = <T>(record: Record<string, T> | undefined) => {
    const kept = Object.entries(record ?? {}).filter(([id]) => ids.has(id))
    return kept.length > 0 ? Object.fromEntries(kept) : undefined
  }
  const written = before.scenes.map((scene): BlueprintScene & { paths: number[] } => {
    const { channels, presets, params, ...rest } = scene
    const heard = scene.paths ?? all.filter((n) => scene.on.some((id) => pathWas.get(id) === n))
    const kept = { channels: keep(channels), presets: keep(presets), params: keep(params) }
    return {
      ...rest,
      paths: heard.length > 0 ? heard : all,
      // A block on a path the scene mutes was not listed, which is not the same as off.
      on: blocks
        .filter(({ id }) => {
          const path = pathWas.get(id)
          return isNew.has(id) || scene.on.includes(id) || (path && !heard.includes(path))
        })
        .map((b) => b.id),
      ...(kept.channels && { channels: kept.channels }),
      ...(kept.presets && { presets: kept.presets }),
      ...(kept.params && { params: kept.params }),
    }
  })
  if (plan.scenes.length === 0) return written

  const same = (a: readonly number[], b: readonly number[]) =>
    a.length === b.length && a.every((n) => b.includes(n))
  const left = [...written]
  return plan.scenes.map((heard, i) => {
    if (!heard)
      return left.includes(written[i]!)
        ? written[i]!
        : { ...written.at(-1)!, name: `Scene ${i + 1}` }
    // The model often writes the right scenes in another order.
    const match =
      [written[i], ...left].find((s) => s && left.includes(s) && same(s.paths, heard)) ?? null
    if (match) {
      left.splice(left.indexOf(match), 1)
      return match
    }
    const name =
      heard.length === all.length ? 'Full' : heard.map((n) => paths[n - 1]!.name).join(' + ')
    return { name: name.slice(0, 32), on: blocks.map((b) => b.id), paths: heard }
  })
}
