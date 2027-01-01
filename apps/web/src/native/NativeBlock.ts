import type { EffectParams } from '../effects/Effect'
import { sendFmPatch } from '../effects/fmPatch'
import { orderedParamEntries } from '../effects/paramOrder'
import { mapStringParam } from '../effects/stringParamMaps'
import { isSynthConfigKey, synthConfigCode } from '../effects/synthConfig'
import type { BlockKind } from '../engine/blocks/Block'
import { BlockAssets } from '../engine/BlockAssets'
import type { BlockSnapshot, PresetBlock } from '../presets/types'
import { isNativeAudioBuffer } from './NativeAudioContext'
import type { OpenAxeBridge } from './openaxe'

/**
 * Base64-encode the IR's bytes for the JSON bridge. Binary can't cross a webview
 * bind, and base64's 33% overhead is far cheaper than a JSON array of numbers -
 * this runs once per IR load, not per buffer.
 */
function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes)
  let binary = ''
  // Chunked so a multi-megabyte IR can't blow the argument limit of String.
  const chunk = 0x8000
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode(...view.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** Coerce an EffectParams value (number | string | boolean) to a float the core expects. */
function toNumber(v: number | string | boolean): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  const n = Number.parseFloat(v)
  return Number.isFinite(n) ? n : 0
}

/**
 * A block facade the native engine exposes to the UI. Satisfies the
 * `PresetBlock` slice (capture/apply, model/IR methods) and `BlockLoadTarget`
 * (Tone3000/asset import) without any AudioNode - the real DSP lives in the
 * C++ core, driven through `window.openAxe`.
 *
 * The per-block Input/Output knobs are routed to the core's own I/O trims
 * (`setBlockTrim`), not to params - see setParams.
 *
 * Limitations (documented, issue #15 M3):
 * - IR/Cab blocks convolve for real now (dsp/convolver.cpp): loadIR forwards the
 *   file's bytes to the core, which decodes and resamples them
 *   (openaxe_load_ir_wav).
 * - Params apply by core param *symbol*. Issue #51's shared schema
 *   (packages/core/param_schema.json, generating both the C++ .inc fragments
 *   and this app's paramSchema.ts, checked by paramSchema.coreDrift.test.ts)
 *   keeps every plain-symbol effect kind's web keys identical to the core's
 *   table - covered end-to-end (bridge resolution, not just static schema
 *   equality) by TestSymbolMappedParamRoundTripAllEffectKinds in
 *   apps/desktop/tests/bridge_test.cpp. Kinds that don't map 1:1 route
 *   through their own dedicated bridge call instead of setParam: reverb
 *   knobs (openaxe_set_reverb_control), reverbAlgorithm/model (delay)
 *   string selects (setReverbAlgorithm/setDelayModel), and the
 *   input_level/output_level I/O trims above (setBlockTrim, which collide in
 *   name but not meaning with the Amp family's core dBu-calibration params
 *   of the same symbol). slimSize/irMix are camelCase aliases resolved by
 *   the bridge (CoreSymbolAliasFor). A key that reaches setParam and still
 *   finds no matching symbol (a typo, or a new UI field added without its
 *   core counterpart) is a genuine gap, not one of the above - the bridge
 *   rejects it and this class surfaces that as a one-time console warning
 *   per block+key (see setParams) rather than silently dropping it (issue
 *   #41).
 */
export class NativeBlock implements PresetBlock {
  readonly kind: BlockKind
  private readonly bridge: OpenAxeBridge
  private readonly id: string
  private params: EffectParams = {}
  /** Whether the core is known to have `params`. */
  private sent = false
  private bypassed = false
  assets = new BlockAssets()
  private readonly unmappedParamsWarned = new Set<string>()

  constructor(bridge: OpenAxeBridge, id: string, kind: BlockKind) {
    this.bridge = bridge
    this.id = id
    this.kind = kind
  }

  getParams(): EffectParams {
    return { ...this.params }
  }

