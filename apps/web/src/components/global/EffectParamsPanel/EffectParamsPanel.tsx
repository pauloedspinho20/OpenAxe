import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import {
  HardwareFader,
  HardwareKnob,
  ParamGroup,
  Select,
  type ContextMenuAnchor,
} from '@openaxe/ui'
import type { Block } from '@/engine/blocks/Block'
import {
  DEFAULT_KNOB_SIZE,
  GROUP_PANEL_KINDS,
  KNOB_SIZE_BY_KIND,
  getParamSchema,
  type ParamFieldSchema,
} from '@/effects/paramSchema'
import { ParamToggle } from '@/components/global/ParamToggle/ParamToggle'
import { ParamMidiMenu } from '@/components/midi/ParamMidiMenu/ParamMidiMenu'
import { actionKey } from '@/midi/actions'
import { useMidiStore } from '@/state/midiStore'
import { useMixerSchema } from '@/effects/useMixerSchema'
import { useBlockParamValues } from '@/effects/useBlockParamValues'
import { knobMapping } from '@/effects/knobTaper'
import styles from './EffectParamsPanel.module.css'

export interface EffectParamsPanelProps {
  blockId: string
  block: Block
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
 * re-applies every block's stored params on every reconcile pass (same
 * "always re-apply, cheap and idempotent" philosophy as the old
 * bindDualChainRig), so if a knob wrote directly to the engine instead, the
 * very next unrelated store change (adding some other block, say) would
 * silently revert it back to the store's stale copy.
 */
/** Groups holding faders (the graphic EQ bands) lead; the rest keep their order. */
function sortFaderGroupsFirst(
  groups: Array<[string, ParamFieldSchema[]]>,
): Array<[string, ParamFieldSchema[]]> {
  const hasFader = (g: [string, ParamFieldSchema[]]) =>
    g[1].some((f) => f.control === 'knob' && f.fader)
  return [...groups].sort((a, b) => Number(hasFader(b)) - Number(hasFader(a)))
}

type KnobField = Extract<ParamFieldSchema, { control: 'knob' }>

interface ParamKnobFieldProps {
  field: KnobField
  value: number
  size: number
  /** Inside a titled group, which already says what the knob belongs to. */
  short: boolean
  highlighted: boolean
  setParam: (key: string, value: number | string) => void
  onOpenMidiMenu: (field: KnobField, anchor: ContextMenuAnchor) => void
}

const ParamKnobField = memo(function ParamKnobField({
  field,
  value,
  size,
  short,
  highlighted,
  setParam,
  onOpenMidiMenu,
}: ParamKnobFieldProps) {
  // Tapered / detented knobs travel over a position, not the param's unit.
  const mapping = useMemo(() => knobMapping(field), [field])
  const handleChange = useCallback(
    (next: number) => setParam(field.key, mapping.fromKnob(next)),
    [setParam, field.key, mapping],
  )
  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      if (field.disabled) return
      onOpenMidiMenu(field, { x: e.clientX, y: e.clientY })
    },
    [field, onOpenMidiMenu],
  )

  return (
    <HardwareKnob
      label={(short && field.shortLabel) || field.label}
      value={mapping.toKnob(value)}
      min={mapping.min}
      max={mapping.max}
      step={mapping.step}
      defaultValue={mapping.defaultValue}
      formatValue={mapping.formatValue}
      size={size}
      description={field.description}
      {...(field.disabled !== undefined ? { disabled: field.disabled } : {})}
      onChange={handleChange}
      highlighted={highlighted}
      onContextMenu={handleContextMenu}
    />
  )
})

export function EffectParamsPanel({ blockId, block }: EffectParamsPanelProps) {
  // Shared with EffectDetailsDialog - see useBlockParamValues for why local
  // state, rather than block.getParams(), drives what is displayed.
  const { values, setParam } = useBlockParamValues(blockId, block)
  const kindKnobSize = KNOB_SIZE_BY_KIND[block.kind]
  const isMixer = block.kind === 'mixer'
  const groupPanels = GROUP_PANEL_KINDS.has(block.kind)
  const mixer = useMixerSchema(isMixer ? blockId : null)
  // A reverb's defaults depend on its algorithm.
  const reverbAlgorithm = values.reverbAlgorithm ?? 'hall'
  const baseSchema = useMemo(
    () => mixer?.schema ?? getParamSchema(block.kind, { reverbAlgorithm }),
    [mixer, block.kind, reverbAlgorithm],
  )
  // Fields marked detailsOnly live in the block's details dialog instead.
  const schema = baseSchema.filter((f) => !f.detailsOnly && (!f.visible || f.visible(values)))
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
        size={field.size ?? kindKnobSize ?? DEFAULT_KNOB_SIZE}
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
  return (
    <div className={`${styles.panel} ${kindKnobSize ? styles.compact : ''}`}>
      {sortFaderGroupsFirst(groupFields(schema)).map(([groupName, fields]) => {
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
          <div key={groupName || '_'} className={styles.group}>
            {controls}
          </div>
        )
      })}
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
