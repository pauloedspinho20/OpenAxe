import { namedOptions, paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'

/**
 * "Ink Collision" - two jets of ink poured into a tank of water from opposite
 * sides, folding into each other. A 3D fluid simulation, ray marched. From Sabo
 * Sugi's CodePen.
 */
const animation = paramGroup('Animation')
const pour = paramGroup('Pour')
const flow = paramGroup('Flow')
const material = paramGroup('Material')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const camera = paramGroup('Camera')
const interaction = paramGroup('Interaction')
const quality = paramGroup('Quality')

const params = [
  animation.action('newInk', 'New ink', {
    description: 'Dissolves the ink and pours again from new sides.',
  }),
  animation.number('speed', 'Speed', [0, 2, 0.01], 1),
  animation.toggle('autoCycle', 'Auto cycle', true, {
    description: 'Dissolves the ink and starts again after each cycle.',
  }),
  animation.number('cycleDuration', 'Cycle length', [12, 60, 1], 24, { unit: 's' }),

  pour.toggle('attackPour', 'Pour on attack', true, {
    description: 'Every pick attack pushes a burst of ink in, from each side in turn.',
  }),
  pour.select(
    'entrySides',
    'Entry sides',
    namedOptions(['Random', 'Left / Right', 'Top / Bottom', 'Diagonal']),
    'Random',
  ),
  pour.number('inkAmount', 'Ink amount', [0.03, 0.1, 0.001], 0.05),
  pour.number('pourSpeed', 'Pour speed', [0.3, 1.5, 0.01], 0.55),
  pour.number('pourDuration', 'Pour length', [2, 30, 0.5], 15, { unit: 's' }),
  pour.number('secondInkDelay', 'Second ink delay', [0, 5, 0.1], 1.8, { unit: 's' }),

  flow.number('drift', 'Drift', [0, 1, 0.01], 0.12, {
    description: 'How far each ink keeps going in the direction it was poured.',
  }),
  flow.number('swirl', 'Swirl', [0, 1, 0.01], 0.25),
  flow.number('billow', 'Lumps', [0, 1.5, 0.01], 0.45),
  flow.number('turbulence', 'Turbulence', [0, 1.5, 0.01], 0.3),
  flow.number('crispness', 'Crispness', [0, 1.5, 0.01], 0.08),
  flow.number('softness', 'Softness', [0.05, 0.6, 0.01], 0.12),
  flow.number('dilution', 'Dilution', [0, 0.2, 0.005], 0.035),

  material.number('inkDensity', 'Ink density', [20, 300, 1], 150),
  material.number('veils', 'Veils', [0, 1, 0.01], 0.8, {
    description: 'How much the ink thins into translucent skins as it ages.',
  }),
  material.number('veilGlow', 'Veil glow', [0, 1.5, 0.01], 0.35),

  colors.toggle('randomColors', 'Random colors', true, {
    description: 'Picks two new inks for every cycle.',
  }),
  colors.color('inkColorA', 'Ink A', '#ffd400', {
    description: 'Used when Random colors is off.',
  }),
  colors.color('inkColorB', 'Ink B', '#0a24e6', {
    description: 'Used when Random colors is off.',
  }),
  colors.color('backgroundColor', 'Background', '#000000'),
  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.number('saturation', 'Saturation', [0.5, 1.5, 0.01], 1.08),

  lighting.number('lightAzimuth', 'Light angle', [-180, 180, 1], 32, { unit: '°', wrap: true }),
  lighting.number('lightElevation', 'Light height', [-80, 85, 1], 52, { unit: '°' }),
  lighting.number('lightIntensity', 'Light', [0.2, 4, 0.01], 1.35),
  lighting.number('ambientLight', 'Ambient light', [0, 1, 0.01], 0.05),
  lighting.number('shadowStrength', 'Shadows', [0, 2, 0.01], 1),
  lighting.number('detailShadow', 'Fold contrast', [0, 3, 0.01], 2),
  lighting.number('depthFade', 'Depth fade', [0, 6, 0.1], 2.2),

  camera.number('fieldOfView', 'Field of view', [12, 45, 1], 26, { unit: '°' }),
  camera.number('zoom', 'Zoom', [1, 2, 0.01], 1),

  interaction.number('stir', 'Pointer stir', [0, 2, 0.01], 1),

  quality.select(
    'volumeQuality',
    'Ink detail',
    namedOptions(['Low', 'Medium', 'High', 'Ultra']),
    'Medium',
    { description: 'Size of the simulated ink volume. Lower it first if the scene is slow.' },
  ),
  quality.number('renderScale', 'Render scale', [0.4, 1, 0.05], 0.8),
  quality.toggle('adaptiveQuality', 'Adaptive resolution', true, {
    description: 'Lowers the render scale when the GPU falls behind.',
  }),
]

export const inkCollision: SceneDefinition = {
  id: 'ink-collision',
  name: 'Ink Collision',
  description:
    'Two jets of ink collide in dark water and fold into veils. Every attack pushes in another burst.',
  kind: 'fluid',
  audioGesture: 'stir',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a2c1f7-422d-77b8-a72c-46b155398015',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL fluid and ray-marching shaders on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing speeds up the water and the jets.
    route('speed-vol', 'speed', 'volume', 0.2, 'ease', 0.03, 0.3),
    route('pour-vol', 'pourSpeed', 'volume', 0.25, 'ease', 0.03, 0.25),
    // Bass curls the ink; held notes swell its folds; distortion roughens them.
    route('swirl-low', 'swirl', 'bandLow', 0.3, 'ease', 0.03, 0.3),
    route('lumps-sustain', 'billow', 'sustain', 0.25, 'ease', 0.08, 0.45),
    route('turbulence-grit', 'turbulence', 'grit', 0.25, 'ease', 0.04, 0.3),
    // Attacks flash the light, and a bright tone shines through the thin ink.
    route('light-attack', 'lightIntensity', 'onset', 0.15, 'ease', 0, 0.2),
    route('glow-bright', 'veilGlow', 'brightness', 0.35, 'ease', 0.05, 0.3),
    // The note gently turns the hue.
    route('hue-note', 'hueShift', 'pitchClass', 0.25, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
