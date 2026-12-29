import { namedOptions, paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'

/**
 * "Holo Fish" - a pearlescent betta that swims, blinks, gulps and follows the
 * pointer. From Sabo Sugi's CodePen. Mesh detail and MSAA size GPU resources,
 * so they are `rebuild` params.
 */
const camera = paramGroup('Camera')
const animation = paramGroup('Animation')
const pointer = paramGroup('Pointer')
const face = paramGroup('Face')
const geometry = paramGroup('Geometry')
const material = paramGroup('Material')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

const params = [
  camera.number('fov', 'Field of view', [18, 60, 1], 32, { unit: '°' }),
  camera.number('distance', 'Distance', [5, 14, 0.1], 8.5),

  animation.number('swimSpeed', 'Swim speed', [0.1, 1.5, 0.01], 0.55),
  animation.number('turnRate', 'Turn rate', [0.2, 2, 0.05], 0.8),
  animation.number('tailBeat', 'Tail beat', [0.2, 3, 0.05], 1, { unit: 'Hz' }),
  animation.number('bodyWave', 'Body wave', [0, 0.15, 0.001], 0.075),
  animation.number('finFlow', 'Fin flow', [0, 3, 0.05], 1.55),
  animation.number('tailFlex', 'Tail flex', [0, 3, 0.05], 1),
  animation.number('tailFreq', 'Tail frequency', [0.5, 2.5, 0.05], 1),
  animation.number('turnBend', 'Turn bend', [0, 2, 0.05], 1),
  animation.number('finDrag', 'Fin drag', [0, 2, 0.05], 1),
  animation.number('roamArea', 'Roam area', [0.3, 1.2, 0.05], 1),
  animation.action('newDirection', 'New direction'),

  pointer.toggle('followMouse', 'Follow the pointer', true),
  pointer.number('followStrength', 'Follow strength', [0.2, 2, 0.05], 1),
  pointer.number('followRadius', 'Follow radius', [0.3, 3, 0.05], 0.8),

  face.number('mouth', 'Mouth', [0, 1, 0.01], 0, {
    description: 'Holds the mouth open. Attacks drive it, so the fish sings along.',
  }),
  face.number('mouthInterval', 'Mouth interval', [2, 20, 0.5], 6, { unit: 's' }),
  face.number('blinkInterval', 'Blink interval', [1, 12, 0.5], 4, { unit: 's' }),
  face.action('blink', 'Blink'),

  geometry.number('fishScale', 'Fish scale', [0.5, 2.5, 0.05], 1.8),
  geometry.number('finLength', 'Fin length', [0.5, 1.5, 0.01], 1),
  geometry.number('finSpread', 'Fin spread', [0.5, 1.3, 0.01], 1),
  geometry.number('foldDepth', 'Fold depth', [0, 2.5, 0.05], 1),
  geometry.number('edgeRuffle', 'Edge ruffle', [0, 2.5, 0.05], 1),

  material.number('finOpacity', 'Fin opacity', [0.2, 1, 0.01], 0.86),
  material.number('gloss', 'Gloss', [0, 2, 0.01], 1),
  material.number('iridescence', 'Iridescence', [0, 1, 0.01], 0.35),
  material.number('rayRidges', 'Ray ridges', [0, 2, 0.05], 1),
  material.number('scaleRelief', 'Scale relief', [0, 3, 0.05], 1),

  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.color('bgCenter', 'Background centre', '#d6f1ff'),
  colors.color('bgEdge', 'Background edge', '#3c87d7'),
  colors.number('vignette', 'Vignette', [0, 1, 0.01], 0.45),
  colors.color('pearl', 'Pearl', '#f5f2f1'),
  colors.color('peach', 'Peach', '#f2a07a'),
  colors.color('backBlue', 'Back', '#a6bedf'),
  colors.color('eyeRing', 'Eye ring', '#dcb69c'),

  lighting.number('exposure', 'Exposure', [0.5, 2, 0.01], 1),
  lighting.number('key', 'Key light', [0, 2.5, 0.01], 1),
  lighting.number('environment', 'Environment', [0.2, 2, 0.01], 1),
  lighting.number('rim', 'Rim light', [0, 2.5, 0.01], 1),
  lighting.number('keyAzimuth', 'Key azimuth', [-180, 180, 1], 35, { unit: '°', wrap: true }),
  lighting.number('keyElevation', 'Key elevation', [0, 90, 1], 45, { unit: '°' }),

  post.number('bloomStrength', 'Bloom strength', [0, 1.5, 0.01], 0.22),
  post.number('bloomRadius', 'Bloom radius', [0, 1, 0.01], 0.45),
  post.number('bloomThreshold', 'Bloom threshold', [0, 2, 0.01], 1),

  quality.select('finDetail', 'Fin detail', namedOptions(['Low', 'Medium', 'High']), 'High', {
    rebuild: true,
  }),
  quality.select(
    'msaa',
    'Antialiasing',
    [
      { value: '0', label: 'Off' },
      { value: '2', label: '2x' },
      { value: '4', label: '4x' },
      { value: '8', label: '8x' },
    ],
    '4',
    { rebuild: true },
  ),
]

export const holoFish: SceneDefinition = {
  id: 'holo-fish',
  name: 'Holo Fish',
  description: 'A pearlescent betta that swims to your playing, sings along and follows you.',
  kind: 'nature',
  audioGesture: 'stir',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a1ff12-579b-7514-8858-2260361a2c64',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing swims faster, with a stronger body wave.
    route('swim-vol', 'swimSpeed', 'volume', 0.35, 'ease', 0.05, 0.4),
    route('wave-vol', 'bodyWave', 'volume', 0.2, 'ease', 0.05, 0.3),
    route('beat-sustain', 'tailBeat', 'sustain', 0.2, 'ease', 0.1, 0.4),
    // Attacks open the mouth and flash the highlights.
    route('mouth-onset', 'mouth', 'onset', 1, 'ease', 0.02, 0.18),
    route('bloom-onset', 'bloomStrength', 'onset', 0.2, 'ease', 0, 0.2),
    // Bass folds the fins; pick noise ruffles their edges.
    route('fold-low', 'foldDepth', 'bandLow', 0.25, 'ease', 0.05, 0.3),
    route('ruffle-high', 'edgeRuffle', 'bandHigh', 0.3, 'ease', 0.05, 0.3),
    // Vibrato ripples the fins; tone colours the film.
    route('flow-vib', 'finFlow', 'vibrato', 0.4, 'linear', 0.05, 0.3),
    route('irid-bright', 'iridescence', 'brightness', 0.4, 'ease', 0.05, 0.3),
    // Pitch: note -> a gentle tint.
    route('hue-note', 'hueShift', 'pitchClass', 0.25, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
