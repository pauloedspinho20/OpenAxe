/**
 * The stage Scales and Chords share (issue #522 split): the toolbar (Play,
 * Listen, Copy link, Degrees/Notes), Listen's status, the neck or keyboard,
 * and the chord namer (click frets or keys to name a chord and find the
 * scales that hold it).
 */
import { HardwareButton } from '@openaxe/ui'
import { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from 'react'

import { isMidiSupported, requestMidiAccess } from '../../midi/midiAccess'
import {
  checkChordFingering,
  checkSingleNoteFingering,
  type FingeringVerdict,
} from '../../motion/fingeringCheck'
import { tipsForStringCount } from '../../motion/neckTracker'
import { useMidiStore } from '../../state/midiStore'
import { getLatestFingertips, useMotionStore } from '../../state/motionStore'
import { nameChord } from '../tabs/chords'
import { FretNeck, type NeckHighlight } from '../tabs/FretboardPanel'
import type { FretPos } from '../tabs/fretboard'
import type { ListenStep } from './listen'
import { PianoKeys } from './PianoKeys'
import { pc, ROOT_NAMES } from './pitch'
import { scalesContaining } from './scales'
import { CopyLinkButton, LabelsToggle, PlayButton } from './TheoryFrame'
import { useTheory } from './theoryContext'
import { NECK_RANGES, parsePos, plain, posId } from './theoryShared'
import styles from './TheoryView.module.css'
import type { LitStep } from './useAudition'
import { useListen, type Heard } from './useListen'
import { useTheoryCameraNav } from './useTheoryCameraNav'

export interface Preview {
  steps: LitStep[]
  timbre: 'pluck' | 'keys'
}

interface Props {
  /** Marks on the neck (scale or chord tones). */
  highlight: readonly NeckHighlight[]
  /** What Play sounds, and what Listen checks. */
  preview: () => Preview | null
  canPlay: boolean
  /** A chord shape: Listen takes all its notes as one step, in any order. */
  wholeChord: boolean
  /** The keyboard, when the instrument is one. */
  piano: {
    low: number
    octaves: number
    tones: ReadonlyMap<number, string>
    pitches?: ReadonlySet<number> | undefined
    label: string
  }
  /** Toolbar buttons after Listen (Jam over this). */
  tools?: ReactNode
  /** Toolbar controls after Copy link (the chord view). */
  toolsEnd?: ReactNode
  /** Between the toolbar and the neck (the position picker). */
  beforeNeck?: ReactNode
  /** A scale picked from the clicked notes. */
  onPickScale: (root: string, scaleId: string) => void
  /** Below the chord namer. */
  children?: ReactNode
}

export function NeckStage({
  highlight,
  preview,
  canPlay,
  wholeChord,
  piano,
  tools,
  toolsEnd,
  beforeNeck,
  onPickScale,
  children,
}: Props) {
  const { keys, sounding, open, audition, rootNumber, say, neckRange, leftHanded } = useTheory()
  const range = NECK_RANGES.find((r) => r.id === neckRange) ?? NECK_RANGES[0]
  const { play, stop, lit } = audition

  const litPositions = useMemo(() => [...lit].flatMap((id) => parsePos(id) ?? []), [lit])
  const litKeys = useMemo(
    () => new Set([...lit].flatMap((id) => (/^\d+$/.test(id) ? [Number(id)] : []))),
    [lit],
  )

  // Name a chord: the notes clicked on the neck ("string:fret") or keys (MIDI).
  const [picked, setPicked] = useState<string[]>([])
  const pickedPositions = keys ? [] : picked.flatMap((id) => parsePos(id) ?? [])
  const pickedPitches = keys
    ? picked.filter((id) => /^\d+$/.test(id)).map(Number)
    : pickedPositions.map((p) => open[p.string]! + p.fret)
  const named = nameChord(pickedPitches)
  const pickedName = named && say(named)
  const pickedScales =
    pickedPitches.length > 1
      ? scalesContaining(pickedPitches, pc(pickedPitches[0]!)).slice(0, 6)
      : []
  const pickedNotes = [...pickedPitches]
    .sort((a, b) => a - b)
    .map((m) => say(ROOT_NAMES[pc(m)]!))
    .join(' ')

  const hearFret = (pos: FretPos) => {
    play([{ notes: [open[pos.string]! + pos.fret], at: 0, length: 1.2, ids: [posId(pos)] }])
    // One note per string, like a real chord shape; clicking it again lifts it.
    const id = posId(pos)
    setPicked((ids) =>
      ids.includes(id)
        ? ids.filter((x) => x !== id)
        : [...ids.filter((x) => !x.startsWith(`${pos.string}:`)), id],
    )
  }
  const hearKey = (midi: number) => {
    play([{ notes: [midi], at: 0, length: 1.2, ids: [String(midi)] }], 'keys')
    const id = String(midi)
    setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }

  // ── Listen: play it yourself, each note lit and checked ──
  const listenSteps: ListenStep[] | null = (() => {
    const p = preview()
    if (!p) return null
    if (wholeChord)
      return [{ notes: p.steps.flatMap((x) => x.notes), ids: p.steps.flatMap((x) => x.ids) }]
    return p.steps.map((x) => ({ notes: x.notes, ids: x.ids }))
  })()
  const listenKey = (listenSteps ?? [])
    .map((x) => `${x.notes.join('.')}:${x.ids.join('.')}`)
    .join('|')
  const listen = useListen(listenSteps, listenKey)
  const listening = listen.on && !!listenSteps
  const checker = listening ? listen.check : null
  const idPitch = (id: string) => {
    const p = parsePos(id)
    return p ? open[p.string]! + p.fret : Number(id)
  }
  // What to play next: the current step's notes not heard yet.
  const nextIds = checker?.current
    ? checker.current.ids.filter((id) => checker.missing.includes(pc(idPitch(id))))
    : []
  const nextPositions = keys ? [] : nextIds.flatMap((id) => parsePos(id) ?? [])
  // The note just heard, where it sits: in its step, else anywhere it is marked.
  const heardPositions = (() => {
    const h = listening ? listen.heard : null
    if (!h || keys) return []
    const id =
      h.stepIds.find((x) => pc(idPitch(x)) === pc(h.pitch)) ??
      highlight.map(posId).find((x) => idPitch(x) === h.pitch)
    const p = id ? parsePos(id) : null
    return p ? [p] : []
  })()
  const heardKeys = listening && listen.heard && keys ? [listen.heard.pitch] : []

  // Camera fingering check (PRD §6.5 T3, T4, T7). Judged once, from where the
  // fingers were when the note was heard, and shown until the next note.
  const cameraReady = useMotionStore(
    (s) => s.status === 'running' && Boolean(s.neckCalibrations[s.deviceId ?? 'default']),
  )
  const [fingering, setFingering] = useState<{ verdict: FingeringVerdict; reason: string } | null>(
    null,
  )
  const judge = (heard: Heard) => {
    const openMidi = open.slice(1)
    const fingertips = tipsForStringCount(getLatestFingertips(), openMidi.length)
    if (wholeChord) {
      return checkChordFingering({
        expectedNotes: highlight.map((h) => ({ string: h.string, fret: h.fret })),
        fingertips,
        openStringMidi: openMidi,
      })
    }
    // Every shown place that gives this exact note is a right one.
    const expected = highlight.filter((h) => open[h.string]! + h.fret === heard.pitch)
    if (expected.length === 0) return null
    return checkSingleNoteFingering({
      expected: expected.map((h) => ({ string: h.string, fret: h.fret })),
      detectedMidiNote: heard.pitch,
      fingertips,
      openStringMidi: openMidi,
    })
  }
  const onHeard = useEffectEvent((heard: Heard) => {
    setFingering(cameraReady && !keys ? judge(heard) : null)
  })
  const heardNow = listening ? listen.heard : null
  useEffect(() => {
    if (heardNow) onHeard(heardNow)
  }, [heardNow])
  const fingeringVerdict = listening && cameraReady && !keys ? fingering : null

  useTheoryCameraNav({
    onTogglePlay: () => {
      if (audition.playing) {
        stop()
        return
      }
      const p = canPlay ? preview() : null
      if (p) play(p.steps, p.timbre)
    },
  })

  return (
    <>
      <div className={styles.toolbar}>
        <PlayButton
          canPlay={canPlay}
          onPlay={() => {
            const p = preview()
            if (p) play(p.steps, p.timbre)
          }}
        />
        <HardwareButton
          size="small"
          label={listening ? 'Stop listening' : 'Listen'}
          active={listening}
          tone="on"
          disabled={!listenSteps}
          title="Play it yourself on a MIDI keyboard or your guitar: each note lights up and is checked"
          onClick={() => {
            if (!listening) {
              stop()
              if (isMidiSupported() && useMidiStore.getState().permission !== 'granted')
                void requestMidiAccess()
            }
            listen.toggle()
          }}
        />
        {tools}
        <CopyLinkButton />
        {toolsEnd}
        <LabelsToggle />
      </div>

      {beforeNeck}

      {checker && (
        <div className={styles.listen} role="status" aria-label="Listen mode">
          {listen.sources.length === 0 ? (
            <span className={styles.warn}>
              Nothing to hear yet: connect a MIDI keyboard, or power on with your guitar&apos;s
              input device.
            </span>
          ) : (
            <span className={styles.dim}>
              Hearing{' '}
              {listen.sources.map((x) => (x === 'midi' ? 'MIDI keyboard' : 'guitar')).join(' + ')}
            </span>
          )}
          {checker.done ? (
            <>
              <strong>{checker.misses === 0 ? 'Clean run!' : 'Done'}</strong>
              <span>
                {checker.steps.length} {checker.steps.length === 1 ? 'chord' : 'notes'} ·{' '}
                {checker.misses} {checker.misses === 1 ? 'miss' : 'misses'} · {checker.accuracy}%
                {checker.seconds !== null && ` · ${checker.seconds.toFixed(1)} s`}
              </span>
              <HardwareButton size="small" label="Again" onClick={listen.again} />
            </>
          ) : (
            <>
              {checker.steps.length > 1 && (
                <span>
                  {checker.index + 1} / {checker.steps.length}
                </span>
              )}
              {fingeringVerdict && (
                <span
                  className={
                    fingeringVerdict.verdict === 'correct'
                      ? styles.dim
                      : fingeringVerdict.verdict === 'not_sure'
                        ? styles.dim
                        : styles.warn
                  }
                  title={fingeringVerdict.reason}
                  data-fingering-verdict={fingeringVerdict.verdict}
                >
                  Camera:{' '}
                  {fingeringVerdict.verdict === 'correct'
                    ? 'Right spot'
                    : fingeringVerdict.verdict === 'wrong_position'
                      ? 'Wrong position'
                      : fingeringVerdict.verdict === 'wrong_finger'
                        ? 'Wrong finger'
                        : 'Not sure'}
                </span>
              )}
              <strong>Play {checker.missing.map((p) => say(ROOT_NAMES[p]!)).join(' ')}</strong>
              {checker.misses > 0 && (
                <span>
                  {checker.misses} {checker.misses === 1 ? 'miss' : 'misses'}
                </span>
              )}
              {listen.heard?.event === 'miss' && (
                <span className={styles.warn}>
                  {say(ROOT_NAMES[pc(listen.heard.pitch)]!)} isn&apos;t next
                </span>
              )}
            </>
          )}
        </div>
      )}

      {keys ? (
        <PianoKeys
          low={piano.low}
          octaves={piano.octaves}
          tones={piano.tones}
          pitches={piano.pitches}
          rootPc={rootNumber}
          active={new Set([...litKeys, ...pickedPitches, ...heardKeys])}
          onKey={hearKey}
          label={piano.label}
        />
      ) : (
        <div className={styles.neckFrame}>
          <FretNeck
            tunings={sounding}
            capo={0}
            frets={range.to}
            fromFret={range.from}
            leftHanded={leftHanded}
            highlight={highlight}
            playingNotes={[...litPositions, ...heardPositions]}
            cursorNotes={[...pickedPositions, ...nextPositions]}
            cursorString={-1}
            onFret={hearFret}
            fit
          />
        </div>
      )}

      <div className={styles.namer} role="status" aria-label="Chord namer">
        {pickedPitches.length === 0 ? (
          <span className={styles.hint}>Click {keys ? 'keys' : 'frets'} to name a chord.</span>
        ) : (
          <>
            <span>{pickedNotes}</span>
            <strong>{pickedName ?? (pickedPitches.length < 2 ? '…' : 'No chord')}</strong>
            <HardwareButton
              size="small"
              label="Strum"
              onClick={() =>
                play(
                  [
                    {
                      notes: pickedPitches,
                      at: 0,
                      length: 1.6,
                      ids: keys ? pickedPitches.map(String) : picked,
                    },
                  ],
                  keys ? 'keys' : 'pluck',
                )
              }
            />
            <HardwareButton size="small" label="Clear" onClick={() => setPicked([])} />
            {pickedScales.length > 0 && (
              <div className={styles.fits} role="group" aria-label="Scales with these notes">
                <span className={styles.hint}>In:</span>
                {pickedScales.map(({ root: r, scale: sc }) => (
                  <HardwareButton
                    key={`${r} ${sc.id}`}
                    size="small"
                    label={`${say(r)} ${plain(sc.label)}`}
                    title={`Show ${say(r)} ${sc.label}`}
                    onClick={() => onPickScale(r, sc.id)}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {children}
    </>
  )
}
