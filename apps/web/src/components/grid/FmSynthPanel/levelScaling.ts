/** The engine's keyboard level scaling (ScaleCurve in fm_synth.cpp), for drawing it. */
export type FmCurve = '-lin' | '-exp' | '+exp' | '+lin'

// From Google's music-synthesizer-for-android (Apache-2.0, THIRD_PARTY_NOTICES.md).
const EXPONENTIAL = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 14, 16, 19, 23, 27, 33, 39, 47, 56, 66, 80, 94, 110, 126, 142,
  158, 174, 190, 206, 222, 238, 250,
]

/** The change of output level at a MIDI note, in steps of about 0.75 dB. */
export function fmLevelScaling(
  note: number,
  s: {
    breakPoint: number
    leftDepth: number
    rightDepth: number
    leftCurve: FmCurve
    rightCurve: FmCurve
  },
): number {
  const offset = Math.round(note) - s.breakPoint - 17
  const [depth, curve] = offset >= 0 ? [s.rightDepth, s.rightCurve] : [s.leftDepth, s.leftCurve]
  const group = Math.trunc(Math.abs(offset) / 3)
  const amount = curve.endsWith('lin')
    ? (group * depth * 329) >> 12
    : (EXPONENTIAL[Math.min(group, 32)]! * depth * 329) >> 15
  return curve[0] === '-' ? 0 - amount : amount
}
