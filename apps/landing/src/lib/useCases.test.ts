import { describe, expect, it } from 'vitest'

import { STATS } from '../data/stats'
import { docsIdOfHref, fillStats } from './useCases'

describe('fillStats', () => {
  it('fills counts from STATS', () => {
    expect(fillStats('A {stats.grid} grid with {stats.effects} effects')).toBe(
      `A ${STATS.grid} grid with ${STATS.effects} effects`,
    )
  })

  it('leaves text without tokens alone', () => {
    expect(fillStats('No numbers here')).toBe('No numbers here')
  })

  it('throws on an unknown stat', () => {
    expect(() => fillStats('{stats.nope}')).toThrow(/Unknown stat "nope"/)
  })
})

describe('docsIdOfHref', () => {
  it('maps a docs link to its collection id', () => {
    expect(docsIdOfHref('/docs/control/midi')).toBe('docs/control/midi')
    expect(docsIdOfHref('/docs/practice/player#set-lists')).toBe('docs/practice/player')
    expect(docsIdOfHref('/docs/')).toBe('docs')
  })

  it('ignores links outside the docs', () => {
    expect(docsIdOfHref('/features/rig')).toBeNull()
  })
})
