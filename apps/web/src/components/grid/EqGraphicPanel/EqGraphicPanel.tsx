import type { MouseEvent } from 'react'
import { HardwareButton, HardwareFader } from '@openaxe/ui'
import { EQ_GRAPHIC_BANDS, type ParamFieldSchema } from '../../../effects/paramSchema'
import type { EffectParams } from '../../../engine/blocks/Block'
import styles from './EqGraphicPanel.module.css'

interface Props {
  /** The ten band fields of the EQ schema. */
  fields: ParamFieldSchema[]
  values: EffectParams
  setParam: (key: string, value: number) => void
  onOpenMidiMenu: (field: ParamFieldSchema) => (e: MouseEvent) => void
}

const fmtDb = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`

/** Ten octave faders (graphic mode). The curve they make is drawn over the spectrum. */
export function EqGraphicPanel({ fields, values, setParam, onOpenMidiMenu }: Props) {
  return (
    <div className={styles.panel} data-tour="eq-graphic-panel">
      <div className={styles.faders}>
        {fields.map((field) => {
          if (field.control !== 'knob') return null
          const value = values[field.key]
          return (
            <div key={field.key} onContextMenu={onOpenMidiMenu(field)}>
              <HardwareFader
                label={field.label}
                value={typeof value === 'number' ? value : 0}
                min={field.min}
                max={field.max}
                step={field.step}
                snapTo={0}
                length={80}
                valueDisplay="tooltip"
                formatValue={fmtDb}
                onChange={(v) => setParam(field.key, v)}
              />
            </div>
          )
        })}
      </div>
      <div>
        <HardwareButton
          label="Flatten"
          size="small"
          onClick={() => {
            for (const b of EQ_GRAPHIC_BANDS) setParam(b.key, 0)
          }}
        />
      </div>
    </div>
  )
}
