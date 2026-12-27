import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NamModelDetails } from './NamModelDetails'
import { useGraphStore, type BlockInstance } from '../../../state/graphStore'
import type { GraphRig } from '../../../engine/GraphRig'
import type { Block } from '../../../engine/blocks/Block'
import { useTone3000Browser } from '../../../tone3000/browserStore'
import * as t3kClient from '../../../tone3000/client'
import { Tone3000Library, useTone3000Library } from '../../../tone3000/library'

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

  it('Models closes the dialog and opens the Tone3000 catalog for the block', () => {
    const onClose = vi.fn()
    render(
      <NamModelDetails
        open
        onClose={onClose}
        kindLabel="Amp"
        loadedName="Test Amp"
        entry={null}
        slot="model"
        blockId="amp-1"
        block={fakeAmpBlock()}
      />,
    )

    const models = screen.getByRole('button', { name: 'Models' })
    expect(
      models.compareDocumentPosition(screen.getByRole('button', { name: 'Close' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    fireEvent.click(models)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(useTone3000Browser.getState()).toMatchObject({
      open: true,
      target: { blockId: 'amp-1', slot: 'model', gear: 'amp' },
    })
    useTone3000Browser.getState().closeBrowser()
  })

  it('hides Models when the dialog already sits on the open catalog', () => {
    useTone3000Browser.getState().openBrowser({ blockId: 'amp-1', slot: 'model', gear: 'amp' })
    render(
      <NamModelDetails
        open
        onClose={vi.fn()}
        kindLabel="Amp"
        loadedName="Test Amp"
        entry={null}
        slot="model"
        blockId="amp-1"
        block={fakeAmpBlock()}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Models' })).not.toBeInTheDocument()
    useTone3000Browser.getState().closeBrowser()
  })

  it('does not render bypass button or meters in catalog preview without a live block', () => {
    render(
      <NamModelDetails open onClose={vi.fn()} kindLabel="Amp" loadedName={null} entry={null} />,
    )

    expect(screen.queryByRole('button', { name: /Bypass|Enable/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Models' })).not.toBeInTheDocument()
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

  describe('Load', () => {
    const toneSnapshot = {
      id: 101,
      title: 'Mesa V-Twin',
      description: '',
      gear: 'outboard' as const,
      format: 'nam' as const,
      license: 'CC0',
      images: null,
      sizes: [],
      makes: [],
      tags: [],
      downloads_count: 1,
      favorites_count: 1,
      models_count: 1,
      user: { id: '1', username: 'u', avatar_url: null, url: 'https://www.tone3000.com/u' },
      created_at: null,
      url: 'https://www.tone3000.com/tones/101',
    }
    const modelSnapshot = {
      id: 501,
      name: 'Clean channel',
      size: 'standard',
      architecture_version: '2' as const,
    }

    function renderLoadable(overrides: { onClose?: () => void; onLoaded?: () => void } = {}) {
      const loadModel = vi.fn().mockResolvedValue(undefined)
      useTone3000Library.setState({
        entries: [
          {
            id: 'tone3000:model:501',
            kind: 'model',
            name: 'Clean channel',
            creator: 'u',
            sourceUrl: toneSnapshot.url,
            toneTitle: toneSnapshot.title,
            imageUrl: null,
            importedAt: 1,
            tone: toneSnapshot,
            model: modelSnapshot,
          },
        ],
      })
      vi.mocked(t3kClient.apiListModels).mockResolvedValue({
        data: [
          {
            id: 501,
            name: 'Clean channel',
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
          onClose={overrides.onClose ?? vi.fn()}
          onLoaded={overrides.onLoaded}
          kindLabel="Outboard Model"
          loadedName={null}
          entry={{
            id: 'tone3000:model:101',
            kind: 'model',
            name: 'Mesa V-Twin',
            creator: 'u',
            sourceUrl: toneSnapshot.url,
            toneTitle: toneSnapshot.title,
            imageUrl: null,
            importedAt: 1,
            tone: toneSnapshot,
            model: null,
          }}
          slot="model"
          blockId="outboard-1"
          loadTarget={{ loadModel, loadIR: vi.fn() }}
        />,
      )
      return { loadModel }
    }

    it('hands control to onLoaded (not just onClose) after a successful load', async () => {
      vi.spyOn(Tone3000Library, 'getBlob').mockResolvedValue(new Blob(['{}']))
      const onClose = vi.fn()
      const onLoaded = vi.fn()
      const { loadModel } = renderLoadable({ onClose, onLoaded })

      fireEvent.click(await screen.findByRole('button', { name: 'Load' }))

      await waitFor(() => expect(onLoaded).toHaveBeenCalledTimes(1))
      expect(loadModel).toHaveBeenCalledWith('{}', {
        id: 'tone3000:model:501',
        name: 'Clean channel',
      })
      expect(onClose).not.toHaveBeenCalled()
    })

    it('falls back to onClose when no onLoaded is given', async () => {
      vi.spyOn(Tone3000Library, 'getBlob').mockResolvedValue(new Blob(['{}']))
      const onClose = vi.fn()
      renderLoadable({ onClose })

      fireEvent.click(await screen.findByRole('button', { name: 'Load' }))

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    })

    it('says so, and stays open, when the cached file is missing', async () => {
      vi.spyOn(Tone3000Library, 'getBlob').mockResolvedValue(null)
      const onClose = vi.fn()
      const onLoaded = vi.fn()
      const { loadModel } = renderLoadable({ onClose, onLoaded })

      fireEvent.click(await screen.findByRole('button', { name: 'Load' }))

      expect(await screen.findByText(/Could not load "Clean channel"/)).toBeInTheDocument()
      expect(loadModel).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      expect(onLoaded).not.toHaveBeenCalled()
    })
  })
})
