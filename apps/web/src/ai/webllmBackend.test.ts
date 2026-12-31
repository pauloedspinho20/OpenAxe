import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeLoadReport, WebLlmRigBackend } from './webllmBackend'

const create = vi.hoisted(() => vi.fn())
vi.mock('@mlc-ai/web-llm', () => ({ CreateWebWorkerMLCEngine: create }))

const terminate = vi.fn()

describe('describeLoadReport', () => {
  it.each([
    ['Start to fetch params', { phase: 'download', progress: 0.4 }],
    [
      'Fetching param cache[3/38]: 412MB fetched. 40% completed, 9 secs elapsed.',
      { phase: 'download', progress: 0.4, detail: '412 MB' },
    ],
    [
      'Loading model from cache[3/38]: 412MB loaded. 40% completed',
      { phase: 'gpu', progress: 0.4 },
    ],
    ['Loading GPU shader modules[1/80]: 40% completed', { phase: 'gpu', progress: 0.4 }],
  ])('reads "%s"', (text, expected) => {
    expect(describeLoadReport({ progress: 0.4, text })).toEqual(expected)
  })
})

const chunk = (content: string) => ({ choices: [{ delta: { content } }] })

describe('WebLlmRigBackend', () => {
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

  it('reads the reply as it arrives and reports each block and scene once', async () => {
    const reply = JSON.stringify({
      name: 'R',
      blocks: [{ id: 'g', kind: 'noise-gate' }],
      scenes: [{ name: 'Main', on: ['g'] }],
    })
    create.mockResolvedValue({
      chat: {
        completions: {
          create: async () =>
            (async function* () {
              for (const letter of reply) yield chunk(letter)
            })(),
        },
      },
      interruptGenerate: vi.fn(),
      unload: vi.fn(async () => undefined),
    })
    const onDesignStep = vi.fn()
    const { blueprint } = await new WebLlmRigBackend().generate('m', {
      prompt: 'x',
      library: [],
      onDesignStep,
    })
    expect(blueprint.blocks).toHaveLength(1)
    expect(onDesignStep.mock.calls.flat()).toEqual([
      { type: 'block', kind: 'noise-gate' },
      { type: 'scene', number: 1, name: 'Main' },
    ])
  })

  it('asks for the same answer every time', async () => {
    const complete = vi.fn(async (_request: Record<string, unknown>) =>
      (async function* () {
        yield chunk('{"name":"R","blocks":[{"id":"e","kind":"eq"}],"scenes":[]}')
      })(),
    )
    create.mockResolvedValue({
      chat: { completions: { create: complete } },
      interruptGenerate: vi.fn(),
      unload: vi.fn(async () => undefined),
    })
    const backend = new WebLlmRigBackend()
    await backend.generate('m', { prompt: 'x', library: [] })
    // WebLLM seeds from the clock when it gets none.
    expect(complete.mock.calls[0]![0]).toMatchObject({ temperature: 0, seed: 0 })
    expect(complete.mock.calls[0]![0]).not.toHaveProperty('extra_body')
    // Reasoning would clash with the grammar.
    await backend.generate('Qwen3-1.7B-q4f16_1-MLC', { prompt: 'x', library: [] })
    expect(complete.mock.lastCall![0]).toMatchObject({ extra_body: { enable_thinking: false } })
    await backend.unload()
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
    let finish = () => {}
    const interrupted = new Promise<void>((resolve) => (finish = resolve))
    const complete = vi.fn(async () =>
      (async function* () {
        yield chunk('{"name": "cut')
        await interrupted
      })(),
    )
    const interruptGenerate = vi.fn(finish)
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
