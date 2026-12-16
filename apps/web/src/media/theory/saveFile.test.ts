// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { printFrame, saveFile } from './saveFile'

describe('saveFile (issue #522)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('uses the Save dialog when the browser has one', async () => {
    const write = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const picker = vi.fn(async () => ({ createWritable: async () => ({ write, close }) }))
    const w = Object.assign(Object.create(window), { showSaveFilePicker: picker, document })
    const blob = new Blob(['<p>hi</p>'], { type: 'text/html' })
    expect(await saveFile(blob, 'C sheet.html', w)).toBe('saved')
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'C sheet.html' }))
    expect(write).toHaveBeenCalledWith(blob)
    expect(close).toHaveBeenCalled()
  })

  it('reports a cancelled Save dialog without downloading', async () => {
    const picker = vi.fn(async () => {
      throw new DOMException('no', 'AbortError')
    })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click')
    const w = Object.assign(Object.create(window), { showSaveFilePicker: picker, document })
    expect(await saveFile(new Blob(['x']), 'a.html', w)).toBe('cancelled')
    expect(click).not.toHaveBeenCalled()
  })

  it('falls back to an attached download link, keeping the URL alive', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    let attached = false
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      attached = document.body.contains(this)
      expect(this.download).toBe('a.html')
    })
    expect(await saveFile(new Blob(['x']), 'a.html')).toBe('started')
    expect(attached).toBe(true)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('printFrame reports a refused print', () => {
    expect(printFrame(null)).toBe(false)
    const frame = {
      contentWindow: {
        focus() {},
        print() {
          throw new Error('blocked')
        },
      },
    } as unknown as HTMLIFrameElement
    expect(printFrame(frame)).toBe(false)
  })
})
