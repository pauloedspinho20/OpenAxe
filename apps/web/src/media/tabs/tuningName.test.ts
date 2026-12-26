import { model } from '@coderline/alphatab'
import { expect, it } from 'vitest'
import { tuningName } from './tuningName'

it('names every MIDI pitch as alphaTab does', () => {
  for (let midi = 0; midi < 128; midi++) {
    expect(tuningName(midi, true)).toBe(model.Tuning.getTextForTuning(midi, true))
    expect(tuningName(midi, false)).toBe(model.Tuning.getTextForTuning(midi, false))
  }
})
