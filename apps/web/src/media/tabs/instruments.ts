/** The instruments a new song or an exercise can be written for. Kept free of alphaTab. */
export interface InstrumentPreset {
  id: string
  label: string
  program: number
  /** MIDI pitches, highest string first (alphaTab order); empty for drums. */
  tunings: number[]
  percussion?: boolean
}

export const INSTRUMENTS: InstrumentPreset[] = [
  {
    id: 'guitar-dist',
    label: 'Electric guitar (distortion)',
    program: 30,
    tunings: [64, 59, 55, 50, 45, 40],
  },
  {
    id: 'guitar-over',
    label: 'Electric guitar (overdrive)',
    program: 29,
    tunings: [64, 59, 55, 50, 45, 40],
  },
  {
    id: 'guitar-clean',
    label: 'Electric guitar (clean)',
    program: 27,
    tunings: [64, 59, 55, 50, 45, 40],
  },
  {
    id: 'guitar-ac',
    label: 'Acoustic guitar (steel)',
    program: 25,
    tunings: [64, 59, 55, 50, 45, 40],
  },
  { id: 'guitar-7', label: '7-string guitar', program: 30, tunings: [64, 59, 55, 50, 45, 40, 35] },
  { id: 'bass-4', label: 'Bass (4 strings)', program: 33, tunings: [43, 38, 33, 28] },
  { id: 'bass-5', label: 'Bass (5 strings)', program: 33, tunings: [43, 38, 33, 28, 23] },
  { id: 'drums', label: 'Drums', program: 0, tunings: [], percussion: true },
  { id: 'piano', label: 'Piano', program: 0, tunings: [] },
]
