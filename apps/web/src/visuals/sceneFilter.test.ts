import { describe, expect, it } from 'vitest'

import { SCENES } from './registry'
import { NO_FILTER, creatorsOf, filterScenes } from './sceneFilter'

const names = (filter: Partial<typeof NO_FILTER>) =>
  filterScenes(SCENES, { ...NO_FILTER, ...filter }).map((s) => s.name)

describe('filterScenes', () => {
  it('returns everything without a filter', () => {
    expect(names({})).toHaveLength(SCENES.length)
  })

  it('searches names, creators and descriptions, any case, every word', () => {
    expect(names({ query: 'FERRO' })).toEqual(['Ferrofluid'])
    expect(names({ query: 'leitl' })).toEqual(['Ferrofluid', 'Phase Transition'])
    expect(names({ query: 'sugi betta' })).toEqual(['Holo Fish'])
    expect(names({ query: 'nothing like this' })).toEqual([])
  })

  it('combines the filters', () => {
    expect(names({ creator: 'Robert Leitl', kind: 'fluid' })).toEqual(['Ferrofluid'])
  })
})

describe('creatorsOf', () => {
  it('lists each creator once', () => {
    const creators = creatorsOf(SCENES)
    expect(creators[0]).toBe('Sabo Sugi')
    expect(new Set(creators).size).toBe(creators.length)
  })

  it('finds scenes for every creator it offers', () => {
    const found = creatorsOf(SCENES).flatMap((creator) => names({ creator }))
    expect(found).toHaveLength(SCENES.length)
  })
})
