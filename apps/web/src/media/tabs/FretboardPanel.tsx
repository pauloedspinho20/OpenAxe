/**
 * Fretboard / piano / keypad input panel (issue #459): switchable between
 * numeric touch keypad (default on narrow/touch), interactive fretboard neck
 * (with position jump shortcuts), and piano roll; cursor & playing notes
 * light up live, and MIDI / guitar step entry remain directly accessible.
 */
import { ButtonGroup } from '@openaxe/ui'
import { type CSSProperties, type RefObject, useMemo, useRef, useState } from 'react'

import { tipsForStringCount, type ProjectedFingertip } from '../../motion/neckTracker'
import { getLatestFingertips, useMotionStore } from '../../state/motionStore'
import styles from '../MediaCenter.module.css'
import { type FretPos, INLAYS, isBlackKey, noteName, openPitches, pitchAt } from './fretboard'
import * as I from './tabIcons'
import t from './TabWorkspace.module.css'
import { TouchFretPad, type TouchFretPadProps } from './TouchFretPad'

interface FretboardPanelProps {
  /** The staff's tuning as alphaTab lists it (highest string first). */
  tunings: readonly number[]
  capo: number
  frets?: number
  cursorString: number
  /** Notes of the beat at the edit cursor. */
  cursorNotes: FretPos[]
  /** Notes of the beat playing now (empty when stopped). */
  playingNotes: FretPos[]
  onFret: (pos: FretPos) => void
  onPitch: (pitch: number) => void
  /** Step entry: write notes played on a MIDI controller or the guitar. */
  stepInput: StepInput
  onStepInput: (mode: StepInput) => void
  stepAdvance: boolean
  onStepAdvance: (on: boolean) => void
  /** Default view mode; narrow/touch defaults to 'keypad'. */
  defaultMode?: InputMode | undefined
  /** Props needed to render the TouchFretPad when mode === 'keypad'. */
  touchPadProps?:
    Omit<TouchFretPadProps, 'tunings' | 'capo' | 'cursorString' | 'cursorNotes'> | undefined
  /** Hide the outer panel card frame when embedded inside the bottom dock. */
  embedded?: boolean | undefined
}

export type InputMode = 'keypad' | 'neck' | 'piano'
export type StepInput = 'off' | 'midi' | 'guitar'

const has = (list: FretPos[], s: number, f: number) =>
  list.some((p) => p.string === s && p.fret === f)

