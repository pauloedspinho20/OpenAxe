import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiSearchTones } from './client'
import { searchCatalog } from './searchCatalog'
import type { Tone } from './types'

vi.mock('./client', () => ({ apiSearchTones: vi.fn() }))

const tone = (id: number, downloads_count = 0) => ({ id, downloads_count }) as Tone
const found = (total: number, ...data: Tone[]) =>
  ({ data, total }) as Awaited<ReturnType<typeof apiSearchTones>>

describe('searchCatalog', () => {
  beforeEach(() => vi.mocked(apiSearchTones).mockReset())

  it('asks for Architecture 2 captures, but not for cab IRs, which have none', async () => {
    vi.mocked(apiSearchTones).mockResolvedValue(found(0))
    await searchCatalog('amp', 1, { query: 'vox' })
    const params = { query: 'vox', page: 1, pageSize: 25 }
    expect(apiSearchTones).toHaveBeenLastCalledWith({ ...params, gears: ['amp'], architecture: 2 })
    await searchCatalog('cab', 1, { query: 'vox' })
    expect(apiSearchTones).toHaveBeenLastCalledWith({ ...params, gears: ['cab'] })
  })

  it('fills a page from two of the API, and asks for the second only when there is one', async () => {
    vi.mocked(apiSearchTones).mockImplementation(async (p) => found(80, tone(p!.page!)))
    const first = await searchCatalog('amp', 1, {})
    expect(first).toEqual({ data: [tone(1), tone(2)], totalPages: 2 })
    const second = await searchCatalog('amp', 2, {})
    expect(second.data.map((t) => t.id)).toEqual([3, 4])

    vi.mocked(apiSearchTones)
      .mockClear()
      .mockResolvedValue(found(25, tone(1)))
    await searchCatalog('amp', 1, {})
    expect(apiSearchTones).toHaveBeenCalledOnce()
  })

  it('mixes captures and IRs when every type is wanted', async () => {
    vi.mocked(apiSearchTones).mockImplementation(async (p) =>
      p?.gears ? found(2, tone(10), tone(11)) : found(3, tone(1), tone(2), tone(3)),
    )
    const all = await searchCatalog(null, 1, { sort: 'trending' })
    expect(all.data.map((t) => t.id)).toEqual([1, 10, 2, 11, 3])
    expect(all.totalPages).toBe(1)
  })

  it('keeps the chosen order across the two', async () => {
    vi.mocked(apiSearchTones).mockImplementation(async (p) =>
      p?.gears ? found(2, tone(10, 50), tone(11, 1)) : found(2, tone(1, 90), tone(2, 70)),
    )
    const all = await searchCatalog(null, 1, { sort: 'downloads-all-time' })
    expect(all.data.map((t) => t.id)).toEqual([1, 2, 10, 11])
  })
})
