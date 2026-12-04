import { describe, expect, it, vi } from 'vitest'
import { applyWebOutputRouting, buildChannelRouter } from './useAudioEngine'

/** Minimal Web Audio fakes that record connect/disconnect calls. */
class FakeNode {
  edges: Array<{ to: unknown; out: number; inp: number }> = []
  disconnected: unknown[] = []
  channelCount = 2
  channelCountMode = 'max'
  channelInterpretation = 'speakers'
  kind: string
  opts: Record<string, unknown>
  constructor(kind: string, opts: Record<string, unknown> = {}) {
    this.kind = kind
    this.opts = opts
  }
  connect(to: unknown, out = 0, inp = 0) {
    this.edges.push({ to, out, inp })
    return to
  }
  disconnect(to?: unknown) {
    if (to === undefined) {
      this.edges = []
      return
    }
    const before = this.edges.length
    this.edges = this.edges.filter((e) => e.to !== to)
    if (this.edges.length === before) throw new Error('not connected')
    this.disconnected.push(to)
  }
}

function installFakes() {
  const g = globalThis as unknown as Record<string, unknown>
  const make = (kind: string) =>
    class extends FakeNode {
      constructor(_ctx: unknown, opts: Record<string, unknown> = {}) {
        super(kind, opts)
      }
    }
  g.ChannelSplitterNode = make('splitter')
  g.ChannelMergerNode = make('merger')
  g.GainNode = make('gain')
}

describe('web channel graph', () => {
  installFakes()

  it('routes a 4-channel source through a splitter in stereo mode', () => {
    const src = new FakeNode('source')
    const nodes: AudioNode[] = []
    const out = buildChannelRouter({} as BaseAudioContext, src as never, 'stereo', 4, nodes)
    expect((out as unknown as FakeNode).kind).toBe('merger')
    expect(src.edges).toHaveLength(1)
  })

  it('passes a plain stereo source straight through', () => {
    const src = new FakeNode('source')
    const out = buildChannelRouter({} as BaseAudioContext, src as never, 'stereo', 2, [])
    expect(out).toBe(src)
  })

  it('picks the requested mono channel', () => {
    const src = new FakeNode('source')
    const nodes: AudioNode[] = []
    buildChannelRouter({} as BaseAudioContext, src as never, 'ch3', 4, nodes)
    const splitter = nodes[0] as unknown as FakeNode
    expect(splitter.edges[0]?.out).toBe(2)
  })

  it('output routing only disconnects its own edges and keeps other taps', () => {
    const analyser = new FakeNode('analyser')
    const tap = new FakeNode('tap')
    analyser.connect(tap)
    const dest = new FakeNode('destination') as FakeNode & { maxChannelCount: number }
    dest.maxChannelCount = 4
    const ctx = { destination: dest } as unknown as AudioContext
    const ref = { current: [] as AudioNode[] }

    applyWebOutputRouting(ctx, analyser as never, 'pair3-4', ref)
    expect(dest.channelCount).toBe(4)
    expect(ref.current.length).toBeGreaterThan(0)

    applyWebOutputRouting(ctx, analyser as never, 'stereo', ref)
    expect(analyser.edges.some((e) => e.to === tap)).toBe(true)
    expect(analyser.edges.some((e) => e.to === dest)).toBe(true)
  })

  it('does not touch destination properties or disconnect on initial stereo startup, and restores stereo from >2ch', () => {
    const analyser = new FakeNode('analyser')
    const disconnectSpy = vi.spyOn(analyser, 'disconnect')
    const dest = new FakeNode('destination') as FakeNode & { maxChannelCount: number }
    dest.maxChannelCount = 2
    let currentChannelCount = 2
    let currentInterpretation = 'speakers'
    const channelCountSet = vi.fn((v: number) => {
      currentChannelCount = v
    })
    const interpretationSet = vi.fn((v: string) => {
      currentInterpretation = v
    })
    Object.defineProperty(dest, 'channelCount', {
      configurable: true,
      get: () => currentChannelCount,
      set: channelCountSet,
    })
    Object.defineProperty(dest, 'channelInterpretation', {
      configurable: true,
      get: () => currentInterpretation,
      set: interpretationSet,
    })

    const ctx = { destination: dest } as unknown as AudioContext
    const ref = { current: [] as AudioNode[] }

    applyWebOutputRouting(ctx, analyser as never, 'stereo', ref, true)
    expect(channelCountSet).not.toHaveBeenCalled()
    expect(interpretationSet).not.toHaveBeenCalled()
    expect(disconnectSpy).not.toHaveBeenCalled()
    expect(analyser.edges.some((e) => e.to === dest)).toBe(true)

    // Restoring stereo after a >2ch discrete route resets channelCount and channelInterpretation.
    dest.maxChannelCount = 4
    applyWebOutputRouting(ctx, analyser as never, 'pair3-4', ref)
    expect(currentChannelCount).toBe(4)
    expect(currentInterpretation).toBe('discrete')

    channelCountSet.mockClear()
    interpretationSet.mockClear()
    applyWebOutputRouting(ctx, analyser as never, 'stereo', ref)
    expect(channelCountSet).toHaveBeenCalledWith(2)
    expect(interpretationSet).toHaveBeenCalledWith('speakers')
    expect(currentChannelCount).toBe(2)
    expect(currentInterpretation).toBe('speakers')
  })
})
