import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tone } from './types'

vi.mock('./client', () => ({
  apiSearchTones: vi.fn(),
  apiGetTone: vi.fn(),
}))

import * as client from './client'
import { loadCreatorShelf, loadPinnedShelf, __resetPicksLoader } from './picksLoader'
import { PICKS } from './picks'

const tone = (id: number, gear: Tone['gear'] = 'amp'): Tone => ({ id, gear }) as unknown as Tone

beforeEach(() => {
  vi.resetAllMocks()
  __resetPicksLoader(0)
})

describe('loadCreatorShelf', () => {
  it('searches the creator for the gear, most downloaded first', async () => {
    vi.mocked(client.apiSearchTones).mockResolvedValue({ data: [tone(1)] } as never)
    const res = await loadCreatorShelf('2dor', 'amp')
    expect(res).toHaveLength(1)
    expect(client.apiSearchTones).toHaveBeenCalledWith(
      expect.objectContaining({
        creators: ['2dor'],
        gears: ['amp'],
        sort: 'downloads-all-time',
        architecture: 2,
      }),
    )
  })

  it('omits the NAM architecture filter for cab IRs', async () => {
    vi.mocked(client.apiSearchTones).mockResolvedValue({ data: [] } as never)
    await loadCreatorShelf('vulturized', 'cab')
    const params = vi.mocked(client.apiSearchTones).mock.calls[0]?.[0]
    expect(params).not.toHaveProperty('architecture')
  })

  it('memoizes per creator+gear for the session', async () => {
    vi.mocked(client.apiSearchTones).mockResolvedValue({ data: [tone(1)] } as never)
    await Promise.all([loadCreatorShelf('2dor', 'amp'), loadCreatorShelf('2dor', 'amp')])
    await loadCreatorShelf('2dor', 'amp')
    expect(client.apiSearchTones).toHaveBeenCalledTimes(1)
    await loadCreatorShelf('2dor', 'amp-cab')
    expect(client.apiSearchTones).toHaveBeenCalledTimes(2)
  })

  it('does not memoize failures (retries after sign-in)', async () => {
    vi.mocked(client.apiSearchTones)
      .mockRejectedValueOnce(new Error('Not authenticated'))
      .mockResolvedValueOnce({ data: [tone(1)] } as never)
    await expect(loadCreatorShelf('2dor', 'amp')).rejects.toThrow('Not authenticated')
    await expect(loadCreatorShelf('2dor', 'amp')).resolves.toHaveLength(1)
  })

  it('serializes requests', async () => {
    let inFlight = 0
    let maxInFlight = 0
    vi.mocked(client.apiSearchTones).mockImplementation(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      return { data: [] } as never
    })
    await Promise.all(['a', 'b', 'c'].map((u) => loadCreatorShelf(u, 'amp')))
    expect(maxInFlight).toBe(1)
  })
})

describe('loadPinnedShelf', () => {
  it('drops deleted/private tones and gear mismatches silently', async () => {
    const ids = PICKS.amp.tones
    vi.mocked(client.apiGetTone).mockImplementation(async (id) => {
      if (id === ids[0]) throw new Error(`API 404 on /api/v1/tones/${id}`)
      if (id === ids[1]) throw new Error(`API 403 on /api/v1/tones/${id}`)
      if (id === ids[2]) return tone(id, 'pedal')
      return tone(id, 'amp')
    })
    const res = await loadPinnedShelf('amp')
    expect(res.map((t) => t.id)).toEqual(ids.slice(3))
  })

  it('rejects on non-404 errors so the caller can retry', async () => {
    vi.mocked(client.apiGetTone).mockRejectedValue(new Error('Not authenticated'))
    await expect(loadPinnedShelf('amp')).rejects.toThrow('Not authenticated')
  })
})

describe('loadPinnedShelf progress', () => {
  it('reports each tone as it arrives, in order', async () => {
    const ids = PICKS.amp.tones
    vi.mocked(client.apiGetTone).mockImplementation(async (id) => tone(id, 'amp'))
    const seen: number[] = []
    const res = await loadPinnedShelf('amp', (tones) => seen.push(tones.length))
    expect(seen).toEqual(ids.map((_, i) => i + 1))
    expect(res.map((t) => t.id)).toEqual(ids)
  })
})
