/**
 * Tuning presets grouped for the picker (issue #519): by instrument, and the
 * long guitar list split into standard / dropped / open. Pure.
 */

export interface TuningPreset {
  name: string
  /** alphaTab order: highest string first. */
  tunings: number[]
}

export interface TuningGroup {
  label: string
  options: { label: string; preset: TuningPreset }[]
}

const INSTRUMENTS = ['Guitar', 'Bass', 'Ukulele', 'Mandolin', 'Banjo', 'Viola', 'Cello', 'Lute']

function split(name: string): { group: string; label: string } {
  const instrument = INSTRUMENTS.find((i) => name.startsWith(i)) ?? 'Other'
  let label = name.slice(instrument === 'Other' ? 0 : instrument.length).trim()
  label = label.replace(/\s*Tuning$/i, '').trim() || 'Standard'
  if (/^or Violin$/i.test(label)) return { group: 'Mandolin / violin', label: 'Standard (G D A E)' }
  if (/^or Vihuela$/i.test(label)) return { group: 'Lute / vihuela', label: 'Standard' }
  let group = instrument
  if (instrument === 'Guitar') {
    if (/^Open /i.test(label)) group = 'Guitar · open'
    else if (/Drop/i.test(label)) group = 'Guitar · dropped'
    else group = 'Guitar · standard'
  }
  if (instrument === 'Bass' && /^\d Strings$/i.test(label))
    label = `Standard (${label.toLowerCase()})`
  return { group, label }
}

/**
 * Groups `presets` by instrument. `prefer` puts that instrument's groups first
 * (e.g. "Bass" when the chosen instrument is a bass).
 */
export function groupTunings(presets: readonly TuningPreset[], prefer?: string): TuningGroup[] {
  const groups = new Map<string, TuningGroup>()
  for (const p of presets) {
    const { group, label } = split(p.name)
    if (!groups.has(group)) groups.set(group, { label: group, options: [] })
    groups.get(group)!.options.push({ label, preset: p })
  }
  const list = [...groups.values()]
  if (!prefer) return list
  const first = list.filter((g) => g.label.toLowerCase().startsWith(prefer.toLowerCase()))
  return [...first, ...list.filter((g) => !first.includes(g))]
}