export function FretboardPanel({
  tunings,
  capo,
  frets = 24,
  cursorString,
  cursorNotes,
  playingNotes,
  onFret,
  onPitch,
  stepInput,
  onStepInput,
  stepAdvance,
  onStepAdvance,
  defaultMode = 'neck',
  touchPadProps,
  embedded = false,
}: FretboardPanelProps) {
  const [mode, setMode] = useState<InputMode>(touchPadProps ? defaultMode : 'neck')
  const neckScrollRef = useRef<HTMLDivElement | null>(null)
  const open = useMemo(() => openPitches(tunings), [tunings])

  const jumpFret = (fret: number) => {
    const el = neckScrollRef.current
    if (!el) return
    const ratio = fret / Math.max(1, frets)
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
    el.scrollTo({ left: Math.round(maxScroll * ratio), behavior: 'smooth' })
  }

  const modeOptions: { id: InputMode; label: string; Icon: typeof I.KeypadIcon }[] = [
    ...(touchPadProps ? [{ id: 'keypad' as const, label: 'Keypad', Icon: I.KeypadIcon }] : []),
    { id: 'neck', label: 'Fretboard', Icon: I.FretboardIcon },
    { id: 'piano', label: 'Piano', Icon: I.PianoIcon },
  ]

  return (
    <div
      className={`${t.fretPanel} ${embedded ? t.fretPanelEmbedded : ''}`}
      data-tour="tab-fretboard"
    >
      <div className={t.fretHead}>
        <ButtonGroup
          mode="radiogroup"
          label="Input mode"
          value={mode}
          onChange={setMode}
          items={modeOptions.map(({ id, label, Icon }) => ({
            value: id,
            label,
            icon: <Icon size={13} />,
          }))}
        />

        <ButtonGroup
          mode="radiogroup"
          label="Play to enter notes"
          value={stepInput}
          onChange={onStepInput}
          items={[
            { value: 'off', label: 'Tap', title: 'Enter notes by tapping' },
            {
              value: 'midi',
              label: 'MIDI',
              title:
                'Play notes or chords on a MIDI keyboard or guitar to write them at the cursor',
            },
            {
              value: 'guitar',
              label: 'Guitar',
              title: 'Play single notes on your guitar to write them at the cursor (when stopped)',
            },
          ]}
        />

        {stepInput !== 'off' && (
          <label className={styles.check} title="Move to the next beat after each note or chord">
            <input
              type="checkbox"
              checked={stepAdvance}
              onChange={(e) => onStepAdvance(e.target.checked)}
            />
            Advance
          </label>
        )}

        {mode === 'neck' && (
          <ButtonGroup
            label="Fretboard position"
            onChange={(f) => jumpFret(Number(f))}
            items={[
              { value: '0', label: '0–5' },
              { value: '5', label: '5–12' },
              { value: '12', label: '12–24' },
            ]}
          />
        )}

        <span className={t.fretHint}>
          {stepInput === 'midi'
            ? 'Listening to MIDI: play a note or chord'
            : stepInput === 'guitar'
              ? 'Listening to guitar: pick one note at a time'
              : mode === 'keypad'
                ? 'Tap a string, then tap a fret'
                : 'Tap to add or remove a note'}
          {capo > 0 && ` · capo ${capo}`}
        </span>

        {mode !== 'keypad' && (
          <span className={t.fretLegend}>
            <i className={t.fretDotCursor} /> cursor <i className={t.fretDotPlay} /> playing
          </span>
        )}
      </div>

      {mode === 'keypad' && touchPadProps ? (
        <TouchFretPad
          tunings={tunings}
          capo={capo}
          cursorString={cursorString}
          cursorNotes={cursorNotes}
          {...touchPadProps}
        />
      ) : mode === 'neck' ? (
        <FretNeck
          tunings={tunings}
          capo={capo}
          frets={frets}
          cursorString={cursorString}
          cursorNotes={cursorNotes}
          playingNotes={playingNotes}
          onFret={onFret}
          scrollRef={neckScrollRef}
        />
      ) : (
        <Piano
          low={Math.min(...open.slice(1)) + capo}
          high={Math.max(...open.slice(1)) + capo + frets}
          cursor={cursorNotes.map((p) => pitchAt(tunings, p) + capo)}
          playing={playingNotes.map((p) => pitchAt(tunings, p) + capo)}
          onPitch={onPitch}
        />
      )}
    </div>
  )
}

/** A neck note to mark, e.g. a scale degree (issue #519). `string`: 1 = lowest. */
export interface NeckHighlight {
  string: number
  fret: number
  degree: string
  root: boolean
}

export interface FretNeckProps {
  tunings: readonly number[]
  capo: number
  frets?: number
  cursorString?: number
  cursorNotes?: FretPos[]
  playingNotes?: FretPos[]
  /** Read-only marks (scale or chord tones); the cursor and playing dots win. */
  highlight?: readonly NeckHighlight[]
  onFret?: (pos: FretPos) => void
  scrollRef?: RefObject<HTMLDivElement | null>
  /** Taller frets and bigger marks, for roomy layouts (THEORY on desktop). */
  large?: boolean
  /** Shrink the frets to the width instead of scrolling: every fret always shows (THEORY). */
  fit?: boolean
  /** First fret shown (default 0, the nut); `frets` is the last. */
  fromFret?: number
  /** Mirror the neck for a left-handed player: the nut on the right. */
  leftHanded?: boolean
  /** Optional live camera fingertips (1–4) overlaid on the neck (PRD §6.5 T2). */
  liveFingertips?: readonly ProjectedFingertip[]
}

