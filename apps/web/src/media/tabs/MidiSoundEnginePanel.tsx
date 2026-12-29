import { HardwareButton, Spinner } from '@openaxe/ui'
import { useEffect, useRef, useState } from 'react'

import { type MidiEngineId, useSettingsStore } from '../../state/settingsStore'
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
  const setMidiEngine = useSettingsStore((s) => s.setMidiEngine)
  const setActiveSoundFontId = useSettingsStore((s) => s.setActiveSoundFontId)

  const effectiveEngine = midiEngine === 'core' ? 'soundfont' : midiEngine

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const notice =
    effectiveEngine === 'soundfont' && soundFonts.length === 0
      ? 'No custom SoundFont downloaded yet — using Built-in Sonivox until you download a preset or import a .sf2/.sf3 file.'
      : null

  // Closing the panel (or the tab) must not leave a 14-38 MB download running.
  useEffect(() => () => abortRef.current?.abort(), [])

  const handleDownloadPreset = async (presetId: string) => {
    // Already waiting on this one here: a second click must not restart it. A download
    // started by another panel is joined below, so its progress shows here too.
    if (abortRef.current && downloadingId === presetId) return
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
      // A newer download (another preset) may already own the panel's state.
      if (abortRef.current === ctrl) {
        setDownloadingId(null)
        setDownloadProgress(null)
        abortRef.current = null
      }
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
      if (effectiveEngine === 'builtin') {
        setMidiEngine('soundfont')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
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
          const selected = effectiveEngine === opt.id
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

      {notice && <div className={styles.notice}>{notice}</div>}
      {error && <div className={styles.error}>{error}</div>}

      {effectiveEngine !== 'builtin' && (
        <div className={styles.subSection}>
          <div className={styles.subHeader}>
            <span className={styles.subLabel}>SoundFont Library</span>
            <HardwareButton
              size="small"
              label="Import .sf2 / .sf3"
              loading={importing}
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
              return (
                <div key={preset.id} className={styles.presetRow}>
                  <div className={styles.presetInfo}>
                    <div className={styles.presetName}>
                      <span>{preset.name}</span>
                      <span className={styles.formatTag}>.{preset.format}</span>
                    </div>
                    <span className={styles.presetMeta}>
                      {stored ? formatMb(stored.sizeBytes) : `~${preset.approxSizeMb} MB`} —{' '}
                      {preset.description}
                    </span>
                  </div>
                  <div className={styles.presetActions}>
                    {isDownloading ? (
                      <>
                        <Spinner size="small" label={`Downloading ${preset.name}`} />
                        {downloadProgress !== null && (
                          <span className={styles.presetMeta}>
                            {Math.round(downloadProgress * 100)}%
                          </span>
                        )}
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
