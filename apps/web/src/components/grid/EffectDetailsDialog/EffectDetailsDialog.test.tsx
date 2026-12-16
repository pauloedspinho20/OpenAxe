import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EffectDetailsDialog } from './EffectDetailsDialog'
import { useGraphStore, type BlockInstance } from '../../../state/graphStore'
import type { GraphRig } from '../../../engine/GraphRig'
import type { Block, EffectParams } from '../../../engine/blocks/Block'

interface FakeBlock extends Block {
  setBypass: ReturnType<typeof vi.fn>
}

function fakeBlock(kind: BlockInstance['kind'], params: EffectParams = {}): FakeBlock {
  return {
    kind,
    inputNode: {} as AudioNode,
    outputNode: {} as AudioNode,
    getParams: () => params,
    setParams: () => {},
    setBypass: vi.fn(),
    dispose: () => {},
  }
}

function stubAnalyser(): AnalyserNode {
  return { fftSize: 8, getByteTimeDomainData: vi.fn() } as unknown as AnalyserNode
}

function createRig(blockId: string, block: Block): GraphRig {
  const outAnalyser = stubAnalyser()
  const inAnalyser = stubAnalyser()
  return {
    getBlock: (id: string) => (id === blockId ? block : null),
    getBlockAnalyser: () => outAnalyser,
    getBlockInputAnalyser: () => inAnalyser,
    getGainReduction: () => 0,
    getGateGain: () => 1,
  } as unknown as GraphRig
}

