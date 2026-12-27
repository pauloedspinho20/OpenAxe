/**
 * THEORY → Chords: a chord's fingerings (or its keyboard inversion), its
 * arpeggio across the neck, the scales that fit it, and a chord exercise.
 */
import { ButtonGroup, HardwareButton, Select } from '@openaxe/ui'
import { useMemo, useState } from 'react'

import { ChordDiagram } from '../tabs/ChordLibrary'
import { QUALITIES, voicings } from '../tabs/chords'
import type { NeckHighlight } from '../tabs/FretboardPanel'
import tab from '../tabs/TabWorkspace.module.css'
import { THEORY_TAG } from '../mediaViews'
import { chordSteps } from './audition'
import { chordToneLabels, chordToneNames, invert, INVERSION_NAMES } from './chordTones'
import { chordSheetTex, pianoChordTex, type Strum } from './generate'
import { scalesForChord } from './harmony'
import { allNotes, arpeggioPath, pitchSet } from './neck'
import { familiesFor, familyVoicings, VOICING_FAMILIES, type VoicingFamily } from './voicings'
import { NeckStage, type Preview } from './NeckStage'
import { pc } from './pitch'
import { StudyActions, TempoStepper, TheoryFrame } from './TheoryFrame'
import { useTheory } from './theoryContext'
import { FRETS, keysRoot, plain, posId, type StudyPlan } from './theoryShared'
import styles from './TheoryView.module.css'
import { useStored } from './useStored'
import { useTheoryCameraNav } from './useTheoryCameraNav'

