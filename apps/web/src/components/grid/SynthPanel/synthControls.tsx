import type { MouseEvent, ReactNode } from 'react'
import { HardwareSwitch, Select, type ContextMenuAnchor } from '@openaxe/ui'
import type { ParamFieldSchema } from '../../../effects/paramSchema'
import type { GraphRig } from '../../../engine/GraphRig'
import type { EffectParams } from '../../../engine/blocks/Block'
import type { PresetBlock } from '../../../presets/types'
import { actionKey } from '../../../midi/actions'
import { ParamKnobField } from '../../global/ParamKnobField/ParamKnobField'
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

/** One titled stage of the console. */
export function SynthCard({
  title,
  note,
  dimmed = false,
  children,
}: {
  title: string
  note?: ReactNode
  dimmed?: boolean
  children: ReactNode
}) {
  return (
    <section className={styles.card} aria-label={title}>
      <div className={styles.cardHeader}>
        <h3 className={styles.cardTitle}>{title}</h3>
        {note && <span className={styles.cardNote}>{note}</span>}
      </div>
      <div className={`${styles.cardBody} ${dimmed ? styles.dimmed : ''}`}>{children}</div>
    </section>
  )
}

/** The knobs, switches and selects both synth consoles are laid out from, by param key. */
export function synthControls({
  blockId,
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

  const isHighlighted = (key: string) =>
    blockId !== null && learningKey === actionKey({ kind: 'param', blockId, paramKey: key })

  const renderKnob = (key: string, labelOverride?: string, size = 40) => {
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

  const renderSwitch = (key: string, labelOverride?: string, inHeader = false) => {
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
          {...(inHeader ? { size: 'small' as const, labelPosition: 'left' as const } : {})}
          label={labelOverride ?? field.label}
          checked={checked}
          onChange={(next) => setParam(field.key, next ? 1 : 0)}
        />
      </div>
    )
  }

  /** `width` is fixed, so that picking a longer option never moves the layout. */
  const renderSelect = (key: string, caption?: string, width = 82) => {
    const field = getSelect(key)
    if (!field) return null
    const current =
      typeof values[field.key] === 'string' ? (values[field.key] as string) : field.defaultValue
    return (
      <div
        key={field.key}
        className={styles.selectCell}
        style={{ inlineSize: width }}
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
          {caption ?? field.label}
        </span>
      </div>
    )
  }

  /** A two-option setting (off/on) as a rocker switch. */
  const renderToggle = (key: string, labelOverride?: string) => {
    const field = getSelect(key)
    if (!field) return null
    return (
      <div key={field.key} className={styles.switchCell} title={field.description}>
        <HardwareSwitch
          label={labelOverride ?? field.label}
          checked={(values[field.key] ?? field.defaultValue) === 'on'}
          onChange={(next) => setParam(field.key, next ? 'on' : 'off')}
        />
      </div>
    )
  }

  return { renderKnob, renderSwitch, renderSelect, renderToggle }
}
