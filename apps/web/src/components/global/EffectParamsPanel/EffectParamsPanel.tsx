import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { HardwareFader, ParamGroup, Select, type ContextMenuAnchor } from '@openaxe/ui'
import type { PresetBlock } from '@/presets/types'
import {
  DEFAULT_KNOB_SIZE,
  GROUP_PANEL_KINDS,
  KNOB_SIZE_BY_KIND,
  getParamSchema,
  shownFields,
  type ParamFieldSchema,
} from '@/effects/paramSchema'
import { ParamKnobField } from '@/components/global/ParamKnobField/ParamKnobField'
import { ParamToggle } from '@/components/global/ParamToggle/ParamToggle'
import { ParamMidiMenu } from '@/components/midi/ParamMidiMenu/ParamMidiMenu'
import { actionKey } from '@/midi/actions'
import { useMidiStore } from '@/state/midiStore'
import { useMixerSchema } from '@/effects/useMixerSchema'
import { useBlockParamValues } from '@/effects/useBlockParamValues'
import { useRowFit } from './useRowFit'
import styles from './EffectParamsPanel.module.css'

export interface EffectParamsPanelProps {
  blockId: string
  block: PresetBlock
  /** Goes after the last control: beside it if the row has room, else on a row of its own. */
  trailing?: ReactNode
  /** In a block's details dialog: also shows the controls marked detailsOnly. */
  inDetails?: boolean
  /** Keeps every control on one row, as large as this element has room for (see useRowFit). */
  fitWithin?: HTMLElement | null
  /** Changes when something else in `fitWithin` takes more or less room. */
  fitKey?: string
}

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

const isSelectGroup = (fields: ParamFieldSchema[]) => fields.every((f) => f.control === 'select')

/**
 * Groups holding faders (the graphic EQ bands) lead and groups of only selects
 * (the Synth's Play From) come last; the rest keep their order.
 */
function sortGroups(
  groups: Array<[string, ParamFieldSchema[]]>,
): Array<[string, ParamFieldSchema[]]> {
  const rank = ([, fields]: [string, ParamFieldSchema[]]) => {
    if (fields.some((f) => f.control === 'knob' && f.fader)) return 0
    return isSelectGroup(fields) ? 2 : 1
  }
  return [...groups].sort((a, b) => rank(a) - rank(b))
}

/**
 * Renders knob/select controls for one effect, driven entirely by its
 * paramSchema entry - one generic panel instead of bespoke UI per effect
 * kind. Local `values` state is the source of truth for what's displayed
 * (updated optimistically on every change) rather than re-reading
 * `effect.getParams()` after each edit: the underlying AudioParams ramp via
 * `setTargetAtTime`, so reading `.value` back immediately would show a
 * stale, not-yet-settled number and make the knobs visually stutter.
 *
 * Changes go through graphStore, not straight to the live block: bindGraphRig
 * re-applies every block's stored params on every reconcile pass, so if a knob wrote directly to the engine instead, the
 * very next unrelated store change (adding some other block, say) would
 * silently revert it back to the store's stale copy.
 */
