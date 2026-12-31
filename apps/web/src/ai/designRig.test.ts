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

  const answer = (amps: Record<string, string>, scenes: number, name = 'R') =>
    JSON.stringify({
      name,
      blocks: [{ id: 'amp', kind: 'amp-cab', channelQueries: amps }],
      scenes: Array.from({ length: scenes }, (_, i) => ({ name: `S${i}`, on: ['amp'] })),
    })
  const ask2 = async (prompt: string, ...replies: string[]) => {
    const ask = vi.fn<(p: { user: string }) => Promise<string>>()
    for (const reply of replies) ask.mockResolvedValueOnce(reply)
    return { ask, result: await designRig({ prompt, library: [] }, ask) }
  }
  const TWO_AMPS = 'two scenes, one with a Peavey 5150 and the other with a JCM 900'

  it('sends a rig back once when it lacks what the request names', async () => {
    const { ask, result } = await ask2(
      TWO_AMPS,
      answer({ A: 'Peavey 5150' }, 2),
      answer({ A: 'Peavey 5150', B: 'Marshall JCM 900' }, 2),
    )
    expect(ask.mock.calls[1]![0].user).toContain('left out: Marshall.')
    expect(ask.mock.calls[1]![0].user).toContain('channelQueries')
    expect(result.blueprint.scenes.map((s) => s.channels)).toEqual([{ amp: 'A' }, { amp: 'B' }])
    expect(result.warnings).toEqual([])
  })

  it('adds an amp the request gives a scene without asking again', async () => {
    const { ask, result } = await ask2(
      'Peavey 5150 for scene 1 and a JCM 900 for scene 2',
      answer({ A: 'Peavey 5150' }, 2),
    )
    expect(ask).toHaveBeenCalledOnce()
    expect(result.blueprint.scenes.map((s) => s.channels)).toEqual([{ amp: 'A' }, { amp: 'B' }])
    expect(result.warnings).toEqual([])
  })

  it('keeps the more complete of two rigs, and says what is missing', async () => {
    const { result } = await ask2(
      TWO_AMPS,
      answer({ A: 'Peavey 5150' }, 2),
      answer({ A: 'Vox AC30' }, 1),
    )
    expect(result.blueprint.blocks[0]!.channelQueries).toEqual({ A: 'Peavey 5150' })
    expect(result.warnings).toEqual(['Not in this rig, though you asked for it: Marshall'])
  })

  it('does not keep the name of the example', async () => {
    const { result } = await ask2('a Vox', answer({ A: 'Vox AC30' }, 1, 'Matchless + Trainwreck'))
    expect(result.blueprint.name).toBe('Vox AC30 Rig')
  })

  it('retries an unreadable reply, and gives up after that', async () => {
    expect((await run('sorry', rig(2))).onRetry).toHaveBeenCalledExactlyOnceWith('unreadable')
    await expect(run('sorry', 'sorry again')).rejects.toThrow('Invalid AI blueprint')
  })
})
