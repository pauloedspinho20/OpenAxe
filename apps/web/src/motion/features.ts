import {
  MOTION_FEATURE_IDS,
  type MotionFeatureId,
  type MotionFeatureInfo,
  type MotionFeatures,
  type VisionTask,
} from './types'

export const MOTION_FEATURES: readonly MotionFeatureInfo[] = [
  // Head
  {
    id: 'headYaw',
    label: 'Head Yaw',
    group: 'head',
    description: 'Turning your head from your left to your right (0.5 = straight ahead)',
    tasks: ['face'],
  },
  {
    id: 'headPitch',
    label: 'Head Pitch',
    group: 'head',
    description: 'Looking down to looking up (0.5 = level)',
    tasks: ['face'],
  },
  {
    id: 'headRoll',
    label: 'Head Roll',
    group: 'head',
    description: 'Tilting head ear-to-shoulder (0.5 upright)',
    tasks: ['face'],
  },
  {
    id: 'headNod',
    label: 'Head Nod',
    group: 'head',
    description: 'Impulse pulse on a deliberate head nod',
    impulse: true,
    tasks: ['face'],
  },
  {
    id: 'headMotion',
    label: 'Head Motion',
    group: 'head',
    description: 'Overall speed of head movement',
    tasks: ['face'],
  },
  // Face
  {
    id: 'mouthOpen',
    label: 'Mouth Open',
    group: 'face',
    description: 'Jaw opening — great for hands-free wah/filter sweeps',
    tasks: ['face'],
  },
  {
    id: 'browRaise',
    label: 'Brow Raise',
    group: 'face',
    description: 'Raised eyebrows expression score',
    tasks: ['face'],
  },
  // Body
  {
    id: 'leanX',
    label: 'Body Lean X',
    group: 'body',
    description: 'Moving your body from your left to your right',
    tasks: ['pose'],
  },
  {
    id: 'leanForward',
    label: 'Lean Forward',
    group: 'body',
    description: 'Leaning closer to the camera',
    tasks: ['pose'],
  },
  {
    id: 'shoulderTilt',
    label: 'Shoulder Tilt',
    group: 'body',
    description: 'Relative height angle between shoulders',
    tasks: ['pose'],
  },
  {
    id: 'bodyMotion',
    label: 'Body Motion',
    group: 'body',
    description: 'Overall upper-body movement energy',
    tasks: ['pose'],
  },
  // Hands (picking, fretting, free hand)
  {
    id: 'strumSpeed',
    label: 'Strum Speed',
    group: 'hands',
    description: 'Vertical velocity of the picking hand',
    tasks: ['hands'],
  },
  {
    id: 'strumHeight',
    label: 'Strum Height',
    group: 'hands',
    description: 'Vertical position of the picking hand',
    tasks: ['hands'],
  },
  {
    id: 'fretHandPosition',
    label: 'Fret Position',
    group: 'hands',
    description: 'Fretting hand along the neck, from the nut to the body',
    tasks: ['hands'],
  },
  {
    id: 'fretHandSpread',
    label: 'Fret Spread',
    group: 'hands',
    description: 'Finger span of the fretting hand',
    tasks: ['hands'],
  },
  {
    id: 'handHeight',
    label: 'Hand Height',
    group: 'hands',
    description: 'Vertical height of the highest visible hand',
    tasks: ['hands'],
  },
  {
    id: 'handX',
    label: 'Hand X',
    group: 'hands',
    description: 'Highest visible hand, from your left to your right',
    tasks: ['hands'],
  },
  {
    id: 'pinch',
    label: 'Pinch',
    group: 'hands',
    description: 'Thumb-to-index pinch closeness (1 = pinched)',
    tasks: ['hands'],
  },
  {
    id: 'handOpen',
    label: 'Hand Open',
    group: 'hands',
    description: 'Openness of fingers on the primary hand',
    tasks: ['hands'],
  },
  // Guitar
  {
    id: 'neckAngle',
    label: 'Neck Angle',
    group: 'guitar',
    description: 'Estimated guitar neck angle between fretting and picking hands',
    tasks: ['hands'],
  },
  {
    id: 'guitarMotion',
    label: 'Guitar Motion',
    group: 'guitar',
    description: 'Combined movement of guitar-playing hands',
    tasks: ['hands'],
  },
  // General
  {
    id: 'presence',
    label: 'Presence',
    group: 'general',
    description: 'Player detection confidence (0 when out of view)',
    tasks: ['hands', 'face'],
  },
]

export const MOTION_FEATURE_BY_ID: Record<MotionFeatureId, MotionFeatureInfo> = Object.fromEntries(
  MOTION_FEATURES.map((f) => [f.id, f]),
) as Record<MotionFeatureId, MotionFeatureInfo>

export function isMotionFeatureId(id: string): id is MotionFeatureId {
  return id in MOTION_FEATURE_BY_ID
}

export function emptyMotionFeatures(): MotionFeatures {
  const out = {} as MotionFeatures
  for (const id of MOTION_FEATURE_IDS) {
    out[id] = 0
  }
  return out
}

/**
 * Returns the minimal set of vision tasks required to compute `featureIds` (PRD §6.1 M9).
 * Falls back to `['hands', 'face']` when empty.
 */
export function requiredTasksForFeatures(featureIds: Iterable<MotionFeatureId>): VisionTask[] {
  const needed = new Set<VisionTask>()
  for (const id of featureIds) {
    const info = MOTION_FEATURE_BY_ID[id]
    if (!info) continue
    for (const t of info.tasks) needed.add(t)
  }
  if (needed.size === 0) return ['hands', 'face']
  return [...needed]
}
