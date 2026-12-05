/** Quizzes in the THEORY view (issue #519): find notes on the neck, spell degrees. */
import { ButtonGroup, HardwareButton } from '@openaxe/ui'
import { useMemo, useState } from 'react'

import { FretNeck, type NeckHighlight } from '../tabs/FretboardPanel'
import {
  checkNote,
  degreeChallenge,
  emptyScore,
  noteAnswers,
  noteChallenge,
  record,
  type DegreeChallenge,
  type NoteChallenge,
} from './quiz'
import styles from './TheoryView.module.css'

type Kind = 'notes' | 'degrees'
const FRETS = 22
const rng = Math.random

export function QuizPanel({ tunings }: { tunings: readonly number[] }) {
  const [kind, setKind] = useState<Kind>('notes')
  const [score, setScore] = useState(emptyScore)
  const [note, setNote] = useState<NoteChallenge>(() => noteChallenge(tunings, rng))
  const [degree, setDegree] = useState<DegreeChallenge>(() => degreeChallenge(rng))
  // What the player answered for this question; null until they do.
  const [answered, setAnswered] = useState<{ correct: boolean; pick: string } | null>(null)

  // The tuning can change under us (instrument or capo): ask a fresh question.
  const [seenTuning, setSeenTuning] = useState(tunings)
  if (seenTuning !== tunings) {
    setSeenTuning(tunings)
    setNote(noteChallenge(tunings, rng))
    setAnswered(null)
  }

  const reveal: NeckHighlight[] = useMemo(
    () =>
      answered
        ? noteAnswers(tunings, note, FRETS).map((fret) => ({
            string: note.string,
            fret,
            degree: note.name,
            root: true,
          }))
        : [],
    [answered, tunings, note],
  )

  const answer = (correct: boolean, pick: string) => {
    if (answered) return
    setAnswered({ correct, pick })
    setScore((s) => record(s, correct))
  }
  const next = () => {
    setAnswered(null)
    if (kind === 'notes') setNote((n) => noteChallenge(tunings, rng, n))
    else setDegree(degreeChallenge(rng))
  }

  return (
    <div className={styles.quiz}>
      <div className={styles.bar}>
        <ButtonGroup
          mode="radiogroup"
          label="Quiz type"
          value={kind}
          onChange={(k) => {
            setKind(k)
            setAnswered(null)
          }}
          items={[
            { value: 'notes', label: 'Find the note' },
            { value: 'degrees', label: 'Spell the degree' },
          ]}
        />
        <span className={styles.dim} aria-live="polite">
          {score.right}/{score.total} · streak {score.streak} · best {score.best}
        </span>
        <HardwareButton size="small" label="Reset" onClick={() => setScore(emptyScore())} />
      </div>

      {kind === 'notes' ? (
        <>
          <p className={styles.question}>
            Find <strong>{note.name}</strong> on the <strong>{note.stringName}</strong> string
          </p>
          <FretNeck
            tunings={tunings}
            capo={0}
            frets={FRETS}
            cursorString={note.string}
            highlight={reveal}
            onFret={(p) => {
              if (p.string !== note.string) return
              answer(checkNote(tunings, note, p.fret), String(p.fret))
            }}
          />
        </>
      ) : (
        <>
          <p className={styles.question}>
            What is the <strong>{degree.degree}</strong> of <strong>{degree.root}</strong>?
          </p>
          <div className={styles.options} role="group" aria-label="Answers">
            {degree.options.map((o) => (
              <HardwareButton
                key={o}
                label={o}
                variant={answered && o === degree.answer ? 'accent' : 'default'}
                active={answered?.pick === o}
                onClick={() => answer(o === degree.answer, o)}
              />
            ))}
          </div>
        </>
      )}

      {answered && (
        <div className={styles.bar} role="status">
          <strong>{answered.correct ? 'Correct' : 'Not quite'}</strong>
          {!answered.correct && kind === 'degrees' && <span>It is {degree.answer}.</span>}
          {!answered.correct && kind === 'notes' && <span>The marked frets are {note.name}.</span>}
          <HardwareButton variant="accent" label="Next" onClick={next} />
        </div>
      )}
    </div>
  )
}
