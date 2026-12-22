/**
 * The eight scenes of a preset (issue #712): one set of blocks and cables, with
 * each scene keeping its own settings, bypass and output level.
 *
 * The current scene's settings live on the blocks themselves, so everything that
 * reads or edits a block works on the current scene. Its entries in `scenes` are
 * only brought up to date when another scene is chosen; `sceneSettings` hides that.
 */
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { SEND_RETURN_KINDS } from '../engine/blocks/blockRegistry'
import {
  RELAY_COMPENSATION_KEY,
  RELAY_HARDWARE_KEY,
  RELAY_LATENCY_KEY,
  RELAY_LINK_KEY,
  RELAY_MUTED_KEY,
} from '../engine/blocks/relays'
import { getParamSchema } from '../effects/paramSchema'
import {
  channelOf,
  currentChannels,
  readChannels,
  showChannel,
  startChannels,
  usableChannel,
} from './channels'
import type { Preset, PresetBlockChannel, PresetScene, SceneBlockSettings } from './types'

export const PRESET_SCENE_COUNT = 8

/** Scene colours by id; the id is what a preset stores. */
export const SCENE_COLORS = {
  red: '#ff5a4f',
  orange: '#ff9f43',
  yellow: '#ffd93b',
  green: '#5fdc7a',
  teal: '#3fd0c9',
  blue: '#4f9dff',
  purple: '#a884ff',
  pink: '#ff7ac6',
} as const
export type SceneColor = keyof typeof SCENE_COLORS

/** +12 dB, the most the engine allows a scene. */
export const MAX_SCENE_LEVEL = 10 ** (12 / 20)

/** Params that describe a block's routing, which all scenes share. */
const SHARED_KEYS = [
  RELAY_LINK_KEY,
  RELAY_HARDWARE_KEY,
  RELAY_COMPENSATION_KEY,
  RELAY_LATENCY_KEY,
  'relayIndex',
]

interface SceneBlock {
  id: string
  kind: BlockKind
  bypass?: boolean
  params: EffectParams
  channel?: number
  channels?: (PresetBlockChannel | null)[]
}

/** An amp, cab, mixer, relay or Looper is on everywhere; anything else is new to one scene only. */
export function startsOnInEveryScene(kind: BlockKind): boolean {
  return (
    kind === 'amp' ||
    kind === 'amp-cab' ||
    kind === 'cab' ||
    kind === 'mixer' ||
    kind === 'looper' || // silent until asked to record, and a loop spans scenes
    SEND_RETURN_KINDS.has(kind)
  )
}

/** A scene's own params, without what all scenes share. */
export function ownParams(params: EffectParams): EffectParams {
  if (!SHARED_KEYS.some((key) => key in params)) return params
  return Object.fromEntries(Object.entries(params).filter(([key]) => !SHARED_KEYS.includes(key)))
}

function sharedParams(params: EffectParams): EffectParams {
  return Object.fromEntries(Object.entries(params).filter(([key]) => SHARED_KEYS.includes(key)))
}

const NO_PARAMS: EffectParams = {}

export function settingsOf(block: SceneBlock): SceneBlockSettings {
  const channel = channelOf(block)
  return {
    params: channel === undefined ? block.params : NO_PARAMS,
    ...(channel !== undefined && { channel }),
    ...(block.bypass !== undefined && { bypass: block.bypass }),
  }
}

/** The block as another scene has it. Keeps the params object when nothing is shared. */
function withSettings<B extends SceneBlock>(block: B, settings: SceneBlockSettings | undefined): B {
  if (!settings) return block
  if (block.channels) {
    const { bypass: _old, ...shown } = showChannel(block, usableChannel(block, settings.channel))
    void _old
    return { ...shown, ...(settings.bypass !== undefined && { bypass: settings.bypass }) } as B
  }
  const shared = sharedParams(block.params)
  const own = ownParams(settings.params)
  const params = Object.keys(shared).length > 0 ? { ...own, ...shared } : own
  const { bypass: _bypass, ...rest } = block
  void _bypass
  return {
    ...rest,
    params,
    ...(settings.bypass !== undefined && { bypass: settings.bypass }),
  } as B
}

function settingsById(blocks: readonly SceneBlock[]): Record<string, SceneBlockSettings> {
  return Object.fromEntries(blocks.map((b) => [b.id, settingsOf(b)]))
}

