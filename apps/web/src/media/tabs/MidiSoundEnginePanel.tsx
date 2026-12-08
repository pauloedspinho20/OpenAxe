import { HardwareButton } from '@openaxe/ui'
import { useRef, useState } from 'react'

import { type MidiEngineId, useSettingsStore } from '../../state/settingsStore'
import { useMediaStore } from '../mediaStore'
import styles from './MidiSoundEnginePanel.module.css'
import {
  deleteStoredSoundFont,
  downloadSoundFontPreset,
  importSoundFontFile,
  SOUNDFONT_PRESETS,
} from './soundfonts'

interface EngineOption {
  id: MidiEngineId
  name: string
  badge: string
  desc: string
}

const ENGINE_OPTIONS: readonly EngineOption[] = [
  {
    id: 'builtin',
    name: 'Built-in (Sonivox)',
    badge: 'Default',
    desc: 'Fast, lightweight bundled GM SoundFont rendered by alphaTab.',
  },
  {
    id: 'soundfont',
    name: 'HD SoundFont',
    badge: 'SF2 / SF3',
    desc: 'alphaTab renderer with studio-grade .sf2 or compressed .sf3 banks.',
  },
  {
    id: 'core',
    name: 'C++ Studio Synth',
    badge: '0 ms Live',
    desc: 'Native C++20 SoundFont2 engine with instant mute/solo + Reverb/Chorus.',
  },
]

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export interface MidiSoundEnginePanelProps {
  compact?: boolean
}

