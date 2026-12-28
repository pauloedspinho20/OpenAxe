import { useEffect, useRef, useState } from 'react'
import { HardwareButton, InputField, Select, toast } from '@openaxe/ui'
import { getCachedAsset } from '../../engine/assetCache'
import { loopBpm, type LooperRig } from '../../engine/looper'
import { LoopFileError, type LoopFilesRig } from '../../looper/loopFiles'
import {
  loopAssetId,
  loopSeconds,
  presetsUsingLoop,
  type SavedLoop,
} from '../../looper/loopLibrary'
import { decodeAudioToMono, TONE2VEC_MIN_SECONDS } from '../../tone3000/audioPrep'
import { useTone3000Browser } from '../../tone3000/browserStore'
import { isTone3000Configured } from '../../tone3000/config'
import type { Gear } from '../../tone3000/types'
import {
  deleteLoop,
  exportLoop,
  loadLoop,
  loopErrorText,
  nextLoopName,
  refreshLoops,
  renameLoop,
  saveLoop,
  useLoopStore,
} from '../../looper/loopStore'
import { useGraphStore } from '../../state/graphStore'
import { LoopActivityText } from './LoopActivityText'
import styles from './LooperLibrary.module.css'
import { formatLoopTime } from './LooperReadout'
import { useLooperStatus } from './useLooperStatus'

/** What the row or the top line is asking for. */
type Asking =
  | { what: 'name'; loop: SavedLoop | null; name: string }
  | { what: 'load'; loop: SavedLoop }
  | { what: 'delete'; loop: SavedLoop; presets: string[] }

function describeLoop(loop: SavedLoop): string {
  const seconds = loopSeconds(loop)
  const length = seconds < 10 ? `${seconds.toFixed(1)} s` : formatLoopTime(seconds)
  const date = new Date(loop.createdAt).toLocaleDateString()
  const parts = [length, `${loop.sampleRate / 1000} kHz`, date]
  if (loop.meter) {
    const { bars, numerator, denominator } = loop.meter
    parts.splice(
      1,
      0,
      `${bars} ${bars === 1 ? 'bar' : 'bars'}`,
      `${loopBpm(loop.meter, seconds)} BPM`,
      `${numerator}/${denominator}`,
    )
  }
  return parts.join(' · ')
}

