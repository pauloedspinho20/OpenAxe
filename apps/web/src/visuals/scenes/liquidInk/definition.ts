import { namedOptions, paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'
import { PALETTES } from './palettes'

/**
 * "Liquid Ink" - marbled liquid paint with a multigrid Navier-Stokes solver,
 * swelling pools, blooming lace cells, silk fibers and drifting metallic
 * glitter flakes. From Sabo Sugi's CodePen.
 */
export const CUSTOM = 'Custom'

const animation = paramGroup('Animation')
const paint = paramGroup('Paint')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const glitter = paramGroup('Glitter')
const interaction = paramGroup('Interaction')
const quality = paramGroup('Quality')

const customOnly = { description: 'Used when the palette is Custom.' }
const start = PALETTES['Galactic Ink']!

const params = [
  animation.action('pourPaint', 'Pour paint'),
  animation.action('newComposition', 'New composition'),
  animation.number('flowSpeed', 'Flow speed', [0, 3, 0.01], 1),
  animation.number('swirl', 'Swirl', [0, 3, 0.01], 1),
  animation.number('swirlSize', 'Swirl size', [0.5, 2, 0.01], 1),
  animation.number('plumes', 'Plumes', [0, 3, 0.01], 1, {
    description: 'Light and dark paint pushing through each other.',
  }),

  paint.number('pools', 'Pools', [0, 5, 0.1], 2.4, {
    description: 'How often new paint pools are poured automatically.',
  }),
  paint.number('poolSize', 'Pool size', [0.08, 0.45, 0.01], 0.24),
  paint.toggle('onsetPour', 'Pour on attack', true, {
    description: 'Pours a fresh pool of paint on strong pick attacks or strums.',
  }),
  paint.number('streaks', 'Streaks', [0, 2, 0.01], 1, {
    description: 'Marbling inside freshly poured pools.',
  }),
  paint.number('fibers', 'Silk fibers', [0, 2, 0.01], 0.6),
  paint.number('cells', 'Cells', [0, 3, 0.01], 1, {
    description: 'How often lace-like cells bloom in the paint.',
  }),
  paint.number('cellSize', 'Cell size', [0.02, 0.09, 0.001], 0.037),

  colors.select(
    'palette',
    'Palette',
    namedOptions([...Object.keys(PALETTES), CUSTOM]),
    'Galactic Ink',
  ),
  colors.action('randomPalette', 'Random palette', {
    description: 'Generates a fresh OKLCH palette until you pick another palette.',
  }),
  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.number('colorShift', 'Color shift', [0, 1, 0.01], 0.35, {
    description: 'Slow iridescent drift of the paint colours.',
  }),
  colors.number('saturation', 'Saturation', [0, 1.6, 0.01], 1.08),
  colors.number('contrast', 'Contrast', [0, 1.6, 0.01], 1),
  colors.color('color1', 'Custom color 1', start.stops[0], customOnly),
  colors.color('color2', 'Custom color 2', start.stops[1], customOnly),
  colors.color('color3', 'Custom color 3', start.stops[2], customOnly),
  colors.color('color4', 'Custom color 4', start.stops[3], customOnly),
  colors.color('color5', 'Custom color 5', start.stops[4], customOnly),
  colors.color('color6', 'Custom color 6', start.stops[5], customOnly),
  colors.color('color7', 'Custom color 7', start.stops[6], customOnly),
  colors.color('accent', 'Custom accent', start.accent, customOnly),
  colors.color('deep', 'Custom deep ink', start.deep, customOnly),
  colors.color('light', 'Custom light milk', start.light, customOnly),

  lighting.number('relief', 'Relief', [0, 1, 0.01], 0.03, {
    description: 'Soft 3D volume of the wet paint.',
  }),
  lighting.number('gloss', 'Gloss', [0, 1, 0.01], 0.1),
  lighting.number('edgeInk', 'Edge ink', [0, 1, 0.01], 0.04, {
    description: 'Thin dark lines where two paints meet.',
  }),

  glitter.number('glitter', 'Glitter amount', [0, 57600, 100], 35700),
  glitter.number('glitterSize', 'Glitter size', [0.4, 3, 0.01], 0.48),
  glitter.number('glitterBrightness', 'Glitter brightness', [0, 2, 0.01], 1.16),
  glitter.number('twinkle', 'Twinkle speed', [0, 4, 0.01], 1.05),
  glitter.color('glitterColor', 'Glitter color', '#ffffff'),

  interaction.number('stir', 'Pointer stir', [0, 3, 0.01], 1),
  interaction.toggle('clickToPour', 'Click to pour', true),

  quality.select(
    'detail',
    'Paint detail',
    [
      { value: '720', label: 'Low (720)' },
      { value: '1080', label: 'Medium (1080)' },
      { value: '1440', label: 'High (1440)' },
      { value: '2160', label: 'Ultra (2160)' },
    ],
    '1440',
    { description: 'Paint texture height in pixels.' },
  ),
]

export const liquidInk: SceneDefinition = {
  id: 'liquid-ink',
  name: 'Liquid Ink',
  description:
    'Marbled liquid paint with swelling pools, blooming cells and metallic glitter that flows with your playing.',
  kind: 'fluid',
  audioGesture: 'stir',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a2bdb0-5f9f-7ee9-8df5-5f1b6994c6d5',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL fluid and glitter shaders on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing accelerates the paint currents.
    route('flow-vol', 'flowSpeed', 'volume', 0.35, 'ease', 0.03, 0.25),
    // Bass deepens the large currents; sustain pushes light and dark plumes.
    route('swirl-low', 'swirl', 'bandLow', 0.3, 'ease', 0.03, 0.25),
    route('plumes-sustain', 'plumes', 'sustain', 0.3, 'ease', 0.08, 0.45),
    // Attacks flash the metallic glitter; highs speed up flake twinkling.
    route('glitter-onset', 'glitterBrightness', 'onset', 0.35, 'ease', 0, 0.2),
    route('twinkle-high', 'twinkle', 'bandHigh', 0.35, 'ease', 0.02, 0.2),
    // Tone shapes wet highlights and iridescent drift.
    route('gloss-bright', 'gloss', 'brightness', 0.25, 'ease', 0.05, 0.3),
    route('color-shift-grit', 'colorShift', 'grit', 0.3, 'ease', 0.04, 0.25),
    // Pitch gently turns the overall hue.
    route('hue-note', 'hueShift', 'pitchClass', 0.3, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
