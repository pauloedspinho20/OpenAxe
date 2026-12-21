/**
 * Cloud formations and lighting rigs from Lovis Odin's Cloud Lab (MIT).
 * All distances are in kilometres; camera pitch in radians; artist lighting
 * angles and FOV in degrees.
 */

export type CloudId =
  | 'cumulus'
  | 'cumulonimbus'
  | 'cirrus'
  | 'lenticular'
  | 'mammatus'
  | 'stratocumulus'
  | 'supercell'
  | 'sea'

export type LightingId = 'gold' | 'alpine' | 'silver' | 'dawn' | 'ember' | 'storm' | 'moon'

export interface CloudSpec {
  readonly kind: number
  readonly name: string
  readonly span: readonly [number, number, number]
  readonly center: number
  readonly focus: readonly [number, number, number]
  readonly distance: number
  readonly pitch: number
  readonly fov: number
  readonly extinction: number
}

export interface LightingSpec {
  readonly name: string
  readonly bearing: number
  readonly elevation: number
  readonly zenith: readonly [number, number, number]
  readonly horizon: readonly [number, number, number]
  readonly below: readonly [number, number, number]
  readonly direct: readonly [number, number, number]
  readonly sky: readonly [number, number, number]
  readonly bounce: readonly [number, number, number]
  readonly mist: number
  readonly halo: number
}

export const CLOUDS: Readonly<Record<CloudId, CloudSpec>> = {
  cumulus: {
    kind: 0,
    name: 'Cumulus',
    span: [11.6, 7.5, 11.6],
    center: 2,
    focus: [0.17, 1.94, 0],
    distance: 9.27,
    pitch: 0.035,
    fov: 40.5,
    extinction: 36,
  },
  cumulonimbus: {
    kind: 1,
    name: 'Cumulonimbus',
    span: [21, 14, 17],
    center: 5,
    focus: [-0.35, 5.18, 0],
    distance: 20,
    pitch: 0.025,
    fov: 40,
    extinction: 24,
  },
  cirrus: {
    kind: 2,
    name: 'Cirrus',
    span: [24, 9, 17],
    center: 3,
    focus: [0, 2.86, 0],
    distance: 13.1,
    pitch: 0.25,
    fov: 42,
    extinction: 2.25,
  },
  lenticular: {
    kind: 3,
    name: 'Lenticular',
    span: [16, 8, 12],
    center: 2,
    focus: [0, 2.12, 0],
    distance: 11.5,
    pitch: 0.16,
    fov: 36,
    extinction: 19,
  },
  mammatus: {
    kind: 4,
    name: 'Mammatus',
    span: [21, 9, 21],
    center: 2.2,
    focus: [0, 2.13, -1.97],
    distance: 6.45,
    pitch: 0.48,
    fov: 59,
    extinction: 19,
  },
  stratocumulus: {
    kind: 5,
    name: 'Stratocumulus',
    span: [21, 6, 21],
    center: 1.1,
    focus: [0, 1.25, 0],
    distance: 7.6,
    pitch: -0.39,
    fov: 51,
    extinction: 20,
  },
  supercell: {
    kind: 6,
    name: 'Supercell',
    span: [23, 12, 21],
    center: 3.3,
    focus: [0, 3.85, 0],
    distance: 17.1,
    pitch: 0.079,
    fov: 42,
    extinction: 27,
  },
  sea: {
    kind: 7,
    name: 'Sea of clouds',
    span: [24, 7, 24],
    center: 1.3,
    focus: [0, 1.94, 0],
    distance: 6.9,
    pitch: -0.17,
    fov: 50,
    extinction: 21,
  },
}

// Linear RGB lighting presets.
export const LIGHTING: Readonly<Record<LightingId, LightingSpec>> = {
  gold: {
    name: 'Golden hour',
    bearing: 56,
    elevation: 13,
    zenith: [0.009, 0.061, 0.185],
    horizon: [0.96, 0.69, 0.49],
    below: [0.047, 0.121, 0.248],
    direct: [4.84, 2.27, 0.89],
    sky: [0.24, 0.37, 0.65],
    bounce: [0.089, 0.105, 0.152],
    mist: 1.04,
    halo: 0.92,
  },
  alpine: {
    name: 'High altitude',
    bearing: 73,
    elevation: 38,
    zenith: [0.006, 0.062, 0.215],
    horizon: [0.52, 0.89, 1.32],
    below: [0.076, 0.22, 0.47],
    direct: [2.68, 2.53, 2.32],
    sky: [0.32, 0.52, 0.83],
    bounce: [0.13, 0.16, 0.23],
    mist: 0.62,
    halo: 0.32,
  },
  silver: {
    name: 'Silver lining',
    bearing: -11,
    elevation: 12.4,
    zenith: [0.008, 0.029, 0.082],
    horizon: [0.17, 0.26, 0.38],
    below: [0.042, 0.076, 0.135],
    direct: [2.44, 2.43, 2.36],
    sky: [0.29, 0.4, 0.6],
    bounce: [0.072, 0.092, 0.14],
    mist: 0.77,
    halo: 1.06,
  },
  dawn: {
    name: 'Pastel dawn',
    bearing: -54,
    elevation: 7,
    zenith: [0.049, 0.135, 0.38],
    horizon: [1.35, 0.77, 0.62],
    below: [0.167, 0.137, 0.29],
    direct: [3.45, 1.49, 0.93],
    sky: [0.62, 0.52, 0.91],
    bounce: [0.21, 0.147, 0.24],
    mist: 0.86,
    halo: 0.67,
  },
  ember: {
    name: 'Afterglow',
    bearing: -19,
    elevation: 2,
    zenith: [0.012, 0.015, 0.056],
    horizon: [1.17, 0.228, 0.071],
    below: [0.061, 0.024, 0.064],
    direct: [5.85, 1.04, 0.25],
    sky: [0.255, 0.153, 0.34],
    bounce: [0.112, 0.039, 0.056],
    mist: 1.15,
    halo: 1.14,
  },
  storm: {
    name: 'Storm light',
    bearing: 32,
    elevation: 9,
    zenith: [0.01, 0.025, 0.041],
    horizon: [0.257, 0.334, 0.34],
    below: [0.022, 0.051, 0.077],
    direct: [1.71, 1.64, 1.29],
    sky: [0.11, 0.19, 0.26],
    bounce: [0.056, 0.076, 0.1],
    mist: 1.32,
    halo: 0.745,
  },
  moon: {
    name: 'Moonlight',
    bearing: 21,
    elevation: 11.5,
    zenith: [0.002, 0.004, 0.016],
    horizon: [0.037, 0.08, 0.16],
    below: [0.003, 0.009, 0.034],
    direct: [0.292, 0.51, 0.84],
    sky: [0.047, 0.093, 0.2],
    bounce: [0.011, 0.021, 0.041],
    mist: 0.78,
    halo: 0.52,
  },
}

export function getCloudSpec(id: unknown): CloudSpec {
  if (typeof id === 'string' && Object.hasOwn(CLOUDS, id)) {
    return CLOUDS[id as CloudId]
  }
  return CLOUDS.cumulus
}

export function getLightingSpec(id: unknown): LightingSpec {
  if (typeof id === 'string' && Object.hasOwn(LIGHTING, id)) {
    return LIGHTING[id as LightingId]
  }
  return LIGHTING.gold
}