const NO_TIPS: readonly ProjectedFingertip[] = []

const FINGER_COLORS: Record<1 | 2 | 3 | 4, string> = {
  1: '#38bdf8',
  2: '#22c55e',
  3: '#f59e0b',
  4: '#a855f7',
}

/** The interactive fretboard grid, shared by the tab editor and the THEORY view. */
export function FretNeck({
  tunings,
  capo,
  frets = 24,
  cursorString = 0,
  cursorNotes = [],
  playingNotes = [],
  highlight = [],
  onFret,
  scrollRef,
  large = false,
  fit = false,
  fromFret = 0,
  leftHanded = false,
  liveFingertips,
}: FretNeckProps) {
  // Redraws at ~10 Hz, and only while the camera can see a marked neck.
  const tracking = useMotionStore(
    (s) => s.status === 'running' && Boolean(s.neckCalibrations[s.deviceId ?? 'default']),
  )
  useMotionStore((s) => (tracking ? s.uiTick : 0))
  const effectiveTips = liveFingertips ?? (tracking ? getLatestFingertips() : NO_TIPS)
  const tipsByCell = useMemo(() => {
    const map = new Map<string, ProjectedFingertip>()
    for (const tip of tipsForStringCount(effectiveTips, tunings.length)) {
      if (!tip.inBounds || tip.confidence < 0.2) continue
      const key = `${tip.string}:${tip.fret}`
      const prev = map.get(key)
      if (!prev || tip.confidence > prev.confidence) map.set(key, tip)
    }
    return map
  }, [effectiveTips, tunings.length])
  const from = Math.max(0, Math.min(fromFret, frets))
  const shown = Array.from({ length: frets - from + 1 }, (_, i) => from + i)
  const span = frets - from
  const open = useMemo(() => openPitches(tunings), [tunings])
  const strings = tunings.length
  const rows = Array.from({ length: strings }, (_, i) => strings - i)
  const marks = useMemo(
    () => new Map(highlight.map((h) => [`${h.string}:${h.fret}`, h])),
    [highlight],
  )
  return (
    <div
      ref={scrollRef}
      className={`${t.neckScroll} ${large ? t.neckLarge : ''} ${fit ? t.neckFit : ''}`}
      style={fit ? ({ '--neck-frets': span + 1 } as CSSProperties) : undefined}
      tabIndex={0}
      role="region"
      aria-label="Fretboard"
    >
      <div
        className={t.neck}
        // A grid in rtl lays its columns right to left: the whole neck mirrors.
        dir={leftHanded ? 'rtl' : undefined}
        data-left-handed={leftHanded || undefined}
        style={
          {
            '--neck-cols': fit
              ? `minmax(0, 1fr) repeat(${span}, minmax(0, 1fr))`
              : `36px repeat(${span}, minmax(30px, 1fr))`,
          } as CSSProperties
        }
        role="grid"
        aria-label="Fretboard grid"
      >
        <div className={t.neckInlays} style={{ gridRow: `1 / ${strings + 1}` }} aria-hidden="true">
          {INLAYS.filter((f) => f >= from && f <= frets).map((f) => {
            const double = f % 12 === 0
            return (
              <span
                key={f}
                className={`${t.neckInlaySlot} ${double ? t.neckInlayDouble : ''}`}
                style={{ gridColumn: f - from + 1 }}
                data-inlay-fret={f}
                data-inlay={double ? 'double' : 'single'}
              >
                <span className={t.neckInlayDot} />
                {double && <span className={t.neckInlayDot} />}
              </span>
            )
          })}
        </div>
        {rows.map((s, rowIdx) => (
          <div key={s} className={t.neckRow} style={{ gridRow: rowIdx + 1 }} role="row">
            {shown.map((f) => {
              const cur = has(cursorNotes, s, f)
              const play = has(playingNotes, s, f)
              const mark = marks.get(`${s}:${f}`)
              const liveTip = tipsByCell.get(`${s}:${f}`)
              const pitch = open[s]! + capo + f
              return (
                <button
                  key={f}
                  type="button"
                  role="gridcell"
                  className={`${t.fret} ${f === 0 ? t.fretOpen : ''} ${s === cursorString ? t.fretRowOn : ''} ${f === 0 && capo > 0 ? t.fretCapo : ''}`}
                  title={`${noteName(pitch)} — string ${strings - s + 1}, fret ${f}`}
                  aria-label={`String ${strings - s + 1} fret ${f} (${noteName(pitch)})${cur ? ', in the beat' : ''}`}
                  aria-pressed={cur}
                  onClick={() => onFret?.({ string: s, fret: f })}
                >
                  <span className={t.fretString} style={{ height: 1 + (strings - s) * 0.35 }} />
                  {(cur || play) && (
                    <span
                      className={`${t.fretDot} ${play ? t.fretDotPlay : ''} ${cur ? t.fretDotCursor : ''}`}
                    >
                      {f}
                    </span>
                  )}
                  {!cur && !play && mark && (
                    <span
                      className={`${t.fretDot} ${mark.root ? t.fretDotRoot : t.fretDotScale}`}
                      data-degree={mark.degree}
                    >
                      {mark.degree}
                    </span>
                  )}
                  {f === 0 && !cur && !play && !mark && (
                    <span className={t.fretOpenName}>{noteName(open[s]! + capo, false)}</span>
                  )}
                  {liveTip && (
                    <span
                      className={t.fretDot}
                      data-live-finger={liveTip.finger}
                      style={{
                        backgroundColor: FINGER_COLORS[liveTip.finger],
                        color: '#0b0d10',
                        opacity: Math.max(0.25, Math.min(1, liveTip.confidence)),
                        boxShadow: '0 0 0 2px rgba(255,255,255,0.85)',
                        zIndex: 4,
                      }}
                      title={`Detected finger ${liveTip.finger} (${Math.round(liveTip.confidence * 100)}% confidence)`}
                    >
                      {liveTip.finger}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        ))}
        <div className={t.neckRow} style={{ gridRow: strings + 1 }} aria-hidden="true">
          {shown.map((f) => (
            <span
              key={f}
              className={`${t.fretNumber} ${INLAYS.includes(f) ? t.fretNumberMarked : ''}`}
            >
              {f === 0 ? '' : f}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

function Piano({
  low,
  high,
  cursor,
  playing,
  onPitch,
}: {
  low: number
  high: number
  cursor: number[]
  playing: number[]
  onPitch: (pitch: number) => void
}) {
  // Start and end on white keys so the black keys have neighbours.
  const from = isBlackKey(low) ? low - 1 : low
  const to = isBlackKey(high) ? high + 1 : high
  const keys = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const whites = keys.filter((k) => !isBlackKey(k))
  const key = (p: number, black: boolean, whiteIdx?: number) => {
    const cur = cursor.includes(p)
    const play = playing.includes(p)
    return (
      <button
        key={p}
        type="button"
        className={`${black ? t.keyBlack : t.keyWhite} ${cur ? t.keyCursor : ''} ${play ? t.keyPlay : ''}`}
        style={black ? ({ '--white-idx': whiteIdx } as CSSProperties) : undefined}
        title={noteName(p)}
        aria-label={`${noteName(p)}${cur ? ', in the beat' : ''}`}
        aria-pressed={cur}
        onClick={() => onPitch(p)}
      >
        {!black && p % 12 === 0 && <span>{noteName(p)}</span>}
      </button>
    )
  }
  return (
    <div className={t.neckScroll} tabIndex={0} role="region" aria-label="Piano keyboard">
      <div
        className={t.piano}
        style={{ '--whites': whites.length } as CSSProperties}
        aria-label="Piano"
      >
        {whites.map((p) => key(p, false))}
        {keys.filter(isBlackKey).map((p) => key(p, true, whites.indexOf(p - 1)))}
      </div>
    </div>
  )
}
