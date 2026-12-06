// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'

import { decodeTheory, encodeTheory, takeSharedTheory, theoryLink } from './shareLink'
import { THEORY_STORAGE_KEY } from './useStored'

beforeEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('THEORY share links (issue #522)', () => {
  it('round-trips settings, unicode included, and drops non-primitive values', () => {
    const code = encodeTheory({ root: 'E♭', capo: 2, chart: 'Am7 | D7', bad: { x: 1 } })
    expect(code).not.toMatch(/[+/=]/)
    expect(decodeTheory(code)).toEqual({ root: 'E♭', capo: 2, chart: 'Am7 | D7' })
    expect(decodeTheory('not base64 json')).toBeNull()
  })

  it('builds a link from the stored settings', () => {
    localStorage.setItem(THEORY_STORAGE_KEY, JSON.stringify({ mode: 'chords' }))
    const link = theoryLink('https://example.test/app#old')
    expect(link.startsWith('https://example.test/app#theory=')).toBe(true)
    expect(decodeTheory(link.split('#theory=')[1]!)).toEqual({ mode: 'chords' })
  })

  it('loads a link into storage, opens THEORY and clears the hash', () => {
    window.history.replaceState(null, '', `/#theory=${encodeTheory({ scale: 'dorian' })}`)
    expect(takeSharedTheory()).toBe(true)
    expect(JSON.parse(localStorage.getItem(THEORY_STORAGE_KEY)!)).toMatchObject({ scale: 'dorian' })
    expect(localStorage.getItem('openaxe:learn:subview')).toBe('theory')
    expect(window.location.hash).toBe('')
    expect(takeSharedTheory()).toBe(false)
  })
})
