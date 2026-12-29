import { useState } from 'react'
import { HardwareButton, InputField, Led, Select, toast } from '@openaxe/ui'
import { importTone3000Hit, searchTone3000ForQuery } from '../../../ai/assetResolver'
import { useAiRigStore } from '../../../ai/aiStore'
import type { CompiledBlockResolution } from '../../../ai/blueprintToPreset'
import type { Tone3000LibraryEntry } from '../../../tone3000/library'
import type { Tone } from '../../../tone3000/types'
import styles from './AiRigDialog.module.css'

function fits(entry: Tone3000LibraryEntry, kind: string): boolean {
  if (kind === 'cab' || entry.kind === 'ir') return kind === 'cab' && entry.kind === 'ir'
  const gear = entry.tone?.gear
  if (!gear) return true
  if (kind === 'amp' || kind === 'amp-cab') return gear === 'amp' || gear === 'amp-cab'
  return gear === kind
}

function status({ match }: CompiledBlockResolution): string {
  if (match.source === 'local') return `Using ${match.name}`
  if (match.source === 'factory-pack') return `Needs a capture. The Starter Pack has ${match.name}`
  return 'Needs a capture'
}

export interface CapturePickerProps {
  capture: CompiledBlockResolution
  /** Named only when the block has captures on several channels. */
  showChannel: boolean
  library: readonly Tone3000LibraryEntry[]
  onImported: () => Promise<void>
}

/** The capture on one channel of an amp, pedal or cab: from the library, or from TONE3000. */
export function CapturePicker({ capture, showChannel, library, onImported }: CapturePickerProps) {
  const setAssetOverride = useAiRigStore((s) => s.setAssetOverride)
  const { blockId, kind, channel, match } = capture
  const key = `${blockId}:${channel}`
  const [query, setQuery] = useState(match.query)
  const [results, setResults] = useState<Tone[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [importing, setImporting] = useState<Tone['id'] | null>(null)
  const locals = library.filter((entry) => fits(entry, kind))

  const search = async () => {
    if (!query.trim() || searching) return
    setSearching(true)
    try {
      setResults(await searchTone3000ForQuery(kind, query.trim(), 3))
    } catch (err) {
      toast.error('TONE3000 search failed', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setSearching(false)
    }
  }

  const importTone = async (tone: Tone) => {
    setImporting(tone.id)
    try {
      const entry = await importTone3000Hit(tone, kind)
      await onImported()
      await setAssetOverride(key, { id: entry.id, name: entry.toneTitle ?? entry.name })
      toast.success(`Imported "${tone.title}"`, {
        description: `By ${tone.user.username} (${tone.license})`,
      })
    } catch (err) {
      toast.error('Failed to import capture', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setImporting(null)
    }
  }

  return (
    <div
      className={styles.capture}
      role="group"
      aria-label={showChannel ? `Capture on channel ${channel}` : 'Capture'}
    >
      {showChannel && <h5 className={styles.channelTitle}>Channel {channel}</h5>}
      {match.query && <p className={styles.text}>Asked for: {match.query}</p>}
      <p className={styles.captureStatus}>
        <Led on color={match.source === 'local' ? 'statusGreen' : 'statusAmber'} />
        {status(capture)}
      </p>
      {locals.length > 0 && (
        <Select
          label="From your library"
          value={locals.some((l) => l.id === match.assetId) ? match.assetId : ''}
          onChange={(e) => {
            const picked = locals.find((l) => l.id === e.target.value)
            if (picked) {
              void setAssetOverride(key, {
                id: picked.id,
                name: picked.toneTitle ?? picked.name,
              })
            }
          }}
        >
          <option value="" disabled>
            Choose a capture
          </option>
          {locals.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.toneTitle ?? entry.name}
            </option>
          ))}
        </Select>
      )}
      <form
        className={styles.search}
        onSubmit={(e) => {
          e.preventDefault()
          void search()
        }}
      >
        <InputField
          label="From TONE3000"
          id={`t3k-${blockId}-${channel}`}
          value={query}
          maxLength={80}
          onChange={(e) => setQuery(e.target.value)}
        />
        <HardwareButton type="submit" label="Search" loading={searching} disabled={!query.trim()} />
      </form>
      {results?.length === 0 && (
        <p className={styles.text} role="status">
          Nothing found. Try fewer words.
        </p>
      )}
      {results && results.length > 0 && (
        <ul className={styles.results} aria-label="TONE3000 results">
          {results.map((tone) => (
            <li key={tone.id} className={styles.result}>
              <span className={styles.resultText}>
                <a href={tone.url} target="_blank" rel="noreferrer">
                  {tone.title}
                </a>
                <span className={styles.meta}>
                  by {tone.user.username} · {tone.license}
                </span>
              </span>
              <HardwareButton
                size="small"
                label="Import"
                ariaLabel={`Import ${tone.title}`}
                loading={importing === tone.id}
                disabled={importing !== null}
                onClick={() => void importTone(tone)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
