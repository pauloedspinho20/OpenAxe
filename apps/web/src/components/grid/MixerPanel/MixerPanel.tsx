import type { MouseEvent } from 'react'
import { HardwareFader, HardwareKnob } from '@openaxe/ui'
import type { GraphRig } from '../../../engine/GraphRig'
import type { EffectParams } from '../../../engine/blocks/Block'
import { gainDb, mixerInputName, type ParamFieldSchema } from '../../../effects/paramSchema'
import { useMixerSchema } from '../../../effects/useMixerSchema'
import { actionKey } from '../../../midi/actions'
import { LiveMeter } from '../../global/LiveMeter/LiveMeter'
import { ParamToggle } from '../../global/ParamToggle/ParamToggle'
import styles from './MixerPanel.module.css'

interface Props {
  blockId: string
  rig: GraphRig | null
  values: EffectParams
  setParam: (key: string, value: number) => void
  /** The control armed for MIDI learn, as an actionKey. */
  learningKey: string | undefined
  onOpenMidiMenu: (field: ParamFieldSchema) => (e: MouseEvent) => void
}

/** A channel strip per Mixer input, named after what feeds it, then the output. */
export function MixerPanel({ blockId, rig, values, setParam, learningKey, onOpenMidiMenu }: Props) {
  const mixer = useMixerSchema(blockId)
  if (!mixer) return null

  const renderControl = (key: string) => {
    const field = mixer.schema.find((f) => f.key === key)
    if (!field || field.control === 'select') return null
    const stored = values[key]
    const value = typeof stored === 'number' ? stored : field.defaultValue
    const highlighted =
      !field.disabled && learningKey === actionKey({ kind: 'param', blockId, paramKey: key })
    const openMenu = (e: MouseEvent) => {
      if (field.disabled) e.preventDefault()
      else onOpenMidiMenu(field)(e)
    }
    if (field.control === 'toggle') {
      const variant = key.endsWith('_mute')
        ? 'danger'
        : key.endsWith('_solo')
          ? 'success'
          : 'default'
      return (
        <ParamToggle
          key={key}
          compact
          variant={variant}
          field={field}
          value={value}
          highlighted={highlighted}
          onChange={(v) => setParam(key, v)}
          onContextMenu={openMenu}
        />
      )
    }
    if (key.endsWith('_pan')) {
      return (
        <HardwareKnob
          key={key}
          label={(field.control === 'knob' && field.shortLabel) || field.label}
          value={value}
          min={field.min}
          max={field.max}
          step={field.step}
          defaultValue={field.defaultValue}
          formatValue={formatPan}
          size={56}
          description={field.description}
          disabled={field.disabled ?? false}
          highlighted={highlighted}
          onChange={(v) => setParam(key, v)}
          onContextMenu={openMenu}
        />
      )
    }
    return (
      <div
        key={key}
        className={`${styles.fader} ${highlighted ? styles.highlighted : ''}`}
        title={field.description}
        onContextMenu={openMenu}
      >
        <HardwareFader
          label={field.label}
          hideLabel
          size="large"
          value={value}
          min={field.min}
          max={field.max}
          step={field.step}
          snapTo={field.defaultValue}
          formatValue={gainDb}
          disabled={field.disabled ?? false}
          onChange={(v) => setParam(key, v)}
        />
      </div>
    )
  }

  return (
    <div className={styles.strips} data-tour="mixer-panel">
      {mixer.inputs.map((input, i) => {
        const name = mixerInputName(input, i)
        return (
          <div
            key={i}
            role="group"
            aria-label={name}
            className={`${styles.strip} ${input.connected ? '' : styles.unwired}`}
          >
            <span className={styles.name} title={name}>
              {name}
            </span>
            {renderControl(`in${i}_pan`)}
            <div className={styles.switches}>
              {renderControl(`in${i}_invert`)}
              {renderControl(`in${i}_mute`)}
              {renderControl(`in${i}_solo`)}
            </div>
            <div className={styles.levels}>
              {renderControl(`in${i}_level`)}
              <LiveMeter
                analyser={
                  input.connected ? (rig?.getMixerInputAnalyser?.(blockId, i) ?? null) : null
                }
              />
            </div>
          </div>
        )
      })}
      <div role="group" aria-label="Output" className={`${styles.strip} ${styles.output}`}>
        <span className={styles.name}>Output</span>
        <div className={styles.levels}>
          {renderControl('out_level')}
          <LiveMeter analyser={rig?.getBlockAnalyser(blockId) ?? null} />
        </div>
      </div>
    </div>
  )
}

function formatPan(value: number): string {
  const percent = Math.round(Math.abs(value) * 100)
  if (percent === 0) return 'C'
  return `${value < 0 ? 'L' : 'R'}${percent}`
}
