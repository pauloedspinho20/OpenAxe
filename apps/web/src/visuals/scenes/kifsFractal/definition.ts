import { paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'
import { supersampling } from '../glassFractal/definition'

/**
 * "Folded Glass Fractal" - a kaleidoscopic (KIFS) glass solid that twists and
 * folds into itself. From Sabo Sugi's "Holographic Glass KIFS Fractal" CodePen;
 * it shares its renderer with Glass Cube Fractal. Loop counts are shader
 * constants, so they are `rebuild` params.
 */
const camera = paramGroup('Camera')
const animation = paramGroup('Animation')
const geometry = paramGroup('Geometry')
const material = paramGroup('Material')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

const params = [
  camera.number('camDistance', 'Distance', [1, 15, 0.01], 5.86),
  camera.number('camHeight', 'Height', [-12, 12, 0.01], -5.18),
  camera.number('fov', 'Field of view', [15, 90, 0.5], 40, { unit: '°' }),

  animation.number('timeScale', 'Time scale', [0, 3, 0.01], 1),
  animation.toggle('paused', 'Paused', false),
  animation.number('rotSpeed', 'Rotation speed', [-2, 2, 0.01], 0.23),
  animation.number('twistSpeed', 'Twist speed', [0, 3, 0.01], 0.44),
  animation.number('morphSpeed', 'Morph speed', [0, 3, 0.01], 0.31),
  animation.number('morphAmount', 'Morph amount', [0, 0.6, 0.005], 0.15),
  animation.number('sweepSpeed', 'Sweep speed', [0, 3, 0.01], 0.51),
  animation.number('holoSpeed', 'Holo drift', [0, 1, 0.005], 0.08),
  animation.number('dragSensitivity', 'Drag sensitivity', [0.1, 3, 0.05], 1),
  animation.number('inertiaDamping', 'Drag damping', [0.3, 10, 0.1], 2.5),
  animation.action('resetRotation', 'Reset rotation'),

  geometry.number('fractalScale', 'Fractal scale', [0.6, 1.2, 0.005], 0.84),
  geometry.number('fractalIters', 'Fractal levels', [1, 10, 1], 5, { rebuild: true }),
  geometry.number('boundRadius', 'Bound radius', [0.5, 3, 0.01], 1.31, {
    description: 'Clips the object to a sphere.',
  }),

  material.number('glassIor', 'Refraction', [1, 2.5, 0.01], 1.67),
  material.number('dispersion', 'Dispersion', [0, 0.1, 0.001], 0.011),
  material.number('holoFreq', 'Holo band density', [0.1, 6, 0.01], 1.4),
  material.number('holoAmount', 'Holo amount', [0, 1, 0.01], 0.23),
  material.number('absorbR', 'Red absorption', [0, 3, 0.01], 0.9),
  material.number('absorbG', 'Green absorption', [0, 3, 0.01], 0.35),
  material.number('absorbB', 'Blue absorption', [0, 3, 0.01], 0.22),

  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.color('backgroundColor', 'Background', '#000000'),

  lighting.number('glowStrength', 'Edge glow', [0, 3, 0.01], 0.6),
  lighting.number('exposure', 'Exposure', [0.1, 4, 0.01], 1.2),

  post.number('scanlines', 'Scanlines', [0, 0.5, 0.005], 0.08),
  post.toggle('smaa', 'Antialiasing', true),
  supersampling('2'),

  quality.number('maxSteps', 'Ray steps', [32, 300, 1], 120, { rebuild: true }),
  quality.number('interiorSteps', 'Interior steps', [8, 120, 1], 40, { rebuild: true }),
  quality.number('aoSamples', 'Occlusion samples', [1, 10, 1], 5, { rebuild: true }),
]

export const kifsFractal: SceneDefinition = {
  id: 'kifs-fractal',
  name: 'Folded Glass Fractal',
  description: 'Holographic glass that folds and twists into itself as you play.',
  kind: 'fractal',
  audioGesture: 'turn',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a11bb7-b78e-704f-9622-e14dfc85a704',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing stretches the folds; bass twists them.
    route('morph-vol', 'morphAmount', 'volume', 0.3, 'ease', 0.03, 0.25),
    route('twist-low', 'twistSpeed', 'bandLow', 0.25, 'ease', 0.05, 0.3),
    // Attacks light the edges.
    route('glow-onset', 'glowStrength', 'onset', 0.35, 'ease', 0, 0.2),
    // Held notes turn it; vibrato moves the bands.
    route('rot-sustain', 'rotSpeed', 'sustain', 0.1, 'ease', 0.1, 0.5),
    route('holo-vib', 'holoSpeed', 'vibrato', 0.4, 'linear', 0.05, 0.3),
    // Tone and bends split the light.
    route('holo-bright', 'holoAmount', 'brightness', 0.35, 'ease', 0.05, 0.3),
    route('disp-bend', 'dispersion', 'bend', 0.4, 'linear', 0.05, 0.3),
    // Pitch: note -> palette.
    route('hue-note', 'hueShift', 'pitchClass', 0.5, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