  setParams(params: EffectParams): void {
    // Slim size is intentionally not per-block adjustable in the inspector
    // (paramSchema hides the knob); slimmable models always run at max
    // quality (1). Drop any persisted slim_size/slimSize keys, mirroring
    // RigBlock - re-sending them on every knob move hits the desktop bridge's
    // suspend-handshake path (Tier 2) even when unchanged.
    const { slim_size: _slimSnake, slimSize: _slimCamel, ...rest } = params
    void _slimSnake
    void _slimCamel
    const prev = this.params
    const known = this.sent
    this.params = rest
    this.sent = true

    // bindGraphRig replays each block's FULL stored params object on every
    // reconcile (i.e. every knob move anywhere), so only forward the keys that
    // actually changed. Sending the whole object each time made the bridge
    // re-apply structural selectors (reverb algorithm, delay model) on every
    // move - each of which runs the suspend handshake even though the core
    // no-ops the unchanged value - and that suspend produced an audible
    // dropout/crack on desktop (the web worklet path never suspends).
    // The Input/Output knobs are block I/O trims, not DSP params. They must
    // not go through setParam: the core's `input_level`/`output_level` params
    // exist only on the Amp family and hold the loaded model's dBu
    // calibration, so forwarding a 0..1.5 gain there recalibrated the amp
    // (and 0, meaning silence in the UI, read as "0 dBu" = unity) while every
    // other block kind just rejected the symbol.
    const input = params.input_level
    const output = params.output_level
    if (
      (typeof input === 'number' && input !== prev.input_level) ||
      (typeof output === 'number' && output !== prev.output_level)
    ) {
      void this.bridge.setBlockTrim({
        blockId: this.id,
        ...(typeof input === 'number' ? { input } : {}),
        ...(typeof output === 'number' ? { output } : {}),
      })
    }

    if (this.kind === 'fm-synth') {
      const blockId = this.id
      sendFmPatch(known ? prev : null, rest, {
        patch: (patch) => void this.bridge.setFmPatch({ blockId, ...patch }),
        field: (field, value) => void this.bridge.setSynthConfig({ blockId, field, value }),
        param: (key, value) => void this.bridge.setParam({ blockId, key, value }),
      })
      return
    }

    // Switching the reverb algorithm or the delay model resets the params in the
    // core, so values that did not change here still have to be sent again.
    const switched = (key: string, initial: string) =>
      rest[key] !== undefined && rest[key] !== (prev[key] ?? initial)
    const reseeded =
      switched('reverbAlgorithm', 'hall') || (this.kind === 'delay' && switched('model', 'digital'))

    for (const [key, value] of orderedParamEntries(rest)) {
      if (key === 'input_level' || key === 'output_level') continue
      // Forward only genuinely changed values (see above). Strict equality is
      // right: the UI sends the same shape (number | string) on every pass, so
      // an unchanged knob never differs here.
      if (prev[key] === value && !reseeded) continue
      // The reverb algorithm and delay model are string selects with no core
      // symbol - they must go through their dedicated bridge calls
      // (openaxe_set_reverb_algorithm / openaxe_set_delay_model), not
      // setParam, which would reject the key and silently drop the knob.
      // UI-only; effects/tempoSync.ts turns it into the block's time/rate.
      if (key === 'tempoSync') continue
      // Send/Return relay link (#566) - routing, not a DSP param. The
      // Return's display index is UI-only.
      if (key === 'relayIndex') continue
      if (key === 'relayLink') {
        if (typeof value === 'number')
          void this.bridge.setRelayLink({ blockId: this.id, link: value })
        continue
      }
      if (key === 'relayHardware') {
        if (typeof value === 'number')
          void this.bridge.setRelayHardware({ blockId: this.id, code: value })
        continue
      }
      if (key === 'relayMuted') {
        void this.bridge.setRelayMuted({ blockId: this.id, muted: value === true || value === 1 })
        continue
      }
      if (key === 'relayCompensationMs') {
        if (typeof value === 'number')
          void this.bridge.setRelayCompensation({ blockId: this.id, ms: value })
        continue
      }
      // UI-only: the last measured round trip, shown on the block.
      if (key === 'relayLatencyMs') continue
      if (key === 'reverbAlgorithm' && typeof value === 'string') {
        void this.bridge.setReverbAlgorithm({ blockId: this.id, algorithm: value })
        continue
      }
      // The synth's selectors are its structured config (#595, synthConfig.ts).
      if (isSynthConfigKey(this.kind, key)) {
        const mapped = synthConfigCode(this.kind, key, value)
        if (mapped)
          void this.bridge.setSynthConfig({
            blockId: this.id,
            field: mapped.field,
            value: mapped.code,
          })
        continue
      }
      if (key === 'model' && typeof value === 'string') {
        void this.bridge.setDelayModel({ blockId: this.id, model: value })
        continue
      }
      // Character/shape and the Phase-2 select params are string selects
      // backed by numeric core params; map the UI string to the core numeric
      // before sending (shared map module, so web + desktop can't drift).
      let mappedValue: string | number | boolean = value
      if (typeof value === 'string') {
        const mapped = mapStringParam(this.kind, key, value)
        if (mapped !== undefined) {
          mappedValue = mapped
        } else {
          // Not an enum select: forward numeric strings, skip everything else
          // (a silent 0 would be misread by the core as the first enum).
          const n = Number.parseFloat(value)
          if (!Number.isFinite(n)) continue
          mappedValue = n
        }
      }
      void this.bridge
        .setParam({ blockId: this.id, key, value: toNumber(mappedValue) })
        .then((result) => {
          if (result.ok || this.unmappedParamsWarned.has(key)) return
          // The core rejected this symbol - the knob change never reached the
          // DSP. Warn once per key (a knob drag fires this constantly) so the
          // gap is visible instead of a silent no-op (issue #41).
          this.unmappedParamsWarned.add(key)
          console.warn(
            `[native] "${key}" on ${this.kind} block ${this.id} has no matching core param - ` +
              `the knob has no audible effect on desktop.${result.error ? ` (${result.error})` : ''}`,
          )
        })
    }
  }

