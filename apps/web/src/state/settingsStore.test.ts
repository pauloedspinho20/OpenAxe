// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { useSettingsStore } from './settingsStore'

describe('settingsStore', () => {
  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.setState({
      open: false,
      settingsTab: 'audio',
      warnUnsavedPreset: true,
      namQuality: 1,
      matchNewBlocks: false,
      oversampleCaptures: false,
      instanceOversampling: null,
      midiEngine: 'builtin',
      activeSoundFontId: null,
      soundFonts: [],
      coreSynthReverb: 0.22,
      coreSynthChorus: 0.1,
    })
  })

  it('starts with sensible defaults', () => {
    expect(useSettingsStore.getState().open).toBe(false)
    expect(useSettingsStore.getState().namQuality).toBe(1)
    expect(useSettingsStore.getState().midiEngine).toBe('builtin')
    expect(useSettingsStore.getState().coreSynthReverb).toBeCloseTo(0.22)
    expect(useSettingsStore.getState().coreSynthChorus).toBeCloseTo(0.1)
  })

  it('toggles the settings dialog open/closed', () => {
    useSettingsStore.getState().openSettings()
    expect(useSettingsStore.getState().open).toBe(true)
    useSettingsStore.getState().closeSettings()
    expect(useSettingsStore.getState().open).toBe(false)
  })

  it('clamps namQuality into [0.01, 1]', () => {
    useSettingsStore.getState().setNamQuality(2)
    expect(useSettingsStore.getState().namQuality).toBe(1)
    useSettingsStore.getState().setNamQuality(0)
    expect(useSettingsStore.getState().namQuality).toBe(0.01)
    useSettingsStore.getState().setNamQuality(0.5)
    expect(useSettingsStore.getState().namQuality).toBe(0.5)
  })

  it('manages midiEngine, soundFonts, and clamped synth FX mixes', () => {
    const s = useSettingsStore.getState()
    s.setMidiEngine('core')
    expect(useSettingsStore.getState().midiEngine).toBe('core')

    s.addSoundFont({
      id: 'gs',
      name: 'GeneralUser GS',
      fileName: 'GeneralUser-GS.sf2',
      format: 'sf2',
      sizeBytes: 31_000_000,
      source: 'preset',
      addedAt: 100,
    })
    s.setActiveSoundFontId('gs')
    expect(useSettingsStore.getState().soundFonts).toHaveLength(1)
    expect(useSettingsStore.getState().activeSoundFontId).toBe('gs')

    s.removeSoundFont('gs')
    expect(useSettingsStore.getState().soundFonts).toHaveLength(0)
    expect(useSettingsStore.getState().activeSoundFontId).toBeNull()

    s.setCoreSynthReverb(2.5)
    s.setCoreSynthChorus(-0.4)
    expect(useSettingsStore.getState().coreSynthReverb).toBe(1)
    expect(useSettingsStore.getState().coreSynthChorus).toBe(0)
  })

  it('falls back to another installed SoundFont when the active one is removed', () => {
    const s = useSettingsStore.getState()
    const sf = (id: string) => ({
      id,
      name: id,
      fileName: `${id}.sf2`,
      format: 'sf2' as const,
      sizeBytes: 1,
      source: 'custom' as const,
      addedAt: 1,
    })
    s.addSoundFont(sf('a'))
    s.addSoundFont(sf('b'))
    s.setActiveSoundFontId('a')
    s.removeSoundFont('a')
    expect(useSettingsStore.getState().activeSoundFontId).toBe('b')
    s.removeSoundFont('b')
    expect(useSettingsStore.getState().activeSoundFontId).toBeNull()
  })

  it('persists settings fields (partialize) without transient open state', () => {
    useSettingsStore.getState().setNamQuality(0.42)
    useSettingsStore.getState().setMidiEngine('soundfont')
    const raw = localStorage.getItem('openaxe-settings')
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw!)
    expect(parsed.state).toEqual({
      settingsTab: 'audio',
      warnUnsavedPreset: true,
      powerOnMuted: false,
      checkForUpdates: true,
      aiToneSearch: null,
      simpleToneNames: false,
      namQuality: 0.42,
      matchNewBlocks: false,
      oversampleCaptures: false,
      midiEngine: 'soundfont',
      activeSoundFontId: null,
      soundFonts: [],
      coreSynthReverb: 0.22,
      coreSynthChorus: 0.1,
    })
    expect(parsed.state.open).toBeUndefined()
  })

  it('remembers the open Settings tab across reloads', async () => {
    useSettingsStore.getState().setSettingsTab('storage')
    expect(JSON.parse(localStorage.getItem('openaxe-settings')!).state.settingsTab).toBe('storage')

    useSettingsStore.setState({ settingsTab: 'audio' })
    localStorage.setItem(
      'openaxe-settings',
      JSON.stringify({ state: { settingsTab: 'tone3000' }, version: 0 }),
    )
    await useSettingsStore.persist.rehydrate()
    expect(useSettingsStore.getState().settingsTab).toBe('tone3000')
  })

  it('falls back to the Audio tab when the stored tab no longer exists', async () => {
    localStorage.setItem(
      'openaxe-settings',
      JSON.stringify({ state: { settingsTab: 'general-old' }, version: 0 }),
    )
    await useSettingsStore.persist.rehydrate()
    expect(useSettingsStore.getState().settingsTab).toBe('audio')
  })

  it('warns about unsaved preset changes by default, and remembers turning it off', () => {
    expect(useSettingsStore.getState().warnUnsavedPreset).toBe(true)
    useSettingsStore.getState().setWarnUnsavedPreset(false)
    expect(JSON.parse(localStorage.getItem('openaxe-settings')!).state.warnUnsavedPreset).toBe(
      false,
    )
  })

  it('keeps warning for settings saved before the option existed', async () => {
    // Set the store first: every setState re-saves, which would overwrite the
    // older-format value planted below.
    useSettingsStore.setState({ warnUnsavedPreset: true, namQuality: 1 })
    localStorage.setItem(
      'openaxe-settings',
      JSON.stringify({ state: { namQuality: 0.5 }, version: 0 }),
    )
    await useSettingsStore.persist.rehydrate()
    expect(useSettingsStore.getState().warnUnsavedPreset).toBe(true)
    expect(useSettingsStore.getState().namQuality).toBe(0.5)
  })

  it('starts with Match new blocks off, and remembers turning it on', async () => {
    expect(useSettingsStore.getState().matchNewBlocks).toBe(false)
    useSettingsStore.getState().setMatchNewBlocks(true)
    expect(JSON.parse(localStorage.getItem('openaxe-settings')!).state.matchNewBlocks).toBe(true)

    // A value of the wrong type keeps what is already set.
    useSettingsStore.setState({ matchNewBlocks: false })
    localStorage.setItem(
      'openaxe-settings',
      JSON.stringify({ state: { matchNewBlocks: 'yes' }, version: 0 }),
    )
    await useSettingsStore.persist.rehydrate()
    expect(useSettingsStore.getState().matchNewBlocks).toBe(false)
  })

  it('remembers oversampling, but not what a plugin instance has', async () => {
    expect(useSettingsStore.getState().oversampleCaptures).toBe(false)
    useSettingsStore.getState().setOversampleCaptures(true)
    useSettingsStore.getState().setInstanceOversampling(false)
    const { state } = JSON.parse(localStorage.getItem('openaxe-settings')!)
    expect(state.oversampleCaptures).toBe(true)
    expect(state).not.toHaveProperty('instanceOversampling')

    // A value of the wrong type keeps what is already set.
    localStorage.setItem(
      'openaxe-settings',
      JSON.stringify({ state: { oversampleCaptures: 'no' }, version: 0 }),
    )
    await useSettingsStore.persist.rehydrate()
    expect(useSettingsStore.getState().oversampleCaptures).toBe(true)
  })

  it('opens Settings on a requested tab, or on the last one shown', () => {
    useSettingsStore.getState().setSettingsTab('sound')
    useSettingsStore.getState().openSettings()
    expect(useSettingsStore.getState().settingsTab).toBe('sound')

    useSettingsStore.getState().closeSettings()
    useSettingsStore.getState().openSettings('tone3000')
    expect(useSettingsStore.getState().open).toBe(true)
    expect(useSettingsStore.getState().settingsTab).toBe('tone3000')
  })

  it('ignores anything that is not a tab, such as a click event passed straight through', () => {
    useSettingsStore.getState().setSettingsTab('general')
    const fakeEvent = { type: 'click' } as unknown as Parameters<
      ReturnType<typeof useSettingsStore.getState>['openSettings']
    >[0]
    useSettingsStore.getState().openSettings(fakeEvent)
    expect(useSettingsStore.getState().open).toBe(true)
    expect(useSettingsStore.getState().settingsTab).toBe('general')
  })

  it('defaults Power on muted to off and update checks to on, keeping stored values', async () => {
    useSettingsStore.setState({ powerOnMuted: false, checkForUpdates: true })
    localStorage.setItem(
      'openaxe-settings',
      JSON.stringify({ state: { namQuality: 1 }, version: 0 }),
    )
    await useSettingsStore.persist.rehydrate()
    expect(useSettingsStore.getState().powerOnMuted).toBe(false)
    expect(useSettingsStore.getState().checkForUpdates).toBe(true)

    localStorage.setItem(
      'openaxe-settings',
      JSON.stringify({ state: { powerOnMuted: true, checkForUpdates: false }, version: 0 }),
    )
    await useSettingsStore.persist.rehydrate()
    expect(useSettingsStore.getState().powerOnMuted).toBe(true)
    expect(useSettingsStore.getState().checkForUpdates).toBe(false)

    // A value of the wrong type keeps what is already set (here, the defaults).
    useSettingsStore.setState({ powerOnMuted: false, checkForUpdates: true })
    localStorage.setItem(
      'openaxe-settings',
      JSON.stringify({ state: { powerOnMuted: 'yes', checkForUpdates: 0 }, version: 0 }),
    )
    await useSettingsStore.persist.rehydrate()
    expect(useSettingsStore.getState().powerOnMuted).toBe(false)
    expect(useSettingsStore.getState().checkForUpdates).toBe(true)
  })
})
