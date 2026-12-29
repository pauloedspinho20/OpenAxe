import { namedOptions, paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'

/**
 * "Armillary" - a fractal gimbal of heat-tinted titanium rings around a glowing
 * core; the pointer tilts it. From Sabo Sugi's CodePen. The ring count and ray
 * budgets are shader constants, so they are `rebuild` params.
 */
const camera = paramGroup('Camera')
const animation = paramGroup('Animation')
const pointer = paramGroup('Pointer')
const geometry = paramGroup('Geometry')
const material = paramGroup('Material')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

const params = [
  camera.number('fov', 'Field of view', [20, 70, 0.5], 36, { unit: '°' }),
  camera.number('distance', 'Distance', [0.6, 1.6, 0.01], 1),

  animation.number('spinSpeed', 'Spin speed', [0, 1.5, 0.01], 0.3),
  animation.number('tumbleSpeed', 'Tumble speed', [-0.5, 0.5, 0.01], 0.08),
  animation.number('linger', 'Linger when flat', [0, 0.45, 0.01], 0.3, {
    description: 'How long the rings stay near their flat alignment.',
  }),
  animation.toggle('paused', 'Paused', false),

  pointer.number('mouseTilt', 'Pointer tilt', [0, 1.2, 0.01], 0.35),
  pointer.number('mouseSmoothing', 'Pointer follow', [0.5, 15, 0.1], 4),

  geometry.number('ringCount', 'Rings', [1, 12, 1], 8, { rebuild: true }),
  geometry.number('ringScale', 'Ring scale', [0.6, 0.95, 0.005], 0.87),
  geometry.number('ringWidth', 'Ring width', [0.02, 0.25, 0.001], 0.095),
  geometry.number('ringThickness', 'Ring thickness', [0.008, 0.06, 0.001], 0.024),
  geometry.number('coreRadius', 'Core radius', [0.02, 0.3, 0.005], 0.1),

  material.number('filmOuter', 'Outer film', [200, 1600, 10], 1050, { unit: 'nm' }),
  material.number('filmInner', 'Inner film', [200, 1600, 10], 630, { unit: 'nm' }),
  material.number('filmIOR', 'Film refraction', [1.05, 2.5, 0.01], 1.3),
  material.number('haze', 'Haze', [0, 1, 0.01], 0.45),
  material.number('hazeWidth', 'Haze width', [0.05, 1, 0.01], 0.35),
  material.number('dispersion', 'Dispersion', [0, 0.1, 0.001], 0.03),

  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.color('coreColor', 'Core', '#ff9947'),

  lighting.number('corePower', 'Core power', [0, 30, 0.1], 20),
  lighting.number('coreHalo', 'Core halo', [0, 0.6, 0.01], 0.16),
  lighting.number('studioIntensity', 'Studio lights', [0, 3, 0.01], 1.5),

  post.number('exposure', 'Exposure', [0.2, 3, 0.01], 1.1),
  post.number('grain', 'Grain', [0, 0.05, 0.001], 0.01),

  quality.select(
    'aa',
    'Edge antialiasing',
    [
      { value: '1', label: 'Off' },
      { value: '2', label: '4 samples' },
      { value: '3', label: '9 samples' },
    ],
    '2',
    { rebuild: true },
  ),
  quality.number('aaThreshold', 'Edge threshold', [0.005, 0.2, 0.005], 0.04, {
    description: 'Contrast that gets extra samples. Lower is smoother and slower.',
  }),
  quality.select('marchSteps', 'Ray steps', namedOptions(['64', '96', '128', '192']), '96', {
    rebuild: true,
  }),
  quality.select(
    'reflectSteps',
    'Reflection steps',
    namedOptions(['16', '32', '48', '96', '128']),
    '48',
    { rebuild: true },
  ),
]

export const armillary: SceneDefinition = {
  id: 'armillary',
  name: 'Armillary',
  description: 'Heat-tinted titanium rings turn around a core that burns with your playing.',
  kind: 'glass',
  audioGesture: 'stir',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a1c59d-04e7-7214-8d3a-f1c8b26e1cc7',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level feeds the core; attacks flare it.
    route('core-vol', 'coreRadius', 'volume', 0.15, 'ease', 0.02, 0.25),
    route('halo-vol', 'coreHalo', 'volume', 0.3, 'ease', 0.02, 0.3),
    route('halo-onset', 'coreHalo', 'onset', 0.4, 'ease', 0, 0.2),
    // Held notes turn the rings; bass widens them.
    route('spin-sustain', 'spinSpeed', 'sustain', 0.3, 'ease', 0.1, 0.5),
    route('width-low', 'ringWidth', 'bandLow', 0.15, 'ease', 0.03, 0.25),
    // Pitch and tone move the oxide colours.
    route('film-note', 'filmOuter', 'register', 0.25, 'linear', 0.2, 0.4),
    route('film-bright', 'filmInner', 'brightness', 0.3, 'ease', 0.05, 0.3),
    route('disp-bend', 'dispersion', 'bend', 0.4, 'linear', 0.05, 0.3),
    route('hue-note', 'hueShift', 'pitchClass', 0.5, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
