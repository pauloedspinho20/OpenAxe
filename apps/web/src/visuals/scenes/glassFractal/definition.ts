import { paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'

/**
 * "Glass Cube Fractal" - a cube of recursively crossed glass slabs with holographic
 * film and a scanning sweep. From Sabo Sugi's "Holographic Glass Cross-Cube
 * Fractal" CodePen. Loop counts are shader constants, so they are `rebuild`
 * params.
 */
const camera = paramGroup('Camera')
const animation = paramGroup('Animation')
const geometry = paramGroup('Geometry')
const material = paramGroup('Material')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

/** What the shader's per-level array holds (MAX_LEVELS in ./shaders.ts). */
const MAX_LEVELS = 8

/** Shared with the Folded Glass Fractal scene. */
export const supersampling = (def: string) =>
  post.select(
    'supersampling',
    'Supersampling',
    [
      { value: '1', label: 'Off' },
      { value: '2', label: '2x2' },
      { value: '3', label: '3x3' },
    ],
    def,
    { rebuild: true, description: '2x2 costs four times as much, 3x3 nine times.' },
  )

const params = [
  camera.number('camDistance', 'Distance', [1, 15, 0.01], 5.86),
  camera.number('camHeight', 'Height', [-12, 12, 0.01], -5.18),
  camera.number('fov', 'Field of view', [15, 90, 0.5], 42, { unit: '°' }),

  animation.number('timeScale', 'Time scale', [0, 3, 0.01], 1),
  animation.toggle('paused', 'Paused', false),
  animation.number('rotSpeed', 'Rotation speed', [-2, 2, 0.01], 0.29),
  animation.number('morphSpeed', 'Morph speed', [0, 6, 0.01], 2.74),
  animation.number('morphAmount', 'Morph amount', [0, 0.6, 0.005], 0.12),
  animation.number('levelPhaseLag', 'Level phase lag', [0, 3, 0.01], 0.88, {
    description: 'Delay of the morph from one fractal level to the next.',
  }),
  animation.number('sweepSpeed', 'Sweep speed', [0, 3, 0.01], 0.55),
  animation.number('holoSpeed', 'Holo drift', [0, 1, 0.005], 0.08),
  animation.number('dragSensitivity', 'Drag sensitivity', [0.1, 3, 0.05], 1),
  animation.number('inertiaDamping', 'Drag damping', [0.3, 10, 0.1], 2.5),
  animation.action('resetRotation', 'Reset rotation'),

  geometry.number('objSize', 'Object size', [0.5, 2.5, 0.01], 1.29),
  geometry.number('fractalScale', 'Fractal scale', [1.1, 4, 0.01], 1.57),
  geometry.number('fractalIters', 'Fractal levels', [1, MAX_LEVELS, 1], 4, { rebuild: true }),
  geometry.number('boundRadius', 'Bound radius', [0.5, 4, 0.01], 2.07, {
    description: 'Clips the object to a sphere.',
  }),

  material.number('glassIor', 'Refraction', [1, 2.5, 0.01], 1.45),
  material.number('dispersion', 'Dispersion', [0, 0.1, 0.001], 0.035),
  material.number('holoFreq', 'Holo band density', [0.1, 6, 0.01], 1.4),
  material.number('holoAmount', 'Holo amount', [0, 1, 0.01], 0.35),
  material.number('absorbR', 'Red absorption', [0, 3, 0.01], 0.9),
  material.number('absorbG', 'Green absorption', [0, 3, 0.01], 0.35),
  material.number('absorbB', 'Blue absorption', [0, 3, 0.01], 0.22),

  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.color('backgroundColor', 'Background', '#ffffff'),

  lighting.number('glowStrength', 'Edge glow', [0, 3, 0.01], 0.74),
  lighting.number('exposure', 'Exposure', [0.1, 4, 0.01], 1.12),

  post.number('scanlines', 'Scanlines', [0, 0.5, 0.005], 0.08),
  post.toggle('smaa', 'Antialiasing', true),
  supersampling('1'),

  quality.number('maxSteps', 'Ray steps', [32, 300, 1], 120, { rebuild: true }),
  quality.number('interiorSteps', 'Interior steps', [8, 120, 1], 40, { rebuild: true }),
  quality.number('aoSamples', 'Occlusion samples', [1, 10, 1], 5, { rebuild: true }),
]

export const glassFractal: SceneDefinition = {
  id: 'glass-fractal',
  name: 'Glass Cube Fractal',
  description: 'A holographic glass cube, crossed within itself, that breathes with your playing.',
  kind: 'fractal',
  audioGesture: 'turn',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a11cb7-5e99-7876-974d-26861eb12756',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing opens the slabs and grows the cube.
    route('morph-vol', 'morphAmount', 'volume', 0.3, 'ease', 0.03, 0.25),
    route('size-vol', 'objSize', 'volume', 0.05, 'ease', 0.03, 0.25),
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
