import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NamModelDetails } from './NamModelDetails'
import { useGraphStore, type BlockInstance } from '../../../state/graphStore'
import type { GraphRig } from '../../../engine/GraphRig'
import type { Block } from '../../../engine/blocks/Block'
import * as t3kClient from '../../../tone3000/client'

vi.mock('../../../tone3000/client', () => ({
  apiListModels: vi.fn().mockResolvedValue({ data: [] }),
}))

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

  it('layers Model Details above mobile bottom chrome and renders clean variant metadata', async () => {
    vi.mocked(t3kClient.apiListModels).mockResolvedValueOnce({
      data: [
        {
          id: 501,
          name: 'GA-9 Vol2 EdgeOfBreakup VeryLongModelFilenameWithoutSpaces',
          size: 'standard',
          architecture_version: '2',
          model_url: 'https://www.tone3000.com/api/v1/models/501/download',
          created_at: '',
          updated_at: '',
          user_id: '1',
          tone_id: 101,
        },
      ],
      total: 1,
      page: 1,
      page_size: 50,
      total_pages: 1,
    })

    render(
      <NamModelDetails
        open
        onClose={vi.fn()}
        kindLabel="Amp Model"
        loadedName={null}
        entry={{
          id: 'tone3000:model:101',
          kind: 'model',
          name: 'Gibson GA-9',
          creator: 'JOEBOR1776',
          sourceUrl: 'https://www.tone3000.com/tones/101',
          toneTitle: 'Gibson GA-9',
          imageUrl: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',
          importedAt: 1,
          tone: {
            id: 101,
            title: 'Gibson GA-9',
            description: 'Vintage tweed amp capture',
            gear: 'amp',
            format: 'nam',
            license: 'CC0',
            images: ['data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'],
            sizes: ['standard'],
            makes: ['Gibson'],
            tags: ['vintage'],
            downloads_count: 782,
            favorites_count: 42,
            models_count: 1,
            user: {
              id: '1',
              username: 'JOEBOR1776',
              avatar_url: null,
              url: 'https://www.tone3000.com/JOEBOR1776',
            },
            created_at: '2026-01-01T00:00:00Z',
            url: 'https://www.tone3000.com/tones/101',
          },
          model: null,
        }}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: 'Model Details' })
    expect(Number(dialog.style.getPropertyValue('--dialog-z'))).toBeGreaterThanOrEqual(320)

    expect(
      await screen.findByText('GA-9 Vol2 EdgeOfBreakup VeryLongModelFilenameWithoutSpaces'),
    ).toBeInTheDocument()
    expect(screen.getByText('standard · A2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument()
  })
})
