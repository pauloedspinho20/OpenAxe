import { describe, expect, it } from 'vitest'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import type { Tone } from '../tone3000/types'
import { bestDownload, rankCaptures } from './captureCandidates'

const tone = (id: number, title: string) =>
  ({
    id,
    title,
    url: `u/${id}`,
    license: 't3k',
    user: { username: 'sam' },
    makes: [],
  }) as unknown as Tone

const entry = (id: string, name: string, gear = 'pedal', toneId?: number) =>
  ({
    id,
    kind: 'model',
    name,
    creator: 'sam',
    toneTitle: null,
    imageUrl: null,
    tone: { id: toneId ?? Number(id), gear, makes: [], tags: [], license: 't3k' },
  }) as unknown as Tone3000LibraryEntry

const names = (...args: Parameters<typeof rankCaptures>) =>
  rankCaptures(...args).map((c) => `${c.source}: ${c.name}`)

describe('rankCaptures', () => {
  it('puts matches first, then what else TONE3000 found, then the rest of the library', () => {
    const library = [entry('1', 'Big Muff'), entry('2', 'Boss MT-2'), entry('3', '5150', 'amp')]
    const tones = [tone(8, 'Fuzz thing'), tone(9, 'Boss Metal Zone')]
    expect(names('pedal', 'Boss Metal Zone', library, tones)).toEqual([
      'library: Boss MT-2',
      'tone3000: Boss Metal Zone',
      'tone3000: Fuzz thing',
      'library: Big Muff',
    ])
  })

  it('lists a tone once, in its nearest source, as the file in use', () => {
    const library = [entry('a', 'TS9 low', 'pedal', 86314), entry('b', 'TS9 high', 'pedal', 86314)]
    const ranked = rankCaptures('pedal', 'TS9', library, [tone(86314, 'TS9')], 'b')
    expect(ranked.map((c) => c.entry?.id)).toEqual(['b'])
  })

  it('downloads the starter rig’s match, or the best one TONE3000 has', () => {
    const tones = [tone(8, 'Fuzz thing')]
    expect(bestDownload(rankCaptures('pedal', 'Ibanez TS9', [], tones))?.source).toBe('starter')
    expect(bestDownload(rankCaptures('pedal', 'Darkglass B7K', [], tones))?.name).toBe('Fuzz thing')
    expect(bestDownload(rankCaptures('pedal', 'Darkglass B7K', [entry('1', 'X')]))).toBeUndefined()
  })
})