export function ChordsMode() {
  const t = useTheory()
  const { root, rootNumber, keys, sounding, open, tunings, capo, instrument, labels, say } = t
  const [quality, setQuality] = useStored('quality', 'm7', (v) => QUALITIES.some((q) => q.id === v))
  const [inversion, setInversion] = useStored('inversion', 0)
  const [chordView, setChordView] = useStored<'shape' | 'arpeggio'>('chordView', 'shape')
  const [style, setStyle] = useStored<Strum>('strum', 'strum')
  const [tempo, setTempo] = useStored('tempo', 90)
  const [familyPick, setFamily] = useStored<VoicingFamily>('voicingFamily', 'common', (v) =>
    VOICING_FAMILIES.some((f) => f.id === v),
  )
  // The fingering picked, for this chord on this neck (a new chord starts on the first one).
  const chordIntervals = useMemo(
    () => QUALITIES.find((q) => q.id === quality)?.intervals ?? [],
    [quality],
  )
  const families = familiesFor(chordIntervals)
  const family = families.includes(familyPick) ? familyPick : 'common'
  const familyDef = VOICING_FAMILIES.find((f) => f.id === family)!
  const chordKey = `${root}|${quality}|${tunings.join()}|${capo}|${family}`
  const [picked, setPicked] = useState({ key: chordKey, frets: '' })
  const voicingKey = picked.key === chordKey ? picked.frets : ''

  const list = useMemo(
    () =>
      family === 'common'
        ? voicings(tunings, pc(rootNumber - capo), quality)
        : familyVoicings(family, tunings, pc(rootNumber - capo), chordIntervals),
    [family, tunings, rootNumber, capo, quality, chordIntervals],
  )
  const voicing = list.find((v) => v.frets.join(',') === voicingKey) ?? list[0]
  const chordLabel = `${say(root)}${quality}`
  // Hands-free: step through this chord's fingerings (PRD §6.5 T5).
  const stepVoicing = (by: number) => {
    if (keys || !voicing) return
    const next = list[(list.indexOf(voicing) + by + list.length) % list.length]!
    t.audition.stop()
    setPicked({ key: chordKey, frets: next.frets.join(',') })
  }
  useTheoryCameraNav({
    onNext: () => stepVoicing(1),
    onPrev: () => stepVoicing(-1),
    onTempoDelta: (delta) => setTempo((cur) => Math.max(40, Math.min(240, cur + delta))),
  })
  const toneLabels = useMemo(() => chordToneLabels(chordIntervals), [chordIntervals])
  const toneNames = useMemo(
    () => chordToneNames(root, chordIntervals).map(say),
    [root, chordIntervals, say],
  )
  const keyVoicing = useMemo(
    () => invert(chordIntervals, inversion).map((i) => keysRoot(rootNumber) + i),
    [chordIntervals, inversion, rootNumber],
  )
  const chordText = useMemo(
    () =>
      new Map(
        chordIntervals.map((i, k) => [
          pc(rootNumber + i),
          labels === 'notes' ? toneNames[k]! : toneLabels[k]!,
        ]),
      ),
    [chordIntervals, rootNumber, labels, toneNames, toneLabels],
  )
  const fitScales = useMemo(() => scalesForChord(root, chordIntervals), [root, chordIntervals])
  const arpeggio = !keys && chordView === 'arpeggio'

  const highlight: NeckHighlight[] = useMemo(() => {
    if (arpeggio) {
      const tones = pitchSet(
        rootNumber,
        [...chordText].map(([p, label]) => ({ pc: p, label })),
      )
      return allNotes(sounding, tones, FRETS)
    }
    if (!voicing) return []
    return voicing.frets.flatMap((f, i) => {
      if (f < 0) return []
      const string = i + 1
      const p = pc(open[string]! + f)
      return [{ string, fret: f, degree: chordText.get(p) ?? '?', root: p === rootNumber }]
    })
  }, [arpeggio, voicing, rootNumber, open, sounding, chordText])

  const preview = (): Preview | null => {
    if (keys) {
      const steps = chordSteps(keyVoicing, 0).map((s) => ({ ...s, ids: s.notes.map(String) }))
      return { steps, timbre: 'keys' }
    }
    if (arpeggio) {
      const gap = Math.max(0.12, 60 / tempo / 2)
      const path = arpeggioPath(sounding, new Set(chordText.keys()), rootNumber)
      const steps = path.map((p, i) => ({
        notes: [open[p.string]! + p.fret],
        at: i * gap,
        length: gap * 1.6,
        ids: [posId(p)],
      }))
      return steps.length ? { steps, timbre: 'pluck' } : null
    }
    if (!voicing) return null
    const pos = voicing.frets.flatMap((f, i) => (f < 0 ? [] : [{ string: i + 1, fret: f }]))
    const steps = chordSteps(pos.map((p) => open[p.string]! + p.fret)).map((s, i) => ({
      ...s,
      ids: [posId(pos[i]!)],
    }))
    return { steps, timbre: 'pluck' }
  }

  const plan: StudyPlan | null = (() => {
    if (!keys && !voicing) return null
    const bits = t.fileBits(tempo)
    const how = keys
      ? `piano${inversion ? ` ${INVERSION_NAMES[inversion]!.toLowerCase()}` : ''}`
      : voicing!.shape
    const title = `${chordLabel} chord · ${how}`
    bits.unshift(style)
    return { title, fileName: `${title} · ${bits.join(' ')}.atex` }
  })()

  const tex = (title: string) =>
    keys
      ? pianoChordTex({
          title,
          tempo,
          program: instrument.program,
          chords: Array.from({ length: 4 }, () => ({
            rootPc: rootNumber,
            intervals: invert(chordIntervals, inversion),
            name: chordLabel,
          })),
          style,
        })
      : chordSheetTex({
          title,
          tempo,
          tunings,
          capo,
          program: instrument.program,
          chords: Array.from({ length: 4 }, () => ({
            root: rootNumber,
            quality,
            voicing: voicing!,
            name: chordLabel,
          })),
          style,
        })

  const lowKey = 12 * Math.floor(Math.min(...keyVoicing) / 12)

  return (
    <TheoryFrame
      controls={
        <>
          <Select
            value={quality}
            onChange={(e) => {
              setQuality(e.target.value)
              setInversion(0)
            }}
            label="Chord"
          >
            {QUALITIES.map((q) => (
              <option key={q.id} value={q.id}>
                {q.label}
              </option>
            ))}
          </Select>
          {!keys && (
            <Select
              value={family}
              onChange={(e) => {
                t.audition.stop()
                setFamily(e.target.value as VoicingFamily)
              }}
              label="Voicings"
              title={familyDef.hint}
            >
              {VOICING_FAMILIES.filter((f) => families.includes(f.id)).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </Select>
          )}
        </>
      }
      actions={
        <>
          {keys && (
            <Select
              value={String(inversion)}
              onChange={(e) => setInversion(Number(e.target.value))}
              label="Inversion"
            >
              {INVERSION_NAMES.slice(0, Math.min(4, chordIntervals.length)).map((n, i) => (
                <option key={n} value={i}>
                  {n}
                </option>
              ))}
            </Select>
          )}
          <Select
            value={style}
            onChange={(e) => setStyle(e.target.value as Strum)}
            label="Playing style"
          >
            <option value="strum">Strummed</option>
            <option value="arpeggio">Arpeggiated</option>
            <option value="whole">Sustained</option>
          </Select>
          <TempoStepper tempo={tempo} setTempo={setTempo} />
          <StudyActions plan={plan} tex={tex} tags={[THEORY_TAG]} />
        </>
      }
    >
      <div className={styles.summary} aria-live="polite">
        <strong>{chordLabel}</strong>
        <span className={styles.tones}>
          {toneNames.map((n, k) => (
            <span key={n + k} className={styles.tone}>
              <b>{n}</b>
              <small>{toneLabels[k]}</small>
            </span>
          ))}
        </span>
        {keys && inversion > 0 && (
          <span className={styles.dim}>
            {INVERSION_NAMES[inversion]} · {toneNames[inversion]} in the bass
          </span>
        )}
      </div>

      <NeckStage
        highlight={highlight}
        preview={preview}
        canPlay={keys || !!voicing || chordView === 'arpeggio'}
        wholeChord={!arpeggio}
        piano={{
          low: lowKey,
          octaves: Math.max(2, Math.ceil((Math.max(...keyVoicing) + 1 - lowKey) / 12)),
          tones: chordText,
          pitches: new Set(keyVoicing),
          label: `${chordLabel} on piano`,
        }}
        toolsEnd={
          !keys && (
            <ButtonGroup
              mode="radiogroup"
              label="Chord view"
              size="small"
              value={chordView}
              onChange={setChordView}
              items={[
                { value: 'shape', label: 'Shape' },
                { value: 'arpeggio', label: 'Arpeggio' },
              ]}
            />
          )
        }
        onPickScale={(r, id) => {
          t.setRoot(r)
          t.go('scales', { scale: id })
        }}
      >
        {fitScales.length > 0 && (
          <div className={styles.bar} role="group" aria-label="Scales that fit this chord">
            <span className={styles.dim}>Plays over</span>
            {fitScales.slice(0, 8).map((s) => (
              <HardwareButton
                key={s.id}
                size="small"
                label={`${say(root)} ${plain(s.label)}`}
                title={`Show ${say(root)} ${s.label}`}
                onClick={() => t.go('scales', { scale: s.id })}
              />
            ))}
          </div>
        )}

        {!keys &&
          (list.length === 0 ? (
            <p className={tab.hint}>No fingerings found for this chord in this tuning.</p>
          ) : (
            <>
              {family !== 'common' && <p className={tab.hint}>{familyDef.hint}.</p>}
              <div className={styles.voicings} role="list" aria-label={`${chordLabel} voicings`}>
                {list.map((v) => {
                  const key = v.frets.join(',')
                  return (
                    <button
                      key={key}
                      type="button"
                      role="listitem"
                      className={`${tab.chordCard} ${styles.voicingCard}`}
                      aria-pressed={v === voicing}
                      title={`Show ${chordLabel} (${v.shape}) on the neck`}
                      aria-label={`${chordLabel}, ${v.shape}: ${v.frets.map((f) => (f < 0 ? 'x' : f)).join(' ')}`}
                      onClick={() => {
                        t.audition.stop()
                        setPicked({ key: chordKey, frets: key })
                      }}
                    >
                      <ChordDiagram frets={v.frets} width={120} />
                      <span>{v.shape}</span>
                    </button>
                  )
                })}
              </div>
            </>
          ))}
      </NeckStage>
    </TheoryFrame>
  )
}
