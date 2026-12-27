// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { reloadApp } from './loadFailure'

afterEach(() => {
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
})

it('fetches the on-demand files past the cache, then reloads even if one fails', async () => {
  document.head.innerHTML =
    '<link rel="modulepreload" href="/a.js"><link rel="modulepreload" href="/b.js">' +
    '<link rel="stylesheet" href="/c.css">'
  const calls: string[] = []
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    calls.push(`${new URL(url).pathname} ${init.cache}`)
    if (url.endsWith('b.js')) throw new Error('offline')
  })
  vi.stubGlobal('fetch', fetchMock)
  await reloadApp(() => calls.push('reload'))
  expect(calls).toEqual(['/a.js reload', '/b.js reload', 'reload'])
})
