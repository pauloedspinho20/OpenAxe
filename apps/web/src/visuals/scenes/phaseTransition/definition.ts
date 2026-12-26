import type { Modulation, SceneDefinition, SceneParam } from '../../types'

/**
 * "Phase Transition" — interactive liquid-to-ice sphere with procedurally baked
 * equirectangular Voronoi crack textures, 15-layer parallax ice depth, vertex
 * displacement, analytical studio reflections and shattering crystal shards.
 * Ported from robert-leitl/phase-transition (MIT) to Three.js TSL / WebGPU.
 */
const params: readonly SceneParam[] = [
  // Phase
  {
    key: 'phase',
    label: 'Freeze phase',
    group: 'Phase',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.005,
    default: 0.92,
    description: '0 = wobbling liquid water sphere, 1 = fractured crystalline ice.',
  },
  {
    key: 'autoCycle',
    label: 'Auto melt/freeze',
    group: 'Phase',
    type: 'boolean',
    default: false,
    description: 'Continuously breathes between liquid water and frozen ice.',
  },
  {
    key: 'cycleSpeed',
    label: 'Cycle speed',
    group: 'Phase',
    type: 'number',
    min: 0.05,
    max: 1.5,
    step: 0.02,
    default: 0.25,
  },
  {
    key: 'wobble',
    label: 'Liquid wobble',
    group: 'Phase',
    type: 'number',
    min: 0,
    max: 2.5,
    step: 0.02,
    default: 1.0,
    description: 'Surface ripple amplitude when liquid or partially thawed.',
  },
  {
    key: 'displacement',
    label: 'Ice displacement',
    group: 'Phase',
    type: 'number',
    min: 0,
    max: 2.5,
    step: 0.02,
    default: 1.0,
    description: 'Vertex displacement along Voronoi ice plates.',
  },
  {
    key: 'parallaxDepth',
    label: 'Parallax depth',
    group: 'Phase',
    type: 'number',
    min: 0,
    max: 0.45,
    step: 0.005,
    default: 0.2,
    description: 'Internal refraction depth across the 15 equirectangular parallax layers.',
  },
  {
    key: 'shardBurst',
    label: 'Shard burst',
    group: 'Phase',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.01,
    default: 0,
    description:
      'Triggers outward crystal shard bursts when driven above 0.45 (e.g. by pick attacks).',
  },
  { key: 'shatter', label: 'Shatter shards', group: 'Phase', type: 'action' },

  // Appearance
  {
    key: 'iceColor',
    label: 'Ice tint',
    group: 'Appearance',
    type: 'color',
    default: '#66ccff',
  },
  {
    key: 'waterColor',
    label: 'Water tint',
    group: 'Appearance',
    type: 'color',
    default: '#1ab3cc',
  },
  {
    key: 'hueShift',
    label: 'Hue shift',
    group: 'Appearance',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.002,
    default: 0,
    wrap: true,
  },
  {
    key: 'envIntensity',
    label: 'Reflection strength',
    group: 'Appearance',
    type: 'number',
    min: 0,
    max: 2.5,
    step: 0.05,
    default: 1.1,
  },
  {
    key: 'contrast',
    label: 'Contrast',
    group: 'Appearance',
    type: 'number',
    min: 0.8,
    max: 2.6,
    step: 0.05,
    default: 1.85,
  },

  // Camera
  {
    key: 'rotSpeed',
    label: 'Spin speed',
    group: 'Camera',
    type: 'number',
    min: -1.5,
    max: 1.5,
    step: 0.01,
    default: 0.18,
  },
  {
    key: 'camDistance',
    label: 'Distance',
    group: 'Camera',
    type: 'number',
    min: 1.8,
    max: 5.5,
    step: 0.05,
    default: 3.0,
  },
  {
    key: 'fov',
    label: 'FOV',
    group: 'Camera',
    type: 'number',
    min: 25,
    max: 75,
    step: 0.5,
    default: 46,
    unit: '°',
  },
  {
    key: 'paused',
    label: 'Paused',
    group: 'Camera',
    type: 'boolean',
    default: false,
  },
  { key: 'resetView', label: 'Reset view', group: 'Camera', type: 'action' },

  // Post
  {
    key: 'bloomStrength',
    label: 'Bloom strength',
    group: 'Post',
    type: 'number',
    min: 0,
    max: 1.5,
    step: 0.02,
    default: 0.35,
  },
  {
    key: 'bloomRadius',
    label: 'Bloom radius',
    group: 'Post',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.02,
    default: 0.45,
  },
  {
    key: 'exposure',
    label: 'Exposure',
    group: 'Post',
    type: 'number',
    min: 0.4,
    max: 2.0,
    step: 0.02,
    default: 1.0,
  },
]

const mod = (
  id: string,
  param: string,
  source: Modulation['source'],
  amount: number,
  curve: Modulation['curve'] = 'linear',
  attack = 0,
  release = 0,
): Modulation => ({ id, param, source, amount, curve, attack, release, enabled: true })

const modulations: readonly Modulation[] = [
  mod('shard-onset', 'shardBurst', 'onset', 0.9, 'expo'),
  mod('wobble-low', 'wobble', 'bandLow', 0.42, 'ease', 0.03, 0.22),
  mod('phase-sustain', 'phase', 'sustain', -0.25, 'ease', 0.08, 0.4),
  mod('disp-lowmid', 'displacement', 'bandLowMid', 0.35, 'ease', 0.04, 0.25),
  mod('env-bright', 'envIntensity', 'brightness', 0.32, 'ease'),
  mod('bloom-vol', 'bloomStrength', 'volume', 0.3, 'ease'),
  mod('bloom-onset', 'bloomStrength', 'onset', 0.25, 'expo'),
  mod('hue-note', 'hueShift', 'pitchClass', 0.18, 'linear', 0.25, 0.35),
  mod('rot-act', 'rotSpeed', 'activity', 0.18, 'ease', 0.3, 0.8),
]

export const phaseTransition: SceneDefinition = {
  id: 'phase-transition',
  name: 'Phase Transition',
  description:
    'Interactive water-to-ice sphere with procedural Voronoi fractures, 15-layer equirectangular parallax depth and shattering crystal shards.',
  credit: {
    author: 'Robert Leitl',
    url: 'https://github.com/robert-leitl/phase-transition',
    license: 'MIT',
    note: 'Ported from robert-leitl/phase-transition (WebGL2/GLSL) to Three.js TSL / WebGPU with procedural equirectangular Voronoi ice bake, analytical studio reflections and audio reactivity.',
  },
  params,
  modulations,
  load: () => import('./scene'),
}
