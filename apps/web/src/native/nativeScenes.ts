/** The native shells' side of preset scenes (issue #712). */
import { synthConfigFields } from '../effects/synthConfig'
import { unmapStringParam } from '../effects/stringParamMaps'
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { RELAY_MUTED_KEY } from '../engine/blocks/relays'
import { SceneWriter, type SceneTarget } from '../engine/SceneWriter'
import { hasChannelsKind } from '../presets/channels'
import { readScenes } from '../presets/scenes'
import type { PresetScene, SceneBlockSettings } from '../presets/types'
import type { BlockAssets } from '../engine/BlockAssets'
import type { BlockInstance } from '../state/graphStore'
import { NativeBlock } from './NativeBlock'
import type { OpenAxeBridge, OpenAxeCoreScene, OpenAxeCoreState } from './openaxe'

/** The block calls a scene has settings for; the rest is shared by all scenes. */
const SCENE_METHODS = [
  'setParam',
  'setBypass',
  'setBlockTrim',
  'setReverbAlgorithm',
  'setDelayModel',
  'setSynthConfig',
  'setFmPatch',
  'setRelayMuted',
] as const

type SceneCall = { method: string } & Record<string, unknown>

/** A bridge that keeps a block's calls, to go out as one message. */
function collectingBridge(calls: SceneCall[]): OpenAxeBridge {
  const collect = (method: string) => (args: Record<string, unknown>) => {
    calls.push({ method, ...args })
    return Promise.resolve({ ok: true })
  }
  return Object.fromEntries(
    SCENE_METHODS.map((method) => [method, collect(method)]),
  ) as unknown as OpenAxeBridge
}

class BridgeScenes implements SceneTarget {
  private readonly bridge: OpenAxeBridge

  constructor(bridge: OpenAxeBridge) {
    this.bridge = bridge
  }

  private send(args: { op: string } & Record<string, unknown>): void {
    void this.bridge
      .scenes(args)
      .catch((error: unknown) => ({ ok: false, error: String(error) }))
      .then((reply) => {
        if (!reply.ok) console.warn(`[rig] scenes ${args.op}: ${reply.error ?? 'refused'}`)
      })
  }

  recall(scene: number): void {
    this.send({ op: 'recall', scene })
  }
  setLevel(scene: number, level: number): void {
    this.send({ op: 'setLevel', scene, level })
  }
  setLabel(scene: number, name: string): void {
    this.send({ op: 'setLabel', scene, name })
  }
  writeBlock(
    scene: number,
    blockId: string,
    kind: BlockKind,
    params: EffectParams | null,
    bypass: boolean,
    channel?: number,
  ): void {
    const writes: SceneCall[] = []
    const block = new NativeBlock(collectingBridge(writes), blockId, kind)
    if (params) block.setParams(params)
    block.setBypass(bypass)
    const channels = channel === undefined ? undefined : [{ blockId, channel }]
    this.send({ op: 'write', scene, writes, ...(channels && { channels }) })
  }
  selectChannel(blockId: string, channel: number): void {
    this.send({ op: 'selectChannel', blockId, channel })
  }
  writeChannel(blockId: string, kind: BlockKind, channel: number, params: EffectParams): void {
    const writes: SceneCall[] = []
    new NativeBlock(collectingBridge(writes), blockId, kind).setParams(params)
    this.send({ op: 'writeChannel', blockId, channel, writes })
  }
  setChannelLoading(blockId: string, channel: number, loading: boolean): void {
    this.send({ op: 'setChannelLoading', blockId, channel, loading })
  }
  clearChannel(blockId: string, channel: number): void {
    this.send({ op: 'clearChannel', blockId, channel })
  }
}

/**
 * Turn scenes on, with channels if asked and the graph has no scenes yet; null when
 * the shell is too old to have them.
 */
export async function openNativeScenes(
  bridge: OpenAxeBridge,
  channels = false,
): Promise<SceneWriter | null> {
  const reply = await bridge.scenes({ op: 'enable', channels }).catch(() => null)
  if (!reply?.ok) return null
  return new SceneWriter(new BridgeScenes(bridge), {
    live: reply.current ?? 0,
    levels: reply.levels ?? [],
    channels: reply.channels ?? false,
  })
}

/** A writer for the live graph that knows all a staged one was given. */
export function liveSceneWriter(bridge: OpenAxeBridge, staged: SceneWriter): SceneWriter {
  const live = new SceneWriter(new BridgeScenes(bridge))
  live.adopt(staged)
  return live
}

