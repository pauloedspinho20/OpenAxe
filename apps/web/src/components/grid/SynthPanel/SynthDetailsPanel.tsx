import type { MouseEvent } from 'react'
import { HardwareSwitch, Select, type ContextMenuAnchor } from '@openaxe/ui'
import type { ParamFieldSchema } from '../../../effects/paramSchema'
import type { GraphRig } from '../../../engine/GraphRig'
import type { EffectParams } from '../../../engine/blocks/Block'
import type { PresetBlock } from '../../../presets/types'
import { actionKey } from '../../../midi/actions'
import { ParamKnobField } from '../../global/ParamKnobField/ParamKnobField'
import { BlockMonitorControls } from '../BlockMonitorControls/BlockMonitorControls'
import { SynthPanel } from './SynthPanel'
import styles from './SynthDetailsPanel.module.css'

type KnobField = Extract<ParamFieldSchema, { control: 'knob' }>
type SelectField = Extract<ParamFieldSchema, { control: 'select' }>

export interface SynthDetailsPanelProps {
  open: boolean
  blockId: string | null
  block: PresetBlock | null
  rig: GraphRig | null
  label: string
  schema: readonly ParamFieldSchema[]
  values: EffectParams
  setParam: (key: string, value: number | string) => void
  learningKey: string | undefined
  onOpenMidiMenu: (field: ParamFieldSchema) => (e: MouseEvent) => void
  /** For the knobs, which are memos: keep it the same between renders. */
  onOpenKnobMidiMenu: (field: ParamFieldSchema, anchor: ContextMenuAnchor) => void
}

/**
 * Dedicated signal-flow console layout for the Synth Details Dialog (#596).
 *
 * Replaces the generic flat group dump with three hardware-inspired tiers:
 *  1. Pitch Tracking & Note Source  |  Play (Voice, Tuning & MIDI)
 *  2. Oscillators (3 channel rows)  -> Mixer -> 24 dB Ladder Filter
 *  3. Contours (Filter + Loudness)  |  Modulation  |  Output & Monitor
 */
