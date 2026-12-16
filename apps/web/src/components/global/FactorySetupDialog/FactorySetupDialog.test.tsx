// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const auth = vi.hoisted(() => ({ status: 'disconnected', connect: vi.fn() }))

vi.mock('../../../tone3000/authStore', () => ({ useTone3000Auth: () => auth }))
vi.mock('../../../tone3000/library', () => ({ Tone3000Library: { refresh: vi.fn() } }))
vi.mock('../../../tone3000/accountImport', () => ({ importAccountTones: vi.fn() }))
vi.mock('../../../factory/factoryDownload', () => ({ downloadFactoryPack: vi.fn() }))
vi.mock('../../../factory/factorySetup', () => ({
  installOfflineFactorySetup: vi.fn().mockResolvedValue(undefined),
  refreshBanks: vi.fn().mockResolvedValue(undefined),
  setFactorySetupDone: vi.fn(),
}))
vi.mock('../../../settings/dataBundle', () => ({
  importDataBundle: vi.fn(),
  readDataBundleFromFile: vi.fn(),
}))
vi.mock('../../../state/presetBankStore', () => ({ flushPresetBank: vi.fn() }))
vi.mock('../../../state/sceneStore', () => ({ flushSceneBank: vi.fn() }))
vi.mock('../../../state/midiStore', () => ({
  useMidiStore: Object.assign(vi.fn(), {
    setState: vi.fn(),
    getState: () => ({ loadConfig: vi.fn() }),
  }),
}))

import { FactorySetupDialog } from './FactorySetupDialog'
import { FACTORY_PACK } from '../../../factory/factoryPack'
import { downloadFactoryPack } from '../../../factory/factoryDownload'
import { setFactorySetupDone } from '../../../factory/factorySetup'
import { flushPresetBank } from '../../../state/presetBankStore'

beforeEach(() => {
  vi.clearAllMocks()
  auth.status = 'disconnected'
})

describe('FactorySetupDialog', () => {
  it('opens on the choose step with starter rig, start empty and import options', () => {
    render(<FactorySetupDialog open onDone={vi.fn()} />)
    expect(screen.getByText('GET STARTED')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review starter rig' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Start empty' }).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Import session' })).toBeInTheDocument()
    expect(downloadFactoryPack).not.toHaveBeenCalled()
  })

  it('lists every model with creator and license before anything downloads', () => {
    render(<FactorySetupDialog open onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Review starter rig' }))

    const list = screen.getByRole('list', {
      name: `${FACTORY_PACK.models.length} models to download`,
    })
    for (const m of FACTORY_PACK.models) {
      expect(list).toHaveTextContent(m.name)
      expect(list).toHaveTextContent(m.creator)
    }
    expect(list).toHaveTextContent('T3K')
    expect(screen.getByText(/has not endorsed this selection/)).toBeInTheDocument()
    expect(downloadFactoryPack).not.toHaveBeenCalled()
  })

  it('asks to connect instead of offering a download when signed out', () => {
    render(<FactorySetupDialog open onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Review starter rig' }))
    expect(screen.queryByRole('button', { name: /^Download \d+ models$/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Connect TONE3000 to download' }))
    expect(auth.connect).toHaveBeenCalled()
  })

  it('downloads only after the explicit button press when connected', async () => {
    auth.status = 'connected'
    vi.mocked(downloadFactoryPack).mockResolvedValue({
      downloaded: FACTORY_PACK.models.length,
      skipped: 0,
      failed: [],
      placedPresets: FACTORY_PACK.presets.length,
    })
    const onDone = vi.fn()
    render(<FactorySetupDialog open onDone={onDone} />)
    fireEvent.click(screen.getByRole('button', { name: 'Review starter rig' }))
    expect(downloadFactoryPack).not.toHaveBeenCalled()

    fireEvent.click(
      screen.getByRole('button', { name: `Download ${FACTORY_PACK.models.length} models` }),
    )
    await waitFor(() => expect(downloadFactoryPack).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  it('Back returns to the choices without requesting anything', () => {
    render(<FactorySetupDialog open onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Review starter rig' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByText('GET STARTED')).toBeInTheDocument()
    expect(downloadFactoryPack).not.toHaveBeenCalled()
  })

  it('Start empty persists a clean session with no TONE3000 request', async () => {
    const onDone = vi.fn()
    render(<FactorySetupDialog open onDone={onDone} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Start empty' }).at(-1)!)
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(flushPresetBank).toHaveBeenCalled()
    expect(setFactorySetupDone).toHaveBeenCalled()
    expect(downloadFactoryPack).not.toHaveBeenCalled()
  })
})
