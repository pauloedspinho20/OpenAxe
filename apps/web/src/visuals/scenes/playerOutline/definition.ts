import type { SceneDefinition } from '../../types'

/**
 * Player Outline scene (PRD §6.3 V6, D6):
 * Drawn purely from smoothed hands, head, shoulder, and guitar outline points
 * plus audio energy — never displays the camera picture.
 */
export const playerOutlineScene: SceneDefinition = {
  id: 'player-outline',
  name: 'Player Outline',
  description:
    'Neon wireframe silhouette driven by smoothed hand, head, and body landmarks plus audio (no camera pixels).',
  params: [
    {
      type: 'number',
      key: 'glow',
      label: 'Glow',
      group: 'Look',
      min: 0.2,
      max: 2.5,
      step: 0.05,
      default: 1.1,
    },
    {
      type: 'number',
      key: 'hueShift',
      label: 'Hue',
      group: 'Look',
      min: 0,
      max: 1,
      step: 0.01,
      default: 0.55,
      wrap: true,
    },
    {
      type: 'number',
      key: 'scale',
      label: 'Scale',
      group: 'Geometry',
      min: 0.5,
      max: 2.0,
      step: 0.05,
      default: 1.0,
    },
    {
      type: 'number',
      key: 'audioPulse',
      label: 'Audio Pulse',
      group: 'Motion',
      min: 0,
      max: 1.5,
      step: 0.05,
      default: 0.6,
    },
    {
      type: 'number',
      key: 'orbitSpeed',
      label: 'Orbit Speed',
      group: 'Camera',
      min: -1,
      max: 1,
      step: 0.02,
      default: 0.08,
    },
    {
      type: 'action',
      key: 'resetView',
      label: 'Reset view',
      group: 'Camera',
    },
  ],
  modulations: [
    {
      id: 'po-volume-glow',
      param: 'glow',
      source: 'volume',
      amount: 0.45,
      curve: 'ease',
      attack: 0.04,
      release: 0.18,
      enabled: true,
    },
    {
      id: 'po-pitch-hue',
      param: 'hueShift',
      source: 'pitchClass',
      amount: 0.25,
      curve: 'linear',
      attack: 0.08,
      release: 0.2,
      enabled: true,
    },
  ],
  motionTasks: ['hands', 'face', 'pose'],
  load: () => import('./scene'),
}
