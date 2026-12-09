import { describe, expect, it } from 'vitest'

import { ListenCheck } from './listen'

const run = (...notes: number[]) => notes.map((n, i) => ({ notes: [n], ids: [`id${i}`] }))

describe('ListenCheck (issue #522)', () => {
  it('walks a run note by note and times it', () => {
    const c = new ListenCheck(run(57, 60, 62))
    expect(c.feed(57, 1000)).toBe('step')
    expect(c.feed(60, 1500)).toBe('step')
    expect(c.feed(62, 3000)).toBe('done')
    expect(c.done).toBe(true)
    expect(c.accuracy).toBe(100)
    expect(c.seconds).toBe(2)
  })

  it('counts a wrong note as a miss and stays on the step', () => {
    const c = new ListenCheck(run(57, 60))
    c.feed(57, 0)
    expect(c.feed(61, 10)).toBe('miss')
    expect(c.index).toBe(1)
    expect(c.feed(60, 20)).toBe('done')
    expect(c.misses).toBe(1)
    expect(c.accuracy).toBe(67)
  })

  it('accepts any octave (pitch detection and keyboards wander)', () => {
    const c = new ListenCheck(run(57, 60))
    expect(c.feed(45, 0)).toBe('step')
    expect(c.feed(84, 0)).toBe('done')
  })

  it('ignores the previous note ringing on and a repeat inside a chord', () => {
    const c = new ListenCheck([
      { notes: [57], ids: ['a'] },
      { notes: [60, 64, 67], ids: ['b', 'c', 'd'] },
    ])
    c.feed(57, 0)
    expect(c.feed(57, 5)).toBe('ignored')
    expect(c.feed(60, 10)).toBe('hit')
    expect(c.feed(60, 12)).toBe('ignored')
    expect(c.missing).toEqual([4, 7])
    expect(c.feed(67, 14)).toBe('hit')
    expect(c.feed(64, 16)).toBe('done')
    expect(c.misses).toBe(0)
  })

  it('does nothing once done, and drops empty steps', () => {
    const c = new ListenCheck([{ notes: [], ids: [] }, ...run(60)])
    expect(c.steps).toHaveLength(1)
    c.feed(60, 0)
    expect(c.feed(62, 1)).toBe('ignored')
    expect(c.current).toBeNull()
  })
})
