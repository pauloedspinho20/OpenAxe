import { paramGroup, route } from '../../sceneParams'
import type { SceneDefinition, SceneParam } from '../../types'

const shape = paramGroup('Shape')
const line = paramGroup('Line')
const fill = paramGroup('Fill')
const colour = paramGroup('Colour')
const motion = paramGroup('Motion')
const view = paramGroup('View')
const post = paramGroup('Post')

const params: readonly SceneParam[] = [
  shape.select(
    'sides',
    'Starting shape',
    [
      { value: '3', label: 'Triangle' },
      { value: '4', label: 'Square' },
      { value: '5', label: 'Pentagon' },
      { value: '6', label: 'Hexagon' },
    ],
    '3',
  ),
  shape.number('fold', 'Fold', [-80, 85, 0.5], 60, {
    unit: '°',
    description: 'Angle of every spike. 60 is the Koch snowflake, 0 is flat, below 0 cuts inwards.',
  }),
  shape.number('detail', 'Detail', [0, 7, 0.05], 5, {
    description: 'How many times each edge folds into smaller spikes.',
  }),

  line.number('lineWidth', 'Width', [0.5, 10, 0.1], 1),
  line.number('lineGlow', 'Glow', [0, 3, 0.05], 0.5),
  line.number('flash', 'Flash', [0, 3, 0.05], 0, {
    description: 'Extra line brightness, driven by attacks.',
  }),
  line.number('echoes', 'Echoes', [0, 2, 0.01], 0.45, {
    description: 'Outlines that travel away from the edge.',
  }),
  line.number('echoSpacing', 'Echo spacing', [0.03, 0.3, 0.005], 0.1),

  fill.number('fillAmount', 'Amount', [0, 2, 0.01], 0.95),
  fill.number('fillScale', 'Scale', [0.5, 10, 0.1], 3.6),
  fill.number('veins', 'Veins', [0, 2, 0.01], 0.7),

  colour.color('lineColor', 'Line', '#e9f7ff'),
  colour.color('deepColor', 'Deep', '#0a2350'),
  colour.color('midColor', 'Middle', '#1f8fb8'),
  colour.color('brightColor', 'Bright', '#ffab66'),
  colour.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),

  motion.number('flowSpeed', 'Flow speed', [0, 2, 0.01], 0.25),
  motion.number('echoSpeed', 'Echo speed', [-2, 2, 0.01], 0.35),
  motion.number('spinSpeed', 'Spin speed', [-1, 1, 0.01], 0.05),
  motion.toggle('paused', 'Paused', false),

  view.number('size', 'Size', [0.2, 4, 0.01], 0.8),
  view.number('dragSensitivity', 'Drag sensitivity', [0.1, 3, 0.05], 1),
  view.action('resetView', 'Reset view'),

  post.number('bloomStrength', 'Bloom strength', [0, 2, 0.01], 0.1),
  post.number('bloomRadius', 'Bloom radius', [0, 1, 0.01], 0.3),
  post.number('exposure', 'Exposure', [0.2, 3, 0.05], 1.2),
]

export const kochBloom: SceneDefinition = {
  id: 'koch-bloom',
  name: 'Koch Bloom',
  description: 'A snowflake fractal whose spikes fold open and closed. Drag sideways to fold it.',
  kind: 'fractal',
  audioGesture: 'sway',
  credit: {
    author: 'OpenAxe',
    url: 'https://github.com/pauloedspinho20/OpenAxe',
    license: 'GPL-3.0',
    note: 'Original scene, based on the curve Helge von Koch described in 1904.',
  },
  params,
  modulations: [
    route('fold-volume', 'fold', 'volume', 0.07, 'ease', 0.05, 0.45),
    route('detail-sustain', 'detail', 'sustain', 0.06, 'linear', 0.1, 0.6),
    route('flash-onset', 'flash', 'onset', 0.2, 'ease'),
    route('echoes-low', 'echoes', 'bandLow', 0.3, 'ease', 0.03, 0.35),
    route('veins-grit', 'veins', 'grit', 0.3, 'ease', 0.05, 0.3),
    route('fill-volume', 'fillAmount', 'volume', 0.2, 'ease', 0.03, 0.3),
    route('hue-note', 'hueShift', 'pitchClass', 0.12, 'linear', 0.25, 0.3),
    route('size-onset', 'size', 'onset', 0.015, 'ease', 0.01, 0.2),
  ],
  load: () => import('./scene'),
}
