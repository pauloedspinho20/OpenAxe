import { useEffect, useRef, useState } from 'react'
import { ButtonGroup, HardwareButton, InputField, Select, toast } from '@openaxe/ui'

import { putCachedAsset } from '../engine/assetCache'
import type { GraphRig } from '../engine/GraphRig'
import { bumpAfterLoad } from '../state/engineVersion'
import { useGraphStore } from '../state/graphStore'
import { useSettingsStore } from '../state/settingsStore'
import { STORE_LIBRARY } from '../storage/db'
import { kvPut } from '../storage/kv'
import { TONE2VEC_MIN_SECONDS } from '../tone3000/audioPrep'
import { useTone3000Browser } from '../tone3000/browserStore'
import { isTone3000Configured } from '../tone3000/config'
import { Tone3000Library, type Tone3000LibraryEntry } from '../tone3000/library'
import type { Gear } from '../tone3000/types'
import { useCaptureStore } from './captureStore'
import type { NamGearType, NamToneType } from './trainer/namSerializer'
import styles from './CaptureView.module.css'

const AMP_FAMILY_KINDS = new Set(['amp', 'amp-cab', 'pedal', 'outboard'])

function captureGearToTone3000Gear(gearType: NamGearType): Gear {
  if (gearType === 'amp_cab' || gearType === 'amp_pedal_cab') return 'amp-cab'
  if (gearType === 'pedal') return 'pedal'
  if (gearType === 'studio') return 'outboard'
  return 'amp'
}

function slugifyFilename(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'openaxe-capture'
  )
}

export interface AuditionSavePanelProps {
  rig: GraphRig | null
  context: AudioContext | null
  onSwitchToRig: () => void
}

