// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const cachedBlobs = new Map<string, Blob>()

vi.mock('../../engine/assetCache', () => ({
  getCachedAsset: vi.fn(async (key: string) => cachedBlobs.get(key) ?? null),
  putCachedAsset: vi.fn(async (key: string, blob: Blob) => {
    cachedBlobs.set(key, blob)
  }),
  deleteCachedAsset: vi.fn(async (key: string) => {
    cachedBlobs.delete(key)
  }),
  hasCachedAsset: vi.fn(async (key: string) => cachedBlobs.has(key)),
}))

const BUILTIN_BYTES = makeSfHeader('RIFF', 'sfbk', 128)

vi.mock('./bundledSoundFont', () => ({
  loadSoundFont: vi.fn(async () => BUILTIN_BYTES),
}))

import { useSettingsStore, type StoredSoundFont } from '../../state/settingsStore'
import {
  __clearSoundFontMemoryCacheForTests,
  deleteStoredSoundFont,
  importSoundFontFile,
  downloadSoundFontPreset,
  isSoundFontDownloading,
  isValidSoundFontHeader,
  resolveSoundFont,
  SOUNDFONT_PRESETS,
} from './soundfonts'

function makeSfHeader(riff: string, sfbk: string, len = 16): Uint8Array {
  const bytes = new Uint8Array(Math.max(12, len))
  for (let i = 0; i < 4; i++) bytes[i] = riff.charCodeAt(i)
  for (let i = 0; i < 4; i++) bytes[8 + i] = sfbk.charCodeAt(i)
  return bytes
}

function makeBlobLike(bytes: Uint8Array): Blob {
  return {
    arrayBuffer: async () => bytes.slice().buffer,
  } as unknown as Blob
}

function sfMeta(id: string, format: 'sf2' | 'sf3', name = id): StoredSoundFont {
  return {
    id,
    name,
    fileName: `${id}.${format}`,
    format,
    sizeBytes: 64,
    source: 'custom',
    addedAt: 1,
  }
}

