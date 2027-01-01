import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react'
import { Dialog, HardwareButton, HelpIcon, Select, type ContextMenuAnchor } from '@openaxe/ui'
import { startTour } from '../../../onboarding/tourRunner'
import type { TourId } from '../../../onboarding/types'
import type { GraphRig } from '../../../engine/GraphRig'
import type { BlockKind } from '../../../engine/blocks/Block'
import {
  GROUP_PANEL_KINDS,
  getParamSchema,
  shownFields,
  getReverbRawSchemas,
  type ParamFieldSchema,
} from '../../../effects/paramSchema'
import { isSynthKind } from '../../../effects/synthConfig'
import { useBlockParamValues } from '../../../effects/useBlockParamValues'
import { actionKey } from '../../../midi/actions'
import { useMidiStore } from '../../../state/midiStore'
import { useGraphStore } from '../../../state/graphStore'
import { BlockSpectrum, blockSpectrumSource } from '../BlockSpectrum/BlockSpectrum'
import { hasKeyInput } from '../../../engine/blocks/relays'
import { KeySelect } from '../KeySelect/KeySelect'
import { MixerPanel } from '../MixerPanel/MixerPanel'
import { BlockPresetBar } from '../BlockPresetBar/BlockPresetBar'
import { BandCurve } from '../BandCurve/BandCurve'
import { EqCurve } from '../EqCurve/EqCurve'
import { EqGraphicPanel } from '../EqGraphicPanel/EqGraphicPanel'
import { FmSynthDetailsPanel } from '../FmSynthPanel/FmSynthDetailsPanel'
import { PolySynthDetailsPanel } from '../SynthPanel/PolySynthDetailsPanel'
import { SynthDetailsPanel } from '../SynthPanel/SynthDetailsPanel'
import { LooperControls } from '../../looper/LooperControls'
import { LooperLibrary } from '../../looper/LooperLibrary'
import { ParamKnobField } from '../../global/ParamKnobField/ParamKnobField'
import { ParamToggle } from '../../global/ParamToggle/ParamToggle'
import { ParamMidiMenu } from '../../midi/ParamMidiMenu/ParamMidiMenu'
import { BLOCK_KIND_LABELS } from '../blockOptions'
import { BlockMonitorControls } from '../BlockMonitorControls/BlockMonitorControls'
import { useIsMobile } from '../../../hooks/useViewport'
import styles from './EffectDetailsDialog.module.css'

interface Props {
  open: boolean
  onClose: () => void
  kind: BlockKind
  blockId: string | null
  rig: GraphRig | null
}

/** Kinds whose controls are drawn over a live spectrum. */
const SPECTRUM_KINDS: ReadonlySet<BlockKind> = new Set<BlockKind>(['eq', 'multiband-compressor'])

const isSelect = (f: ParamFieldSchema) => f.control === 'select'

function groupFields(schema: ParamFieldSchema[]): Array<[string, ParamFieldSchema[]]> {
  const groups = new Map<string, ParamFieldSchema[]>()
  for (const field of schema) {
    const key = field.group ?? ''
    const list = groups.get(key)
    if (list) list.push(field)
    else groups.set(key, [field])
  }
  return Array.from(groups.entries())
}

/**
 * Raw core symbols the ReverbControl abstraction already owns, so the Expert
 * section must not offer a second knob for them.
 *
 * Two distinct hazards, both of which shipped in the first version of this
 * dialog:
 *
 *  - `width`, `predelay`, `spin` and `wander` are spelled identically as a
 *    raw symbol and as a REVERB_CONTROL key. The rig worklet checks
 *    `REVERB_CONTROL[message.key]` before the raw-param path, so writing the
 *    "raw" knob went through the abstraction anyway - scaled and clamped to
 *    the *abstraction's* range, not the symbol's. Two knobs, one param,
 *    different ranges, and the section header claiming a 1:1 mapping.
 *
 *  - `decay`, `high_cut`, `in_high_cut`, `delay`, `early_send`, `dry_level`
 *    and `wet_level` are different store keys that resolve onto the same core
 *    param as roomSize / damping / predelay / earlySend / dryLevel /
 *    wetLevel. No worklet collision, but the two knobs silently fight: whichever moved
 *    last wins and the other's displayed position is a lie.
 *
 * Mirrors ReverbControlSymbols in packages/core/src/engine.cpp - keep the two
 * in step. Anything genuinely per-algorithm (size, diffuse, low_mult,
 * high_xo, program, ...) is still exposed, which is the point of the section.
 */
