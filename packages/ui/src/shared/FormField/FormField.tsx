import { forwardRef, useId, type ComponentPropsWithRef, type InputHTMLAttributes } from 'react'
import { Select, type SelectProps } from '../Select/Select'
import styles from './FormField.module.css'

export type SelectFieldProps = SelectProps

export function SelectField(props: SelectFieldProps) {
  return <Select {...props} />
}

export interface InputFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Optional visible label rendered above the input. Omit for standalone inputs (pass aria-label). */
  label?: string | undefined
}

export const InputField = forwardRef<HTMLInputElement, InputFieldProps>(function InputField(
  { label, id, className, ...props },
  ref,
) {
  const autoId = useId()
  const fieldId = id ?? (label ? label.toLowerCase().replace(/\s+/g, '-') : autoId)
  const inputClass = className ? `${styles.input} ${className}` : styles.input

  if (!label) {
    return <input ref={ref} className={inputClass} id={id} {...props} />
  }

  return (
    <label className={styles.field} htmlFor={fieldId}>
      <span className={styles.label}>{label}</span>
      <input ref={ref} className={inputClass} id={fieldId} {...props} />
    </label>
  )
})

export interface TextAreaFieldProps extends ComponentPropsWithRef<'textarea'> {
  /** Visible label rendered above the text. Omit it only with an aria-label. */
  label?: string | undefined
}

/** A few lines of text, resizable in height. */
export function TextAreaField({ label, id, className, ...props }: TextAreaFieldProps) {
  const autoId = useId()
  const fieldId = id ?? autoId
  const area = (
    <textarea
      {...props}
      id={fieldId}
      className={`${styles.input} ${styles.textarea} ${className ?? ''}`}
    />
  )
  if (!label) return area
  return (
    <label className={styles.field} htmlFor={fieldId}>
      <span className={styles.label}>{label}</span>
      {area}
    </label>
  )
}
