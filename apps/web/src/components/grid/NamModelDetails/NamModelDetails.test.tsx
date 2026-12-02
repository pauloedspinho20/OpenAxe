import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NamModelDetails } from './NamModelDetails'
import { useGraphStore, type BlockInstance } from '../../../state/graphStore'
import type { GraphRig } from '../../../engine/GraphRig'
import type { Block } from '../../../engine/blocks/Block'

interface FakeAmpBlock extends Block {
  setBypass: ReturnType<typeof vi.fn>
}

function fakeAmpBlock(): FakeAmpBlock {
  return {
    kind: 'amp',
    inputNode: {} as AudioNode,
    outputNode: {} as AudioNode,
    getParams: () => ({}),
    setParams: () => {},
    setBypass: vi.fn(),
    dispose: () => {},
  }
}

function stubAnalyser(): AnalyserNode {
  return { fftSize: 8, getByteTimeDomainData: vi.fn() } as unknown as AnalyserNode
}

describe('NamModelDetails', () => {
  beforeEach(() => {
    useGraphStore.getState().loadGraph([], [], 1, false)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders bypass button and IN/OUT meters when rendered for a live block', () => {
    const instance: BlockInstance = {
      id: 'amp-1',
      kind: 'amp',
      row: 0,
      col: 0,
      params: {},
    }
    useGraphStore.getState().loadGraph([instance], [], 1, false)
    const block = fakeAmpBlock()
    const outAnalyser = stubAnalyser()
    const inAnalyser = stubAnalyser()
    const rig = {
      getBlock: (id: string) => (id === 'amp-1' ? block : null),
      getBlockAnalyser: () => outAnalyser,
      getBlockInputAnalyser: () => inAnalyser,
    } as unknown as GraphRig

    render(
      <NamModelDetails
        open
        onClose={vi.fn()}
        kindLabel="Amp"
        loadedName="Test Amp"
        entry={null}
        blockId="amp-1"
        block={block}
        rig={rig}
      />,
    )

    expect(screen.getByText('IN')).toBeInTheDocument()
    expect(screen.getByText('OUT')).toBeInTheDocument()

    const bypassBtn = screen.getByRole('button', { name: 'Bypass Amp' })
    expect(bypassBtn).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(bypassBtn)
    expect(block.setBypass).toHaveBeenCalledWith(true)
    expect(useGraphStore.getState().blocks.find((b) => b.id === 'amp-1')?.bypass).toBe(true)

    const enableBtn = screen.getByRole('button', { name: 'Enable Amp' })
    expect(enableBtn).toHaveAttribute('aria-pressed', 'false')
  })

  it('does not render bypass button or meters in catalog preview without a live block', () => {
    render(
      <NamModelDetails open onClose={vi.fn()} kindLabel="Amp" loadedName={null} entry={null} />,
    )

    expect(screen.queryByRole('button', { name: /Bypass|Enable/ })).not.toBeInTheDocument()
    expect(screen.queryByText('IN')).not.toBeInTheDocument()
    expect(screen.queryByText('OUT')).not.toBeInTheDocument()
  })
})