/** The loop library (issue #717): keep the loop, bring one back, export, link to the preset. */
export function LooperLibrary({
  blockId,
  rig,
}: {
  blockId: string
  rig: (LooperRig & LoopFilesRig) | null
}) {
  const loops = useLoopStore((s) => s.loops)
  const busy = useLoopStore((s) => s.activity !== null)
  const link = useGraphStore((s) => s.blocks.find((b) => b.id === blockId)?.loop)
  const status = useLooperStatus(rig)
  const [asking, setAsking] = useState<Asking | null>(null)

  useEffect(() => {
    refreshLoops().catch(() => toast.error('The saved loops could not be read.'))
  }, [])

  const run = async (failed: string, work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (e) {
      const reason = e instanceof LoopFileError ? e.reason : 'failed'
      if (reason !== 'cancelled') toast.error(`${failed} ${loopErrorText(reason)}`)
    }
  }

  const load = (loop: SavedLoop) => {
    setAsking(null)
    if (rig) void run(`“${loop.name}” did not load.`, () => loadLoop(rig.loopFiles, loop))
  }
  const askToLoad = async (loop: SavedLoop) => {
    const now = await rig?.getLooperStatus()
    if (now && (now.unsaved || now.state === 'recording' || now.state === 'overdubbing')) {
      setAsking({ what: 'load', loop })
    } else {
      load(loop)
    }
  }
  const exportAs = (name: string, loop: SavedLoop | null) =>
    run(`“${name}” was not exported.`, async () => {
      const path = await exportLoop(rig?.loopFiles ?? null, name, loop)
      toast.success(path ? `Exported to ${path}` : `Exported “${name}”`)
    })
  const matchTone = (loop: SavedLoop) =>
    run(`“${loop.name}” could not be opened for tone matching.`, async () => {
      const blob = await getCachedAsset(loopAssetId(loop.id))
      if (!blob) {
        toast.error(`Saved audio for “${loop.name}” is missing.`)
        return
      }
      const audio = await decodeAudioToMono(blob)
      const ampKinds = new Set<Gear>(['amp', 'amp-cab', 'pedal', 'outboard'])
      const targetBlock = useGraphStore.getState().blocks.find((b) => ampKinds.has(b.kind as Gear))
      useTone3000Browser
        .getState()
        .openAudioSearch(
          { name: `${loop.name}.wav`, audio },
          targetBlock
            ? { blockId: targetBlock.id, slot: 'model', gear: targetBlock.kind as Gear }
            : 'amp',
        )
    })
  const askToDelete = async (loop: SavedLoop) => {
    const presets = await presetsUsingLoop(loop.id).catch(() => [])
    setAsking({ what: 'delete', loop, presets })
  }
  const remove = (loop: SavedLoop) => {
    setAsking(null)
    void run(`“${loop.name}” was not deleted.`, () => deleteLoop(loop.id))
  }
  const commitName = ({ loop, name }: Extract<Asking, { what: 'name' }>) => {
    const trimmed = name.trim()
    if (!trimmed) return
    setAsking(null)
    if (loop) {
      void run(`“${loop.name}” was not renamed.`, () => renameLoop(loop, trimmed))
    } else if (rig) {
      void run(`“${trimmed}” was not saved.`, async () => {
        // Asked first: the loop that is saved is the one there is now.
        const now = await rig.getLooperStatus()
        await saveLoop(rig.loopFiles, trimmed, now?.meter)
        toast.success(`Saved loop “${trimmed}”`)
      })
    }
  }

  const noLoop = !status || status.state === 'empty' || status.state === 'armed'
  const blocked = !status
    ? 'Power on to save or load a loop.'
    : noLoop
      ? 'Record a loop to save it.'
      : status.state === 'recording'
        ? 'Finish recording to save the loop.'
        : null

  const nameForm = (value: Extract<Asking, { what: 'name' }>) => (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault()
        commitName(value)
      }}
    >
      <InputField
        className={styles.name}
        autoFocus
        maxLength={60}
        value={value.name}
        aria-label="Loop name"
        placeholder="Loop name"
        autoComplete="off"
        onFocus={(e) => e.target.select()}
        onChange={(e) => setAsking({ ...value, name: e.target.value })}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
          e.preventDefault()
          e.stopPropagation()
          setAsking(null)
        }}
      />
      <HardwareButton
        type="submit"
        size="small"
        variant="accent"
        label={value.loop ? 'Rename' : 'Save'}
        disabled={!value.name.trim()}
      />
      <HardwareButton size="small" label="Cancel" onClick={() => setAsking(null)} />
    </form>
  )

  const confirm = (text: string, label: string, onYes: () => void) => (
    <Confirm text={text} label={label} onYes={onYes} onNo={() => setAsking(null)} />
  )

  const row = (loop: SavedLoop) => {
    if (asking?.what === 'name' && asking.loop?.id === loop.id) return nameForm(asking)
    if (asking?.what === 'load' && asking.loop.id === loop.id) {
      return confirm(
        `The loop in the Looper is not saved. Load “${loop.name}” and lose it?`,
        'Load',
        () => load(loop),
      )
    }
    if (asking?.what === 'delete' && asking.loop.id === loop.id) {
      return confirm(deleteQuestion(loop, asking.presets, link?.id === loop.id), 'Delete', () =>
        remove(loop),
      )
    }
    return (
      <>
        <div className={styles.info}>
          <span className={styles.title}>{loop.name}</span>
          <span className={styles.meta}>{describeLoop(loop)}</span>
        </div>
        <div className={styles.actions}>
          <HardwareButton
            size="small"
            label="Load"
            ariaLabel={`Load ${loop.name}`}
            disabled={busy || !status}
            title={status ? undefined : 'Power on to load a loop.'}
            onClick={() => void askToLoad(loop)}
          />
          <HardwareButton
            size="small"
            label="Export"
            ariaLabel={`Export ${loop.name}`}
            title="Export as a WAV file"
            disabled={busy}
            onClick={() => void exportAs(loop.name, loop)}
          />
          {isTone3000Configured() && loopSeconds(loop) >= TONE2VEC_MIN_SECONDS && (
            <HardwareButton
              size="small"
              label="Match Tone"
              ariaLabel={`Find similar tones for ${loop.name}`}
              title="Search TONE3000 for similar NAM A2 captures using Tone2Vec"
              disabled={busy}
              onClick={() => void matchTone(loop)}
            />
          )}
          <HardwareButton
            size="small"
            label="Rename"
            ariaLabel={`Rename ${loop.name}`}
            onClick={() => setAsking({ what: 'name', loop, name: loop.name })}
          />
          <HardwareButton
            size="small"
            variant="danger"
            label="Delete"
            ariaLabel={`Delete ${loop.name}`}
            disabled={busy}
            onClick={() => void askToDelete(loop)}
          />
        </div>
      </>
    )
  }

  return (
    <div className={styles.library} data-tour="looper-library">
      <div className={styles.top}>
        {asking?.what === 'name' && !asking.loop ? (
          nameForm(asking)
        ) : (
          <div className={styles.actions}>
            <HardwareButton
              size="small"
              variant="accent"
              label="Save Loop"
              disabled={busy || blocked !== null}
              onClick={() => setAsking({ what: 'name', loop: null, name: nextLoopName() })}
            />
            <HardwareButton
              size="small"
              label="Export WAV"
              title="Export the loop in the Looper"
              disabled={busy || blocked !== null}
              onClick={() => void exportAs('Loop', null)}
            />
          </div>
        )}
        <p className={styles.note} aria-live="polite">
          {busy ? (
            <LoopActivityText />
          ) : (
            (blocked ??
            (status?.unsaved ? 'This loop is not saved.' : 'This loop is in the library.'))
          )}
        </p>
      </div>

      {loops && loops.length > 0 ? (
        <ul className={styles.list}>
          {loops.map((loop) => (
            <li key={loop.id} className={styles.row}>
              {row(loop)}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>{loops ? 'No saved loops yet.' : 'Reading the saved loops.'}</p>
      )}

      <div className={styles.link}>
        <Select
          label="Opens with this preset"
          aria-label="Loop that opens with this preset"
          value={link?.id ?? ''}
          onChange={(e) => {
            const loop = loops?.find((l) => l.id === e.target.value)
            useGraphStore.getState().setBlockLoop(blockId, loop ?? null)
          }}
        >
          <option value="">No loop</option>
          {link && !loops?.some((l) => l.id === link.id) && (
            <option value={link.id}>
              {loops ? `${link.name} (not on this device)` : link.name}
            </option>
          )}
          {loops?.map((loop) => (
            <option key={loop.id} value={loop.id}>
              {loop.name}
            </option>
          ))}
        </Select>
        <p className={styles.note}>
          The loop loads with the preset and waits, stopped at its start. Save the preset to keep
          the link. An exported preset does not include the audio.
        </p>
      </div>
    </div>
  )
}

interface ConfirmProps {
  text: string
  label: string
  onYes: () => void
  onNo: () => void
}

function Confirm({ text, label, onYes, onNo }: ConfirmProps) {
  const box = useRef<HTMLDivElement>(null)
  // The button that asked is gone, so the keyboard goes on from here.
  useEffect(() => box.current?.focus(), [])
  return (
    <div ref={box} className={styles.form} role="alertdialog" aria-label={text} tabIndex={-1}>
      <span className={styles.question}>{text}</span>
      <div className={styles.actions}>
        <HardwareButton size="small" variant="danger" label={label} onClick={onYes} />
        <HardwareButton size="small" label="Cancel" onClick={onNo} />
      </div>
    </div>
  )
}

function deleteQuestion(loop: SavedLoop, presets: string[], linkedHere: boolean): string {
  const lose = 'This cannot be undone.'
  const uses = presets.map((name) => `“${name}”`)
  if (uses.length === 0) {
    return `Delete “${loop.name}”? ${linkedHere ? 'The current preset opens with it. ' : ''}${lose}`
  }
  const shown = uses.slice(0, 5).join(', ')
  const more = uses.length > 5 ? ` and ${uses.length - 5} more` : ''
  const which = uses.length === 1 ? 'preset opens' : 'presets open'
  return `Delete “${loop.name}”? ${uses.length} ${which} with it: ${shown}${more}. ${lose}`
}
