import { describe, expect, it } from 'vitest'
import { isWebKitEngine, readMaxOutputChannels } from './destinationChannels'

const UA = {
  chrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  safari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  webkitGtk:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  iosChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
}

describe('isWebKitEngine', () => {
  it('flags Safari, WebKitGTK and iOS browsers', () => {
    expect(isWebKitEngine(UA.safari)).toBe(true)
    expect(isWebKitEngine(UA.webkitGtk)).toBe(true)
    expect(isWebKitEngine(UA.iosChrome)).toBe(true)
  })

  it('does not flag Chromium-based browsers or Firefox', () => {
    expect(isWebKitEngine(UA.chrome)).toBe(false)
    expect(isWebKitEngine(UA.edge)).toBe(false)
    expect(isWebKitEngine(UA.firefox)).toBe(false)
  })
})

describe('readMaxOutputChannels', () => {
  function ctxWithCount(count: number) {
    let reads = 0
    const destination = {
      get maxChannelCount() {
        reads++
        return count
      },
    }
    return { ctx: { destination } as unknown as BaseAudioContext, reads: () => reads }
  }

  it('reports stereo on WebKit without reading maxChannelCount', () => {
    const { ctx, reads } = ctxWithCount(8)
    expect(readMaxOutputChannels(ctx, UA.webkitGtk)).toBe(2)
    expect(reads()).toBe(0)
  })

  it('reads the real count elsewhere, falling back to stereo for 0', () => {
    expect(readMaxOutputChannels(ctxWithCount(8).ctx, UA.chrome)).toBe(8)
    expect(readMaxOutputChannels(ctxWithCount(0).ctx, UA.firefox)).toBe(2)
  })
})
