import { describe, expect, it, vi } from 'vitest'
import { designRig } from './designRig'

const rig = (blocks: number) =>
  JSON.stringify({
    name: 'R',
    blocks: Array.from({ length: blocks }, (_, i) => ({ id: `b${i}`, kind: 'eq' })),
    scenes: [{ name: 'A', on: [] }],
  })

const run = async (...replies: string[]) => {
  const ask = vi.fn<(p: { user: string }) => Promise<string>>()
  for (const reply of replies) ask.mockResolvedValueOnce(reply)
  const onRetry = vi.fn()
  const result = await designRig({ prompt: 'x', library: [], onRetry }, ask)
  return { ask, onRetry, blocks: result.blueprint.blocks.length }
}

describe('designRig', () => {
  it('asks once when the rig fits', async () => {
    const { ask, onRetry } = await run(rig(3))
    expect(ask).toHaveBeenCalledOnce()
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('sends a rig that does not fit back once, with the reason', async () => {
    const { ask, onRetry, blocks } = await run(rig(12), rig(4))
    expect(onRetry).toHaveBeenCalledExactlyOnceWith('misfit')
    expect(ask.mock.calls[1]![0].user).toContain('12 blocks in a row')
    expect(blocks).toBe(4)
  })

  it('keeps the first rig when the second reply is unreadable', async () => {
    expect((await run(rig(12), 'sorry')).blocks).toBe(12)
  })

  it('retries an unreadable reply, and gives up after that', async () => {
    expect((await run('sorry', rig(2))).onRetry).toHaveBeenCalledExactlyOnceWith('unreadable')
    await expect(run('sorry', 'sorry again')).rejects.toThrow('Invalid AI blueprint')
  })
})