export function SynthDetailsPanel({
  open,
  blockId,
  block,
  rig,
  label,
  schema,
  values,
  setParam,
  learningKey,
  onOpenMidiMenu,
  onOpenKnobMidiMenu,
}: SynthDetailsPanelProps) {
  const byKey = new Map<string, ParamFieldSchema>()
  for (const f of schema) byKey.set(f.key, f)

  const getKnob = (key: string): KnobField | undefined => {
    const f = byKey.get(key)
    return f?.control === 'knob' ? f : undefined
  }

  const getSelect = (key: string): SelectField | undefined => {
    const f = byKey.get(key)
    return f?.control === 'select' ? f : undefined
  }

  const source = typeof values.source === 'string' ? values.source : 'pitch'
  const trackingActive = source !== 'midi'
  const midiActive = source !== 'pitch'
  const osc3IsLfo = values.osc3Range === 'lo'

  const isHighlighted = (key: string) =>
    blockId !== null && learningKey === actionKey({ kind: 'param', blockId, paramKey: key })

  const renderKnob = (key: string, size = 46, labelOverride?: string) => {
    const field = getKnob(key)
    if (!field) return null
    const current =
      typeof values[field.key] === 'number' ? (values[field.key] as number) : field.defaultValue
    return (
      <div key={field.key} className={styles.knobCell}>
        <ParamKnobField
          field={field}
          value={current}
          size={size}
          label={labelOverride}
          highlighted={isHighlighted(field.key)}
          setParam={setParam}
          onOpenMidiMenu={blockId ? onOpenKnobMidiMenu : undefined}
        />
      </div>
    )
  }

  const renderSwitch = (key: string, labelOverride?: string) => {
    const field = getKnob(key)
    if (!field) return null
    const current =
      typeof values[field.key] === 'number' ? (values[field.key] as number) : field.defaultValue
    const checked = current >= 0.5
    return (
      <div
        key={field.key}
        className={`${styles.switchCell} ${isHighlighted(field.key) ? styles.switchHighlighted : ''}`}
        title={field.description}
        {...(blockId ? { onContextMenu: onOpenMidiMenu(field) } : {})}
      >
        <HardwareSwitch
          label={labelOverride ?? field.label}
          checked={checked}
          onChange={(next) => setParam(field.key, next ? 1 : 0)}
        />
      </div>
    )
  }

  const renderSelect = (key: string, opts?: { caption?: string; compact?: boolean }) => {
    const field = getSelect(key)
    if (!field) return null
    const current =
      typeof values[field.key] === 'string' ? (values[field.key] as string) : field.defaultValue
    return (
      <div
        key={field.key}
        className={opts?.compact ? styles.selectCellCompact : styles.selectCell}
        title={field.description}
      >
        <Select
          value={current}
          aria-label={field.label}
          onChange={(e) => setParam(field.key, e.target.value)}
        >
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
        <span className={`label ${styles.selectCaption}`} aria-hidden="true">
          {opts?.caption ?? field.label}
        </span>
      </div>
    )
  }

  return (
    <div className={styles.console} data-tour="synth-console">
      {/* ── Tier 1: Note Source & Pitch Tracker  |  Play (Voice & MIDI) ──── */}
      <div className={styles.tierTwoCol} data-tour="synth-tracking">
        <section className={styles.card} aria-labelledby="synth-sec-tracking">
          <div className={styles.cardHeader}>
            <h3 id="synth-sec-tracking" className={styles.cardTitle}>
              Pitch Tracking
            </h3>
            <span className={styles.modeBadge}>
              {trackingActive ? 'Audio-to-MIDI active' : 'Bypassed in MIDI-only mode'}
            </span>
          </div>

          <div className={styles.controlRow}>
            {renderSelect('source')}
            <div
              className={`${styles.controlRow} ${!trackingActive ? styles.dimmed : ''}`}
              style={{ flex: '2 1 240px' }}
            >
              {renderSelect('trackProfile')}
              {renderSelect('pitchMode')}
              {renderKnob('tracking_sens', 44)}
            </div>
          </div>

          {rig && blockId && (
            <div className={!trackingActive ? styles.dimmed : undefined}>
              <SynthPanel active={open} blockId={blockId} rig={rig} />
            </div>
          )}
        </section>

        <section className={styles.card} aria-labelledby="synth-sec-play">
          <div className={styles.cardHeader}>
            <h3 id="synth-sec-play" className={styles.cardTitle}>
              Play
            </h3>
            <span className={styles.modeBadge}>Voice &amp; Performance</span>
          </div>

          <div className={styles.subSection}>
            <div className={styles.controlRow}>
              {renderSelect('octave')}
              {renderSelect('trigger')}
              {renderSelect('ampSource')}
              {renderKnob('glide', 44)}
              {renderKnob('velocity', 44)}
            </div>
          </div>

          <div className={`${styles.subSection} ${!midiActive ? styles.dimmed : ''}`}>
            <div className={styles.subHeader}>
              <span className={styles.subTitle}>MIDI Input</span>
              {!midiActive && <span className={styles.modeBadge}>Inactive in Pitch-only mode</span>}
            </div>
            <div className={styles.controlRow}>
              {renderSelect('midiChannel')}
              {renderSelect('keyPriority')}
              {renderKnob('bend_range', 44)}
            </div>
          </div>
        </section>
      </div>

      {/* ── Tier 2: Oscillators -> Mixer -> 24 dB Ladder Filter ──────────── */}
      <div className={styles.tierSoundEngine} data-tour="synth-sound-engine">
        <section className={styles.card} aria-labelledby="synth-sec-osc">
          <div className={styles.cardHeader}>
            <h3 id="synth-sec-osc" className={styles.cardTitle}>
              Oscillators
            </h3>
            <span className={styles.modeBadge}>3 Band-Limited VCOs</span>
          </div>

          <div className={styles.oscBank}>
            <div className={styles.oscStrip}>
              <div className={styles.oscBadge}>
                <span className={styles.oscName}>OSC 1</span>
                <span className={styles.oscRole}>Master</span>
              </div>
              {renderSelect('osc1Range', { caption: 'Range', compact: true })}
              {renderSelect('osc1Wave', { caption: 'Wave' })}
              <div className={styles.oscRefCell} title="Oscillator 1 sets the reference pitch.">
                <span className={styles.oscRefValue}>0.00st</span>
                <span className={`label ${styles.selectCaption}`}>Reference</span>
              </div>
            </div>

            <div className={styles.oscStrip}>
              <div className={styles.oscBadge}>
                <span className={styles.oscName}>OSC 2</span>
                <span className={styles.oscRole}>Voice</span>
              </div>
              {renderSelect('osc2Range', { caption: 'Range', compact: true })}
              {renderSelect('osc2Wave', { caption: 'Wave' })}
              {renderKnob('osc2_detune', 40)}
            </div>

            <div className={styles.oscStrip}>
              <div className={styles.oscBadge}>
                <span className={styles.oscName}>OSC 3</span>
                <span className={styles.oscRole}>{osc3IsLfo ? 'LFO' : 'Sub / Mod'}</span>
              </div>
              {renderSelect('osc3Range', { caption: 'Range', compact: true })}
              {renderSelect('osc3Wave', { caption: 'Wave' })}
              {renderKnob('osc3_detune', 40)}
            </div>
          </div>

          <div className={styles.oscFooter}>
            {renderSelect('osc3KeyTrack')}
            {renderKnob('tune', 42)}
          </div>
        </section>

        <section className={styles.card} aria-labelledby="synth-sec-mixer">
          <div className={styles.cardHeader}>
            <h3 id="synth-sec-mixer" className={styles.cardTitle}>
              Mixer
            </h3>
            <span className={styles.modeBadge}>Into Ladder</span>
          </div>

          <div className={styles.subSection}>
            <span className={styles.subTitle}>Oscillator Levels</span>
            <div className={styles.knobGridThree}>
              {renderKnob('osc1_level', 46)}
              {renderKnob('osc2_level', 46)}
              {renderKnob('osc3_level', 46)}
            </div>
          </div>

          <div className={styles.subSection}>
            <span className={styles.subTitle}>External &amp; Noise</span>
            <div className={styles.controlRow} style={{ justifyContent: 'space-around' }}>
              {renderKnob('ext_level', 46)}
              {renderKnob('noise_level', 46)}
              {renderSelect('noiseColor', { caption: 'Colour', compact: true })}
            </div>
          </div>
        </section>

        <section className={styles.card} aria-labelledby="synth-sec-filter">
          <div className={styles.cardHeader}>
            <h3 id="synth-sec-filter" className={styles.cardTitle}>
              Filter
            </h3>
            <span className={styles.modeBadge}>24 dB Ladder</span>
          </div>

          <div className={styles.subSection}>
            <span className={styles.subTitle}>Cutoff &amp; Sweep</span>
            <div className={styles.knobGridThree}>
              {renderKnob('cutoff', 50)}
              {renderKnob('emphasis', 46)}
              {renderKnob('contour_amount', 46)}
            </div>
          </div>

          <div className={styles.subSection}>
            <span className={styles.subTitle}>Tracking &amp; Drive</span>
            <div className={styles.controlRow} style={{ justifyContent: 'space-around' }}>
              {renderKnob('kbd_track', 46)}
              {renderKnob('character', 46)}
            </div>
          </div>
        </section>
      </div>

      {/* ── Tier 3: Contours  |  Modulation  |  Output & Monitor ─────────── */}
      <div className={styles.tierShaping} data-tour="synth-shaping">
        <section className={styles.card} aria-labelledby="synth-sec-contours">
          <div className={styles.cardHeader}>
            <h3 id="synth-sec-contours" className={styles.cardTitle}>
              Contours
            </h3>
            {renderSwitch('release')}
          </div>

          <div className={styles.subSection}>
            <span className={styles.subTitle}>Filter Contour</span>
            <div className={styles.knobGridThree}>
              {renderKnob('f_attack', 44)}
              {renderKnob('f_decay', 44)}
              {renderKnob('f_sustain', 44)}
            </div>
          </div>

          <div className={styles.subSection}>
            <span className={styles.subTitle}>Loudness Contour</span>
            <div className={styles.knobGridThree}>
              {renderKnob('a_attack', 44)}
              {renderKnob('a_decay', 44)}
              {renderKnob('a_sustain', 44)}
            </div>
          </div>
        </section>

        <section className={styles.card} aria-labelledby="synth-sec-modulation">
          <div className={styles.cardHeader}>
            <h3 id="synth-sec-modulation" className={styles.cardTitle}>
              Modulation
            </h3>
            <span className={styles.modeBadge}>Osc 3 / Noise</span>
          </div>

          <div className={styles.knobGridThree}>
            {renderKnob('mod_mix', 46)}
            {renderKnob('lfo_rate', 46)}
            {renderKnob('mod_amount', 46)}
          </div>

          <div className={styles.switchRow}>
            {renderSwitch('mod_osc')}
            {renderSwitch('mod_filter')}
          </div>
        </section>

        <section className={styles.card} aria-labelledby="synth-sec-output">
          <div className={styles.cardHeader}>
            <h3 id="synth-sec-output" className={styles.cardTitle}>
              Output
            </h3>
            <span className={styles.modeBadge}>Mix &amp; Meters</span>
          </div>

          <div className={styles.outputBody}>
            <div className={styles.outputKnobs}>
              {renderKnob('blend', 48)}
              {renderKnob('level', 48)}
            </div>

            <div className={styles.monitorWrap}>
              <BlockMonitorControls
                active={open}
                blockId={blockId}
                block={block}
                rig={rig}
                label={label}
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
