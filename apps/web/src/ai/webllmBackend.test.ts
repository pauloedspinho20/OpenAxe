import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebLlmRigBackend } from './webllmBackend'

const create = vi.hoisted(() => vi.fn())
vi.mock('@mlc-ai/web-llm', () => ({ CreateWebWorkerMLCEngine: create }))

const terminate = vi.fn()

describe('WebLlmRigBackend cancelling', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'Worker',
      class {
        terminate = terminate
      },
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('rejects and stops the worker when cancelled while the model loads', async () => {
    create.mockReturnValue(new Promise(() => {}))
    const controller = new AbortController()
    const loading = new WebLlmRigBackend().ensureLoaded('m', undefined, controller.signal)
    await vi.waitFor(() => expect(create).toHaveBeenCalled())
    controller.abort()
    await expect(loading).rejects.toMatchObject({ name: 'AbortError' })
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('interrupts the model when cancelled while it generates, without a retry', async () => {
    let finish = (_: unknown) => {}
    const complete = vi.fn(() => new Promise((resolve) => (finish = resolve)))
    const interruptGenerate = vi.fn(() =>
      finish({ choices: [{ message: { content: '{"name": "cut' } }] }),
    )
    create.mockResolvedValue({
      chat: { completions: { create: complete } },
      interruptGenerate,
      unload: vi.fn(async () => undefined),
    })
    const backend = new WebLlmRigBackend()
    const controller = new AbortController()
    const run = backend.generate('m', { prompt: 'x', library: [], signal: controller.signal })
    await vi.waitFor(() => expect(complete).toHaveBeenCalled())
    controller.abort()
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(interruptGenerate).toHaveBeenCalledTimes(1)
    expect(complete).toHaveBeenCalledTimes(1)
    await backend.unload()
  })
})
