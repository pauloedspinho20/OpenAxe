import { paramGroup, route } from '../../sceneParams'
import type { SceneDefinition } from '../../types'

/**
 * "Fluid Figure" - a glass bust filled with refracting coloured fluid. From
 * Sabo Sugi's "Fluid Figure 122 BPM" CodePen. The pen dances to a fixed tempo or
 * looks around calmly; `playing` is new, and moves to the next side on each pick.
 */
const camera = paramGroup('Camera')
const animation = paramGroup('Animation')
const dance = paramGroup('Dance')
const calm = paramGroup('Calm')
const geometry = paramGroup('Geometry')
const material = paramGroup('Material')
const colors = paramGroup('Colors')
const lighting = paramGroup('Lighting')
const post = paramGroup('Post')
const quality = paramGroup('Quality')

const beats = (counts: readonly number[]) =>
  counts.map((n) => ({ value: String(n), label: n === 1 ? '1 beat' : `${n} beats` }))

const params = [
  camera.number('zoom', 'Zoom', [0.6, 2, 0.01], 1),
  camera.number('fov', 'Field of view', [12, 60, 1], 26, { unit: '°' }),
  camera.number('height', 'Height', [-0.5, 0.5, 0.01], -0.02),

  animation.select(
    'style',
    'Style',
    [
      { value: 'playing', label: 'Dance as you play' },
      { value: 'tempo', label: 'Dance to a tempo' },
      { value: 'calm', label: 'Calm' },
    ],
    'playing',
    { description: 'Dance as you play moves on each pick, and looks around when you stop.' },
  ),
  animation.number('timeScale', 'Time scale', [0, 3, 0.01], 1, {
    description: 'Speed of the fluid, lights and calm movement. The tempo stays exact.',
  }),
  animation.toggle('paused', 'Paused', false),
  animation.number('fluidMotion', 'Fluid speed', [0, 3, 0.05], 1),
  animation.number('slosh', 'Fluid slosh', [0, 2, 0.05], 1, {
    description: 'How far the fluid lags behind the moving glass.',
  }),

  dance.number('bpm', 'Tempo', [60, 180, 1], 122, {
    unit: ' BPM',
    description: 'For the Dance to a tempo style.',
  }),
  dance.action('syncBeat', 'Sync beat', { description: 'Press on a beat of the music.' }),
  dance.select('beatsPerSwing', 'Swing length', beats([1, 2, 4]), '1', {
    description: 'In Dance as you play, each pick is a beat.',
  }),
  dance.number('headSway', 'Head sway', [0, 28, 0.5], 15, { unit: '°' }),
  dance.number('headTurn', 'Head turn', [0, 30, 0.5], 9, { unit: '°' }),
  dance.number('nod', 'Nod', [0, 15, 0.5], 5, { unit: '°' }),
  dance.number('sideShift', 'Side shift', [0, 0.15, 0.005], 0.06),
  dance.number('shoulders', 'Shoulders', [0, 8, 0.1], 2.4, { unit: '°' }),
  dance.number('snap', 'Snap', [0, 2, 0.05], 0.9, {
    description: '0 swings smoothly, 2 hits hard and holds.',
  }),
  dance.number('slowTurn', 'Slow turn', [0, 30, 1], 14, { unit: '°' }),

  calm.number('lookAngle', 'Look angle', [5, 50, 1], 34, { unit: '°' }),
  calm.number('lookInterval', 'Look interval', [0.5, 15, 0.5], 5, { unit: 's' }),
  calm.number('lookSpeed', 'Look speed', [0.3, 2.5, 0.05], 1),
  calm.action('lookNow', 'Look now'),
  calm.number('breathing', 'Breathing', [0, 3, 0.05], 1),
  calm.toggle('followCursor', 'Follow pointer', true),
  calm.number('followAngle', 'Follow angle', [10, 55, 1], 46, { unit: '°' }),
  calm.number('followSpeed', 'Follow speed', [0.3, 2.5, 0.05], 1),
  calm.number('idleDelay', 'Idle delay', [0.5, 15, 0.5], 2.5, {
    unit: 's',
    description: 'How long the pointer rests before the head looks around by itself.',
  }),

  geometry.number('cellSize', 'Cell size', [0.6, 1.3, 0.01], 1),
  geometry.number('cellBlend', 'Cell blend', [0.005, 0.15, 0.005], 0.03),
  geometry.number('glassGap', 'Glass gap', [0.01, 0.12, 0.005], 0.03),

  material.number('ior', 'Refraction', [1.1, 1.8, 0.01], 1.42),
  material.number('dispersion', 'Dispersion', [0, 0.4, 0.01], 0.28),
  material.number('reflection', 'Reflection', [0, 3, 0.05], 1),
  material.number('shellDetail', 'Glass detail', [0, 1, 0.05], 0.3),
  material.number('outlineWidth', 'Outline width', [0.2, 2.5, 0.05], 1),
  material.number('outlineStrength', 'Outline strength', [0, 2, 0.05], 1),

  colors.number('hueShift', 'Hue shift', [0, 1, 0.001], 0, { wrap: true }),
  colors.color('background', 'Background', '#000000'),
  colors.color('outline', 'Outline', '#7fdcf5'),
  colors.color('lightBase', 'Base light', '#1b8fe2'),
  colors.color('lightA', 'Beat light 1', '#ffe11f'),
  colors.color('lightB', 'Beat light 2', '#ff8a1c'),
  colors.color('lightC', 'Beat light 3', '#16d331'),
  colors.color('lightD', 'Beat light 4', '#fff1e6'),
  colors.color('lightE', 'Beat light 5', '#25c4ea'),

  lighting.number('lightIntensity', 'Intensity', [0, 3, 0.05], 1),
  lighting.number('lightSoftness', 'Softness', [0.1, 4, 0.05], 1),
  lighting.number('lightDrift', 'Drift', [0, 3, 0.05], 1),
  lighting.number('beatPulse', 'Beat pulse', [0, 1, 0.05], 0.35),
  lighting.select('colorBeats', 'Colour change', beats([1, 2, 4, 8]), '1', {
    description: 'How often the lights change while dancing.',
  }),
  lighting.number('colorTime', 'Calm colour time', [1, 20, 0.5], 5, { unit: 's' }),

  post.number('bloom', 'Bloom', [0, 1, 0.01], 0.12),
  post.number('aberration', 'Chromatic shift', [0, 4, 0.05], 1),
  post.number('sharpen', 'Sharpen', [0, 1, 0.05], 0.35),
  post.number('grain', 'Film grain', [0, 2, 0.05], 0.5),

  quality.select(
    'renderScale',
    'Figure resolution',
    [
      { value: '1', label: '100%' },
      { value: '0.85', label: '85%' },
      { value: '0.7', label: '70%' },
      { value: '0.5', label: '50%' },
    ],
    '0.85',
    { description: 'Lower it if the scene runs slowly. The glass is ray marched per pixel.' },
  ),
]

