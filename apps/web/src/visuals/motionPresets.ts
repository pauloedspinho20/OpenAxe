import type { Modulation } from './types'

/**
 * Tuned starting motion routes for 3 flagship scenes (PRD §6.3 V4).
 * Offered as an explicit opt-in action in ModulationEditor — never applied
 * automatically over a user's own routes.
 */
export const SCENE_MOTION_PRESETS: Readonly<Record<string, readonly Modulation[]>> = {
  'distilled-cube': [
    {
      id: 'motion-cube-yaw',
      param: 'rotSpeed',
      source: 'headYaw',
      amount: 0.45,
      curve: 'ease',
      attack: 0.05,
      release: 0.12,
      enabled: true,
    },
    {
      id: 'motion-cube-pitch',
      param: 'fov',
      source: 'headPitch',
      amount: 0.35,
      curve: 'linear',
      attack: 0.06,
      release: 0.15,
      enabled: true,
    },
    {
      id: 'motion-cube-mouth',
      param: 'wobble',
      source: 'mouthOpen',
      amount: 0.7,
      curve: 'ease',
      attack: 0.03,
      release: 0.12,
      enabled: true,
    },
    {
      id: 'motion-cube-hand',
      param: 'hueShift',
      source: 'handHeight',
      amount: 0.5,
      curve: 'linear',
      attack: 0.08,
      release: 0.2,
      enabled: true,
    },
  ],
  'holo-grid': [
    {
      id: 'motion-grid-yaw',
      param: 'rotSpeed',
      source: 'headYaw',
      amount: 0.4,
      curve: 'ease',
      attack: 0.05,
      release: 0.12,
      enabled: true,
    },
    {
      id: 'motion-grid-lean',
      param: 'camDistance',
      source: 'leanForward',
      amount: -0.35,
      curve: 'ease',
      attack: 0.08,
      release: 0.2,
      enabled: true,
    },
    {
      id: 'motion-grid-hand',
      param: 'glowStrength',
      source: 'handHeight',
      amount: 0.55,
      curve: 'ease',
      attack: 0.04,
      release: 0.15,
      enabled: true,
    },
    {
      id: 'motion-grid-roll',
      param: 'hueShift',
      source: 'headRoll',
      amount: 0.4,
      curve: 'linear',
      attack: 0.08,
      release: 0.2,
      enabled: true,
    },
  ],
  'plasma-globe': [
    {
      id: 'motion-plasma-touch',
      param: 'touch',
      source: 'handHeight',
      amount: 0.85,
      curve: 'ease',
      attack: 0.03,
      release: 0.12,
      enabled: true,
    },
    {
      id: 'motion-plasma-angle',
      param: 'touchAngle',
      source: 'handX',
      amount: 1,
      curve: 'linear',
      attack: 0.03,
      release: 0.08,
      enabled: true,
    },
    {
      id: 'motion-plasma-reach',
      param: 'touchReach',
      source: 'handOpen',
      amount: 0.45,
      curve: 'ease',
      attack: 0.05,
      release: 0.15,
      enabled: true,
    },
    {
      id: 'motion-plasma-storm',
      param: 'storm',
      source: 'mouthOpen',
      amount: 0.65,
      curve: 'expo',
      attack: 0.04,
      release: 0.18,
      enabled: true,
    },
  ],
}

export function getMotionPresetForScene(sceneId: string): readonly Modulation[] | null {
  return SCENE_MOTION_PRESETS[sceneId] ?? null
}
