import { useMemo, useState } from 'react'
import { HardwareButton, InputField, Led, Select, Spinner } from '@openaxe/ui'
import type { CompiledBlockResolution } from '../../../ai/blueprintToPreset'
import { useAiRigStore } from '../../../ai/aiStore'
import { rankCaptures } from '../../../ai/captureCandidates'
import {
  captureProblem,
  connectTone3000,
  downloadOf,
  searchKey,
  useCaptureStore,
} from '../../../ai/captureStore'
import { useSettingsStore } from '../../../state/settingsStore'
import { useTone3000Auth } from '../../../tone3000/authStore'
import { useTone3000Browser } from '../../../tone3000/browserStore'
import { toneAssetId } from '../../../tone3000/importTone'
import { useTone3000Library } from '../../../tone3000/library'
import type { Gear } from '../../../tone3000/types'
import { CaptureRow } from './CaptureRow'
import styles from './AiRigDialog.module.css'

/** Captures listed before "Show all". */
const SHORT_LIST = 5

export interface CapturePickerProps {
  capture: CompiledBlockResolution
  /** Named only when the block has captures on several channels. */
  showChannel: boolean
}

/** The capture on one channel of an amp, pedal or cab, with every other one that could be. */
export function CapturePicker({ capture, showChannel }: CapturePickerProps) {
  const { blockId, kind, channel, match } = capture
  const library = useAiRigStore((s) => s.library)
  const download = useCaptureStore((s) => downloadOf(s.downloads, capture))
  const choose = useCaptureStore((s) => s.choose)
  const search = useCaptureStore((s) => s.search)
  const searchMissing = useCaptureStore((s) => s.searchMissing)
  const autoSearch = useSettingsStore((s) => s.aiToneSearch)
  const openPicker = useTone3000Browser((s) => s.openPicker)
  const auth = useTone3000Auth()
  const [text, setText] = useState(match.query)
  const [query, setQuery] = useState(match.query)
  const [showAll, setShowAll] = useState(false)
  const found = useCaptureStore((s) => s.searches[searchKey(kind, query)])

  const account = useCaptureStore((s) => s.account)
  const readingAccount = useCaptureStore((s) => s.readingAccount)

  const tones = found?.status === 'done' ? found.tones : undefined
  const captures = useMemo(
    () => rankCaptures(kind, query, { library, account, tones, usedId: match.assetId }),
    [kind, query, library, account, tones, match.assetId],
  )
  const isUsed = (id: string | undefined) => id !== undefined && id === match.assetId
  const used = captures.find((c) => isUsed(c.entry?.id))
  const likely = captures.filter((c) => c !== used && (c.matches || c.source !== 'library'))
  // What a search found stays in view, however much the user already has.
  const found3k = likely.filter((c) => c.source === 'tone3000')
  const owned = likely
    .filter((c) => c.source !== 'tone3000')
    .slice(0, Math.max(3, SHORT_LIST - found3k.length))
  const short = [...(used ? [used] : []), ...owned, ...found3k].slice(0, SHORT_LIST)
  const shown = showAll ? [...short, ...captures.filter((c) => !short.includes(c))] : short
  const downloading = download !== undefined && !download.problem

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
        {match.source === 'local' ? `Using ${match.name}` : 'Needs a capture'}
      </p>
      {used && <CaptureFiles capture={capture} toneId={used.toneId} />}
      <form
        className={styles.search}
        onSubmit={(e) => {
          e.preventDefault()
          setQuery(text.trim())
          void search(kind, text.trim())
        }}
      >
        <InputField
          label="Search TONE3000"
          id={`t3k-${blockId}-${channel}`}
          value={text}
          maxLength={80}
          onChange={(e) => setText(e.target.value)}
        />
        <HardwareButton
          type="submit"
          label="Search"
          loading={found?.status === 'searching'}
          disabled={!text.trim()}
        />
      </form>

      {download?.problem && download.problem !== 'signed-out' && (
        <p className={styles.text} role="alert">
          Download failed. {download.message}
        </p>
      )}
      {(found?.status === 'failed' && found.problem === 'signed-out') ||
      download?.problem === 'signed-out' ? (
        <div className={styles.problem} role="status">
          <p className={styles.text}>
            Connect your TONE3000 account to search it and download captures.
          </p>
          <HardwareButton
            size="small"
            label="Connect TONE3000"
            loading={auth.pendingFlow}
            onClick={() => void connectTone3000()}
          />
          {auth.error && <p className={styles.text}>TONE3000 did not connect: {auth.error}</p>}
        </div>
      ) : found?.status === 'failed' ? (
        <div className={styles.problem} role="status">
          <p className={styles.text}>{found.message}</p>
          <HardwareButton
            size="small"
            label="Try again"
            onClick={() =>
              void search(kind, query).then(() => {
                // The other blocks were stopped by the same problem.
                if (autoSearch) return searchMissing()
              })
            }
          />
        </div>
      ) : found?.status === 'searching' || (readingAccount && match.source === 'unmatched') ? (
        <p className={styles.captureStatus} role="status">
          <Spinner size="small" />
          {readingAccount ? 'Looking in your TONE3000 account' : 'Searching TONE3000'}
        </p>
      ) : (
        tones?.length === 0 && (
          <p className={styles.text} role="status">
            TONE3000 has nothing for “{query}”. Try fewer words.
          </p>
        )
      )}

      {shown.length > 0 && (
        <ul className={styles.results} aria-label="Captures">
          {shown.map((candidate) => {
            const current = isUsed(candidate.entry?.id)
            const here = download?.candidateId === candidate.id
            const label = current ? 'In use' : here && download?.problem ? 'Try again' : 'Use'
            return (
              <CaptureRow key={candidate.id} candidate={candidate}>
                <HardwareButton
                  size="small"
                  label={label}
                  ariaLabel={`${label}: ${candidate.name}`}
                  loading={here && downloading && !current}
                  disabled={current || downloading}
                  onClick={() => void choose(capture, candidate)}
                />
              </CaptureRow>
            )
          })}
        </ul>
      )}
      <div className={styles.row}>
        {captures.length > short.length && (
          <HardwareButton
            size="small"
            label={showAll ? 'Show fewer' : `Show all ${captures.length}`}
            ariaExpanded={showAll}
            onClick={() => setShowAll(!showAll)}
          />
        )}
        <HardwareButton
          size="small"
          label="Browse TONE3000"
          onClick={() =>
            openPicker({
              slot: kind === 'cab' ? 'ir' : 'model',
              gear: kind as Gear,
              query: text.trim(),
              onPick: (entry) =>
                void choose(capture, {
                  id: entry.id,
                  source: 'library',
                  name: entry.name,
                  creator: entry.creator,
                  license: null,
                  imageUrl: null,
                  url: null,
                  matches: true,
                  toneId: entry.tone?.id ?? null,
                  entry,
                }),
            })
          }
        />
      </div>
    </div>
  )
}