export function AuditionSavePanel({ rig, context, onSwitchToRig }: AuditionSavePanelProps) {
  const inputWav = useCaptureStore((s) => s.inputWav)
  const outputWav = useCaptureStore((s) => s.outputWav)
  const trainingStatus = useCaptureStore((s) => s.trainingStatus)
  const namJson = useCaptureStore((s) => s.namJson)
  const validationTarget = useCaptureStore((s) => s.validationTarget)
  const validationPred = useCaptureStore((s) => s.validationPred)
  const trainedSampleRate = useCaptureStore((s) => s.trainedSampleRate)
  const metadata = useCaptureStore((s) => s.metadata)
  const savedAssetId = useCaptureStore((s) => s.savedAssetId)
  const updateMetadata = useCaptureStore((s) => s.updateMetadata)
  const setSavedAssetId = useCaptureStore((s) => s.setSavedAssetId)

  const [abSource, setAbSource] = useState<'target' | 'nam'>('nam')
  const [playing, setPlaying] = useState(false)
  const [busySave, setBusySave] = useState(false)

  const localCtxRef = useRef<AudioContext | null>(null)
  const playbackRef = useRef<{
    srcA: AudioBufferSourceNode
    srcB: AudioBufferSourceNode
    gainA: GainNode
    gainB: GainNode
  } | null>(null)

  const stopPlayback = () => {
    const active = playbackRef.current
    if (active) {
      try {
        active.srcA.stop()
      } catch {
        // already stopped
      }
      try {
        active.srcB.stop()
      } catch {
        // already stopped
      }
      active.srcA.disconnect()
      active.srcB.disconnect()
      active.gainA.disconnect()
      active.gainB.disconnect()
      playbackRef.current = null
    }
    setPlaying(false)
  }

  useEffect(() => {
    return () => {
      stopPlayback()
      if (localCtxRef.current) {
        void localCtxRef.current.close()
        localCtxRef.current = null
      }
    }
  }, [])

  // Stop if a new training starts or finishes
  useEffect(() => {
    if (trainingStatus === 'training') {
      stopPlayback()
    }
  }, [trainingStatus])

  // Instant A/B crossfade
  useEffect(() => {
    const active = playbackRef.current
    if (!active) return
    active.gainA.gain.value = abSource === 'target' ? 1 : 0
    active.gainB.gain.value = abSource === 'nam' ? 1 : 0
  }, [abSource])

  const handleTogglePlay = async () => {
    if (playing) {
      stopPlayback()
      return
    }
    if (!validationTarget || !validationPred || validationTarget.length === 0) return

    const AudioCtx = window.AudioContext
    if (typeof AudioCtx !== 'function') {
      toast.error('Web Audio playback is unavailable in this environment')
      return
    }

    let ctx = context
    if (!ctx) {
      if (!localCtxRef.current) {
        localCtxRef.current = new AudioCtx({ sampleRate: trainedSampleRate })
      }
      ctx = localCtxRef.current
    }
    if (ctx.state === 'suspended') {
      await ctx.resume()
    }

    const bufA = ctx.createBuffer(1, validationTarget.length, trainedSampleRate)
    bufA.getChannelData(0).set(validationTarget)
    const bufB = ctx.createBuffer(1, validationPred.length, trainedSampleRate)
    bufB.getChannelData(0).set(validationPred)

    const srcA = ctx.createBufferSource()
    srcA.buffer = bufA
    srcA.loop = true
    const srcB = ctx.createBufferSource()
    srcB.buffer = bufB
    srcB.loop = true

    const gainA = ctx.createGain()
    const gainB = ctx.createGain()
    gainA.gain.value = abSource === 'target' ? 1 : 0
    gainB.gain.value = abSource === 'nam' ? 1 : 0

    srcA.connect(gainA).connect(ctx.destination)
    srcB.connect(gainB).connect(ctx.destination)

    const when = ctx.currentTime + 0.02
    srcA.start(when)
    srcB.start(when)

    playbackRef.current = { srcA, srcB, gainA, gainB }
    setPlaying(true)
  }

  const handleSaveToLibrary = async (): Promise<string | null> => {
    if (!namJson) return null
    setBusySave(true)
    try {
      const id = savedAssetId ?? `capture-${Date.now()}`
      const blob = new Blob([namJson], { type: 'application/json' })
      await putCachedAsset(id, blob)

      const entry: Tone3000LibraryEntry = {
        id,
        kind: 'model',
        name: metadata.name.trim() || 'OpenAxe Capture',
        creator: metadata.modeledBy.trim() || 'OpenAxe User',
        sourceUrl: '',
        toneTitle: `${metadata.gearMake} ${metadata.gearModel}`.trim() || null,
        imageUrl: null,
        importedAt: Date.now(),
        tone: null,
        model: null,
      }
      await kvPut(STORE_LIBRARY, entry)
      await Tone3000Library.refresh()
      setSavedAssetId(id)
      toast.success(`Saved "${entry.name}" to your local library`)
      return id
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save model to library')
      return null
    } finally {
      setBusySave(false)
    }
  }

  const handleLoadIntoRig = async () => {
    if (!namJson) return
    if (!rig) {
      toast.info('Power on the audio engine first to load this capture into the rig')
      return
    }
    const blocks = useGraphStore.getState().blocks
    const targetBlock = blocks.find((b) => AMP_FAMILY_KINDS.has(b.kind))
    if (!targetBlock) {
      toast.info('Add an Amp, Amp+Cab, Pedal, or Outboard block on the RIG view first')
      return
    }
    const liveBlock = rig.getBlock(targetBlock.id)
    if (!liveBlock?.loadModel) {
      toast.error('Target rig block is not ready yet')
      return
    }
    const id = savedAssetId ?? `capture-${Date.now()}`
    const name = metadata.name.trim() || 'OpenAxe Capture'
    try {
      await bumpAfterLoad(
        liveBlock.loadModel(namJson, useSettingsStore.getState().namQuality, {
          id,
          name,
        }),
      )
      await Tone3000Library.notifyLoaded()
      toast.success(`Loaded "${name}" into ${targetBlock.kind.toUpperCase()}`, {
        action: { label: 'Open RIG', onClick: onSwitchToRig },
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load capture into rig')
    }
  }

  const handleDownloadNam = () => {
    if (!namJson) return
    const blob = new Blob([namJson], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${slugifyFilename(metadata.name)}.nam`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  const handleFindSimilarOnTone3000 = () => {
    if (!outputWav || outputWav.durationSec < TONE2VEC_MIN_SECONDS) return
    const targetGear = captureGearToTone3000Gear(metadata.gearType)
    const targetBlock = useGraphStore.getState().blocks.find((b) => AMP_FAMILY_KINDS.has(b.kind))
    const clipName = metadata.name.trim() ? `${slugifyFilename(metadata.name)}.wav` : outputWav.name
    useTone3000Browser.getState().openAudioSearch(
      {
        name: clipName,
        audio: {
          samples: outputWav.samples,
          sampleRate: outputWav.sampleRate,
          durationSec: outputWav.durationSec,
        },
        ...(inputWav
          ? {
              di: {
                samples: inputWav.samples,
                sampleRate: inputWav.sampleRate,
                durationSec: inputWav.durationSec,
              },
            }
          : {}),
      },
      targetBlock ? { blockId: targetBlock.id, slot: 'model', gear: targetGear } : targetGear,
    )
  }

  const hasModel = Boolean(namJson)
  const canMatchSimilar =
    isTone3000Configured() && Boolean(outputWav && outputWav.durationSec >= TONE2VEC_MIN_SECONDS)

  return (
    <section className={styles.card} aria-label="Audition & Export">
      <div className={styles.cardHeader}>
        <h2 className={styles.cardTitle}>4. Audition, Metadata & Save</h2>
        <div className={styles.actionsRow}>
          <ButtonGroup
            mode="radiogroup"
            label="A/B Audition Source"
            size="small"
            value={abSource}
            onChange={(v) => setAbSource(v as 'target' | 'nam')}
            items={[
              { value: 'target', label: 'A: Hardware' },
              { value: 'nam', label: 'B: Trained NAM' },
            ]}
          />
          <HardwareButton
            label={playing ? 'Stop A/B' : 'Play A/B'}
            size="small"
            active={playing}
            tone="on"
            disabled={!hasModel}
            onClick={() => void handleTogglePlay()}
          />
        </div>
      </div>

      <p className={styles.cardHint}>
        Compare the recorded hardware validation clip against your trained `.nam` model, then save
        to your library or load directly into the active rig.
      </p>

      <div className={styles.formGrid}>
        <InputField
          label="Model Name"
          type="text"
          value={metadata.name}
          onChange={(e) => updateMetadata({ name: e.target.value })}
        />

        <InputField
          label="Modeled By"
          type="text"
          value={metadata.modeledBy}
          onChange={(e) => updateMetadata({ modeledBy: e.target.value })}
        />

        <InputField
          label="Gear Make"
          type="text"
          placeholder="e.g. Marshall"
          value={metadata.gearMake}
          onChange={(e) => updateMetadata({ gearMake: e.target.value })}
        />

        <InputField
          label="Gear Model"
          type="text"
          placeholder="e.g. JCM800 2203"
          value={metadata.gearModel}
          onChange={(e) => updateMetadata({ gearModel: e.target.value })}
        />

        <Select
          label="Gear Type"
          value={metadata.gearType}
          onChange={(e) => updateMetadata({ gearType: e.target.value as NamGearType })}
        >
          <option value="amp">Amp (Head / Direct)</option>
          <option value="amp_cab">Amp + Cab</option>
          <option value="pedal">Pedal</option>
          <option value="pedal_amp">Pedal + Amp</option>
          <option value="amp_pedal_cab">Amp + Pedal + Cab</option>
          <option value="preamp">Preamp</option>
          <option value="studio">Studio / Outboard</option>
        </Select>

        <Select
          label="Tone Type"
          value={metadata.toneType}
          onChange={(e) => updateMetadata({ toneType: e.target.value as NamToneType })}
        >
          <option value="clean">Clean</option>
          <option value="crunch">Crunch</option>
          <option value="overdrive">Overdrive</option>
          <option value="hi_gain">High Gain</option>
          <option value="fuzz">Fuzz</option>
        </Select>

        <DbuField
          label="Send Level (dBu)"
          title="The level of the reamp send (the DI going into the gear) that reaches 0 dBFS. Players use it to calibrate input gain; leave empty if unknown."
          value={metadata.inputLevelDbu ?? null}
          onChange={(v) => updateMetadata({ inputLevelDbu: v })}
        />
        <DbuField
          label="Return Level (dBu)"
          title="The level at the gear's output (into your interface) that reads 0 dBFS. Leave empty if unknown."
          value={metadata.outputLevelDbu ?? null}
          onChange={(v) => updateMetadata({ outputLevelDbu: v })}
        />
      </div>

      <div className={styles.actionsRow}>
        <HardwareButton
          label="Load into Rig"
          variant="accent"
          size="medium"
          disabled={!hasModel}
          onClick={() => void handleLoadIntoRig()}
        />
        <HardwareButton
          label={busySave ? 'Saving' : savedAssetId ? 'Saved to Library' : 'Save to Library'}
          size="medium"
          active={Boolean(savedAssetId)}
          tone="on"
          disabled={!hasModel || busySave}
          onClick={() => void handleSaveToLibrary()}
        />
        <HardwareButton
          label="Download .nam"
          size="medium"
          disabled={!hasModel}
          onClick={handleDownloadNam}
        />
        {canMatchSimilar && (
          <HardwareButton
            label="Find Similar on TONE3000"
            size="medium"
            title="Search TONE3000 for similar NAM A2 captures using your recorded capture audio (and DI track)"
            onClick={handleFindSimilarOnTone3000}
          />
        )}
      </div>

      {hasModel && (
        <p className={styles.cardHint}>
          Want to share this capture with the community? Download the `.nam` file above and upload
          it on{' '}
          <a
            href="https://www.tone3000.com"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: 'var(--accent)' }}
          >
            Tone3000
          </a>{' '}
          (direct in-app publishing tracked in #84).
        </p>
      )}
    </section>
  )
}

/**
 * An optional dBu calibration figure (NAM metadata `input_level_dbu` /
 * `output_level_dbu`): empty means unknown. Keeps its own text so a partial
 * entry such as "-" or "12." can be typed.
 */
function DbuField({
  label,
  title,
  value,
  onChange,
}: {
  label: string
  title: string
  value: number | null
  onChange: (value: number | null) => void
}) {
  const [text, setText] = useState(value == null ? '' : String(value))
  const parsed = text.trim() === '' ? null : Number(text)
  // Follow outside changes (a reset, a new capture) without clobbering what is
  // being typed: adjust state during render, as React recommends over an effect.
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    if (parsed !== value) setText(value == null ? '' : String(value))
  }
  const invalid = parsed != null && !Number.isFinite(parsed)
  return (
    <InputField
      label={label}
      title={title}
      type="text"
      inputMode="decimal"
      placeholder="e.g. 12.2"
      aria-invalid={invalid || undefined}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        const next = e.target.value.trim() === '' ? null : Number(e.target.value)
        if (next == null || Number.isFinite(next)) onChange(next)
      }}
    />
  )
}
