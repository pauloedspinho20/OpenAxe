import { useEffect, useState } from 'react'

export interface ElementPickerProps {
  active: boolean
  onSelect: (element: HTMLElement, label: string, selector: string) => void
  onCancel: () => void
}

function describeElement(el: HTMLElement): { label: string; selector: string } {
  const tour = el.getAttribute('data-tour')
  if (tour) return { label: `data-tour="${tour}"`, selector: `[data-tour="${tour}"]` }

  const role = el.getAttribute('role')
  const aria = el.getAttribute('aria-label')
  if (role && aria) {
    return { label: `${role}: ${aria}`, selector: `[role="${role}"][aria-label="${aria}"]` }
  }

  const testId = el.getAttribute('data-testid')
  if (testId) return { label: `testid="${testId}"`, selector: `[data-testid="${testId}"]` }

  const tag = el.tagName.toLowerCase()
  const id = el.id ? `#${el.id}` : ''
  return { label: `${tag}${id}`, selector: id || tag }
}

/**
 * Interactive DOM element picker overlay. Hover any element in the app to
 * preview its bounding box, click to lock it as the screenshot/video target,
 * or press Escape to cancel.
 */
export function ElementPicker({ active, onSelect, onCancel }: ElementPickerProps) {
  const [hovered, setHovered] = useState<{
    rect: DOMRect
    label: string
  } | null>(null)

  useEffect(() => {
    if (!active) {
      setHovered(null)
      return
    }

    const isStudioElement = (target: EventTarget | null): boolean =>
      target instanceof Element && !!target.closest('[data-media-studio-ui="true"]')

    const onMove = (e: MouseEvent) => {
      if (isStudioElement(e.target)) {
        setHovered(null)
        return
      }
      const el = document.elementFromPoint(e.clientX, e.clientY)
      if (!(el instanceof HTMLElement) || isStudioElement(el)) {
        setHovered(null)
        return
      }
      const { label } = describeElement(el)
      setHovered({ rect: el.getBoundingClientRect(), label })
    }

    const onClick = (e: MouseEvent) => {
      if (isStudioElement(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      const el = document.elementFromPoint(e.clientX, e.clientY)
      if (!(el instanceof HTMLElement) || isStudioElement(el)) return
      const { label, selector } = describeElement(el)
      onSelect(el, label, selector)
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onCancel()
      }
    }

    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('click', onClick, true)
    window.addEventListener('keydown', onKey, true)
    document.body.style.cursor = 'crosshair'

    return () => {
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('keydown', onKey, true)
      document.body.style.cursor = ''
    }
  }, [active, onSelect, onCancel])

  if (!active || !hovered) return null

  return (
    <div
      data-media-studio-ui="true"
      style={{
        position: 'fixed',
        left: hovered.rect.left,
        top: hovered.rect.top,
        width: hovered.rect.width,
        height: hovered.rect.height,
        border: '2px solid #ff5a1f',
        background: 'rgba(255, 90, 31, 0.12)',
        pointerEvents: 'none',
        zIndex: 99998,
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: Math.max(-24, -hovered.rect.top),
          background: '#ff5a1f',
          color: '#101010',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: 11,
          fontWeight: 700,
          padding: '2px 6px',
          borderRadius: 3,
          whiteSpace: 'nowrap',
        }}
      >
        {hovered.label} · {Math.round(hovered.rect.width)}×{Math.round(hovered.rect.height)}
      </div>
    </div>
  )
}