// The reverb knobs that are not a core param of the same name: the inverse of
// AudioEngine::SetReverbControl and ReverbControlSymbols in packages/core/src/engine.cpp.
const REVERB_KNOBS: Record<string, (value: number) => [string, number]> = {
  decay: (seconds) => ['roomSize', ((seconds - 0.1) / (10 - 0.1)) * 0.97],
  high_cut: (hz) => ['damping', (16000 - hz) / (16000 - 1000)],
  in_high_cut: (hz) => ['damping', (16000 - hz) / (16000 - 1000)],
  delay: (ms) => ['predelay', ms],
  early_send: (v) => ['earlySend', v],
  dry_level: (v) => ['dryLevel', v],
  wet_level: (v) => ['wetLevel', v],
}

/** One of the core's scenes of a block, in the terms the app's knobs use. */
export function settingsFromCore(kind: BlockKind, core: OpenAxeCoreScene): SceneBlockSettings {
  const params: Record<string, number | string> = {
    input_level: core.inputTrim ?? 1,
    output_level: core.outputTrim ?? 1,
  }
  for (const [symbol, value] of Object.entries(core.params ?? {})) {
    const knob = kind === 'reverb' && Object.hasOwn(REVERB_KNOBS, symbol) && REVERB_KNOBS[symbol]
    if (knob) {
      const [key, shown] = knob(value)
      params[key] = shown
    } else {
      params[symbol] = unmapStringParam(kind, symbol, value) ?? value
    }
  }
  if (kind === 'reverb' && core.reverbAlgorithm) params.reverbAlgorithm = core.reverbAlgorithm
  if (kind === 'delay' && core.delayModel) params.model = core.delayModel
  if (core.relayMuted !== undefined) params[RELAY_MUTED_KEY] = core.relayMuted ? 1 : 0
  for (const [key, value] of Object.entries(core.synthConfig ?? {})) {
    const field = synthConfigFields(kind)[key]
    if (!field) continue
    const code = typeof value === 'boolean' ? Number(value) : value
    if (!('options' in field)) {
      if (typeof code === 'number') params[key] = code
      continue
    }
    // The core writes 8' as 8, and the 'dynamics' amp source as input (synth_block.cpp).
    const option = field.options.find(
      (o, i) =>
        (o.code ?? i) === code ||
        o.value === code ||
        o.value === `${String(code)}'` ||
        (key === 'ampSource' && o.value === 'dynamics' && code === 'input'),
    )
    if (option) params[key] = option.value
  }
  return { params, ...(core.bypass !== undefined && { bypass: core.bypass }) }
}

const channelIndex = (letter: string | undefined): number =>
  Math.max(0, 'ABCD'.indexOf(letter || 'A'))

type CoreBlock = OpenAxeCoreState['blocks'][number]

/** A block's channels in the core's document, for the store; {} for a block without. */
export function channelsFromCore(b: CoreBlock): Pick<BlockInstance, 'channel' | 'channels'> {
  if (!b.channels || !hasChannelsKind(b.kind as BlockKind)) return {}
  return {
    channel: channelIndex(b.channel),
    channels: b.channels.map(
      (c) => c && { params: settingsFromCore(b.kind as BlockKind, c as OpenAxeCoreScene).params },
    ),
  }
}

/** Which model or IR the block has, in each channel; so that a save keeps them. */
export function assetsFromCore(b: CoreBlock, assets: BlockAssets): void {
  assets.addressed = b.channels !== undefined
  ;(b.channels ?? [b]).forEach((c, i) => {
    if (!c) return
    const { name, path } = c.model ?? c.ir ?? {}
    assets.set(path ? { id: path, name: name || path, state: 'loaded' } : null, i)
  })
}

/** The scenes in the core's document; undefined for a rig without any. */
export function scenesFromCore(
  state: OpenAxeCoreState,
): { scenes: PresetScene[]; activeScene: number } | undefined {
  if (!state.scenes) return undefined
  const blocks = state.blocks.map((b) => ({
    id: b.id,
    kind: b.kind as BlockKind,
    params: {},
    ...channelsFromCore(b),
  }))
  const scenes = readScenes(
    state.scenes.map((scene, i) => ({
      ...scene,
      blocks: Object.fromEntries(
        state.blocks.map((b) => {
          const own = b.scenes?.[i] ?? { params: b.params ?? {} }
          const { params, bypass } = settingsFromCore(b.kind as BlockKind, own)
          const shown = { ...(bypass !== undefined && { bypass }) }
          return [
            b.id,
            b.channels
              ? { params: {}, channel: channelIndex(own.channel), ...shown }
              : { params, ...shown },
          ]
        }),
      ),
    })),
    blocks,
  )
  if (!scenes) return undefined
  const active = state.activeScene ?? 0
  return { scenes, activeScene: scenes[active] ? active : 0 }
}
