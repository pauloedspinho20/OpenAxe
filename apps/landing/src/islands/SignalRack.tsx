/**
 * The home page's playable rack: a fixed chain of real block kinds whose
 * controls come from the app's own param schema (labels, ranges, defaults,
 * value formatting and knob tapers), drawn with the app's own controls. It
 * makes no sound; it shows what each block offers.
 */
import {
  BlockIcon,
  ButtonGroup,
  HardwareButton,
  HardwareKnob,
  MediumMeter,
  Panel,
  Select,
  type BlockKind,
} from '@openaxe/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BLOCK_KIND_LABELS,
  BLOCK_KIND_VENDORS,
} from '../../../web/src/components/grid/blockOptions'
import { knobMapping } from '../../../web/src/effects/knobTaper'
import { getParamSchema, type ParamFieldSchema } from '../../../web/src/effects/paramSchema'
import styles from './SignalRack.module.css'

type Values = Record<string, number | string>
type KnobField = Extract<ParamFieldSchema, { control: 'knob' }>

/** Guitar in, out to the speakers: the order most rigs start from. */
const CHAIN: readonly BlockKind[] = [
  'noise-gate',
  'compressor',
  'pedal',
  'amp',
  'cab',
  'delay',
  'reverb',
]

function defaultsFor(kind: BlockKind, current: Values = {}): Values {
  const values: Values = {}
  for (const field of getParamSchema(kind, current)) values[field.key] = field.defaultValue
  return values
}

function shownFields(kind: BlockKind, values: Values): ParamFieldSchema[] {
  return getParamSchema(kind, values).filter(
    (field) => !field.detailsOnly && (!field.visible || field.visible(values)),
  )
}

function Knob({
  field,
  value,
  onChange,
}: {
  field: KnobField
  value: number
  onChange: (value: number) => void
}) {
  const mapping = useMemo(() => knobMapping(field), [field])
  return (
    <HardwareKnob
      label={field.label}
      value={mapping.toKnob(value)}
      min={mapping.min}
      max={mapping.max}
      step={mapping.step}
      defaultValue={mapping.defaultValue}
      formatValue={mapping.formatValue}
      description={field.description}
      size={52}
      onChange={(next) => onChange(mapping.fromKnob(next))}
    />
  )
}

/** A slowly moving level for the meters, still when the visitor asks for reduced motion. */
function useLevel(host: React.RefObject<HTMLElement | null>, running: boolean): number {
  const [level, setLevel] = useState(0.5)
  useEffect(() => {
    if (!running || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let visible = false
    const observer = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting)
    })
    if (host.current) observer.observe(host.current)
    let phase = 0
    const id = window.setInterval(() => {
      if (!visible) return
      phase += 0.45
      setLevel(0.5 + Math.sin(phase) * 0.14 + Math.sin(phase * 2.7) * 0.06)
    }, 120)
    return () => {
      observer.disconnect()
      window.clearInterval(id)
    }
  }, [host, running])
  return running ? level : 0
}

export default function SignalRack() {
  const [selected, setSelected] = useState<BlockKind>('amp')
  const [values, setValues] = useState<Record<string, Values>>(() =>
    Object.fromEntries(CHAIN.map((kind) => [kind, defaultsFor(kind)])),
  )
  const [bypassed, setBypassed] = useState<ReadonlySet<BlockKind>>(new Set())
  const [power, setPower] = useState(true)
  const host = useRef<HTMLDivElement>(null)
  const level = useLevel(host, power)

  const blockValues = values[selected] ?? {}
  const fields = shownFields(selected, blockValues)
  const selects = fields.filter((f) => f.control === 'select')
  const knobs = fields.filter((f): f is KnobField => f.control === 'knob')
  const toggles = fields.filter((f) => f.control === 'toggle')
  const isBypassed = bypassed.has(selected)
  const isDirty = fields.some((f) => blockValues[f.key] !== f.defaultValue)

  const setParam = (key: string, value: number | string) =>
    setValues((prev) => ({ ...prev, [selected]: { ...prev[selected], [key]: value } }))

  const toggleBypass = () =>
    setBypassed((prev) => {
      const next = new Set(prev)
      if (next.has(selected)) next.delete(selected)
      else next.add(selected)
      return next
    })

  const outLevel = Math.min(1, level * (1 - bypassed.size * 0.04))

  return (
    <div ref={host} className={styles.rack}>
      <div className={styles.chain}>
        <MediumMeter level={level} label="IN" />
        <ButtonGroup<BlockKind>
          label="Signal chain"
          mode="radiogroup"
          value={selected}
          onChange={setSelected}
          scrollable
          className={styles.blocks}
          items={CHAIN.map((kind) => ({
            value: kind,
            label: BLOCK_KIND_LABELS[kind],
            icon: <BlockIcon kind={kind} size={14} />,
            badge: bypassed.has(kind) ? 'off' : undefined,
            ariaLabel: bypassed.has(kind) ? `${BLOCK_KIND_LABELS[kind]}, bypassed` : undefined,
          }))}
        />
        <MediumMeter level={outLevel} label="OUT" />
      </div>

      <Panel
        label={BLOCK_KIND_LABELS[selected]}
        sublabel={BLOCK_KIND_VENDORS[selected]}
        icon={<BlockIcon kind={selected} size={20} />}
        className={`${styles.panel} ${isBypassed ? styles.bypassed : ''}`}
        corner={
          <div className={styles.corner}>
            <HardwareButton
              label="Bypass"
              size="small"
              active={isBypassed}
              onClick={toggleBypass}
            />
            <HardwareButton
              label="Reset"
              size="small"
              disabled={!isDirty}
              onClick={() =>
                setValues((prev) => ({ ...prev, [selected]: defaultsFor(selected, blockValues) }))
              }
            />
            <HardwareButton
              label={power ? 'Signal on' : 'Signal off'}
              size="small"
              active={power}
              onClick={() => setPower((p) => !p)}
            />
          </div>
        }
      >
        <div className={styles.controls}>
          {selects.length > 0 && (
            <div className={styles.selects}>
              {selects.map((field) => (
                <Select
                  key={field.key}
                  label={field.label}
                  value={String(blockValues[field.key] ?? field.defaultValue)}
                  onChange={(e) => setParam(field.key, e.target.value)}
                >
                  {field.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ))}
            </div>
          )}
          {knobs.length > 0 || toggles.length > 0 ? (
            <div className={styles.knobs}>
              {knobs.map((field) => (
                <Knob
                  key={field.key}
                  field={field}
                  value={Number(blockValues[field.key] ?? field.defaultValue)}
                  onChange={(v) => setParam(field.key, v)}
                />
              ))}
              {toggles.map((field) => (
                <HardwareButton
                  key={field.key}
                  label={field.buttonLabel}
                  ariaLabel={field.ariaLabel}
                  size="small"
                  active={Number(blockValues[field.key]) === field.max}
                  onClick={() =>
                    setParam(
                      field.key,
                      Number(blockValues[field.key]) === field.max ? field.min : field.max,
                    )
                  }
                />
              ))}
            </div>
          ) : (
            <p className={styles.note}>
              Loads any <code>.nam</code> capture: drop your own or browse Tone3000.
            </p>
          )}
        </div>
      </Panel>
    </div>
  )
}