/** The other files of the tone in use: other settings of the same gear, or other sizes. */
function CaptureFiles({
  capture,
  toneId,
}: {
  capture: CompiledBlockResolution
  toneId: number | null
}) {
  const library = useTone3000Library((s) => s.entries)
  const listed = useCaptureStore((s) => (toneId === null ? undefined : s.files[toneId]))
  const loadFiles = useCaptureStore((s) => s.loadFiles)
  const chooseFile = useCaptureStore((s) => s.chooseFile)
  const [loading, setLoading] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const entry = library.find((e) => e.id === capture.match.assetId)
  const tone = entry?.tone
  if (!entry || !tone || tone.models_count < 2) return null

  if (!listed) {
    return (
      <>
        <div className={styles.row}>
          <span className={styles.meta}>File: {entry.name}</span>
          <HardwareButton
            size="small"
            label={`All ${tone.models_count} files`}
            loading={loading}
            onClick={() => {
              setLoading(true)
              setProblem(null)
              loadFiles(tone.id)
                .catch((err: unknown) => setProblem(captureProblem(err).message))
                .finally(() => setLoading(false))
            }}
          />
        </div>
        {problem && (
          <p className={styles.text} role="alert">
            {problem}
          </p>
        )}
      </>
    )
  }
  const current = listed.find((m) => toneAssetId(entry.kind, m.id) === entry.id)
  return (
    <Select
      label="File"
      value={current ? String(current.id) : ''}
      onChange={(e) => {
        const model = listed.find((m) => String(m.id) === e.target.value)
        if (model) void chooseFile(capture, tone, model)
      }}
    >
      {!current && (
        <option value="" disabled>
          {entry.name}
        </option>
      )}
      {listed.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
          {m.size ? ` (${m.size})` : ''}
        </option>
      ))}
    </Select>
  )
}
