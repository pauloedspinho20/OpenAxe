/**
 * Tuning panel for the hero background (the landing and the app's power
 * gate share HERO_SETTINGS). Lists every Cymatics param the way the VISUALS
 * panel does, plus the hero's own settings, and copies the result as JSON in
 * HERO_SETTINGS' shape.
 *
 * Mounted in local dev only (see ./HeroVisual.tsx), closed by default. Click
 * "Tune hero", press Alt+Shift+T, or open the page with `?tune` to expand it.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { HardwareButton, Select } from '@openaxe/ui'

import './TunePanel.css'

import { cymatics } from '../../../web/src/visuals/scenes/cymatics/definition'
import type { SceneParam } from '../../../web/src/visuals/types'
import { formatNumber } from '../../../web/src/visuals/ui/format'
import {
  exportSettings,
  heroStore,
  HIDDEN_SCENE_PARAMS,
  LANDING_PARAMS,
} from '../../../web/src/visuals/hero/settings'

const SCENE_GROUPS = (() => {
  const groups = new Map<string, SceneParam[]>()
  for (const p of cymatics.params) {
    if (HIDDEN_SCENE_PARAMS.has(p.key)) continue
    groups.set(p.group, [...(groups.get(p.group) ?? []), p])
  }
  return [...groups]
})()

function Slider(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit?: string | undefined
  /** Only report the value on release (params that rebuild the scene). */
  commitOnRelease?: boolean | undefined
  onChange: (v: number) => void
}) {
  const [draft, setDraft] = useState<number | null>(null)
  const shown = draft ?? props.value
  const release = () => {
    if (draft === null) return
    setDraft(null)
    if (draft !== props.value) props.onChange(draft)
  }
  return (
    <label className="tune-row">
      <span>{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={shown}
        onChange={(e) => {
          const v = Number(e.target.value)
          if (props.commitOnRelease) setDraft(v)
          else props.onChange(v)
        }}
        onPointerUp={release}
        onKeyUp={release}
        onBlur={release}
      />
      <output>
        {formatNumber(shown, props.step)}
        {props.unit ?? ''}
      </output>
    </label>
  )
}

function SceneControl({ param }: { param: SceneParam }) {
  const value = useSyncExternalStore(heroStore.subscribe, () => heroStore.get().scene[param.key])
  const set = (v: string | number | boolean) => heroStore.setScene(param.key, v)
  switch (param.type) {
    case 'number':
      return (
        <Slider
          label={param.label}
          value={typeof value === 'number' ? value : param.default}
          min={param.min}
          max={param.max}
          step={param.step}
          unit={param.unit}
          commitOnRelease={param.rebuild}
          onChange={set}
        />
      )
    case 'boolean':
      return (
        <label className="tune-row">
          <span>{param.label}</span>
          <input type="checkbox" checked={value === true} onChange={(e) => set(e.target.checked)} />
          <span />
        </label>
      )
    case 'color':
      return (
        <label className="tune-row">
          <span>{param.label}</span>
          <input
            type="color"
            value={typeof value === 'string' ? value : param.default}
            onChange={(e) => set(e.target.value)}
          />
          <span />
        </label>
      )
    case 'select':
      return (
        <div className="tune-row">
          <span>{param.label}</span>
          <Select
            aria-label={param.label}
            value={typeof value === 'string' ? value : param.default}
            onChange={(e) => set(e.target.value)}
          >
            {param.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <span />
        </div>
      )
    case 'action':
      return null
  }
}

export function TunePanel({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const state = useSyncExternalStore(heroStore.subscribe, heroStore.get)
  const [open, setOpen] = useState(defaultOpen)
  const [copied, setCopied] = useState<string | null>(null)
  const json = JSON.stringify(exportSettings(state), null, 2)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.code === 'KeyT') {
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json)
      setCopied('Copied: paste it in the chat')
    } catch {
      setCopied('Copy blocked: select the text below')
    }
  }

  const panel = !open ? (
    <div className="tune-panel tune-panel--closed">
      <HardwareButton size="small" label="Tune hero" onClick={() => setOpen(true)} />
    </div>
  ) : (
    <aside className="tune-panel" aria-label="Hero background tuning">
      <header className="tune-head">
        <strong>Hero tuning</strong>
        <HardwareButton size="small" label="Hide" onClick={() => setOpen(false)} />
      </header>
      <div className="tune-body">
        <section>
          <h4>Landing</h4>
          {LANDING_PARAMS.map((p) => (
            <Slider
              key={p.key}
              label={p.label}
              value={state.landing[p.key]}
              min={p.min}
              max={p.max}
              step={p.step}
              onChange={(v) => heroStore.setLanding(p.key, v)}
            />
          ))}
        </section>
        {SCENE_GROUPS.map(([group, params]) => (
          <section key={group}>
            <h4>{group}</h4>
            {params.map((p) => (
              <SceneControl key={p.key} param={p} />
            ))}
          </section>
        ))}
      </div>
      <footer className="tune-foot">
        <div className="tune-actions">
          <HardwareButton size="small" label="Copy values" onClick={() => void copy()} />
          <HardwareButton size="small" label="Reset" onClick={heroStore.reset} />
        </div>
        {copied && <p className="tune-note">{copied}</p>}
        <textarea readOnly value={json} rows={6} aria-label="Exported values" />
      </footer>
    </aside>
  )

  return typeof document !== 'undefined' ? createPortal(panel, document.body) : null
}
