import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasCachedAsset } from '../../../engine/assetCache'
import { BlockInspector } from './BlockInspector'
import { useGraphStore, type BlockInstance } from '../../../state/graphStore'
import { useSelection } from '../../../state/selection'
import { useTone3000Library, type Tone3000LibraryEntry } from '../../../tone3000/library'
import type { GraphRig } from '../../../engine/GraphRig'
import { RigBlock } from '../../../engine/RigBlock'
import type { RigBlockPort } from '../../../engine/RigWorkletNode'
import type { EffectParams } from '../../../engine/blocks/Block'
import type { PresetBlock } from '../../../presets/types'

function fakeEffectBlock(kind: BlockInstance['kind'], params: EffectParams): PresetBlock {
  return {
    kind,
    getParams: () => params,
    setParams: () => {},
  }
}

describe('BlockInspector', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    useSelection.getState().clear()
    useGraphStore.getState().loadGraph([], [], 1, false)
    // LiveMeter drives itself off requestAnimationFrame; a no-op stub keeps
    // the meter pair rendering without running its loop.
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
    vi.unstubAllGlobals()
  })

  it("shows the selected block's own params, not a previously selected block's stale ones", () => {
    // Regression test: EffectParamsPanel seeds its local `values` state
    // once via useState(() => block.getParams()). Without a `key` tied to
    // the block's identity, React reuses the same component instance
    // across a selection change instead of remounting it, so the panel
    // kept showing the *previous* block's params (e.g. a Mix knob) no
    // matter which block was actually selected - reported as "changing Mix
    // on one effect changes it for the other too".
    const delayBlock: BlockInstance = { id: 'delay-1', kind: 'delay', row: 0, col: 0, params: {} }
    const reverbBlock: BlockInstance = {
      id: 'reverb-1',
      kind: 'reverb',
      row: 0,
      col: 1,
      params: {},
    }
    useGraphStore.getState().loadGraph([delayBlock, reverbBlock], [], 1, false)

    const blocksById: Record<string, PresetBlock> = {
      'delay-1': fakeEffectBlock('delay', {
        time: 0.35,
        feedback: 0.35,
        tone: 12000,
      }),
      'reverb-1': fakeEffectBlock('reverb', { roomSize: 0.84, damping: 0.5 }),
    }
    const rig = {
      getBlock: (id: string) => blocksById[id] ?? null,
      getBlockAnalyser: () => null,
    } as unknown as GraphRig

    const { rerender } = render(<BlockInspector rig={rig} context={null} />)

    useSelection.getState().select('delay-1')
    rerender(<BlockInspector rig={rig} context={null} />)
    expect(screen.getByRole('slider', { name: 'Time' })).toHaveAttribute('aria-valuenow', '0.35')

    useSelection.getState().select('reverb-1')
    rerender(<BlockInspector rig={rig} context={null} />)
    expect(screen.getByRole('slider', { name: 'Size' })).toHaveAttribute('aria-valuenow', '0.84')
  })

  it('shows an IN and an OUT meter for the selected block', () => {
    const delayBlock: BlockInstance = { id: 'delay-1', kind: 'delay', row: 0, col: 0, params: {} }
    useGraphStore.getState().loadGraph([delayBlock], [], 1, false)

    const stubAnalyser = () =>
      ({ fftSize: 8, getByteTimeDomainData: vi.fn() }) as unknown as AnalyserNode
    // Stable references: the inspector re-renders when the block identity
    // changes, so a per-call factory here would re-render forever.
    const block = fakeEffectBlock('delay', {})
    const outAnalyser = stubAnalyser()
    const inAnalyser = stubAnalyser()
    const rig = {
      getBlock: (id: string) => (id === 'delay-1' ? block : null),
      getBlockAnalyser: () => outAnalyser,
      getBlockInputAnalyser: () => inAnalyser,
    } as unknown as GraphRig

    useSelection.getState().select('delay-1')
    render(<BlockInspector rig={rig} context={null} />)
    expect(screen.getByText('IN')).toBeInTheDocument()
    expect(screen.getByText('OUT')).toBeInTheDocument()
    const label = screen.getByText('Delay')
    const iconSvg = label.parentElement?.querySelector('svg')
    expect(iconSvg).toBeInTheDocument()
    expect(iconSvg!.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('renders inside a docked BottomSheet on mobile when mobileOpen is true', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('max-width: 920px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: () => true,
      })),
    })

    const delayBlock: BlockInstance = { id: 'delay-1', kind: 'delay', row: 0, col: 0, params: {} }
    useGraphStore.getState().loadGraph([delayBlock], [], 1, false)
    const block = fakeEffectBlock('delay', { time: 0.4, feedback: 0.3, tone: 10000 })
    const rig = {
      getBlock: (id: string) => (id === 'delay-1' ? block : null),
      getBlockAnalyser: () => null,
    } as unknown as GraphRig

    useSelection.getState().select('delay-1')
    const onMobileClose = vi.fn()
    const { rerender } = render(
      <BlockInspector rig={rig} context={null} mobileOpen={false} onMobileClose={onMobileClose} />,
    )
    expect(screen.queryByRole('dialog', { name: 'Delay inspector' })).not.toBeInTheDocument()

    rerender(<BlockInspector rig={rig} context={null} mobileOpen onMobileClose={onMobileClose} />)
    const sheet = screen.getByRole('dialog', { name: 'Delay inspector' })
    expect(sheet).toBeInTheDocument()
    const sheetTitle = screen.getByText('Delay')
    const sheetIconSvg = sheetTitle.parentElement?.parentElement?.querySelector('svg')
    expect(sheetIconSvg).toBeInTheDocument()
    expect(
      sheetIconSvg!.compareDocumentPosition(sheetTitle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.getByRole('slider', { name: 'Time' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onMobileClose).toHaveBeenCalledTimes(1)
  })

  it('places MODELS and UPLOAD NAM after the knobs and before the details and bypass buttons on desktop', () => {
    const ampBlock: BlockInstance = { id: 'amp-1', kind: 'amp', row: 0, col: 0, params: {} }
    useGraphStore.getState().loadGraph([ampBlock], [], 1, false)

    const block = {
      ...fakeEffectBlock('amp', {
        bass: 0,
        mid: 0,
        treble: 0,
        presence: 0,
        input_gain: 0,
        output_gain: 0,
      }),
      getLoadedModel: () => ({ id: 'm1', name: 'MRSH SL68' }),
    } as unknown as PresetBlock

    const rig = {
      getBlock: (id: string) => (id === 'amp-1' ? block : null),
      getBlockAnalyser: () => null,
    } as unknown as GraphRig

    useSelection.getState().select('amp-1')
    render(<BlockInspector rig={rig} context={null} />)

    const blockLabel = screen.getByText('Amp')
    const iconSvg = blockLabel.parentElement?.querySelector('svg')
    const modelSublabel = screen.getByText('MRSH SL68')
    const outputKnob = screen.getByRole('slider', { name: 'Output' })
    const modelsButton = screen.getByRole('button', { name: 'MODELS' })
    const uploadButton = screen.getByRole('button', { name: 'UPLOAD NAM' })
    const detailsButton = screen.getByRole('button', { name: 'Model Details' })
    const bypassButton = screen.getByRole('button', { name: 'Click to bypass' })

    expect(iconSvg).toBeInTheDocument()
    expect(
      iconSvg!.compareDocumentPosition(blockLabel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      blockLabel.compareDocumentPosition(modelSublabel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      modelSublabel.compareDocumentPosition(outputKnob) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      outputKnob.compareDocumentPosition(modelsButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      modelsButton.compareDocumentPosition(uploadButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      uploadButton.compareDocumentPosition(detailsButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      detailsButton.compareDocumentPosition(bypassButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('shows the tone title and the loaded model image left of the knobs and opens the model details from it', async () => {
    const ampBlock: BlockInstance = { id: 'amp-1', kind: 'amp', row: 0, col: 0, params: {} }
    useGraphStore.getState().loadGraph([ampBlock], [], 1, false)
    const entry: Tone3000LibraryEntry = {
      id: 'm1',
      kind: 'model',
      name: 'MRSH SL68',
      creator: 'someone',
      sourceUrl: '',
      toneTitle: 'Marshall Super Lead',
      imageUrl: 'https://example.test/amp.jpg',
      importedAt: 0,
      tone: null,
      model: null,
    }
    useTone3000Library.setState({ entries: [entry] })
    const block = {
      ...fakeEffectBlock('amp', { bass: 0 }),
      getLoadedModel: () => ({ id: 'm1', name: 'MRSH SL68' }),
    } as unknown as PresetBlock
    const rig = {
      getBlock: (id: string) => (id === 'amp-1' ? block : null),
      getBlockAnalyser: () => null,
    } as unknown as GraphRig

    useSelection.getState().select('amp-1')
    render(<BlockInspector rig={rig} context={null} />)

    // The tone's title sits above the name of the capture that is loaded.
    expect(
      screen
        .getByText('Marshall Super Lead')
        .compareDocumentPosition(screen.getByText('MRSH SL68')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    const thumbnail = screen.getByRole('button', { name: 'View details for MRSH SL68' })
    const image = thumbnail.querySelector('img')!
    expect(image).toHaveAttribute('src', 'https://example.test/amp.jpg')
    expect(
      thumbnail.compareDocumentPosition(screen.getByRole('slider', { name: 'Bass' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    // A dead image URL falls back to the block icon, still clickable.
    fireEvent.error(image)
    expect(thumbnail.querySelector('img')).toBeNull()
    expect(thumbnail.querySelector('svg')).toBeInTheDocument()

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(thumbnail)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    useTone3000Library.setState({ entries: [] })
  })

  it('UPLOAD NAM opens the file picker and loads the chosen .nam file into the amp', async () => {
    const ampBlock: BlockInstance = { id: 'amp-1', kind: 'amp', row: 0, col: 0, params: {} }
    useGraphStore.getState().loadGraph([ampBlock], [], 1, false)

    const loadModel = vi.fn().mockResolvedValue(undefined)
    const block = {
      ...fakeEffectBlock('amp', {
        bass: 0,
        mid: 0,
        treble: 0,
        presence: 0,
        input_gain: 0,
        output_gain: 0,
      }),
      getLoadedModel: () => null,
      loadModel,
    } as unknown as PresetBlock
    const rig = {
      getBlock: (id: string) => (id === 'amp-1' ? block : null),
      getBlockAnalyser: () => null,
    } as unknown as GraphRig

    useSelection.getState().select('amp-1')
    render(<BlockInspector rig={rig} context={null} />)

    const input = screen.getByTestId('asset-file-input') as HTMLInputElement
    const clickSpy = vi.spyOn(input, 'click')
    fireEvent.click(screen.getByRole('button', { name: 'UPLOAD NAM' }))
    expect(clickSpy).toHaveBeenCalledTimes(1)

    const json = JSON.stringify({ version: '0.5.4', architecture: 'WaveNet', config: {} })
    const file = new File([json], 'my-amp.nam', { type: 'application/json' })
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => expect(loadModel).toHaveBeenCalledTimes(1))
    expect(loadModel.mock.calls[0]![0]).toBe(json)
    const info = loadModel.mock.calls[0]![2] as { id: string; name: string }
    expect(info.name).toBe('my-amp.nam')
    // Persisted under the same id the block carries, so presets can restore it.
    await waitFor(async () => expect(await hasCachedAsset(info.id)).toBe(true))
  })

  // The real RigBlock, not a stand-in: the upload once called a method only
  // the retired CabBlock had, and a cast hid it.
  const renderCab = (loadIr: () => Promise<unknown>) => {
    const cab: BlockInstance = { id: 'cab-1', kind: 'cab', row: 0, col: 0, params: {} }
    useGraphStore.getState().loadGraph([cab], [], 1, false)
    const setParam = vi.fn()
    const port = { loadIr, setParam } as unknown as RigBlockPort
    const block = new RigBlock(port, 'cab-1', 'cab')
    const rig = {
      getBlock: (id: string) => (id === 'cab-1' ? block : null),
      getBlockAnalyser: () => null,
    } as unknown as GraphRig
    const context = {
      decodeAudioData: async () => ({
        length: 2,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array([1, 0]),
      }),
    } as unknown as AudioContext
    useSelection.getState().select('cab-1')
    render(<BlockInspector rig={rig} context={context} />)
    const wav = new TextEncoder().encode('RIFF----WAVEfmt ')
    const file = new File([wav], 'my-cab.wav', { type: 'audio/wav' })
    fireEvent.change(screen.getByTestId('asset-file-input'), { target: { files: [file] } })
    return { block, setParam }
  }

  it('loads an uploaded IR into the cab, leaves its mix alone and saves the file', async () => {
    const loadIr = vi.fn().mockResolvedValue(2)
    const { block, setParam } = renderCab(loadIr)

    await waitFor(() => expect(loadIr).toHaveBeenCalledTimes(1))
    const loaded = block.getLoadedIr()
    expect(loaded?.name).toBe('my-cab.wav')
    expect(setParam).not.toHaveBeenCalled()
    await waitFor(async () => expect(await hasCachedAsset(loaded!.id)).toBe(true))
  })

  it('says so when the engine refuses an uploaded IR', async () => {
    const { block } = renderCab(vi.fn().mockRejectedValue(new Error('refused')))

    expect(await screen.findByText('This IR could not be loaded.')).toBeTruthy()
    expect(block.getLoadedIr()).toBeNull()
  })
})