describe('EffectDetailsDialog', () => {
  beforeEach(() => {
    useGraphStore.getState().loadGraph([], [], 1, false)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders bypass button and GR, IN, OUT meters for compressor and toggles bypass', () => {
    const instance: BlockInstance = {
      id: 'comp-1',
      kind: 'compressor',
      row: 0,
      col: 0,
      params: {},
    }
    useGraphStore.getState().loadGraph([instance], [], 1, false)
    const block = fakeBlock('compressor')
    const rig = createRig('comp-1', block)

    render(
      <EffectDetailsDialog open onClose={vi.fn()} kind="compressor" blockId="comp-1" rig={rig} />,
    )

    expect(screen.getByText('GR')).toBeInTheDocument()
    expect(screen.getByText('IN')).toBeInTheDocument()
    expect(screen.getByText('OUT')).toBeInTheDocument()

    const bypassBtn = screen.getByRole('button', { name: 'Bypass Comp' })
    expect(bypassBtn).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(bypassBtn)
    expect(block.setBypass).toHaveBeenCalledWith(true)
    expect(useGraphStore.getState().blocks.find((b) => b.id === 'comp-1')?.bypass).toBe(true)

    const enableBtn = screen.getByRole('button', { name: 'Enable Comp' })
    expect(enableBtn).toHaveAttribute('aria-pressed', 'false')
  })

  it('renders GR, IN, OUT meters and bypass button for noise-gate', () => {
    const instance: BlockInstance = {
      id: 'gate-1',
      kind: 'noise-gate',
      row: 0,
      col: 0,
      params: {},
    }
    useGraphStore.getState().loadGraph([instance], [], 1, false)
    const block = fakeBlock('noise-gate')
    const rig = createRig('gate-1', block)

    render(
      <EffectDetailsDialog open onClose={vi.fn()} kind="noise-gate" blockId="gate-1" rig={rig} />,
    )

    expect(screen.getByText('GR')).toBeInTheDocument()
    expect(screen.getByText('IN')).toBeInTheDocument()
    expect(screen.getByText('OUT')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Bypass Gate' })).toBeInTheDocument()
  })

  it('shows the EQ curve with no engine running, and MIDI-learn on the graphic faders', () => {
    const instance: BlockInstance = {
      id: 'eq-1',
      kind: 'eq',
      row: 0,
      col: 0,
      params: { mode: 'graphic' },
    }
    useGraphStore.getState().loadGraph([instance], [], 1, false)
    render(<EffectDetailsDialog open onClose={vi.fn()} kind="eq" blockId="eq-1" rig={null} />)

    const handle = screen.getByRole('slider', { name: '1 kHz band' })
    fireEvent.keyDown(handle, { key: 'ArrowUp' })
    expect(useGraphStore.getState().blocks[0]!.params.graphic5_gain).toBe(0.5)

    const fader = screen.getByRole('slider', { name: '1k' })
    expect(fader).toHaveValue('0.5')
    fireEvent.contextMenu(fader)
    expect(screen.getByText(/MIDI/i)).toBeInTheDocument()
  })

  it('renders IN and OUT meters (without GR) and bypass button for delay', () => {
    const instance: BlockInstance = {
      id: 'delay-1',
      kind: 'delay',
      row: 0,
      col: 0,
      params: {},
    }
    useGraphStore.getState().loadGraph([instance], [], 1, false)
    const block = fakeBlock('delay')
    const rig = createRig('delay-1', block)

    render(<EffectDetailsDialog open onClose={vi.fn()} kind="delay" blockId="delay-1" rig={rig} />)

    expect(screen.queryByText('GR')).not.toBeInTheDocument()
    expect(screen.getByText('IN')).toBeInTheDocument()
    expect(screen.getByText('OUT')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Bypass Delay' })).toBeInTheDocument()
  })

  it.each(['hall', 'room', 'plate', 'early-reflections', 'spring'])(
    'offers one reverb Level knob, separate from Dry, on %s',
    (reverbAlgorithm) => {
      const instance: BlockInstance = {
        id: 'reverb-1',
        kind: 'reverb',
        row: 0,
        col: 0,
        params: { reverbAlgorithm },
      }
      useGraphStore.getState().loadGraph([instance], [], 1, false)
      const rig = createRig('reverb-1', fakeBlock('reverb', { reverbAlgorithm }))

      render(
        <EffectDetailsDialog open onClose={vi.fn()} kind="reverb" blockId="reverb-1" rig={rig} />,
      )

      expect(screen.getByRole('slider', { name: 'Level' })).toHaveAttribute('aria-valuenow', '100')
      expect(screen.getByRole('slider', { name: 'Dry' })).toBeInTheDocument()
      expect(screen.queryByRole('slider', { name: 'Wet Level' })).not.toBeInTheDocument()
    },
  )

  it("shows every Hall knob, with the DSP's Expert defaults, on a fresh reverb", () => {
    const instance: BlockInstance = {
      id: 'reverb-1',
      kind: 'reverb',
      row: 0,
      col: 0,
      params: {}, // fresh from the palette: Hall, with no algorithm stored
    }
    useGraphStore.getState().loadGraph([instance], [], 1, false)
    const rig = createRig('reverb-1', fakeBlock('reverb'))

    render(
      <EffectDetailsDialog open onClose={vi.fn()} kind="reverb" blockId="reverb-1" rig={rig} />,
    )

    for (const name of ['Spin', 'Wander', 'Early Send'])
      expect(screen.getByRole('slider', { name })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Late Level' })).toHaveAttribute(
      'aria-valuenow',
      '65',
    )
  })

  it('shows channel strips, and no bypass button, for mixer', () => {
    const instance: BlockInstance = {
      id: 'mixer-1',
      kind: 'mixer',
      row: 0,
      col: 0,
      params: {},
    }
    useGraphStore
      .getState()
      .loadGraph(
        [instance],
        [{ id: 'e1', from: { blockId: 'IN', port: 0 }, to: { blockId: 'mixer-1', port: 1 } }],
        1,
        false,
      )
    const block = fakeBlock('mixer')
    const rig = createRig('mixer-1', block)

    render(<EffectDetailsDialog open onClose={vi.fn()} kind="mixer" blockId="mixer-1" rig={rig} />)

    expect(screen.queryByRole('button', { name: /Bypass|Enable/ })).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Input 1' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Output' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Invert phase, Input 2' }))
    expect(useGraphStore.getState().blocks[0]?.params).toEqual({ in1_invert: 1 })
  })

  it('places selectboxes after the knobs for delay', () => {
    const instance: BlockInstance = {
      id: 'delay-1',
      kind: 'delay',
      row: 0,
      col: 0,
      params: {},
    }
    useGraphStore.getState().loadGraph([instance], [], 1, false)
    const block = fakeBlock('delay')
    const rig = createRig('delay-1', block)

    render(<EffectDetailsDialog open onClose={vi.fn()} kind="delay" blockId="delay-1" rig={rig} />)

    const levelKnob = screen.getByRole('slider', { name: 'Level' })
    const modelSelect = screen.getByRole('combobox', { name: 'Model' })
    const modeSelect = screen.getByRole('combobox', { name: 'Mode' })
    const syncSelect = screen.getByRole('combobox', { name: 'Sync' })

    expect(
      levelKnob.compareDocumentPosition(modelSelect) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      modelSelect.compareDocumentPosition(modeSelect) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      modeSelect.compareDocumentPosition(syncSelect) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})
