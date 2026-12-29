import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { importAccountTones } from './accountImport'
import { bulkDownloadToneModels } from './bulkDownload'
import { apiListDownloadedTones, apiListModels } from './client'
import { importToneModel } from './importTone'
import type { Tone, Tone3000Model } from './types'

vi.mock('./client', () => ({
  apiListCreatedTones: vi.fn(),
  apiListDownloadedTones: vi.fn(),
  apiListFavoritedTones: vi.fn(),
  apiListModels: vi.fn(),
}))
vi.mock('./library', () => ({ Tone3000Library: { has: vi.fn(async () => false) } }))
vi.mock('./importTone', () => ({
  importToneModel: vi.fn(),
  toneAssetId: (slot: string, id: number) => `${slot}:${id}`,
}))

const tone = { id: 1, title: 'Plexi', format: 'nam', gear: 'amp' } as Tone
const models = [1, 2, 3].map((id) => ({ id, name: `File ${id}` }) as Tone3000Model)

describe('stopping a bulk download', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(importToneModel).mockReset()
  })
  afterEach(() => vi.useRealTimers())

  /** Aborts while the first file is on its way. */
  function abortDuringFirstFile() {
    const abort = new AbortController()
    vi.mocked(importToneModel).mockImplementation(async () => {
      abort.abort()
      return undefined as never
    })
    return abort.signal
  }

  it('finishes the current file and starts no other', async () => {
    const signal = abortDuringFirstFile()
    const result = await bulkDownloadToneModels({ tone, models, slot: 'model', signal })
    expect(importToneModel).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ ok: 1, skipped: 0, failed: 0, errors: [] })
  })

  it('stops an account import before its next tone, counting what it got', async () => {
    const signal = abortDuringFirstFile()
    const page = <T>(data: T[]) => ({ data, total_pages: 1 }) as never
    vi.mocked(apiListDownloadedTones).mockResolvedValue(page([tone, { ...tone, id: 2 }]))
    vi.mocked(apiListModels).mockResolvedValue(page(models))
    const result = await importAccountTones({ scope: 'downloaded', signal })
    expect(apiListModels).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ ok: 1, failed: 0 })
  })
})