/** Eight scenes that all sound like the blocks do now. */
export function createScenes(blocks: readonly SceneBlock[]): PresetScene[] {
  return Array.from({ length: PRESET_SCENE_COUNT }, () => ({
    name: '',
    color: null,
    level: 1,
    blocks: settingsById(blocks),
  }))
}

export interface SceneState<B extends SceneBlock> {
  blocks: B[]
  scenes: PresetScene[]
  activeScene: number
}

/** All eight scenes with the current one brought up to date from the blocks. */
export function currentScenes<B extends SceneBlock>(state: SceneState<B>): PresetScene[] {
  return state.scenes.map((scene, i) =>
    i === state.activeScene ? { ...scene, blocks: settingsById(state.blocks) } : scene,
  )
}

export function sceneSettings<B extends SceneBlock>(
  state: SceneState<B>,
  scene: number,
  block: B,
): SceneBlockSettings | undefined {
  return scene === state.activeScene ? settingsOf(block) : state.scenes[scene]?.blocks[block.id]
}

/** A scene's settings with the knobs its channel has, for an engine without channels. */
export function soundOf(block: SceneBlock, settings: SceneBlockSettings): SceneBlockSettings {
  if (!block.channels) return settings
  const { params } = currentChannels(block)[usableChannel(block, settings.channel)]!
  return { params, ...(settings.bypass !== undefined && { bypass: settings.bypass }) }
}

/** Replace the scenes and show one of them. */
export function showScenes<B extends SceneBlock>(
  blocks: B[],
  scenes: PresetScene[],
  activeScene: number,
): SceneState<B> {
  const shown = scenes[activeScene]!
  return { blocks: blocks.map((b) => withSettings(b, shown.blocks[b.id])), scenes, activeScene }
}

/** What a block's settings are when nothing says otherwise. */
export function defaultParams(kind: BlockKind, params: EffectParams): EffectParams {
  // Every block has input and output trims, listed in its schema or not.
  const defaults: EffectParams = { input_level: 1, output_level: 1 }
  if (kind === 'reverb') defaults.reverbAlgorithm = 'hall'
  for (const field of getParamSchema(kind, params)) defaults[field.key] = field.defaultValue
  return defaults
}

/**
 * A block's settings to write over another scene's. Every setting is spelled out,
 * because a missing one means "the default" here and "leave it as it is" to the engine.
 */
function completeSettings(block: SceneBlock, settings: SceneBlockSettings): SceneBlockSettings {
  const bypass = settings.bypass ?? false
  if (block.channels) {
    return { params: NO_PARAMS, channel: usableChannel(block, settings.channel), bypass }
  }
  // A scene copied from a rig with channels says nothing about these knobs.
  const from = settings.channel === undefined ? settings.params : block.params
  return { params: { ...ownParams(defaultParams(block.kind, from)), ...ownParams(from) }, bypass }
}

/** A scene to write over another one. */
export function completeScene(scene: PresetScene, blocks: readonly SceneBlock[]): PresetScene {
  return {
    ...scene,
    blocks: Object.fromEntries(
      blocks.map((b) => [b.id, completeSettings(b, scene.blocks[b.id] ?? settingsOf(b))]),
    ),
  }
}

/** Give other scenes the settings, or the channel, a block has now; each keeps its own bypass unless told not to. */
export function copyBlockSettings<B extends SceneBlock>(
  state: SceneState<B>,
  block: B,
  targets: readonly number[],
  withBypass: boolean,
): PresetScene[] {
  const { bypass: current = false, ...own } = completeSettings(block, settingsOf(block))
  return state.scenes.map((scene, i) => {
    if (i === state.activeScene || !targets.includes(i)) return scene
    const bypass = withBypass ? current : (scene.blocks[block.id]?.bypass ?? false)
    return { ...scene, blocks: { ...scene.blocks, [block.id]: { ...own, bypass } } }
  })
}

/** Bypass a block in every scene but the current one. */
export function bypassInOtherScenes<B extends SceneBlock>(
  state: SceneState<B>,
  block: B,
): PresetScene[] {
  return state.scenes.map((scene, i) => {
    if (i === state.activeScene) return scene
    const settings = scene.blocks[block.id] ?? {
      ...settingsOf(block),
      ...(!block.channels && { params: ownParams(block.params) }),
    }
    return { ...scene, blocks: { ...scene.blocks, [block.id]: { ...settings, bypass: true } } }
  })
}

