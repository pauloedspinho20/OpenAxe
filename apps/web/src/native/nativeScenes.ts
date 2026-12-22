/** The native shells' side of preset scenes (issue #712). */
import { SYNTH_CONFIG_FIELDS } from '../effects/synthConfig'
import { unmapStringParam } from '../effects/stringParamMaps'
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { RELAY_MUTED_KEY } from '../engine/blocks/relays'
import { SceneWriter, type SceneTarget } from '../engine/SceneWriter'
import { readScenes } from '../presets/scenes'
import type { PresetScene, SceneBlockSettings } from '../presets/types'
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

  private send(args: { op: string; scene: number } & Record<string, unknown>): void {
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
  setLabel(scene: number, name: string, color: string): void {
    this.send({ op: 'setLabel', scene, name, color })
  }
  writeBlock(
    scene: number,
    blockId: string,
    kind: BlockKind,
    params: EffectParams | null,
    bypass: boolean,
  ): void {
    const writes: SceneCall[] = []
    const block = new NativeBlock(collectingBridge(writes), blockId, kind)
    if (params) block.setParams(params)
    block.setBypass(bypass)
    this.send({ op: 'write', scene, writes })
  }
}

/** Turn scenes on; null when the shell is too old to have them. */
export async function openNativeScenes(bridge: OpenAxeBridge): Promise<SceneWriter | null> {
  const reply = await bridge.scenes({ op: 'enable' }).catch(() => null)
  if (!reply?.ok) return null
  return new SceneWriter(new BridgeScenes(bridge), {
    live: reply.current ?? 0,
    levels: reply.levels ?? [],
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
    const field = SYNTH_CONFIG_FIELDS[key]
    if (!field) continue
    const code = typeof value === 'boolean' ? Number(value) : value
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

/** The scenes in the core's document; undefined for a rig without any. */
export function scenesFromCore(
  state: OpenAxeCoreState,
): { scenes: PresetScene[]; activeScene: number } | undefined {
  if (!state.scenes) return undefined
  const blocks = state.blocks.map((b) => ({ id: b.id, kind: b.kind as BlockKind, params: {} }))
  const scenes = readScenes(
    state.scenes.map((scene, i) => ({
      ...scene,
      blocks: Object.fromEntries(
        state.blocks.map((b) => [
          b.id,
          settingsFromCore(b.kind as BlockKind, b.scenes?.[i] ?? { params: b.params ?? {} }),
        ]),
      ),
    })),
    blocks,
  )
  if (!scenes) return undefined
  const active = state.activeScene ?? 0
  return { scenes, activeScene: scenes[active] ? active : 0 }
}
