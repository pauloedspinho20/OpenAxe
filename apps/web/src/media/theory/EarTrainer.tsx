/**
 * THEORY → Ear (issue #522): hear an interval or a chord, pick its name,
 * keep a running score. Uses the same audio preview as the rest of THEORY.
 */
import { ButtonGroup, HardwareButton } from '@openaxe/ui'
import { useState } from 'react'

import { audition, stopAudition } from './audition'
import { earQuestion, type EarKind, type EarQuestion } from './ear'
import styles from './TheoryView.module.css'

export function EarTrainer({ rand = Math.random }: { rand?: (() => number) | undefined }) {
  const [kind, setKind] = useState<EarKind>('intervals')
  const [question, setQuestion] = useState<EarQuestion | null>(null)
  const [guess, setGuess] = useState<string | null>(null)
  const [score, setScore] = useState({ right: 0, asked: 0 })

  const ask = (k: EarKind = kind) => {
    const q = earQuestion(k, rand)
    setQuestion(q)
    setGuess(null)
    audition(q.steps, 'keys')
  }
  const answer = (choice: string) => {
    if (!question || guess) return
    setGuess(choice)
    setScore((s) => ({ right: s.right + (choice === question.answer ? 1 : 0), asked: s.asked + 1 }))
  }

  return (
    <section className={styles.ear} aria-label="Ear training">
      <div className={styles.toolbar}>
        <ButtonGroup
          mode="radiogroup"
          label="Ear training type"
          size="small"
          value={kind}
          onChange={(k) => {
            stopAudition()
            setKind(k)
            setQuestion(null)
            setGuess(null)
          }}
          items={[
            { value: 'intervals', label: 'Intervals' },
            { value: 'chords', label: 'Chords' },
          ]}
        />
        <HardwareButton
          size="small"
          label={question && !guess ? 'Replay' : question ? 'Next' : 'Start'}
          onClick={() => (question && !guess ? audition(question.steps, 'keys') : ask())}
        />
        <span className={styles.hint} aria-label="Score">
          {score.right} / {score.asked}
        </span>
      </div>
      {question ? (
        <>
          <p className={styles.hint}>
            {kind === 'intervals'
              ? 'Two notes, then together. Which interval?'
              : 'Up the chord, then together. Which chord?'}
          </p>
          <div className={styles.fits} role="group" aria-label="Answers">
            {question.choices.map((c) => (
              <HardwareButton
                key={c}
                size="small"
                label={c}
                active={guess !== null && c === question.answer}
                disabled={guess !== null && c !== question.answer && c !== guess}
                onClick={() => answer(c)}
              />
            ))}
          </div>
          {guess && (
            <p role="status">
              {guess === question.answer ? 'Right: ' : `Not quite (${guess}). It was `}
              <strong>{question.answer}</strong>.
            </p>
          )}
        </>
      ) : (
        <p className={styles.hint}>Press Start, listen, and pick what you hear.</p>
      )}
    </section>
  )
}