/** The other scenes that have this block switched on. */
export function otherScenesUsing<B extends SceneBlock>(state: SceneState<B>, id: string): number[] {
  return state.scenes.flatMap((scene, i) =>
    i !== state.activeScene && scene.blocks[id] && !scene.blocks[id].bypass ? [i] : [],
  )
}

/**
 * Copy the mute of relays whose interface channel or bus just changed to every
 * scene. A new hardware input starts muted because an outboard loop can feed
 * back, and that has to hold after a scene change too.
 */
export function shareRelayMutes<B extends SceneBlock>(
  before: readonly B[],
  after: readonly B[],
  scenes: PresetScene[],
): PresetScene[] {
  const old = new Map(before.map((b) => [b.id, b]))
  const changed = after.filter((b) => {
    const was = old.get(b.id)
    return (
      was &&
      was !== b &&
      SEND_RETURN_KINDS.has(b.kind) &&
      (was.params[RELAY_HARDWARE_KEY] ?? 0) !== (b.params[RELAY_HARDWARE_KEY] ?? 0)
    )
  })
  if (changed.length === 0) return scenes
  return scenes.map((scene) => {
    const blocks = { ...scene.blocks }
    for (const b of changed) {
      const settings = blocks[b.id] ?? { params: {} }
      const muted = b.params[RELAY_MUTED_KEY] ?? 0
      blocks[b.id] = { ...settings, params: { ...settings.params, [RELAY_MUTED_KEY]: muted } }
    }
    return { ...scene, blocks }
  })
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** Scenes read from a file or the store, made safe to use; undefined when there are none. */
export function readScenes(
  value: unknown,
  blocks: readonly SceneBlock[],
): PresetScene[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  return Array.from({ length: PRESET_SCENE_COUNT }, (_, i) => {
    const raw: Record<string, unknown> = isObject(value[i]) ? value[i] : {}
    const saved = isObject(raw.blocks) ? raw.blocks : {}
    const level = typeof raw.level === 'number' && Number.isFinite(raw.level) ? raw.level : 1
    return {
      name: typeof raw.name === 'string' ? raw.name : '',
      color:
        typeof raw.color === 'string' && Object.hasOwn(SCENE_COLORS, raw.color)
          ? (raw.color as SceneColor)
          : null,
      level: Math.min(MAX_SCENE_LEVEL, Math.max(0, level)),
      blocks: Object.fromEntries(
        blocks.map((b) => {
          const own = Object.hasOwn(saved, b.id) ? saved[b.id] : undefined
          if (!isObject(own) || !(b.channels || isObject(own.params))) return [b.id, settingsOf(b)]
          return [
            b.id,
            {
              ...(b.channels
                ? { params: NO_PARAMS, channel: usableChannel(b, own.channel as number) }
                : { params: own.params as EffectParams }),
              ...(typeof own.bypass === 'boolean' && { bypass: own.bypass }),
            },
          ]
        }),
      ),
    }
  })
}

/** The preset's blocks, each with channels or without as the preset says. */
export function withChannels({
  blocks,
  hasChannels,
}: Pick<Preset, 'blocks' | 'hasChannels'>): Preset['blocks'] {
  return blocks.map((b) => {
    if (hasChannels) return readChannels(startChannels(b))
    if (!b.channels) return b
    const { channel: _channel, channels: _channels, ...rest } = readChannels(b)
    void [_channel, _channels]
    return rest
  })
}

export type PresetWithScenes = Preset & { scenes: PresetScene[]; activeScene: number }

const expanded = new WeakMap<Preset, PresetWithScenes>()

/**
 * The preset with all eight scenes and its blocks showing the active one. One from
 * before scenes gets eight equal scenes. The same preset object always gives the
 * same result, so callers can compare by reference.
 */
export function expandPreset(preset: Preset): PresetWithScenes {
  let result = expanded.get(preset)
  if (!result) {
    const blocks = withChannels(preset)
    const scenes = readScenes(preset.scenes, blocks) ?? createScenes(blocks)
    const active = preset.activeScene ?? 0
    result = {
      ...preset,
      ...showScenes(blocks, scenes, scenes[active] ? active : 0),
    }
    expanded.set(preset, result)
  }
  return result
}
