import { namedOptions, paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'
import { PALETTES } from './palettes'

/**
 * "Aura Smoke" - coloured smoke pouring in from the edges of the frame, lit by
 * a breathing aura and stirred by the pointer. From Sabo Sugi's "Aura Smoke
 * Edges" CodePen, with its "Preset 1" as the defaults.
 */
export const CUSTOM = 'Custom'

const animation = paramGroup('Animation')
const geometry = paramGroup('Geometry')
const pointer = paramGroup('Pointer')
const material = paramGroup('Material')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

const customOnly = { description: 'Used when the palette is Custom.' }

const params = [
  animation.number('speed', 'Speed', [0, 3, 0.01], 0.7),
  animation.number('colorDrift', 'Colour drift', [-2, 2, 0.01], 0.35),
  animation.number('breathing', 'Aura breathing', [0, 1, 0.01], 0.35),
  animation.action('restart', 'Restart smoke'),

  geometry.number('smokeLength', 'Smoke length', [0.05, 0.5, 0.01], 0.42, {
    description: 'How far in the smoke reaches. 0.5 is the centre of the short side.',
  }),
  geometry.number('shapeSmoothness', 'Shape smoothness', [0, 1, 0.01], 0.53, {
    description: '0 is torn wisps, 1 is large silky shapes.',
  }),
  geometry.number('swirlScale', 'Swirl scale', [0.6, 4, 0.01], 1.49),
  geometry.number('turbulence', 'Turbulence', [0, 2.5, 0.01], 1.24),
  geometry.number('inwardFlow', 'Inward flow', [0, 2, 0.01], 0.77),
  geometry.number('orbitFlow', 'Orbit flow', [-2, 2, 0.01], 0.35),

  pointer.number('mouseForce', 'Pointer force', [0, 3, 0.01], 0.31),
  pointer.number('mouseRadius', 'Pointer radius', [0.03, 0.3, 0.01], 0.1),

  material.number('smokeDensity', 'Smoke density', [0, 3, 0.01], 1.05),
  material.number('smokeSoftness', 'Smoke softness', [0, 1, 0.01], 0.21),
  material.number('relief', 'Relief', [0, 1, 0.01], 0.23),

  colors.select(
    'palette',
    'Palette',
    namedOptions([...Object.keys(PALETTES), CUSTOM]),
    'Ember Orchid',
  ),
  colors.number('colorShift', 'Colour position', [0, 1, 0.001], 0, {
    wrap: true,
    description: 'Moves the palette around the frame.',
  }),
  colors.number('colorSpread', 'Colour repeats', [1, 4, 1], 1),
  colors.number('saturation', 'Saturation', [0, 1.6, 0.01], 1.1),
  colors.color('background', 'Background', '#050409'),
  colors.color('color1', 'Custom colour 1', '#ff8a2a', customOnly),
  colors.color('color2', 'Custom colour 2', '#ff3b3b', customOnly),
  colors.color('color3', 'Custom colour 3', '#e0218a', customOnly),
  colors.color('color4', 'Custom colour 4', '#7a1fff', customOnly),
  colors.color('color5', 'Custom colour 5', '#ff5fa8', customOnly),

  lighting.number('auraIntensity', 'Aura intensity', [0, 3, 0.01], 1),
  lighting.number('auraWidth', 'Aura width', [0.03, 0.5, 0.01], 0.16),
  lighting.number('selfShadow', 'Self shadow', [0, 1.5, 0.01], 0.6),

  post.number('exposure', 'Exposure', [0.2, 3, 0.01], 1),
  post.number('grain', 'Grain', [0, 1, 0.01], 0.25),

  quality.select(
    'smokeResolution',
    'Smoke resolution',
    namedOptions(['360', '540', '720', '1080']),
    '720',
    { description: 'Cells on the short side of the smoke.' },
  ),
]

export const auraSmoke: SceneDefinition = {
  id: 'aura-smoke',
  name: 'Aura Smoke',
  description: 'Coloured smoke pours in from the edges and glows with your playing.',
  kind: 'fluid',
  audioGesture: 'stir',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a2a3a1-94b1-7b47-828e-67c9e55db11d',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing lights the frame and pushes the smoke further in.
    route('aura-vol', 'auraIntensity', 'volume', 0.25, 'ease', 0.02, 0.2),
    route('inward-vol', 'inwardFlow', 'volume', 0.3, 'ease', 0.05, 0.3),
    // Attacks flash the edge.
    route('width-onset', 'auraWidth', 'onset', 0.2, 'ease', 0, 0.15),
    // Bass stirs it; held notes keep it moving.
    route('turb-low', 'turbulence', 'bandLow', 0.25, 'ease', 0.03, 0.25),
    route('speed-sustain', 'speed', 'sustain', 0.2, 'ease', 0.1, 0.5),
    // Vibrato swings the smoke around the frame.
    route('orbit-vib', 'orbitFlow', 'vibrato', 0.3, 'linear', 0.05, 0.3),
    // Pitch: note -> palette position.
    route('color-note', 'colorShift', 'pitchClass', 1, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
