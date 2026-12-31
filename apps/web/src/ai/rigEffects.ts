/** The effects of a generated rig: that those a request names are there, and on where they should be. */
import { getFactoryBlockPresets } from '../blockPresets/factoryBlockPresets'
import type { BlockKind } from '../engine/blocks/Block'
import { GRID_COLS } from '../engine/gridConfig'
import { columnsNeeded, groupBlocks, type BlueprintBlock, type RigBlueprint } from './blueprint'
import {
  effectsByScene,
  effectsNamed,
  hasEffect,
  namedEffects,
  unwantedKinds,
} from './requestCheck'

/** Where in a chain each kind goes. Any other kind of effect is with the modulation. */
const ORDER: Partial<Record<BlockKind, number>> = {
  'noise-gate': 0,
  compressor: 1,
  filter: 1,
  'pitch-shifter': 1,
  synth: 1,
  pedal: 2,
  amp: 3,
  'amp-cab': 3,
  cab: 4,
  eq: 5,
  delay: 7,
  'granular-delay': 7,
  reverb: 8,
  space: 8,
}
export const orderOf = (kind: BlockKind) => ORDER[kind] ?? 6

/** An effect with the factory preset that one of the words names, like "hall". */
export function newEffect(
  kind: BlockKind,
  words: readonly string[],
  others: readonly BlueprintBlock[],
): BlueprintBlock {
  // "Chorus" alone does not ask for the "bass-chorus".
  const telling = words.filter((word) => !kind.split('-').includes(word))
  const preset = getFactoryBlockPresets(kind)
    .map((p) => p.id.slice(`factory:${kind}:`.length))
    .find((slug) => slug.split('-').some((part) => telling.includes(part)))
  return { id: freeId(kind, others), kind, ...(preset && { preset }) }
}

/** An id no other block has. */
export function freeId(base: string, others: readonly BlueprintBlock[]): string {
  let id = base
  for (let n = 2; others.some((b) => b.id === id); n++) id = `${base}_${n}`
  return id
}

/**
 * Adds the effects a request names and the model left out, as many as fit. In a plain chain
 * their place follows from what they are; with paths it can't be told, so the model is asked.
 */
export function addNamedEffects(rig: RigBlueprint, request: string): RigBlueprint {
  if (rig.paths) return rig
  let { blocks, scenes } = rig
  const placed = effectsByScene(
    request,
    scenes.map((s) => s.name),
  )
  for (const { kinds, pattern, word, forScene } of namedEffects(request)) {
    const hasScene = placed.some((e) => e.kinds[0] === kinds[0])
    // Meant for a scene this rig does not have.
    if (hasEffect(blocks, kinds, pattern) || (forScene && !hasScene)) continue
    if (columnsNeeded(groupBlocks({ ...rig, blocks })) >= GRID_COLS) break

    const kind = kinds[0]!
    const block = newEffect(kind, word ? [word] : [], blocks)
    const at = blocks.findLastIndex((b) => orderOf(b.kind) <= orderOf(kind)) + 1
    blocks = blocks.toSpliced(at, 0, block)
    // Otherwise `followEffects` turns it on in its scenes.
    if (!hasScene) scenes = scenes.map((s) => ({ ...s, on: [...s.on, block.id] }))
  }
  return { ...rig, blocks, scenes }
}

/**
 * Models also add an effect and then turn it on in no scene, or not in the one it was meant for.
 * Turns it on where the request wants it, and off elsewhere if it says "only". With paths, a
 * scene can also mute the path, so those are left alone.
 */
export function followEffects(rig: RigBlueprint, request: string): RigBlueprint {
  if (rig.paths) return rig
  let { scenes } = rig
  const wanted = effectsByScene(
    request,
    scenes.map((s) => s.name),
  )
  const turn = (i: number, change: (on: string[]) => string[]) => {
    scenes = scenes.map((s, at) => (at === i ? { ...s, on: change(s.on) } : s))
  }
  // Off first: another part of the request can still ask for it.
  for (const { kinds, scenes: where, only } of wanted) {
    if (!only) continue
    // A Space block can be there for its other half.
    const ids = rig.blocks
      .filter((b) => b.kind !== 'space' && kinds.includes(b.kind))
      .map((b) => b.id)
    for (const i of scenes.keys()) {
      if (!where.includes(i)) turn(i, (on) => on.filter((id) => !ids.includes(id)))
    }
  }
  for (const { kinds, scenes: where } of wanted) {
    const ids = rig.blocks.filter((b) => kinds.includes(b.kind)).map((b) => b.id)
    if (ids.length === 0) continue
    for (const i of where) {
      turn(i, (on) => (ids.some((id) => on.includes(id)) ? on : [...on, ids[0]!]))
    }
  }
  return { ...rig, scenes }
}

/**
 * Drops the effects of a new rig that the request says no to, and those that no scene turns on
 * and the request does not name. A Space block can be there for its other half.
 */
export function dropUselessEffects(rig: RigBlueprint, request: string): RigBlueprint {
  const unwanted: BlockKind[] = unwantedKinds(request).filter((kind) => kind !== 'space')
  const named = effectsNamed(request).flatMap((e) => e.kinds)
  const isGear = (kind: BlockKind) =>
    ['amp', 'amp-cab', 'cab', 'pedal', 'outboard', 'space', 'synth'].includes(kind)
  const isOn = (b: BlueprintBlock) => rig.scenes.some((s) => s.on.includes(b.id))
  const isUseless = (b: BlueprintBlock) =>
    !isGear(b.kind) &&
    !isOn(b) &&
    (!named.includes(b.kind) || rig.blocks.some((o) => o.kind === b.kind && isOn(o)))
  const kept = rig.blocks.filter((b) => !unwanted.includes(b.kind) && !isUseless(b))
  return kept.length === rig.blocks.length || kept.length === 0 ? rig : withOnly(rig, kept)
}

/** The rig with only these of its blocks, in the scenes too. */
export function withOnly(rig: RigBlueprint, kept: BlueprintBlock[]): RigBlueprint {
  const ids = new Set(kept.map((b) => b.id))
  const own = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)))
  return {
    ...rig,
    blocks: kept,
    scenes: rig.scenes.map((s) => ({
      ...s,
      on: s.on.filter((id) => ids.has(id)),
      ...(s.channels && { channels: own(s.channels) }),
      ...(s.presets && { presets: own(s.presets) }),
      ...(s.params && { params: own(s.params) }),
    })),
  }
}
