import { namedOptions, paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'
import { PALETTES } from './palettes'
import { SHAPES } from './shapes'

/**
 * "Layered Matter" - a lacquered solid that invisible cutters carve open to its
 * coloured layers and gold leaf, healing behind them. From Sabo Sugi's CodePen.
 * Ray marched with temporal reconstruction. Step counts are shader constants,
 * so they are `rebuild` params; a new shape melts in without one.
 */
export const CUSTOM = 'Custom'

const shape = paramGroup('Shape')
const camera = paramGroup('Camera')
const animation = paramGroup('Animation')
const geometry = paramGroup('Geometry')
const material = paramGroup('Material')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

const customOnly = { description: 'Used when the palette is Custom.' }
const start = PALETTES.Afterglow!

const params = [
  shape.select('shape', 'Shape', namedOptions(Object.keys(SHAPES)), 'Cube'),
  shape.number('morphTime', 'Morph time', [0.1, 5, 0.1], 1.6, { unit: 's' }),

  camera.number('camDistance', 'Distance', [3.2, 16, 0.01], 7.5, {
    description: 'The wheel or a pinch zooms on top of this.',
  }),
  camera.number('camElevation', 'Elevation', [-10, 80, 0.5], 24, { unit: '°' }),
  camera.number('camRoll', 'Roll', [-45, 45, 0.5], 0, { unit: '°' }),
  camera.number('fov', 'Field of view', [15, 60, 0.5], 28, { unit: '°' }),
  camera.action('resetView', 'Reset view'),

  animation.number('timeScale', 'Time scale', [0, 2, 0.01], 1),
  animation.number('spinSpeed', 'Spin speed', [-1, 1, 0.01], 0.22),
  animation.number('cutSpeed', 'Cut speed', [0, 3, 0.01], 1),
  animation.number('healTime', 'Healing time', [0.05, 3, 0.05], 0.9, { unit: 's' }),
  animation.number('flowSpeed', 'Flow speed', [0, 3, 0.01], 0.5),
  animation.number('dragInertia', 'Drag inertia', [0, 5, 0.05], 1.6),

  geometry.number('cavitySize', 'Cavity size', [0.4, 1.5, 0.01], 1),
  geometry.number('rimSoftness', 'Rim softness', [0.005, 0.2, 0.001], 0.045),
  geometry.number('edgeRadius', 'Edge radius', [0.005, 0.2, 0.001], 0.035),
  geometry.number('abstraction', 'Abstraction', [0, 2, 0.01], 1.35, {
    description: 'How far the layers drift from the shape of the solid.',
  }),
  geometry.number('flowScale', 'Flow scale', [0.3, 2.5, 0.01], 1.12),
  geometry.number('foldDepth', 'Fold depth', [0, 2, 0.01], 1),
  geometry.number('sheetCount', 'Silk sheets', [4, 24, 1], 11),

  material.number('clearcoat', 'Clear coat', [0, 2, 0.01], 1),
  material.number('metalRoughness', 'Metal roughness', [0, 1, 0.01], 0.2),
  material.number('inlayRelief', 'Inlay relief', [0, 2, 0.01], 0.5),
  material.number('silkSheen', 'Silk sheen', [0, 2, 0.01], 0.7),
  material.number('innerGlow', 'Inner glow', [0, 3, 0.01], 0.8),
  material.number('goldAmount', 'Metal leaf', [0, 1, 0.01], 1),

  colors.select(
    'palette',
    'Palette',
    namedOptions([...Object.keys(PALETTES), CUSTOM]),
    'Afterglow',
  ),
  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.color('outerColor', 'Custom outer lacquer', start.outerColor, customOnly),
  colors.color('stop1Color', 'Custom layer 1', start.stop1Color, customOnly),
  colors.color('stop2Color', 'Custom layer 2', start.stop2Color, customOnly),
  colors.color('stop3Color', 'Custom layer 3', start.stop3Color, customOnly),
  colors.color('stop4Color', 'Custom layer 4', start.stop4Color, customOnly),
  colors.color('metalColor', 'Custom metal leaf', start.metalColor, customOnly),
  colors.color('backdropColor', 'Custom backdrop', start.backdropColor, customOnly),

  lighting.number('keyLight', 'Key light', [0, 3, 0.01], 1),
  lighting.number('rimLight', 'Side lights', [0, 3, 0.01], 1),
  lighting.number('fillLight', 'Fill light', [0, 3, 0.01], 1),
  lighting.number('shadowStrength', 'Floor shadow', [0, 1, 0.01], 0.75),
  lighting.number('lightAngle', 'Light angle', [-180, 180, 1], 0, { unit: '°', wrap: true }),

  post.number('exposure', 'Exposure', [0.2, 3, 0.01], 1),
  post.number('bloomStrength', 'Bloom strength', [0, 1.5, 0.01], 0.16),
  post.number('bloomRadius', 'Bloom radius', [0, 1, 0.01], 0.55),
  post.number('bloomThreshold', 'Bloom threshold', [0, 2, 0.01], 1),

  quality.toggle('adaptiveQuality', 'Adaptive quality', true, {
    description: 'Lowers the render scale when the GPU is busy, where the browser can time it.',
  }),
  quality.number('renderScale', 'Render scale', [0.4, 1, 0.05], 0.75),
  quality.toggle('temporalAA', 'Temporal AA', true, {
    description: 'Rebuilds full detail from the previous frames.',
  }),
  quality.number('raySteps', 'Ray steps', [40, 160, 5], 80, { rebuild: true }),
  quality.number('reflectionSteps', 'Reflection steps', [8, 80, 4], 28, { rebuild: true }),
]

export const layeredMatter: SceneDefinition = {
  id: 'layered-matter',
  name: 'Layered Matter',
  description: 'A lacquered solid your playing carves open to silk layers and gold leaf.',
  kind: 'glass',
  audioGesture: 'turn',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a29dcf-d439-7361-a708-f8a7fe0a16af',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing cuts deeper.
    route('cavity-vol', 'cavitySize', 'volume', 0.22, 'ease', 0.03, 0.3),
    // Attacks light the heart of the block.
    route('glow-onset', 'innerGlow', 'onset', 0.35, 'ease', 0, 0.2),
    route('bloom-onset', 'bloomStrength', 'onset', 0.15, 'ease', 0, 0.2),
    // Bass deepens the folds; bright tone adds sheen.
    route('fold-low', 'foldDepth', 'bandLow', 0.25, 'ease', 0.03, 0.25),
    route('sheen-bright', 'silkSheen', 'brightness', 0.3, 'ease', 0.05, 0.3),
    // Held notes turn it and keep the currents moving.
    route('spin-sustain', 'spinSpeed', 'sustain', 0.15, 'ease', 0.1, 0.5),
    route('flow-sustain', 'flowSpeed', 'sustain', 0.2, 'ease', 0.1, 0.5),
    // Pitch: note -> a gentle tint.
    route('hue-note', 'hueShift', 'pitchClass', 0.25, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