export function MidiSoundEnginePanel({ compact = false }: MidiSoundEnginePanelProps) {
  const midiEngine = useSettingsStore((s) => s.midiEngine)
  const activeSoundFontId = useSettingsStore((s) => s.activeSoundFontId)
  const soundFonts = useSettingsStore((s) => s.soundFonts)
  const coreSynthReverb = useSettingsStore((s) => s.coreSynthReverb)
  const coreSynthChorus = useSettingsStore((s) => s.coreSynthChorus)
  const setMidiEngine = useSettingsStore((s) => s.setMidiEngine)
  const setActiveSoundFontId = useSettingsStore((s) => s.setActiveSoundFontId)
  const setCoreSynthReverb = useSettingsStore((s) => s.setCoreSynthReverb)
  const setCoreSynthChorus = useSettingsStore((s) => s.setCoreSynthChorus)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const activeSf = activeSoundFontId
    ? soundFonts.find((s) => s.id === activeSoundFontId)
    : undefined

  const sf3OnCoreNotice =
    midiEngine === 'core' && activeSf?.format === 'sf3'
      ? `C++ Studio Synth reads uncompressed .sf2 SoundFonts (and falls back to .sf2 / Built-in Sonivox when "${activeSf.name}" is active).`
      : midiEngine === 'soundfont' && soundFonts.length === 0
        ? 'No custom SoundFont downloaded yet — using Built-in Sonivox until you download a preset or import a .sf2/.sf3 file.'
        : null

  const handleDownloadPreset = async (presetId: string) => {
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setError(null)
    setDownloadingId(presetId)
    setDownloadProgress(0)
    try {
      await downloadSoundFontPreset(presetId, (frac) => setDownloadProgress(frac), ctrl.signal)
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      setDownloadingId(null)
      setDownloadProgress(null)
      abortRef.current = null
    }
  }

  const handleCancelDownload = () => {
    abortRef.current?.abort()
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError(null)
    setImporting(true)
    try {
      await importSoundFontFile(file)
      if (midiEngine === 'builtin') {
        setMidiEngine(file.name.toLowerCase().endsWith('.sf3') ? 'soundfont' : 'core')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const handleReverbChange = (mix: number) => {
    setCoreSynthReverb(mix)
    const { transport, playbackBackend } = useMediaStore.getState()
    if (playbackBackend === 'synth' && transport?.synth) {
      void transport.synth.setReverbMix(mix).catch(() => {})
    }
  }

  const handleChorusChange = (mix: number) => {
    setCoreSynthChorus(mix)
    const { transport, playbackBackend } = useMediaStore.getState()
    if (playbackBackend === 'synth' && transport?.synth) {
      void transport.synth.setChorusMix(mix).catch(() => {})
    }
  }

  const customFonts = soundFonts.filter((s) => s.source === 'custom')

  return (
    <div className={`${styles.panel} ${compact ? styles.compact : ''}`}>
      <div className={styles.header}>
        <span className={styles.title}>MIDI Sound Engine</span>
      </div>

      <div className={styles.engineGrid} role="radiogroup" aria-label="Tab MIDI sound engine">
        {ENGINE_OPTIONS.map((opt) => {
          const selected = midiEngine === opt.id
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`${styles.engineCard} ${selected ? styles.engineCardSelected : ''}`}
              onClick={() => setMidiEngine(opt.id)}
            >
              <div className={styles.engineTop}>
                <span className={styles.engineName}>{opt.name}</span>
                <span className={styles.badge}>{opt.badge}</span>
              </div>
              <span className={styles.engineDesc}>{opt.desc}</span>
            </button>
          )
        })}
      </div>

      {sf3OnCoreNotice && <div className={styles.notice}>{sf3OnCoreNotice}</div>}
      {error && <div className={styles.error}>{error}</div>}

      {midiEngine === 'core' && (
        <div className={styles.subSection}>
          <span className={styles.subLabel}>Studio Synth Effects</span>
          <div className={styles.fxGrid}>
            <label className={styles.fxRow}>
              <span className={styles.fxLabelRow}>
                <span>Room Reverb</span>
                <span>{Math.round(coreSynthReverb * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={coreSynthReverb}
                onChange={(e) => handleReverbChange(Number(e.target.value))}
                className={styles.slider}
                aria-label="Room Reverb mix"
              />
            </label>
            <label className={styles.fxRow}>
              <span className={styles.fxLabelRow}>
                <span>Stereo Chorus</span>
                <span>{Math.round(coreSynthChorus * 100)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={coreSynthChorus}
                onChange={(e) => handleChorusChange(Number(e.target.value))}
                className={styles.slider}
                aria-label="Stereo Chorus mix"
              />
            </label>
          </div>
        </div>
      )}

      {midiEngine !== 'builtin' && (
        <div className={styles.subSection}>
          <div className={styles.subHeader}>
            <span className={styles.subLabel}>SoundFont Library</span>
            <HardwareButton
              size="small"
              label={importing ? 'Importing…' : 'Import .sf2 / .sf3'}
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".sf2,.sf3"
              onChange={handleImportFile}
              className={styles.hiddenInput}
            />
          </div>

          <div className={styles.presetList}>
            {SOUNDFONT_PRESETS.map((preset) => {
              const stored = soundFonts.find((s) => s.id === preset.id)
              const isActive = stored && activeSoundFontId === preset.id
              const isDownloading = downloadingId === preset.id
              const compatibilityWarn = midiEngine === 'core' && preset.format === 'sf3'
              return (
                <div key={preset.id} className={styles.presetRow}>
                  <div className={styles.presetInfo}>
                    <div className={styles.presetName}>
                      <span>{preset.name}</span>
                      <span className={styles.formatTag}>.{preset.format}</span>
                      {compatibilityWarn && <span className={styles.formatTag}>alphaTab only</span>}
                    </div>
                    <span className={styles.presetMeta}>
                      {stored ? formatMb(stored.sizeBytes) : `~${preset.approxSizeMb} MB`} —{' '}
                      {preset.description}
                    </span>
                  </div>
                  <div className={styles.presetActions}>
                    {isDownloading ? (
                      <>
                        <span className={styles.presetMeta}>
                          {downloadProgress !== null
                            ? `${Math.round(downloadProgress * 100)}%`
                            : 'Downloading…'}
                        </span>
                        <HardwareButton
                          size="small"
                          label="Cancel"
                          onClick={handleCancelDownload}
                        />
                      </>
                    ) : stored ? (
                      <>
                        <HardwareButton
                          size="small"
                          label={isActive ? 'Active' : 'Use'}
                          active={isActive}
                          variant={isActive ? 'accent' : 'default'}
                          onClick={() => setActiveSoundFontId(stored.id)}
                        />
                        <HardwareButton
                          size="small"
                          label="Remove"
                          onClick={() => void deleteStoredSoundFont(stored.id)}
                          ariaLabel={`Delete ${stored.name}`}
                        />
                      </>
                    ) : (
                      <HardwareButton
                        size="small"
                        label="Download"
                        disabled={downloadingId !== null}
                        onClick={() => void handleDownloadPreset(preset.id)}
                      />
                    )}
                  </div>
                </div>
              )
            })}

            {customFonts.map((font) => {
              const isActive = activeSoundFontId === font.id
              return (
                <div key={font.id} className={styles.presetRow}>
                  <div className={styles.presetInfo}>
                    <div className={styles.presetName}>
                      <span>{font.name}</span>
                      <span className={styles.formatTag}>.{font.format}</span>
                    </div>
                    <span className={styles.presetMeta}>
                      {formatMb(font.sizeBytes)} — Imported file ({font.fileName})
                    </span>
                  </div>
                  <div className={styles.presetActions}>
                    <HardwareButton
                      size="small"
                      label={isActive ? 'Active' : 'Use'}
                      active={isActive}
                      variant={isActive ? 'accent' : 'default'}
                      onClick={() => setActiveSoundFontId(font.id)}
                    />
                    <HardwareButton
                      size="small"
                      label="Remove"
                      onClick={() => void deleteStoredSoundFont(font.id)}
                      ariaLabel={`Delete ${font.name}`}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