describe('soundfonts', () => {
  beforeEach(() => {
    cachedBlobs.clear()
    __clearSoundFontMemoryCacheForTests()
    localStorage.clear()
    useSettingsStore.setState({
      midiEngine: 'builtin',
      activeSoundFontId: null,
      soundFonts: [],
      coreSynthReverb: 0.22,
      coreSynthChorus: 0.1,
    })
  })

  it('validates RIFF/sfbk headers', () => {
    expect(isValidSoundFontHeader(makeSfHeader('RIFF', 'sfbk'))).toBe(true)
    expect(isValidSoundFontHeader(new Uint8Array(8))).toBe(false)
    expect(isValidSoundFontHeader(makeSfHeader('RIFF', 'WAVE'))).toBe(false)
    expect(isValidSoundFontHeader(makeSfHeader('OggS', 'sfbk'))).toBe(false)
  })

  it('resolves builtin engine to bundled Sonivox bytes', async () => {
    const res = await resolveSoundFont('builtin', 'anything', [sfMeta('sf2-a', 'sf2')])
    expect(res.id).toBe('builtin:sonivox')
    expect(res.bytes).toBe(BUILTIN_BYTES)
    expect(res.fellBackToBuiltin).toBe(false)
  })

  it('resolves soundfont engine to cached SF2/SF3 or falls back cleanly when empty', async () => {
    const sf3Bytes = makeSfHeader('RIFF', 'sfbk', 64)
    cachedBlobs.set('soundfont:ms-sf3', makeBlobLike(sf3Bytes))
    const list = [sfMeta('ms-sf3', 'sf3', 'MuseScore')]

    const hit = await resolveSoundFont('soundfont', 'ms-sf3', list)
    expect(hit.id).toBe('ms-sf3')
    expect(hit.format).toBe('sf3')
    expect(hit.bytes.byteLength).toBe(64)
    expect(hit.fellBackToBuiltin).toBe(false)

    const empty = await resolveSoundFont('soundfont', null, [])
    expect(empty.id).toBe('builtin:sonivox')
    expect(empty.fellBackToBuiltin).toBe(true)
    expect(empty.fallbackReason).toBeUndefined()

    const missing = await resolveSoundFont('soundfont', 'missing-id', [])
    expect(missing.id).toBe('builtin:sonivox')
    expect(missing.fellBackToBuiltin).toBe(true)
    expect(missing.fallbackReason).toBeTruthy()
  })

  it('falls back to stored SF2 or Sonivox when C++ Studio Synth has an active .sf3', async () => {
    const sf3Bytes = makeSfHeader('RIFF', 'sfbk', 32)
    const sf2Bytes = makeSfHeader('RIFF', 'sfbk', 96)
    cachedBlobs.set('soundfont:bank-sf3', makeBlobLike(sf3Bytes))
    cachedBlobs.set('soundfont:bank-sf2', makeBlobLike(sf2Bytes))

    const sf3Only = [sfMeta('bank-sf3', 'sf3', 'MuseScore SF3')]
    const fallbackBuiltin = await resolveSoundFont('core', 'bank-sf3', sf3Only)
    expect(fallbackBuiltin.id).toBe('builtin:sonivox')
    expect(fallbackBuiltin.fellBackToBuiltin).toBe(true)
    expect(fallbackBuiltin.fallbackReason).toContain('.sf3')

    const both = [...sf3Only, sfMeta('bank-sf2', 'sf2', 'GeneralUser SF2')]
    const fallbackSf2 = await resolveSoundFont('core', 'bank-sf3', both)
    expect(fallbackSf2.id).toBe('bank-sf2')
    expect(fallbackSf2.format).toBe('sf2')
    expect(fallbackSf2.fellBackToBuiltin).toBe(false)
    expect(fallbackSf2.fallbackReason).toContain('GeneralUser SF2')
  })

  it('imports valid custom SoundFont files and deletes stored SoundFonts cleanly', async () => {
    const sf2Bytes = makeSfHeader('RIFF', 'sfbk', 40)
    const file = {
      name: 'StudioGuitar.sf2',
      arrayBuffer: async () => sf2Bytes.slice().buffer,
    } as unknown as File

    const added = await importSoundFontFile(file)
    expect(added.format).toBe('sf2')
    expect(added.name).toBe('StudioGuitar')
    expect(useSettingsStore.getState().activeSoundFontId).toBe(added.id)
    expect(cachedBlobs.has(`soundfont:${added.id}`)).toBe(true)

    await deleteStoredSoundFont(added.id)
    expect(cachedBlobs.has(`soundfont:${added.id}`)).toBe(false)
    expect(useSettingsStore.getState().soundFonts).toHaveLength(0)
  })

  it('joins a second download of the same preset instead of starting a duplicate', async () => {
    const preset = SOUNDFONT_PRESETS[0]!
    const fetchMock = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5))
      return new Response(makeSfHeader('RIFF', 'sfbk', 64) as BodyInit, { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const first = downloadSoundFontPreset(preset.id)
      const second = downloadSoundFontPreset(preset.id)
      expect(isSoundFontDownloading(preset.id)).toBe(true)
      await Promise.all([first, second])
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(isSoundFontDownloading(preset.id)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('soundfont downloads shared between panels (PR #556 review)', () => {
  it('keeps a joined download running when only one caller aborts', async () => {
    __clearSoundFontMemoryCacheForTests()
    const preset = SOUNDFONT_PRESETS[0]!
    let fetchSignal: AbortSignal | undefined
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      fetchSignal = init?.signal ?? undefined
      await new Promise((r) => setTimeout(r, 10))
      if (fetchSignal?.aborted) throw new DOMException('aborted', 'AbortError')
      return new Response(makeSfHeader('RIFF', 'sfbk', 64) as BodyInit, { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const a = new AbortController()
      const first = downloadSoundFontPreset(preset.id, undefined, a.signal)
      const second = downloadSoundFontPreset(preset.id, undefined, new AbortController().signal)
      a.abort()
      await expect(first).rejects.toMatchObject({ name: 'AbortError' })
      await expect(second).resolves.toBeTruthy()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchSignal?.aborted).toBe(false)

      // When every caller gives up, the download itself stops.
      const only = new AbortController()
      const lone = downloadSoundFontPreset(SOUNDFONT_PRESETS[1]!.id, undefined, only.signal)
      only.abort()
      await expect(lone).rejects.toMatchObject({ name: 'AbortError' })
      expect(isSoundFontDownloading(SOUNDFONT_PRESETS[1]!.id)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
