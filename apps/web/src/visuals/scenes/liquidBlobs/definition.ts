import { paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'

/**
 * "Liquid Blobs" - iridescent glass blobs nested around liquid chrome, in a
 * studio light rig. From Sabo Sugi's CodePen. Ray budgets and edge
 * antialiasing are shader constants, so they are `rebuild` params.
 */
const camera = paramGroup('Camera')
const animation = paramGroup('Animation')
const geometry = paramGroup('Geometry')
const film = paramGroup('Thin film')
const glass = paramGroup('Glass')
const volume = paramGroup('Volume')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

const params = [
  camera.number('camDist', 'Distance', [3, 12, 0.05], 6),
  camera.number('camFocal', 'Focal length', [0.8, 4, 0.01], 1.6),

  animation.number('animSpeed', 'Speed', [0, 2, 0.01], 0.35),
  animation.number('dragSpeed', 'Drag speed', [0.2, 3, 0.05], 1),
  animation.number('inertia', 'Inertia', [0, 3, 0.05], 0.8, { unit: 's' }),
  animation.action('resetRotation', 'Reset rotation'),

  geometry.number('blobSmooth', 'Blob smoothness', [0.1, 0.7, 0.01], 0.48, {
    description: 'Higher melts the blobs together.',
  }),
  geometry.number('rippleAmp', 'Ripple amplitude', [0, 0.15, 0.001], 0.073),
  geometry.number('rippleFreq', 'Ripple frequency', [0.5, 8, 0.01], 4.83),

  film.number('filmStrength', 'Strength', [0, 3, 0.01], 2.07),
  film.number('filmThickness', 'Thickness', [100, 1200, 1], 490, { unit: 'nm' }),
  film.number('filmVariation', 'Variation', [0, 300, 1], 90, { unit: 'nm' }),
  film.number('filmLevelShift', 'Level shift', [0, 400, 1], 140, { unit: 'nm' }),

  glass.number('glassIor', 'Refraction', [1, 2.4, 0.01], 1.52),
  glass.number('glassDispersion', 'Dispersion', [0, 0.1, 0.001], 0.03),
  glass.number('glassFilm', 'Film reflectance', [0, 0.5, 0.01], 0.15),
  glass.number('innerReflect', 'Inner reflections', [0, 1.5, 0.01], 0.75),
  glass.number('mirrorStrength', 'Middle mirror', [0, 1, 0.01], 0.35),
  glass.number('shellMirror', 'Shell mirror', [0, 1, 0.01], 0.25),

  volume.number('absorbR', 'Red absorption', [0, 2, 0.01], 0.3),
  volume.number('absorbG', 'Green absorption', [0, 2, 0.01], 0.45),
  volume.number('absorbB', 'Blue absorption', [0, 2, 0.01], 0.12),
  volume.color('glowColor', 'Glow colour', '#7147ff'),
  volume.number('glowStrength', 'Glow strength', [0, 0.1, 0.001], 0.018),

  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.color('bgColor', 'Background', '#000000'),
  colors.color('midTint', 'Middle tint', '#ffc7f2'),
  colors.color('washPink', 'Left rim accent', '#ff408c'),
  colors.color('washBlue', 'Right rim accent', '#2673ff'),

  lighting.number('envIntensity', 'Environment', [0, 3, 0.01], 1),
  lighting.number('lightGlow', 'Light glow', [0, 1, 0.01], 0.12),
  lighting.number('lightSoftness', 'Light softness', [0.005, 0.3, 0.005], 0.08),
  lighting.number('washIntensity', 'Rim accents', [0, 2, 0.01], 0.45),
  lighting.number('keyLight', 'Key softbox', [0, 40, 0.1], 14),
  lighting.number('topLight', 'Top octabox', [0, 30, 0.1], 9),
  lighting.number('rimLight', 'Top strip', [0, 30, 0.1], 8),
  lighting.number('rightStrip', 'Right strip', [0, 40, 0.1], 16),
  lighting.number('leftStrip', 'Left strip', [0, 40, 0.1], 12),
  lighting.number('fillCard', 'Fill card', [0, 3, 0.01], 0.6),

  post.number('exposure', 'Exposure', [0.2, 4, 0.01], 1.2),
  post.number('vignette', 'Vignette', [0, 1, 0.01], 0.3),
  post.number('grain', 'Film grain', [0, 0.1, 0.001], 0.02),

  quality.toggle('edgeAA', 'Edge antialiasing', false, {
    rebuild: true,
    description: 'Smooths inner edges. Three to four times slower.',
  }),
  quality.number('maxSteps', 'Ray steps', [60, 320, 10], 160, { rebuild: true }),
  quality.number('reflSteps', 'Reflection steps', [8, 128, 8], 48, { rebuild: true }),
]

export const liquidBlobs: SceneDefinition = {
  id: 'liquid-blobs',
  name: 'Liquid Blobs',
  description: 'Iridescent glass around liquid chrome, rippling with every note.',
  kind: 'glass',
  audioGesture: 'turn',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a1f2fa-85fa-78bf-9593-eeabead0a4a5',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing ripples the glass and speeds it up.
    route('ripple-vol', 'rippleAmp', 'volume', 0.25, 'ease', 0.02, 0.25),
    route('speed-sustain', 'animSpeed', 'sustain', 0.2, 'ease', 0.1, 0.5),
    // Attacks light the volume and the coloured rims.
    route('glow-onset', 'glowStrength', 'onset', 0.5, 'ease', 0, 0.2),
    route('wash-onset', 'washIntensity', 'onset', 0.3, 'ease', 0, 0.2),
    // Bass separates the blobs; bends split the light.
    route('smooth-low', 'blobSmooth', 'bandLow', -0.2, 'ease', 0.03, 0.25),
    route('disp-bend', 'glassDispersion', 'bend', 0.4, 'linear', 0.05, 0.3),
    // Pitch and tone move the film's colours.
    route('film-register', 'filmThickness', 'register', 0.2, 'linear', 0.2, 0.4),
    route('film-bright', 'filmVariation', 'brightness', 0.3, 'ease', 0.05, 0.3),
    route('hue-note', 'hueShift', 'pitchClass', 0.5, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