export function EffectParamsPanel({
  blockId,
  block,
  trailing,
  inDetails = false,
  fitWithin,
  fitKey = '',
}: EffectParamsPanelProps) {
  // Shared with EffectDetailsDialog - see useBlockParamValues for why local
  // state, rather than block.getParams(), drives what is displayed.
  const { values, setParam } = useBlockParamValues(blockId, block)
  const kindKnobSize = KNOB_SIZE_BY_KIND[block.kind]
  const isMixer = block.kind === 'mixer'
  const groupPanels = GROUP_PANEL_KINDS.has(block.kind)
  const wideLabels = block.kind === 'multiband-compressor'
  const mixer = useMixerSchema(isMixer ? blockId : null)
  // A reverb's defaults depend on its algorithm.
  const reverbAlgorithm = values.reverbAlgorithm ?? 'hall'
  const baseSchema = useMemo(
    () => mixer?.schema ?? getParamSchema(block.kind, { reverbAlgorithm }),
    [mixer, block.kind, reverbAlgorithm],
  )
  // Fields marked detailsOnly live in the block's details dialog instead.
  const schema = shownFields(baseSchema, values).filter((f) => inDetails || !f.detailsOnly)
  const rowRef = useRef<HTMLDivElement>(null)
  // The controls shown, and the select values, which are as wide as their text.
  const contentKey = schema
    .map((f) => (f.control === 'select' ? `${f.key}=${values[f.key] ?? ''}` : f.key))
    .join()
  const fit = useRowFit(rowRef, fitWithin, `${blockId}|${fitKey}|${contentKey}`)
  const singleRow = fitWithin !== undefined
  // Right-click MIDI menu target - one menu per panel, retargeted per knob.
  const [midiMenu, setMidiMenu] = useState<{
    anchor: ContextMenuAnchor
    paramKey: string
    paramLabel: string
  } | null>(null)
  const handleOpenMidiMenu = useCallback((field: ParamFieldSchema, anchor: ContextMenuAnchor) => {
    setMidiMenu({
      anchor,
      paramKey: field.key,
      paramLabel: field.label,
    })
  }, [])
  // The knob currently armed for MIDI learn glows accent (see HardwareKnob's
  // `highlighted`) - subscribing to just the key keeps every other knob
  // from re-rendering while learn is armed elsewhere.
  const learningKey = useMidiStore((s) => s.learning?.actionKey)

  // Issue #396: cancel active param learn if this block panel unmounts or switches blocks.
  useEffect(() => {
    return () => {
      const learning = useMidiStore.getState().learning
      if (learning?.action.kind === 'param' && learning.action.blockId === blockId) {
        useMidiStore.getState().cancelLearn(learning.actionKey)
      }
    }
  }, [blockId])

  const renderField = (field: ParamFieldSchema) => {
    if (field.control === 'select') {
      const current =
        typeof values[field.key] === 'string' ? (values[field.key] as string) : field.defaultValue
      return (
        // The key belongs on the wrapper - it is what renderField returns into
        // `selectors.map(...)`. It sat on the inner Select until Delay became
        // the first kind with two selects in one row (#314), at which point
        // React started warning about a keyless list.
        <div key={field.key} className={styles.selectWrapper} title={field.description}>
          <Select
            value={current}
            onChange={(e) => setParam(field.key, e.target.value)}
            className={styles.selectField}
            aria-label={field.label}
          >
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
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
        <ParamToggle
          key={field.key}
          field={field}
          value={current}
          highlighted={
            !field.disabled &&
            learningKey === actionKey({ kind: 'param', blockId, paramKey: field.key })
          }
          onChange={(value) => setParam(field.key, value)}
          onContextMenu={(e) => handleOpenMidiMenu(field, { x: e.clientX, y: e.clientY })}
        />
      )
    }
    if (field.fader) {
      return (
        <div
          key={field.key}
          className={styles.faderCell}
          title={field.description}
          onContextMenu={(e) => {
            e.preventDefault()
            setMidiMenu({
              anchor: { x: e.clientX, y: e.clientY },
              paramKey: field.key,
              paramLabel: field.label,
            })
          }}
        >
          <HardwareFader
            label={field.label}
            value={current}
            min={field.min}
            max={field.max}
            step={field.step}
            snapTo={field.defaultValue}
            fill
            valueDisplay="tooltip"
            formatValue={field.formatValue}
            onChange={(value) => setParam(field.key, value)}
          />
        </div>
      )
    }
    return (
      <ParamKnobField
        key={field.key}
        field={field}
        value={current}
        size={Math.round((field.size ?? kindKnobSize ?? DEFAULT_KNOB_SIZE) * fit.knobScale)}
        short={groupPanels}
        highlighted={
          !field.disabled &&
          learningKey === actionKey({ kind: 'param', blockId, paramKey: field.key })
        }
        setParam={setParam}
        onOpenMidiMenu={handleOpenMidiMenu}
      />
    )
  }
  const groups = sortGroups(groupFields(schema))
  // Among the knobs themselves when they are one group, so that it can end their last row.
  const inFields = trailing != null && groups.length === 1 && !groups[0]![0]
  const trailingNode = trailing != null && <div className={styles.trailing}>{trailing}</div>
  return (
    <div
      ref={rowRef}
      className={`${styles.panel} ${kindKnobSize ? styles.compact : ''} ${wideLabels ? styles.wideLabels : ''} ${singleRow ? styles.singleRow : ''} ${fit.narrowSelects ? styles.narrowSelects : ''}`}
      style={singleRow ? ({ '--row-gap': `${fit.gap}px` } as CSSProperties) : undefined}
    >
      {groups.map(([groupName, fields]) => {
        // Selects always sit at the right end of the panel, after every knob/fader,
        // never between knobs.
        const selectors = fields.filter((f) => f.control === 'select')
        const mainFields = fields.filter((f) => f.control !== 'select')
        const controls = (
          <div
            className={`${styles.fields} ${fields.some((f) => f.control === 'knob' && f.fader) ? styles.fieldsWithFaders : ''}`}
          >
            {mainFields.map(renderField)}
            {selectors.map(renderField)}
            {inFields && trailingNode}
          </div>
        )
        if (groupPanels && groupName) {
          const titled = fields.find((f) => f.control === 'knob' && f.groupLabel)
          return (
            <ParamGroup
              key={groupName}
              label={(titled?.control === 'knob' && titled.groupLabel) || groupName}
              disabled={fields.every((f) => f.control !== 'select' && f.disabled)}
              className={styles.groupPanel}
            >
              {controls}
            </ParamGroup>
          )
        }
        return (
          <div
            key={groupName || '_'}
            className={`${styles.group} ${inFields ? styles.groupFull : ''} ${isSelectGroup(fields) ? styles.selectGroup : ''}`}
          >
            {controls}
          </div>
        )
      })}
      {!inFields && trailingNode}
      {/* If the schema was grouped (e.g. EQ bands), the DynamicsMeter was added to the first group above;
          for the flat compressor/gate schema (no groups), it is already in that sole group. */}
      <ParamMidiMenu
        anchor={midiMenu?.anchor ?? null}
        target={
          midiMenu
            ? { blockId, paramKey: midiMenu.paramKey, paramLabel: midiMenu.paramLabel }
            : null
        }
        onClose={() => setMidiMenu(null)}
      />
    </div>
  )
}