const REVERB_CONTROL_OWNED_SYMBOLS: ReadonlySet<string> = new Set([
  'decay',
  'high_cut',
  'in_high_cut',
  'width',
  'predelay',
  'delay',
  'spin',
  'wander',
  'early_send',
  'dry_level',
  'wet_level',
  'duck',
])

/** Help text for the raw per-algorithm symbols, which are generated without any. */
const RAW_DESCRIPTIONS: Readonly<Record<string, string>> = {
  early_level: 'Level of early reflections. Controls initial room snap.',
  late_level: 'Level of late/diffuse field. Controls wash.',
  size: 'Virtual size in metres. Larger = longer paths.',
  diffuse: 'Diffusion amount. Higher = smoother, less fluttery.',
  low_cut: 'High-pass on input. Removes low rumble from reverb.',
  low_xo: 'Crossover below which low_mult applies.',
  low_mult: 'Decay multiplier below low_xo. Shapes the bass tail.',
  high_xo: 'Crossover above which high_mult applies.',
  high_mult: 'Decay multiplier above high_xo. Brightness of the tail.',
  modulation: 'Modulation depth in the late field.',
  early_damp: 'Damping of early reflections.',
  late_damp: 'Where the tail starts losing highs. Above it they fade four times faster.',
  low_boost: 'Low-frequency boost amount.',
  boost_freq: 'Frequency of the low boost.',
  in_low_cut: 'Input low cut.',
  algorithm: 'Plate algorithm variant.',
  program: 'Early-reflections program/preset.',
  // Spring tank (ReverbAlgorithm::kSpring) - the spring-specific symbols
  // the abstraction has no home for.
  drive: 'Input transducer drive. Higher = more spring "crunch" before the tank.',
  drip: 'The wet, chirping attack of a surf guitar spring. 0 is off.',
}

/** Symbols that mean something else on one algorithm than RAW_DESCRIPTIONS says. */
const RAW_DESCRIPTION_OVERRIDES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  plate: {
    early_level: 'Level of the plate, before the Level knob.',
    early_damp: 'Damping inside the plate. Lower = the tail darkens faster as it decays.',
  },
}

/** Blocks with a console of their own to show around; the rest share one tour. */
const TOURS: Partial<Record<BlockKind, { id: TourId; title: string }>> = {
  synth: { id: 'synth', title: 'Tour Synth Console' },
  'fm-synth': { id: 'fm-synth', title: 'Tour FM Synth Console' },
}

export function EffectDetailsDialog({ open, onClose, kind, blockId, rig }: Props) {
  const label = BLOCK_KIND_LABELS[kind] ?? kind
  const tour =
    TOURS[kind] ?? ({ id: 'block-details', title: 'Tour Block Details & Presets' } as const)

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`${label} Details`}
      width="fit-content"
      mobilePresentation="sheet"
      headerActions={
        <HardwareButton
          size="small"
          icon={<HelpIcon size={14} />}
          iconOnly
          label="Tour this dialog"
          title={tour.title}
          onClick={() => void startTour(tour.id)}
        />
      }
    >
      <EffectDetailsDialogBody
        open={open}
        onClose={onClose}
        kind={kind}
        label={label}
        blockId={blockId}
        rig={rig}
      />
    </Dialog>
  )
}

