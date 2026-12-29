import { paramGroup, route } from '../../sceneParams'
import type { SceneDefinition, SceneParam } from '../../types'

const disk = paramGroup('Disk')
const colour = paramGroup('Colour')
const sky = paramGroup('Sky')
const motion = paramGroup('Motion')
const camera = paramGroup('Camera')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

const params: readonly SceneParam[] = [
  disk.number('innerEdge', 'Inner edge', [1.6, 5, 0.05], 2.6, {
    description: 'Where the disk starts, in horizon radii.',
  }),
  disk.number('outerEdge', 'Outer edge', [5, 14, 0.1], 9.5),
  disk.number('density', 'Density', [0.1, 3, 0.05], 1.1),
  disk.number('streaks', 'Streaks', [0, 1, 0.01], 0.75, {
    description: 'How strongly the gas breaks up into threads.',
  }),
  disk.number('beaming', 'Beaming', [0, 1, 0.01], 0.55, {
    description: 'How much brighter the side turning towards you gets.',
  }),
  disk.number('lensing', 'Lensing', [0, 1.4, 0.01], 1, {
    description: 'How much light bends. 1 is a real black hole.',
  }),

  colour.color('hotColor', 'Hot', '#fff1dc'),
  colour.color('warmColor', 'Warm', '#ff8a3c'),
  colour.color('coolColor', 'Cool', '#8c1f2f'),
  colour.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colour.number('glow', 'Glow', [0.1, 5, 0.05], 1.1),

  sky.number('stars', 'Stars', [0, 3, 0.05], 1),
  sky.number('dust', 'Dust', [0, 3, 0.05], 0.7),

  motion.number('spinSpeed', 'Spin speed', [-3, 3, 0.05], 0.8),
  motion.number('spinKick', 'Spin kick', [0, 3, 0.05], 0, {
    description: 'Extra spin, driven by attacks.',
  }),
  motion.toggle('paused', 'Paused', false),

  camera.number('distance', 'Distance', [8, 40, 0.5], 19),
  camera.number('elevation', 'Elevation', [-85, 85, 0.5], 11, { unit: '°' }),
  camera.number('roll', 'Roll', [-90, 90, 0.5], -14, { unit: '°' }),
  camera.number('fov', 'FOV', [20, 80, 0.5], 46, { unit: '°' }),
  camera.number('orbitSpeed', 'Orbit speed', [-0.5, 0.5, 0.005], 0.03),
  camera.number('dragSensitivity', 'Drag sensitivity', [0.1, 3, 0.05], 1),
  camera.action('resetView', 'Reset view'),

  post.number('bloomStrength', 'Bloom strength', [0, 2, 0.01], 0.22),
  post.number('bloomRadius', 'Bloom radius', [0, 1, 0.01], 0.35),
  post.number('exposure', 'Exposure', [0.2, 3, 0.05], 1.1),

  quality.select(
    'steps',
    'Light path steps',
    [
      { value: '80', label: 'Low' },
      { value: '140', label: 'Medium' },
      { value: '240', label: 'High' },
    ],
    '140',
    { rebuild: true },
  ),
]

export const eventHorizon: SceneDefinition = {
  id: 'event-horizon',
  name: 'Event Horizon',
  description: 'A black hole that bends the light of the glowing disk and the stars behind it.',
  kind: 'nature',
  audioGesture: 'sway',
  credit: {
    author: 'OpenAxe',
    url: 'https://github.com/pauloedspinho20/OpenAxe',
    license: 'GPL-3.0',
    note: 'Original scene. Follows each ray of light with the Schwarzschild equation.',
  },
  params,
  modulations: [
    route('glow-volume', 'glow', 'volume', 0.15, 'ease', 0.02, 0.3),
    route('glow-onset', 'glow', 'onset', 0.08, 'ease'),
    route('spin-sustain', 'spinSpeed', 'sustain', 0.2, 'linear', 0.05, 0.6),
    route('kick-onset', 'spinKick', 'onset', 0.6, 'ease'),
    route('density-low', 'density', 'bandLow', 0.25, 'ease', 0.04, 0.3),
    route('streaks-grit', 'streaks', 'grit', 0.25, 'ease', 0.05, 0.3),
    route('hue-note', 'hueShift', 'pitchClass', 0.08, 'linear', 0.25, 0.3),
    route('stars-high', 'stars', 'bandHigh', 0.25, 'ease', 0.02, 0.3),
    route('bloom-onset', 'bloomStrength', 'onset', 0.05, 'ease'),
  ],
  load: () => import('./scene'),
}
