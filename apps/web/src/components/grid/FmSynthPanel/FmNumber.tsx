import { useState } from 'react'
import { InputField } from '@openaxe/ui'
import type { ParamFieldSchema } from '../../../effects/paramSchema'
import styles from './FmSynthDetailsPanel.module.css'

interface Props {
  field: Extract<ParamFieldSchema, { control: 'knob' }>
  value: number
  caption: string
  setParam: (key: string, value: number) => void
}

/** A whole number to type. What is typed applies as soon as it is in range. */
export function FmNumber({ field, value, caption, setParam }: Props) {
  // While being edited it may be empty or out of range, which is not a value yet.
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <label className={styles.numberCell} title={field.description}>
      <InputField
        className={styles.number}
        type="number"
        inputMode="numeric"
        aria-label={field.label}
        min={field.min}
        max={field.max}
        step={1}
        value={draft ?? String(value)}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setDraft(e.target.value)
          const next = e.target.valueAsNumber
          if (Number.isInteger(next) && next >= field.min && next <= field.max) {
            setParam(field.key, next)
          }
        }}
        onBlur={() => setDraft(null)}
      />
      <span className={`label ${styles.numberCaption}`} aria-hidden="true">
        {caption}
      </span>
    </label>
  )
}
