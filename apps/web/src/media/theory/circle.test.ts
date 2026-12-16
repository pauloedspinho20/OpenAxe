import { describe, expect, it } from 'vitest'

import { keyName, keySignature, pcOf, placedChords, relatedKeys, slotOf } from './circle'

describe('circle of fifths (issue #522)', () => {
  it('places keys a fifth apart, minors inside', () => {
    expect(slotOf(7, 'major')).toBe(1) // G
    expect(slotOf(5, 'major')).toBe(11) // F
    expect(slotOf(9, 'minor')).toBe(0) // Am under C
    expect(slotOf(7, 'minor')).toBe(10) // Gm under B♭
    for (let s = 0; s < 12; s++) {
      expect(slotOf(pcOf(s, 'major'), 'major')).toBe(s)
      expect(slotOf(pcOf(s, 'minor'), 'minor')).toBe(s)
    }
  })

  it('names and key signatures', () => {
    expect(keyName(6, 'major')).toBe('F♯')
    expect(keyName(5, 'minor')).toBe('G♯m')
    expect(keySignature(0).text).toBe('no sharps or flats')
    expect(keySignature(3).text).toBe('3 sharps')
    expect(keySignature(10).text).toBe('2 flats')
    expect(keySignature(11).text).toBe('1 flat')
    // Where sharps meet flats: F♯ major and E♭ minor share a slot.
    expect(keySignature(6).text).toBe('6 sharps')
    expect(keySignature(6, 'minor').text).toBe('6 flats')
    expect(relatedKeys(6, 'minor')[0]!.key.name).toBe('G♭')
  })

  it('related keys', () => {
    expect(relatedKeys(0, 'major').map((r) => r.key.name)).toEqual(['Am', 'G', 'F', 'Cm'])
    expect(relatedKeys(0, 'minor').map((r) => r.key.name)).toEqual(['C', 'Em', 'Dm', 'A'])
  })

  it('puts the seven chords of C major in one wedge', () => {
    const c = placedChords('major', 'C')
    const at = (roman: string) => {
      const x = c.find((k) => k.roman === roman)!
      return `${x.ring}:${x.slot}`
    }
    expect([at('I'), at('IV'), at('V')]).toEqual(['major:0', 'major:11', 'major:1'])
    expect([at('ii'), at('iii'), at('vi')]).toEqual(['minor:11', 'minor:1', 'minor:0'])
    expect(at('vii°')).toBe('minor:2')
  })

  it('and of A minor', () => {
    const c = placedChords('minor', 'A')
    expect(c.find((k) => k.roman === 'i')).toMatchObject({ ring: 'minor', slot: 0 })
    expect(c.find((k) => k.roman === 'III')).toMatchObject({ ring: 'major', slot: 0 })
  })
})
