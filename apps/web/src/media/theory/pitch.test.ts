import { describe, expect, it } from 'vitest'

import { pcName, respell } from './pitch'

describe('respell (issue #522)', () => {
  it('leaves key spelling alone', () => {
    expect(respell('B♭m7', 'key')).toBe('B♭m7')
  })
  it('forces sharps or flats on notes and chords', () => {
    expect(respell('B♭', 'sharps')).toBe('A♯')
    expect(respell('A♯', 'flats')).toBe('B♭')
    expect(respell('Bbm7', 'sharps')).toBe('A♯m7')
    expect(respell('E♭maj7/G', 'sharps')).toBe('D♯maj7/G')
    expect(respell('C/B♭', 'sharps')).toBe('C/A♯')
    expect(respell('F𝄪', 'flats')).toBe('G')
    expect(respell('E♯', 'sharps')).toBe('F')
    expect(respell('C♭', 'flats')).toBe('B')
  })
  it('keeps naturals and non-notes', () => {
    expect(respell('Gm7♭5', 'flats')).toBe('Gm7♭5')
    expect(respell('%', 'sharps')).toBe('%')
  })
  it('pcName', () => {
    expect(pcName(10, 'sharps')).toBe('A♯')
    expect(pcName(-2, 'flats')).toBe('B♭')
  })
})