function EffectDetailsDialogBody({
  open,
  onClose,
  kind,
  label,
  blockId,
  rig,
}: Props & { label: string }) {
  const isReverb = kind === 'reverb'
  const block = blockId && rig ? rig.getBlock(blockId) : null
  const bypassed = useGraphStore((s) => s.blocks.find((b) => b.id === blockId)?.bypass ?? false)
  const { values, setParam } = useBlockParamValues(blockId, block)

  const reverbAlgorithm = useGraphStore((s) =>
    blockId
      ? ((s.blocks.find((b) => b.id === blockId)?.params.reverbAlgorithm as string) ?? 'hall')
      : 'hall',
  )

  // Same `visible` filtering the inspector strip applies. Without it, Early
  // Reflections rendered live-looking roomSize/predelay/spin/wander/earlySend
  // knobs, and a Digital delay rendered wow_depth/wow_rate - controls the
  // algorithm has no symbol for, so the writes reach the store, get re-applied
  // forever by bindGraphRig, and map to nothing.
  // Graphic-mode EQ: the ten band knobs are replaced by the faders-over-curve
  // panel below, so they are dropped from the generic knob grid.
  const spectrumSource = useMemo(
    () =>
      open && SPECTRUM_KINDS.has(kind) && rig && blockId ? blockSpectrumSource(rig, blockId) : null,
    [open, kind, rig, blockId],
  )
  const isEqGraphic = kind === 'eq' && values.mode === 'graphic'
  const visibleSchema = shownFields(getParamSchema(kind, values), values)
  const graphicFields = isEqGraphic ? visibleSchema.filter((f) => 'fader' in f && f.fader) : []
  const schema = visibleSchema.filter((f) => !graphicFields.includes(f))

  // Issue #396: cancel active param learn if the details dialog closes or unmounts.
  useEffect(() => {
    if (open) return
    const learning = useMidiStore.getState().learning
    if (learning?.action.kind === 'param' && learning.action.blockId === blockId) {
      useMidiStore.getState().cancelLearn(learning.actionKey)
    }
  }, [open, blockId])

  useEffect(() => {
    return () => {
      const learning = useMidiStore.getState().learning
      if (learning?.action.kind === 'param' && learning.action.blockId === blockId) {
        useMidiStore.getState().cancelLearn(learning.actionKey)
      }
    }
  }, [blockId])

  // Raw per-algorithm symbols, minus everything the abstraction already owns.
  const rawSchemas = useMemo(
    () =>
      isReverb
        ? getReverbRawSchemas(reverbAlgorithm).filter(
            (f) => f.control !== 'select' && !REVERB_CONTROL_OWNED_SYMBOLS.has(f.key),
          )
        : [],
    [isReverb, reverbAlgorithm],
  )

  // Right-click MIDI menu target - one menu per dialog, retargeted per knob.
  // Only schema knobs are mappable: the raw core symbols below have no
  // getParamSchema entry, so midiValueToParam couldn't resolve their range.
  const [midiMenu, setMidiMenu] = useState<{
    anchor: ContextMenuAnchor
    paramKey: string
    paramLabel: string
  } | null>(null)

  const openKnobMidiMenu = useCallback(
    (field: ParamFieldSchema, anchor: ContextMenuAnchor) =>
      setMidiMenu({ anchor, paramKey: field.key, paramLabel: field.label }),
    [],
  )
  const openMidiMenu = (field: ParamFieldSchema) => (e: MouseEvent) => {
    e.preventDefault()
    openKnobMidiMenu(field, { x: e.clientX, y: e.clientY })
  }

  // The knob armed for MIDI learn glows accent (see HardwareKnob's `highlighted`).
  const learningKey = useMidiStore((s) => s.learning?.actionKey)

  // The bands belong together, so on a computer all of them fit on the screen.
  const isMobile = useIsMobile()
  const fitsScreen = kind === 'multiband-compressor' && !isMobile

  const renderField = (field: ParamFieldSchema, size = fitsScreen ? 48 : 66, mappable = true) => {
    const description =
      field.description ??
      RAW_DESCRIPTION_OVERRIDES[reverbAlgorithm]?.[field.key] ??
      RAW_DESCRIPTIONS[field.key]
    if (field.control === 'select') {
      const current =
        typeof values[field.key] === 'string' ? (values[field.key] as string) : field.defaultValue
      return (
        <div key={field.key} className={styles.selectWrapper} title={description}>
          <Select
            value={current}
            aria-label={field.label}
            onChange={(e) => setParam(field.key, e.target.value)}
            className={styles.selectField}
          >
            {field.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <span className={`label ${styles.selectLabel}`}>{field.label}</span>
        </div>
      )
    }
    const current =
      typeof values[field.key] === 'number' ? (values[field.key] as number) : field.defaultValue
    if (field.control === 'toggle') {
      return (
        <div key={field.key} className={styles.fieldCard}>
          <ParamToggle
            field={field}
            value={current}
            highlighted={
              blockId !== null &&
              learningKey === actionKey({ kind: 'param', blockId, paramKey: field.key })
            }
            onChange={(v) => setParam(field.key, v)}
            {...(mappable && blockId ? { onContextMenu: openMidiMenu(field) } : {})}
          />
        </div>
      )
    }
    return (
      <div key={field.key} className={styles.fieldCard}>
        <ParamKnobField
          field={field}
          value={current}
          size={size}
          short={GROUP_PANEL_KINDS.has(kind)}
          description={description}
          highlighted={
            mappable &&
            blockId !== null &&
            learningKey === actionKey({ kind: 'param', blockId, paramKey: field.key })
          }
          setParam={setParam}
          onOpenMidiMenu={mappable && blockId ? openKnobMidiMenu : undefined}
        />
      </div>
    )
  }

  const presetBar = (
    <div data-tour="block-preset-bar">
      <BlockPresetBar kind={kind} blockId={blockId} values={values} />
    </div>
  )

  return (
    <>
      <div
        className={`${styles.body} ${isSynthKind(kind) ? styles.compact : ''} ${fitsScreen ? styles.fitsScreen : ''}`}
      >
        {kind !== 'fm-synth' && presetBar}

        {kind === 'synth' ? (
          <SynthDetailsPanel
            open={open}
            blockId={blockId}
            block={block}
            rig={rig}
            label={label}
            schema={schema}
            values={values}
            setParam={setParam}
            learningKey={learningKey}
            onOpenMidiMenu={openMidiMenu}
            onOpenKnobMidiMenu={openKnobMidiMenu}
          />
        ) : kind === 'poly-synth' ? (
          <PolySynthDetailsPanel
            open={open}
            blockId={blockId}
            block={block}
            rig={rig}
            label={label}
            schema={schema}
            values={values}
            setParam={setParam}
            learningKey={learningKey}
            onOpenMidiMenu={openMidiMenu}
            onOpenKnobMidiMenu={openKnobMidiMenu}
          />
        ) : kind === 'fm-synth' ? (
          <FmSynthDetailsPanel
            presetBar={presetBar}
            open={open}
            blockId={blockId}
            block={block}
            rig={rig}
            label={label}
            schema={schema}
            values={values}
            setParam={setParam}
            learningKey={learningKey}
            onOpenMidiMenu={openMidiMenu}
            onOpenKnobMidiMenu={openKnobMidiMenu}
          />
        ) : kind === 'mixer' && blockId ? (
          <MixerPanel
            blockId={blockId}
            rig={rig}
            values={values}
            setParam={setParam}
            learningKey={learningKey}
            onOpenMidiMenu={openMidiMenu}
          />
        ) : (
          <>
            <div className={styles.visuals}>
              {/* Besides these, only the master output has an analyser. */}
              {open && kind === 'eq' && blockId && (
                <div className={styles.section}>
                  <span className={styles.sectionTitle}>Curve and spectrum</span>
                  <BlockSpectrum
                    source={spectrumSource}
                    overlay={
                      <EqCurve
                        values={values}
                        setParam={setParam}
                        sampleRate={rig?.analysisSampleRate() ?? 48000}
                      />
                    }
                  />
                  <p className={styles.sectionNote}>
                    Drag a handle to move it, double-click to reset it.
                    {!isEqGraphic && ' With a mouse, scroll over a band to change its Q.'}
                  </p>
                </div>
              )}

              {open && kind === 'multiband-compressor' && blockId && (
                <div className={styles.section}>
                  <span className={styles.sectionTitle}>Bands and spectrum</span>
                  <BlockSpectrum
                    source={spectrumSource}
                    overlay={
                      <BandCurve
                        values={values}
                        setParam={setParam}
                        reductions={() =>
                          bypassed ? [] : (rig?.getBandGainReductions?.(blockId) ?? [])
                        }
                      />
                    }
                  />
                  <p className={styles.sectionNote}>
                    Drag a split sideways, and a threshold (T) or a gain (L, M, H) up and down.
                    Double-click resets it. Red shows how much each band is turned down.
                  </p>
                </div>
              )}

              {isEqGraphic && (
                <div className={styles.section}>
                  <span className={styles.sectionTitle}>Graphic EQ</span>
                  <EqGraphicPanel
                    fields={graphicFields}
                    values={values}
                    setParam={setParam}
                    onOpenMidiMenu={openMidiMenu}
                  />
                </div>
              )}
            </div>

            {open && kind === 'looper' && rig && (
              <div className={styles.section}>
                <span className={styles.sectionTitle}>Loop</span>
                <LooperControls rig={rig} muted={bypassed} />
              </div>
            )}

            {schema.length === 0 && rawSchemas.length === 0 ? (
              <p className={styles.empty}>This block has no editable parameters.</p>
            ) : (
              <>
                {schema.length > 0 && (
                  <div className={styles.section} data-tour="effect-details-controls">
                    <span className={`${styles.sectionTitle} ${styles.controlsTitle}`}>
                      Controls
                    </span>
                    <div className={styles.groups}>
                      {groupFields(schema).map(([g, fields]) => (
                        <div key={g || '_'} className={styles.group}>
                          {/* A group holding only a selector (e.g. Mode) needs no title; the select labels itself. */}
                          {g && !(fields.length === 1 && fields[0]?.control === 'select') && (
                            <span className={styles.groupTitle}>{g}</span>
                          )}
                          <div className={styles.fields}>
                            {/* Knobs first, then selectors (mode / model / algorithm) to match BlockInspector. */}
                            {[...fields]
                              .sort((a, b) => Number(isSelect(a)) - Number(isSelect(b)))
                              .map((f) => renderField(f))}
                          </div>
                        </div>
                      ))}

                      {blockId && hasKeyInput(kind) && (
                        <div className={styles.group}>
                          <KeySelect blockId={blockId} />
                        </div>
                      )}

                      <div className={styles.group} data-tour="block-monitor">
                        <BlockMonitorControls
                          active={open}
                          blockId={blockId}
                          block={block}
                          rig={rig}
                          label={label}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {isReverb && rawSchemas.length > 0 && (
                  <div className={styles.section}>
                    <span className={styles.sectionTitle}>
                      Expert — {reverbAlgorithm} core symbols
                    </span>
                    <p className={styles.sectionNote}>
                      Per-algorithm core params with no equivalent in the shared controls above. The
                      ones the Size / Damping / Width / Pre-delay knobs already drive are
                      deliberately not repeated here.
                    </p>
                    <div className={styles.groups}>
                      <div className={styles.group}>
                        <div className={styles.fields}>
                          {rawSchemas.map((f) => renderField(f, 44, false))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
            {open && kind === 'looper' && blockId && (
              <div className={styles.section}>
                <span className={styles.sectionTitle}>Saved loops</span>
                <LooperLibrary blockId={blockId} rig={rig} />
              </div>
            )}
          </>
        )}

        {/* These need the height: they close from the header. */}
        {!isSynthKind(kind) && !fitsScreen && (
          <div className={styles.footer}>
            <HardwareButton label="Close" onClick={onClose} />
          </div>
        )}
      </div>
      <ParamMidiMenu
        anchor={midiMenu?.anchor ?? null}
        target={
          midiMenu && blockId
            ? { blockId, paramKey: midiMenu.paramKey, paramLabel: midiMenu.paramLabel }
            : null
        }
        onClose={() => setMidiMenu(null)}
      />
    </>
  )
}
