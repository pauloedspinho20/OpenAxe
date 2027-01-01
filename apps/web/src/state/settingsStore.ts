/**
 * Settings dialog open state, plus the settings no other store owns: the
 * General tab's options, the MIDI sound engine, and NAM model quality (a
 * slim-size fraction applied as the default for newly-loaded models - see
 * useTone3000Target.ts - and live to already-loaded
 * ones from the dialog). Device/channel/latency settings stay in ioStore;
 * this store only adds what that one doesn't already cover.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type MidiEngineId = 'builtin' | 'soundfont' | 'core'

/** The Settings dialog's tabs, in display order. */
export const SETTINGS_TABS = [
  'audio',
  'sound',
  'midi',
  'camera',
  'general',
  'tone3000',
  'storage',
] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]

const isSettingsTab = (v: unknown): v is SettingsTab =>
  typeof v === 'string' && (SETTINGS_TABS as readonly string[]).includes(v)

export interface StoredSoundFont {
  id: string
  name: string
  fileName: string
  format: 'sf2' | 'sf3'
  sizeBytes: number
  source: 'preset' | 'custom'
  addedAt: number
}

export interface SettingsState {
  open: boolean
  /** The Settings tab on show; persisted so the dialog reopens where it was left. */
  settingsTab: SettingsTab
  /**
   * Ask before switching away from a preset with unsaved edits. Off means the
   * switch goes ahead and the edits are discarded, as DISCARD does.
   */
  warnUnsavedPreset: boolean
  /** Every power-on starts with the master muted, as "Start muted" does. Not used in a plugin. */
  powerOnMuted: boolean
  /** Look for a newer release on start and once a day. Off means no update request at all. */
  checkForUpdates: boolean
  /** The AI rig builder searches TONE3000 for missing captures by itself. Null until asked. */
  aiToneSearch: boolean | null
  /** A tone's files are listed without the words all their names share. */
  simpleToneNames: boolean
  /** Slim-size fraction in [0.01, 1] - 1 is full quality/fidelity. */
  namQuality: number
  /** A capture block added to the rig starts with its loudness Match on (#723). */
  matchNewBlocks: boolean
  /** Captures run at twice their rate, for less aliasing (#574). Not used in a plugin. */
  oversampleCaptures: boolean
  /** The same for the plugin instance this window belongs to, which keeps it itself; null elsewhere. */
  instanceOversampling: boolean | null
  midiEngine: MidiEngineId
  activeSoundFontId: string | null
  soundFonts: StoredSoundFont[]
  coreSynthReverb: number
  coreSynthChorus: number
  /** Opens Settings, on `tab` if given (otherwise on the last tab shown). */
  openSettings: (tab?: SettingsTab) => void
  closeSettings: () => void
  setSettingsTab: (tab: SettingsTab) => void
  setWarnUnsavedPreset: (warn: boolean) => void
  setPowerOnMuted: (muted: boolean) => void
  setCheckForUpdates: (check: boolean) => void
  setAiToneSearch: (search: boolean) => void
  setSimpleToneNames: (simple: boolean) => void
  setNamQuality: (quality: number) => void
  setMatchNewBlocks: (match: boolean) => void
  setOversampleCaptures: (oversample: boolean) => void
  setInstanceOversampling: (oversample: boolean) => void
  setMidiEngine: (engine: MidiEngineId) => void
  setActiveSoundFontId: (id: string | null) => void
  addSoundFont: (sf: StoredSoundFont) => void
  removeSoundFont: (id: string) => void
  setCoreSynthReverb: (mix: number) => void
  setCoreSynthChorus: (mix: number) => void
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      open: false,
      settingsTab: 'audio',
      warnUnsavedPreset: true,
      powerOnMuted: false,
      checkForUpdates: true,
      aiToneSearch: null,
      simpleToneNames: false,
      namQuality: 1,
      matchNewBlocks: false,
      oversampleCaptures: false,
      instanceOversampling: null,
      midiEngine: 'builtin',
      activeSoundFontId: null,
      soundFonts: [],
      coreSynthReverb: 0.22,
      coreSynthChorus: 0.1,
      openSettings: (tab) =>
        set(isSettingsTab(tab) ? { open: true, settingsTab: tab } : { open: true }),
      closeSettings: () => set({ open: false }),
      setSettingsTab: (settingsTab) => set({ settingsTab }),
      setWarnUnsavedPreset: (warnUnsavedPreset) => set({ warnUnsavedPreset }),
      setPowerOnMuted: (powerOnMuted) => set({ powerOnMuted }),
      setCheckForUpdates: (checkForUpdates) => set({ checkForUpdates }),
      setAiToneSearch: (aiToneSearch) => set({ aiToneSearch }),
      setSimpleToneNames: (simpleToneNames) => set({ simpleToneNames }),
      setNamQuality: (quality) => set({ namQuality: Math.min(1, Math.max(0.01, quality)) }),
      setMatchNewBlocks: (matchNewBlocks) => set({ matchNewBlocks }),
      setOversampleCaptures: (oversampleCaptures) => set({ oversampleCaptures }),
      setInstanceOversampling: (instanceOversampling) => set({ instanceOversampling }),
      setMidiEngine: (midiEngine) => set({ midiEngine }),
      setActiveSoundFontId: (activeSoundFontId) => set({ activeSoundFontId }),
      addSoundFont: (sf) =>
        set((state) => ({
          soundFonts: [sf, ...state.soundFonts.filter((x) => x.id !== sf.id)],
        })),
      removeSoundFont: (id) =>
        set((state) => {
          const soundFonts = state.soundFonts.filter((x) => x.id !== id)
          return {
            soundFonts,
            // Removing the active one falls back to another installed SoundFont, not silently
            // to Sonivox while the UI still says "HD SoundFont".
            activeSoundFontId:
              state.activeSoundFontId === id
                ? (soundFonts[0]?.id ?? null)
                : state.activeSoundFontId,
          }
        }),
      setCoreSynthReverb: (mix) => set({ coreSynthReverb: clamp01(mix) }),
      setCoreSynthChorus: (mix) => set({ coreSynthChorus: clamp01(mix) }),
    }),
    {
      name: 'openaxe-settings',
      partialize: (state) => ({
        settingsTab: state.settingsTab,
        warnUnsavedPreset: state.warnUnsavedPreset,
        powerOnMuted: state.powerOnMuted,
        checkForUpdates: state.checkForUpdates,
        aiToneSearch: state.aiToneSearch,
        simpleToneNames: state.simpleToneNames,
        namQuality: state.namQuality,
        matchNewBlocks: state.matchNewBlocks,
        oversampleCaptures: state.oversampleCaptures,
        midiEngine: state.midiEngine,
        activeSoundFontId: state.activeSoundFontId,
        soundFonts: state.soundFonts,
        coreSynthReverb: state.coreSynthReverb,
        coreSynthChorus: state.coreSynthChorus,
      }),
      merge: (persisted, current) => {
        const p = persisted as Partial<SettingsState> | undefined
        return {
          ...current,
          ...p,
          // A tab that no longer exists (renamed or removed) falls back to Audio.
          settingsTab: isSettingsTab(p?.settingsTab) ? p.settingsTab : current.settingsTab,
          // Settings saved before this option existed keep the old behaviour: ask.
          warnUnsavedPreset:
            typeof p?.warnUnsavedPreset === 'boolean'
              ? p.warnUnsavedPreset
              : current.warnUnsavedPreset,
          powerOnMuted:
            typeof p?.powerOnMuted === 'boolean' ? p.powerOnMuted : current.powerOnMuted,
          checkForUpdates:
            typeof p?.checkForUpdates === 'boolean' ? p.checkForUpdates : current.checkForUpdates,
          aiToneSearch: typeof p?.aiToneSearch === 'boolean' ? p.aiToneSearch : null,
          simpleToneNames: p?.simpleToneNames === true,
          matchNewBlocks:
            typeof p?.matchNewBlocks === 'boolean' ? p.matchNewBlocks : current.matchNewBlocks,
          oversampleCaptures:
            typeof p?.oversampleCaptures === 'boolean'
              ? p.oversampleCaptures
              : current.oversampleCaptures,
          midiEngine:
            p?.midiEngine === 'core' ? 'soundfont' : (p?.midiEngine ?? current.midiEngine),
        }
      },
    },
  ),
)