  isBypassed(): boolean {
    return this.bypassed
  }

  setBypass(bypassed: boolean): void {
    this.bypassed = bypassed
    void this.bridge.setBypass({ blockId: this.id, bypassed })
  }

  getLoadedModel(): { id: string; name: string } | null {
    return this.kind === 'cab' ? null : this.assets.loaded()
  }

  /** What a load or unload says besides the block: the channel, and how to refer to the asset. */
  private address(channel: number, info?: { id: string; name: string }) {
    const target = this.assets.target(channel)
    return {
      ...(target !== undefined && { channel: target }),
      ...(info && { name: info.name, path: info.id }),
    }
  }

  async loadModel(
    json: string,
    slimSize: number | undefined,
    info: { id: string; name: string },
    channel = this.assets.channel,
  ): Promise<void> {
    const result = await this.bridge.loadModelJson({
      blockId: this.id,
      json,
      ...this.address(channel, info),
    })
    if (!result.ok) {
      throw new Error(result.error ?? `loadModel failed (result ${result.result})`)
    }
    this.assets.set(info ? { ...info, state: 'loaded' } : null, channel)
    if (slimSize !== undefined) {
      // Best-effort quality setting; ignored if the model isn't slimmable.
      void this.bridge.setParam({ blockId: this.id, key: 'slim_size', value: slimSize })
    }
  }

  /** Re-slim the loaded model. The bridge pauses audio for it, so not without one. */
  async setModelSlimSize(slimSize: number): Promise<void> {
    if (!this.getLoadedModel()) return
    // Refused if the model isn't slimmable, which is fine.
    await this.bridge.setParam({ blockId: this.id, key: 'slim_size', value: slimSize })
  }

  async unloadModel(channel = this.assets.channel): Promise<void> {
    await this.bridge.unloadModel({ blockId: this.id, ...this.address(channel) })
    this.assets.set(null, channel)
  }

  getLoadedIr(): { id: string; name: string } | null {
    return this.kind === 'cab' ? this.assets.loaded() : null
  }

  /**
   * Install a cab IR. The buffer carries the file's raw bytes rather than decoded
   * samples (see NativeAudioBuffer) because nothing on this path can decode
   * audio - the core does it, along with resampling to the stream's rate.
   */
  async loadIR(
    buffer: AudioBuffer,
    mix?: number,
    info?: { id: string; name: string },
    channel = this.assets.channel,
  ): Promise<boolean> {
    if (!isNativeAudioBuffer(buffer)) {
      console.warn('[native] loadIR was given a decoded AudioBuffer with no file bytes; ignoring')
      return false
    }
    const asset = info ? ({ ...info, state: 'loaded' } as const) : null
    this.assets.set(asset, channel)
    if (typeof mix === 'number') {
      this.params = { ...this.params, irMix: mix }
      void this.bridge.setParam({ blockId: this.id, key: 'irMix', value: mix })
    }
    const result = await this.bridge.loadIrWav({
      blockId: this.id,
      wavBase64: toBase64(buffer.nativeFileBytes),
      ...this.address(channel, info),
    })
    if (result.ok) return true
    if (this.assets.get(channel) === asset) this.assets.set(null, channel)
    console.warn(
      `[native] the core could not load this impulse response${result.error ? `: ${result.error}` : ''}`,
    )
    return false
  }

  clearIR(channel = this.assets.channel): void {
    this.assets.set(null, channel)
    void this.bridge.unloadIr({ blockId: this.id, ...this.address(channel) })
  }

  /**
   * Cache transfer for NativeGraphRig.adoptStage (issue #367): snapshot
   * carries the already-live values, restore replays them onto a fresh live
   * facade WITHOUT touching the bridge (the commit already made them live).
   */
  snapshotBlockState(): BlockSnapshot {
    return { params: { ...this.params }, bypassed: this.bypassed, assets: this.assets.clone() }
  }

  restoreBlockState(snapshot: BlockSnapshot): void {
    this.params = { ...snapshot.params }
    this.sent = true
    this.bypassed = snapshot.bypassed
    this.assets = snapshot.assets.clone()
  }
}
