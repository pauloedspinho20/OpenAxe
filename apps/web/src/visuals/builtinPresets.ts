/** Presets every scene has: how strongly it reacts, and how fast it moves. */
import type { ParamValues, SceneDefinition } from './types'
import type { VisualPreset } from './visualsStore'

const LEVELS = [
  { id: 'builtin:calm', name: 'Calm', reaction: 0.5, pace: 0.6 },
  { id: 'builtin:balanced', name: 'Balanced', reaction: 1, pace: 1 },
  { id: 'builtin:intense', name: 'Intense', reaction: 1.6, pace: 1.35 },
] as const

export const BALANCED_ID = 'builtin:balanced'

/** The setting that sets a scene's overall speed: the first of these it has. */
const PACE_KEYS = [
  'timeScale',
  'flowSpeed',
  'speed',
  'animSpeed',
  'swimSpeed',
  'rotSpeed',
  'spinSpeed',
  'orbitSpeed',
]

export function builtinPresets(def: SceneDefinition): VisualPreset[] {
  const key = PACE_KEYS.find((k) => def.params.some((p) => p.key === k && p.type === 'number'))
  const speed = def.params.find((p) => p.key === key)
  return LEVELS.map(({ id, name, reaction, pace }) => {
    const params: ParamValues = {}
    if (speed?.type === 'number' && pace !== 1) {
      const v = Math.min(speed.max, Math.max(speed.min, speed.default * pace))
      params[speed.key] = Number(v.toFixed(3))
    }
    return { id, name, params, modulations: null, reaction, updatedAt: 0 }
  })
}
