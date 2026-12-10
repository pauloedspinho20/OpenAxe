import { describe, expect, it } from 'vitest'
import type { Tone3000LibraryEntry, Tone3000ToneSnapshot } from './library'
import { groupLibraryByTone } from './libraryGroups'

const tone = (id: number, title: string) =>
  ({ id, title, images: [`img${id}`], user: { username: `user${id}` } }) as Tone3000ToneSnapshot

const entry = (id: string, importedAt: number, extra: Partial<Tone3000LibraryEntry> = {}) =>
  ({
    id,
    kind: 'model',
    name: id,
    creator: 'someone',
    sourceUrl: '',
    toneTitle: null,
    imageUrl: null,
    importedAt,
    tone: null,
    model: null,
    ...extra,
  }) as Tone3000LibraryEntry

describe('groupLibraryByTone', () => {
  it('puts every file of a tone on one card, newest first', () => {
    const ts = tone(7, 'TS808')
    const groups = groupLibraryByTone([
      entry('a', 1, { tone: ts }),
      entry('local', 2),
      entry('b', 3, { tone: ts }),
    ])
    expect(groups.map((g) => g.key)).toEqual(['tone:7', 'file:local'])
    expect(groups[0]?.entries.map((e) => e.id)).toEqual(['b', 'a'])
    expect(groups[0]).toMatchObject({ title: 'TS808', creator: 'user7', imageUrl: 'img7' })
  })

  it('groups older entries without a snapshot by their tone URL', () => {
    const url = 'https://www.tone3000.com/tones/x-1'
    const groups = groupLibraryByTone([
      entry('a', 1, { sourceUrl: url, toneTitle: 'X' }),
      entry('b', 2, { sourceUrl: url, toneTitle: 'X' }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ title: 'X', tone: null })
  })

  it('keeps local files as one card each, titled by file name', () => {
    const groups = groupLibraryByTone([entry('one.nam', 1), entry('two.nam', 2)])
    expect(groups.map((g) => g.title)).toEqual(['two.nam', 'one.nam'])
  })
})
