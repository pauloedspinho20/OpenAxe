/**
 * Build a chord chart by clicking (issue #522): the key's chords as Roman
 * numerals, plus sections, repeats and endings. Every click edits the chart
 * text, so the textarea stays the one source of truth and can still be typed.
 */
import { ButtonGroup, HardwareButton } from '@openaxe/ui'
import { useMemo, useState } from 'react'

import tab from '../tabs/TabWorkspace.module.css'
import { addChord, addMark, nextSection, removeLast, type ChartMark } from './chart'
import { paletteChords, type KeyChord } from './harmony'
import styles from './TheoryView.module.css'
import { useStored } from './useStored'

interface Props {
  /** The Key picked in the side bar. */
  rootName: string
  /** Display spelling (sharps / flats preference); identity when absent. */
  say?: (name: string) => string
  chart: string
  onChange: (next: string) => void
  /** Sound a chord when it is clicked. */
  onHear: (chord: KeyChord) => void
}

export function ChartBuilder({ rootName, say = (n) => n, chart, onChange, onHear }: Props) {
  const [minor, setMinor] = useStored<boolean>('builderMinor', false)
  const [sevenths, setSevenths] = useStored<boolean>('builderSevenths', true)
  const [sameBar, setSameBar] = useState(false)
  const chords = useMemo(
    () => paletteChords(rootName, minor, sevenths),
    [rootName, minor, sevenths],
  )
  const mark = (m: ChartMark) => onChange(addMark(chart, m))
  const keyName = `${say(rootName)} ${minor ? 'minor' : 'major'}`

  return (
    <div className={styles.builder} role="group" aria-label="Build the chart by clicking">
      <div className={styles.toolbar}>
        <ButtonGroup
          mode="radiogroup"
          label="Key quality"
          value={minor ? 'minor' : 'major'}
          onChange={(v) => setMinor(v === 'minor')}
          items={[
            { value: 'major', label: 'Major' },
            { value: 'minor', label: 'Minor' },
          ]}
        />
        <ButtonGroup
          mode="radiogroup"
          label="Chord size"
          value={sevenths ? '7ths' : 'triads'}
          onChange={(v) => setSevenths(v === '7ths')}
          items={[
            { value: 'triads', label: 'Triads' },
            { value: '7ths', label: '7ths' },
          ]}
        />
        <HardwareButton
          size="small"
          label="Same bar"
          active={sameBar}
          title="Add the next chords to the last bar (up to 4) instead of a new bar each"
          onClick={() => setSameBar((v) => !v)}
        />
      </div>
      <div className={styles.palette} role="list" aria-label={`Chords in ${keyName}`}>
        {chords.map((c) => (
          <button
            key={c.roman}
            type="button"
            role="listitem"
            className={`${tab.chordCard} ${styles.paletteChord}`}
            title={`Add ${say(c.name)} (${c.roman} in ${keyName})`}
            aria-label={`Add ${say(c.name)}, ${c.roman}`}
            onClick={() => {
              onChange(addChord(chart, say(c.name), sameBar))
              onHear(c)
            }}
          >
            <span className={styles.roman}>{c.roman}</span>
            <strong>{say(c.name)}</strong>
          </button>
        ))}
      </div>
      <div className={styles.toolbar} role="group" aria-label="Form">
        <HardwareButton
          size="small"
          label={`Section ${nextSection(chart)}`}
          title="Start a new section (A, B, C) at the next bar"
          onClick={() => mark('section')}
        />
        <HardwareButton
          size="small"
          label="Start repeat"
          title="The repeat starts at the next bar"
          onClick={() => mark('repeat-start')}
        />
        <HardwareButton
          size="small"
          label="End repeat"
          title="The repeat ends after the last bar"
          disabled={!chart.trim()}
          onClick={() => mark('repeat-end')}
        />
        <HardwareButton
          size="small"
          label="1st ending"
          title="Bars from the next one to the end of the repeat play the first time only"
          onClick={() => mark('ending-1')}
        />
        <HardwareButton
          size="small"
          label="2nd ending"
          title="Close the repeat; the next bars play the second time through"
          disabled={!chart.trim()}
          onClick={() => mark('ending-2')}
        />
        <HardwareButton
          size="small"
          label="Undo"
          title="Remove the last chord or mark"
          disabled={!chart.trim()}
          onClick={() => onChange(removeLast(chart))}
        />
        <HardwareButton
          size="small"
          label="Clear"
          disabled={!chart.trim()}
          onClick={() => onChange('')}
        />
      </div>
    </div>
  )
}
