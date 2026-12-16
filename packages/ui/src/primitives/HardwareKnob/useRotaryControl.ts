import { useCallback, useRef, useState } from 'react'
import { clamp } from './geometry'

const DRAG_RANGE_PX = 150

export interface UseRotaryControlOptions {
  value: number
  min: number
  max: number
  step: number
  defaultValue?: number | undefined
  disabled: boolean
  onChange: (value: number) => void
}

export function useRotaryControl({
  value,
  min,
  max,
  step,
  defaultValue,
  disabled,
  onChange,
}: UseRotaryControlOptions) {
  const dragState = useRef<{ startY: number; startValue: number; lastValue: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [pointerFocus, setPointerFocus] = useState(false)

  const quantize = useCallback(
    (next: number) => clamp(Math.round(next / step) * step, min, max),
    [min, max, step],
  )

  const commit = useCallback(
    (next: number) => {
      const quantized = quantize(next)
      if (!Object.is(quantized, value)) onChange(quantized)
    },
    [quantize, value, onChange],
  )

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (disabled) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    setPointerFocus(true)
    event.currentTarget.focus({ preventScroll: true })
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {}
    dragState.current = { startY: event.clientY, startValue: value, lastValue: value }
    setDragging(true)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragState.current
    if (!drag) return
    const range = event.shiftKey ? DRAG_RANGE_PX * 4 : DRAG_RANGE_PX
    const deltaY = drag.startY - event.clientY
    const deltaValue = (deltaY / range) * (max - min)
    const next = quantize(drag.startValue + deltaValue)
    if (Object.is(next, drag.lastValue)) return
    drag.lastValue = next
    onChange(next)
  }

  const endDrag = (event: React.PointerEvent<HTMLElement>) => {
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {}
    dragState.current = null
    setDragging(false)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (disabled) return
    const bigStep = (max - min) / 20
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowRight':
        event.preventDefault()
        setPointerFocus(false)
        commit(value + step)
        break
      case 'ArrowDown':
      case 'ArrowLeft':
        event.preventDefault()
        setPointerFocus(false)
        commit(value - step)
        break
      case 'PageUp':
        event.preventDefault()
        setPointerFocus(false)
        commit(value + bigStep)
        break
      case 'PageDown':
        event.preventDefault()
        setPointerFocus(false)
        commit(value - bigStep)
        break
      case 'Home':
        event.preventDefault()
        setPointerFocus(false)
        commit(min)
        break
      case 'End':
        event.preventDefault()
        setPointerFocus(false)
        commit(max)
        break
    }
  }

  const handleDoubleClick = () => {
    if (disabled || defaultValue === undefined) return
    commit(defaultValue)
  }

  const handleBlur = () => {
    setPointerFocus(false)
  }

  return {
    dragging,
    pointerFocus,
    sliderProps: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onKeyDown: handleKeyDown,
      onDoubleClick: handleDoubleClick,
      onBlur: handleBlur,
    },
  }
}
