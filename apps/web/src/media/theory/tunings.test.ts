import { model } from '@coderline/alphatab'
import { describe, expect, it } from 'vitest'

import { groupTunings } from './tunings'

const presets = (n: number) =>
  model.Tuning.getPresetsFor(n).map((t) => ({ name: t.name, tunings: [...t.tunings] }))

describe('tuning groups', () => {
  it('splits the guitar list into standard, dropped and open, and keeps every preset', () => {
    const groups = groupTunings(presets(6), 'Guitar')
    expect(groups.slice(0, 3).map((g) => g.label)).toEqual([
      'Guitar · standard',
      'Guitar · dropped',
      'Guitar · open',
    ])
    expect(groups.flatMap((g) => g.options)).toHaveLength(presets(6).length)
    const open = groups.find((g) => g.label === 'Guitar · open')!
    expect(open.options.map((o) => o.label)).toContain('Open G')
  })

  it('groups 4-string presets by instrument and puts the preferred one first', () => {
    const groups = groupTunings(presets(4), 'Bass')
    expect(groups[0]!.label).toBe('Bass')
    expect(groups.map((g) => g.label)).toEqual(
      expect.arrayContaining(['Ukulele', 'Mandolin', 'Cello']),
    )
    expect(groups[0]!.options[0]!.label).toBe('Standard')
  })
})
