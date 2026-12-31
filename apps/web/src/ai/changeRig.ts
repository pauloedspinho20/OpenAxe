/**
 * Plain changes to a rig, made without the model: "remove the delay", "add a chorus to the clean
 * path", "make path 2 quieter". A small model writes the whole rig again for these, and loses
 * parts of it. Anything not understood to the last word is left to the model.
 */
import type { BlockKind } from '../engine/blocks/Block'
import {
  channelQueriesOf,
  describeMisfit,
  groupBlocks,
  type BlueprintBlock,
  type BlueprintLayout,
  type BlueprintScene,
  type RigBlueprint,
} from './blueprint'
import { isAmp, isGear, kindOf, likeness, queryOf, wordsOf, PEDALS } from './gearNames'
import { ampMakers, digitOf, effectsNamed, spellOutScenes } from './requestCheck'
import { newEffect, orderOf, freeId } from './rigEffects'

const VERB =
  /^(remove|delete|drop|ditch|lose|get rid of|take|turn|switch|mute|unmute|bypass|disable|enable|kill|add|put|insert|include|swap|replace|change|make|bring|give|create|keep|leave|i want|i would like|have|use)\b/i

/** The rig with the change made, or null when the model has to do it. */
export function changeRig(rig: RigBlueprint, request: string): RigBlueprint | null {
  const text = spellOutScenes(request)
    .replace(/\b(please|also|just|now)\b,?/gi, ' ')
    .replace(/\bi'd like\b/gi, 'I would like')
    .replace(/\s+/g, ' ')
  const sentences = text
    .split(/[.;!]+(?=\s|$)/)
    // "And" starts a new part only before a verb: a scene is described with "and" in it.
    .flatMap((s) =>
      s
        .split(/(?:,\s*(?:and |then |but )?|\s(?:and|then|but)(?: then)?\s)(?=(\S.*))/i)
        .filter((_, i) => i % 2 === 0),
    )
    .map((s) => s.trim())
    .filter(Boolean)
  // Parts without a verb belong to the one before.
  const parts: string[][] = []
  for (const part of sentences) {
    if (VERB.test(part) || parts.length === 0) parts.push([part])
    else parts.at(-1)!.push(part)
  }

  let changed: RigBlueprint | null = rig
  for (const part of parts) {
    if (/^(keep|leave) (everything|all|the rest)\b/i.test(part[0]!) && part.length === 1) continue
    changed = changePart(changed, part)
    if (!changed) return null
  }
  if (changed === rig || changed.blocks.length === 0) return null
  if (describeMisfit(changed) && !describeMisfit(rig)) return null
  // They describe the rig as it was.
  const { notes: _, ...rest } = changed
  return rest
}

function changePart(rig: RigBlueprint, part: readonly string[]): RigBlueprint | null {
  const first = part[0]!
  const scene =
    /^(?:add|create|make|give me|i want|i would like)(?: me)? (?:an? |another |one more )(.*?)\bscene\b(.*)$/i.exec(
      first,
    )
  // "Add a chorus to the lead scene" is about a chorus.
  if (scene && !/\b(in|on|to|for|the)\b/i.test(scene[1]!)) {
    return addScene(rig, scene[1]!.trim(), [scene[2]!.trim(), ...part.slice(1)])
  }

  const { verb, objects } = readVerb(part)
  if (!verb) return null
  if (verb === 'swap') return objects.length === 1 ? swap(rig, objects[0]!) : null
  if (verb === 'level') return objects.length === 1 ? setLevel(rig, objects[0]!) : null

  const scoped = objects.map((object) => readScope(rig, object))
  if (scoped.some((s) => !s)) return null
  // "The gate and the screamer in scene 2" is both of them in scene 2.
  const last = scoped.at(-1)!
  // "A compressor and an EQ after the amp" may be both after it, or one.
  if (last.place && scoped.slice(0, -1).some((s) => !s!.place)) return null
  const share = scoped.slice(0, -1).every((s) => !s!.scenes && s!.path === undefined)
  let changed: RigBlueprint | null = rig
  for (const own of scoped as Scope[]) {
    if (!changed) return null
    const scope: Scope = share
      ? { ...own, scenes: last.scenes, path: last.path, only: last.only }
      : own
    if (verb === 'remove') changed = remove(changed, scope)
    else if (verb === 'add') changed = add(changed, scope)
    else changed = turn(changed, scope, verb === 'on')
  }
  return changed
}

type Verb = 'remove' | 'add' | 'on' | 'off' | 'swap' | 'level'

const LOUDER = /\b(louder|quieter|softer|lower|higher|up|down)\b/i

const STATE = /\b(on|off|out|away|up|down)\b/i

/** What to do, and to what, for each part. */
function readVerb([first, ...more]: readonly string[]): { verb?: Verb; objects: string[] } {
  // "Turn the gate and the screamer off": what to do comes after the last of them.
  const split = /^(turn|switch|take|i want|i would like|have) (.+)$/i.exec(first!)
  const end = split && !STATE.test(first!) && /^(.+?) (on|off|out)\b(.*)$/i.exec(more.at(-1) ?? '')
  if (end) {
    const { verb } = readVerb([`${split[1]} it ${end[2]}`])
    return { ...(verb && { verb }), objects: [split[2]!, ...more.slice(0, -1), end[1]! + end[3]!] }
  }

  const text = first!
  const match = (pattern: RegExp) => pattern.exec(text)?.slice(1).join(' ').trim()
  const rules: [Verb, RegExp][] = [
    ['swap', /^(?:swap|replace|change|switch) (.+ (?:for|with|to) .+)$/i],
    ['off', /^(?:turn|switch) off (.+)$/i],
    ['on', /^(?:turn|switch) on (.+)$/i],
    ['off', /^(?:turn|switch) (.+?) off\b(.*)$/i],
    ['on', /^(?:turn|switch) (.+?) on\b(.*)$/i],
    ['remove', /^take (.+?) (?:out|off|away)\b(.*)$/i],
    ['remove', /^(?:remove|delete|drop|ditch|lose|get rid of|take out|take away) (.+)$/i],
    ['off', /^(?:mute|bypass|disable|kill) (.+)$/i],
    ['on', /^(?:unmute|enable) (.+)$/i],
    ['off', /^(?:i want|i would like|have) (.+?) off\b(.*)$/i],
    ['on', /^(?:i want|i would like|have) (.+?) on\b(?! the)(.*)$/i],
  ]
  if (/^(make|turn|bring|take|put)\b/i.test(text) && LOUDER.test(text)) {
    return { verb: 'level', objects: [text.replace(/^\w+ /, ''), ...more] }
  }
  rules.push(['add', /^(?:add|put|insert|include|give me) (?:in )?(.+)$/i])
  for (const [verb, pattern] of rules) {
    const object = match(pattern)
    if (object) return { verb, objects: [object, ...more] }
  }
  return { objects: [] }
}

interface Scope {
  what: string
  /** The scenes it is for, from 0. */
  scenes?: number[] | undefined
  only?: boolean | undefined
  /** From 1. */
  path?: number | undefined
  /** Next to this block, or at an end of the rig. */
  place?: { side: 'before' | 'after'; block?: BlueprintBlock } | undefined
}

const plain = (text: string) =>
  text
    .trim()
    .replace(/^(an?|the|some|my|that|this|both)\s+/i, '')
    .trim()

/** Takes "in scene 2", "to the clean path" and "after the amp" off the end. Null if one is unclear. */
function readScope(rig: RigBlueprint, object: string): Scope | null {
  const scope: Scope = { what: object.trim() }
  for (;;) {
    const { what } = scope
    const only = /^(.*?)\s*\bonly$/i.exec(what)
    if (only?.[1]) {
      Object.assign(scope, { what: only[1], only: true })
      continue
    }
    const scenes =
      /^(.+?)\s+(only )?(?:in|on|for|from|during|to|at)\s+((?:the )?(?:[\w'-]+ )?scenes?|scene \w+(?: scene \w+)*)$/i.exec(
        what,
      )
    if (scenes) {
      const found = scenesCalled(rig, scenes[3]!)
      if (!found || scope.scenes) return null
      Object.assign(scope, { what: scenes[1], scenes: found }, scenes[2] && { only: true })
      continue
    }
    const path = /^(.+?)\s+(?:to|on|in|from|of)\s+((?:the )?[\w' -]+? path|path \w+)$/i.exec(what)
    if (path) {
      const found = pathCalled(rig, path[2]!)
      if (!found || scope.path) return null
      Object.assign(scope, { what: path[1], path: found })
      continue
    }
    const end = /^(.+?)\s+(?:at|to|on|in) (?:the )?(?:very )?(end|start|beginning|front)$/i.exec(
      what,
    )
    if (end) {
      if (scope.place) return null
      const side = /end/i.test(end[2]!) ? 'after' : 'before'
      Object.assign(scope, { what: end[1], place: { side } })
      continue
    }
    const next = /^(.+?)\s+(before|after|in front of|behind)\s+(.+)$/i.exec(what)
    if (next) {
      const blocks = blocksCalled(rig, next[3]!)
      if (blocks.length !== 1 || scope.place) return null
      const side = /before|front/i.test(next[2]!) ? 'before' : 'after'
      Object.assign(scope, { what: next[1], place: { side, block: blocks[0] } })
      continue
    }
    // "On the lead" is a scene too, if there is one.
    const role = /^(.+?)\s+(?:in|on|for|from)\s+the\s+([\w'-]+)$/i.exec(what)
    const found = role && scenesCalled(rig, role[2]!)
    if (found && !scope.scenes) {
      Object.assign(scope, { what: role[1], scenes: found })
      continue
    }
    return scope
  }
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth']
/** "2", "two" or "second", 0 for any other word. */
const numberOf = (word: string) => digitOf(word) || ORDINALS.indexOf(word.toLowerCase()) + 1

function scenesCalled({ scenes }: RigBlueprint, name: string): number[] | null {
  const all = scenes.map((_, i) => i)
  const words = wordsOf(name).filter((w) => !['the', 'scene', 'scenes', 'one'].includes(w))
  if (words.length === 0) return null
  if (words.length === 1 && ['both', 'all', 'every', 'each'].includes(words[0]!)) return all
  if (words.length === 1 && words[0] === 'last') return [all.length - 1]
  const numbers = words.map(numberOf)
  if (numbers.every(Boolean))
    return numbers.every((n) => n <= all.length) ? numbers.map((n) => n - 1) : null
  const named = all.filter((i) => words.every((w) => wordsOf(scenes[i]!.name).includes(w)))
  return named.length === 1 ? named : null
}

function pathCalled(rig: RigBlueprint, name: string): number | null {
  const paths = rig.paths ?? []
  const words = wordsOf(name).filter((w) => w !== 'the' && w !== 'path')
  if (words.length === 0) return null
  const number = words.length === 1 ? numberOf(words[0]!) : 0
  if (number) return number <= paths.length ? number : null
  const named = paths.flatMap((p, i) =>
    words.every((w) => wordsOf(p.name).includes(w)) ? [i + 1] : [],
  )
  const found =
    named.length > 0 ? named : [...new Set(blocksCalled(rig, words.join(' ')).map((b) => b.path))]
  return found.length === 1 ? (found[0] ?? null) : null
}

/** Words that change nothing about what a block is. */
const LOOSE = /\b(pedal|effect|block|nice|little|bit of|touch of|subtle|simple|noise)\b/gi

/** The effect a name is, if it is nothing more than that, with the words that say which one. */
function effectCalled(name: string): { kinds: readonly BlockKind[]; words: string[] } | null {
  const [effect, ...others] = effectsNamed(name)
  if (!effect || others.length > 0 || ampMakers(name).length > 0) return null
  const rest = name
    .replace(effect.text, ' ')
    .replace(LOOSE, ' ')
    .replace(/\bdelay\b/i, ' ')
  const words = wordsOf(rest)
  const known = newEffect(effect.kinds[0]!, words, []).preset?.split('-') ?? []
  return words.every((w) => known.includes(w))
    ? { kinds: effect.kinds, words: wordsOf(name) }
    : null
}

/** The blocks a name is for: an effect, "the amp", or gear by its name. */
function blocksCalled({ blocks }: RigBlueprint, called: string): BlueprintBlock[] {
  const name = plain(called)
  const effect = effectCalled(name)
  if (effect) return blocks.filter((b) => effect.kinds.includes(b.kind) && !isGear(b.kind))
  if (/^amp(lifier)?$/i.test(name)) return blocks.filter((b) => isAmp(b.kind))
  if (/^cab(inet)?$/i.test(name)) return blocks.filter((b) => b.kind === 'cab')
  if (/^((over)?drive|distortion|fuzz|boost)?( ?pedal)?$/i.test(name)) {
    return blocks.filter((b) => b.kind === 'pedal')
  }
  const kind = name.toLowerCase().replace(/\s+/g, '-')
  const same = blocks.filter((b) => b.kind === kind)
  if (same.length > 0) return same
  return blocks.filter((b) =>
    Object.values(channelQueriesOf(b)).some(
      (query) => likeness(name, { ...b, channelQueries: {}, assetQuery: query }) === 1,
    ),
  )
}

const channelCount = (block: BlueprintBlock) => Object.keys(channelQueriesOf(block)).length

/** A scene without the settings it has of its own for some blocks. */
function withoutSettings(
  { channels, presets, params, ...scene }: BlueprintScene,
  ids: ReadonlySet<string>,
): BlueprintScene {
  const without = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).filter(([id]) => !ids.has(id)))
  return {
    ...scene,
    ...(channels && { channels: without(channels) }),
    ...(presets && { presets: without(presets) }),
    ...(params && { params: without(params) }),
  }
}

function remove(rig: RigBlueprint, { what, scenes, path, place }: Scope): RigBlueprint | null {
  // Out of one scene is off in it.
  if (scenes) return turn(rig, { what, scenes, path, place }, false)
  const gone = blocksCalled(rig, what).filter((b) => !path || b.path === path)
  if (place || gone.length === 0 || (isGear(gone[0]!.kind) && gone.length > 1)) return null
  if (gone.some((b) => channelCount(b) > 1)) return null
  const ids = new Set(gone.map((b) => b.id))
  return {
    ...rig,
    blocks: rig.blocks.filter((b) => !ids.has(b.id)),
    scenes: rig.scenes.map((scene) => ({
      ...withoutSettings(scene, ids),
      on: scene.on.filter((id) => !ids.has(id)),
    })),
  }
}

const heardIn = (rig: RigBlueprint, scene: BlueprintScene): number[] =>
  scene.paths ??
  (rig.paths ?? []).flatMap((_, i) =>
    rig.blocks.some((b) => b.path === i + 1 && scene.on.includes(b.id)) ? [i + 1] : [],
  )

function turn(rig: RigBlueprint, scope: Scope, on: boolean): RigBlueprint | null {
  if (scope.place) return null
  const chosen = scope.scenes ?? rig.scenes.map((_, i) => i)
  const isOn = (i: number): boolean | null => (chosen.includes(i) ? on : scope.only ? !on : null)

  if (/\bpath\b/i.test(scope.what)) {
    const path = pathCalled(rig, scope.what)
    if (!path) return null
    const scenes = rig.scenes.map((scene, i) => {
      const heard = heardIn(rig, scene).filter((n) => n !== path)
      if (isOn(i) === null) return scene
      if (!isOn(i)) return { ...scene, paths: heard }
      const own = rig.blocks.filter((b) => b.path === path).map((b) => b.id)
      const all = own.some((id) => scene.on.includes(id)) ? [] : own
      return { ...scene, paths: [...heard, path].toSorted(), on: [...scene.on, ...all] }
    })
    return scenes.some((s) => s.paths?.length === 0) ? null : { ...rig, scenes }
  }

  const blocks = blocksCalled(rig, scope.what).filter((b) => !scope.path || b.path === scope.path)
  if (blocks.length !== 1) return null
  const { id } = blocks[0]!
  const scenes = rig.scenes.map((scene, i) => {
    const others = scene.on.filter((other) => other !== id)
    if (isOn(i) === null) return scene
    return { ...scene, on: isOn(i) ? [...others, id] : others }
  })
  return { ...rig, scenes }
}

/** A block for gear or an effect by its name, or null if it may be something else. */
function blockCalled(rig: RigBlueprint, called: string): BlueprintBlock | null {
  const name = plain(called)
  const effect = effectCalled(name)
  if (effect) return newEffect(effect.kinds[0]!, effect.words, rig.blocks)
  if (effectsNamed(name).length > 0 && ampMakers(name).length === 0) return null
  if (
    wordsOf(name).length > 5 ||
    /\b(like|more|less|that|which|with|sound|tone|for|in|on|to|at|of)\b/i.test(name)
  )
    return null
  const kind = kindOf({ name })
  if (!isGear(kind)) return kind === 'cab' ? null : newEffect(kind, wordsOf(name), rig.blocks)
  if (kind === 'pedal' && !PEDALS.test(name) && !/[A-Z]/.test(name)) return null
  return { id: freeId(kind === 'pedal' ? 'pedal' : 'amp', rig.blocks), kind, assetQuery: name }
}

function add(rig: RigBlueprint, { what, scenes, path, place }: Scope): RigBlueprint | null {
  const block = blockCalled(rig, what)
  if (!block) return null
  const layout = groupBlocks(rig)
  const inPath = path ?? place?.block?.path
  if (path && place?.block && place.block.path !== path) return null

  const order = orderOf(block.kind)
  const isLast = place && !place.block && place.side === 'after'
  let section: BlueprintBlock[]
  if (inPath) section = layout.paths[inPath - 1]!
  else if (place?.block) section = layout.after.includes(place.block) ? layout.after : layout.before
  else if (!rig.paths) section = layout.before
  else if (isLast || order > orderOf('eq') + 1) section = layout.after
  else if (place || order < orderOf('pedal')) section = layout.before
  // On which path is for the player to say.
  else return null

  // A second one is rarely what "add delay" means when there is one that is off.
  if (!isGear(block.kind) && section.some((b) => b.kind === block.kind)) return null
  if (isAmp(block.kind)) {
    const inRow = [...layout.before, ...(inPath ? section : layout.paths.flat()), ...layout.after]
    if (inRow.some((b) => isAmp(b.kind))) return null
  }

  let at = section.findLastIndex((b) => orderOf(b.kind) <= order) + 1
  if (place?.block) at = section.indexOf(place.block) + (place.side === 'after' ? 1 : 0)
  else if (place) at = isLast ? section.length : 0
  const grown = section.toSpliced(at, 0, { ...block, ...(inPath && { path: inPath }) })
  const next = (own: BlueprintBlock[]) => (own === section ? grown : own)
  const all: BlueprintLayout = {
    before: next(layout.before),
    paths: layout.paths.map(next),
    after: next(layout.after),
  }
  return {
    ...rig,
    blocks: [...all.before, ...all.paths.flat(), ...all.after],
    scenes: rig.scenes.map((s, i) =>
      !scenes || scenes.includes(i) ? { ...s, on: [...s.on, block.id] } : s,
    ),
  }
}

/** "The 5150 for a JCM 900", for gear that is there once. */
function swap(rig: RigBlueprint, object: string): RigBlueprint | null {
  const [, from, to] = /^(.+?) (?:for|with|to) (.+)$/i.exec(object) ?? []
  if (!from || !to || /\b(scene|path)\b/i.test(to)) return null
  const [old, ...others] = blocksCalled(rig, from)
  if (!old || others.length > 0 || channelCount(old) > 1) return null
  const made = blockCalled({ ...rig, blocks: rig.blocks.filter((b) => b !== old) }, to)
  if (!made || isGear(made.kind) !== isGear(old.kind)) return null
  // "Swap the amp for a Two Rock": what it is follows from what it replaces.
  if (isGear(old.kind) && ampMakers(to).length === 0 && isAmp(made.kind) !== isAmp(old.kind)) {
    made.kind = old.kind
  }
  const { kind, assetQuery, preset } = made
  const block: BlueprintBlock = {
    id: old.id,
    kind: isAmp(old.kind) && isAmp(kind) ? old.kind : kind,
    ...(old.path && { path: old.path }),
    ...(assetQuery && { assetQuery }),
    ...(preset && { preset }),
    ...(isGear(kind) && old.params && { params: old.params }),
  }
  const blocks = rig.blocks.map((b) => (b === old ? block : b))
  // The new effect has the old one's id, and would get the old one's settings.
  const scenes = isGear(kind)
    ? rig.scenes
    : rig.scenes.map((scene) => withoutSettings(scene, new Set([old.id])))
  // "5150 Lead" without its 5150.
  const wasNamed = wordsOf(queryOf(old)).some((w) => w.length > 2 && wordsOf(rig.name).includes(w))
  return { ...rig, blocks, scenes, ...(wasNamed && { name: `${plain(to)} Rig`.slice(0, 60) }) }
}

/** "The metal path 6 dB quieter" or "scene 2 a bit louder". */
function setLevel(rig: RigBlueprint, object: string): RigBlueprint | null {
  const way = LOUDER.exec(object)![1]!
  const db = /\b(\d+(?:\.\d+)?) ?db\b/i.exec(object)?.[1]
  const much = /\b(much|a lot|way)\b/i.test(object)
  const what = object
    .replace(/\b(by |a bit|a little|slightly|much|a lot|way|in level|in the mix)\b/gi, ' ')
    .replace(/\b(by )?(about )?\d+(\.\d+)? ?db\b/gi, ' ')
    .replace(LOUDER, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const step = Number(db ?? (much ? 6 : 3)) * (/louder|higher|up/i.test(way) ? 1 : -1)
  const level = (now: number | undefined, min: number, max: number) =>
    Math.max(min, Math.min(max, (now ?? 0) + step))
  if (/\bpath\b/i.test(what)) {
    const path = pathCalled(rig, what)
    return path
      ? {
          ...rig,
          paths: rig.paths!.map((p, i) =>
            i === path - 1 ? { ...p, levelDb: level(p.levelDb, -24, 6) } : p,
          ),
        }
      : null
  }
  const scenes = /\bscenes?\b/i.test(what) ? scenesCalled(rig, what) : null
  return scenes
    ? {
        ...rig,
        scenes: rig.scenes.map((s, i) =>
          scenes.includes(i) ? { ...s, levelDb: level(s.levelDb, -12, 12) } : s,
        ),
      }
    : null
}

/** What is on in a scene with one path: its blocks, if the scene had them all off. */
function blocksHeard(rig: RigBlueprint, path: number, scene: BlueprintScene): string[] {
  const own = rig.blocks.filter((b) => b.path === path).map((b) => b.id)
  return own.some((id) => scene.on.includes(id)) ? scene.on : [...scene.on, ...own]
}

/** "A third scene with the screamer off and a reverb on", "a solo scene like the lead one but with chorus". */
function addScene(rig: RigBlueprint, kind: string, [tail, ...more]: string[]): RigBlueprint | null {
  if (rig.scenes.length >= 8) return null
  const words = wordsOf(kind).filter((w) => !numberOf(w) && !['new', 'extra', 'more'].includes(w))
  let rest = tail!
  const called = /^(?:called|named) ["']?([\w' -]+?)["']?(?= with\b| like\b| where\b|$)/i.exec(rest)
  if (called) rest = rest.slice(called[0].length).trim()
  const like =
    /^(?:that is |that's )?(?:like|based on|the same as) ((?:the )?[\w'-]+(?: one| scene)?|scene \w+)/i.exec(
      rest,
    )
  const base = like ? scenesCalled(rig, like[1]!.replace(/ one$/i, '')) : [rig.scenes.length - 1]
  if (base?.length !== 1) return null
  if (like) rest = rest.slice(like[0].length).trim()

  const at = rig.scenes.length
  const from = rig.scenes[base[0]!]!
  let changed: RigBlueprint | null = {
    ...rig,
    scenes: [
      ...rig.scenes,
      {
        ...from,
        name:
          (called?.[1] ?? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ')) ||
          `Scene ${at + 1}`,
      },
    ],
  }
  const wanted = [rest, ...more]
    .map((s) => s.replace(/^(but |and )?(with|where|has)\b\s*/i, '').trim())
    .filter(Boolean)
  // "A clean scene" says how it sounds, not what is on in it.
  if (words.length > 0 && !like && wanted.length === 0) return null
  for (const item of wanted) {
    if (!changed) return null
    const only = /^only (.+ path|path \w+)$/i.exec(item)
    if (only) {
      const path = pathCalled(changed, only[1]!)
      if (!path) return null
      const heard: Pick<BlueprintScene, 'paths' | 'on'> = {
        paths: [path],
        on: blocksHeard(changed, path, changed.scenes[at]!),
      }
      changed = {
        ...changed,
        scenes: changed.scenes.map((s, i) => (i === at ? { ...s, ...heard } : s)),
      }
      if (!called && words.length === 0) {
        changed.scenes[at]!.name = rig.paths![path - 1]!.name
      }
      continue
    }
    const [, what = item, state] = /^(.+?)(?: is| turned)? (on|off)$/i.exec(item) ?? []
    const no = /^no (.+)$/i.exec(what)
    const scope: Scope = { what: no?.[1] ?? what, scenes: [at] }
    const isOn: boolean = !no && !/off/i.test(state ?? '')
    changed = turn(changed, scope, isOn) ?? (isOn ? add(changed, scope) : null)
  }
  return changed
}