export const fluidFigure: SceneDefinition = {
  id: 'fluid-figure',
  name: 'Fluid Figure',
  description: 'A glass figure full of coloured fluid that sways and sloshes with every pick.',
  kind: 'glass',
  audioGesture: 'stir',
  credit: {
    author: 'Sabo Sugi',
    url: 'https://codepen.io/editor/sabosugi/pen/01a2c740-0f07-7d17-8510-09fb82a9e37b',
    license: 'CodePen public pen',
    note: 'Runs the original GLSL on WebGL2, made audio reactive.',
  },
  params,
  modulations: [
    // Level: louder playing fills the glass and lights its edge.
    route('cells-vol', 'cellSize', 'volume', 0.12, 'ease', 0.04, 0.3),
    route('outline-vol', 'outlineStrength', 'volume', 0.2, 'ease', 0.03, 0.3),
    // Attacks flash the studio lights.
    route('light-onset', 'lightIntensity', 'onset', 0.12, 'ease', 0, 0.2),
    // Held notes stir the fluid; vibrato shakes the lens.
    route('fluid-sustain', 'fluidMotion', 'sustain', 0.3, 'ease', 0.1, 0.5),
    route('shift-vib', 'aberration', 'vibrato', 0.5, 'linear', 0.05, 0.3),
    // Tone: grit glows, bends melt the cells together.
    route('bloom-grit', 'bloom', 'grit', 0.25, 'ease', 0.05, 0.3),
    route('blend-bend', 'cellBlend', 'bend', 0.5, 'linear', 0.05, 0.3),
    // Pitch: note -> palette.
    route('hue-note', 'hueShift', 'pitchClass', 0.5, 'linear', 0.25),
  ],
  load: () => import('./scene'),
}
