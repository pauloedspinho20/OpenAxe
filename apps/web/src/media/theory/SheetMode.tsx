/**
 * THEORY → Sheet: one printable reference page, a whole chord or scale family
 * in one key, or one chord or scale in all twelve keys.
 */
import { HardwareButton, Select } from '@openaxe/ui'
import { useRef, useState } from 'react'

import { tuningLabel } from '../tabs/scoreOps'
import {
  buildSheet,
  familyById,
  memberLabel,
  SHEET_FAMILIES,
  sheetFileName,
  sheetHtml,
} from './sheet'
import { TheoryFrame } from './TheoryFrame'
import { useTheory } from './theoryContext'
import styles from './TheoryView.module.css'
import { useStored } from './useStored'

export function SheetMode() {
  const { root, keys, sounding, capo, tunings } = useTheory()
  const [familyId, setFamilyId] = useStored('family', 'sevenths', (v) => !!familyById(v))
  const [sheetLayout, setSheetLayout] = useStored<'family' | 'keys'>('sheetLayout', 'family')
  const [sheetMember, setSheetMember] = useState('')
  const sheetFrame = useRef<HTMLIFrameElement>(null)

  const family = familyById(familyId)!
  const member = family.members.includes(sheetMember) ? sheetMember : family.members[0]!
  const sheet = buildSheet({
    familyId,
    root,
    tunings: [...sounding],
    capo,
    tuningLabel: tuningLabel([...tunings]),
    display: keys ? 'piano' : 'guitar',
    member: sheetLayout === 'keys' ? member : undefined,
  })
  const sheetDoc = sheet ? sheetHtml(sheet) : ''

  const printSheet = () => {
    const w = sheetFrame.current?.contentWindow
    w?.focus()
    w?.print()
  }
  const downloadSheet = () => {
    if (!sheet) return
    const url = URL.createObjectURL(new Blob([sheetDoc], { type: 'text/html' }))
    const a = document.createElement('a')
    a.href = url
    a.download = sheetFileName(sheet)
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <TheoryFrame
      noRoots={sheetLayout === 'keys'}
      controls={
        <>
          <Select
            value={sheetLayout}
            onChange={(e) => setSheetLayout(e.target.value as 'family' | 'keys')}
            label="Layout"
          >
            <option value="family">Whole family in one key</option>
            <option value="keys">One chord or scale in all 12 keys</option>
          </Select>
          <Select value={familyId} onChange={(e) => setFamilyId(e.target.value)} label="Family">
            {(['chords', 'scales'] as const).map((kind) => (
              <optgroup key={kind} label={kind === 'chords' ? 'Chords' : 'Scales'}>
                {SHEET_FAMILIES.filter((f) => f.kind === kind).map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label.replace(/^\w+: /, '').replace(/^./, (c) => c.toUpperCase())}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
          {sheetLayout === 'keys' && (
            <Select
              value={member}
              onChange={(e) => setSheetMember(e.target.value)}
              label={family.kind === 'chords' ? 'Chord' : 'Scale'}
            >
              {family.members.map((m) => (
                <option key={m} value={m}>
                  {memberLabel(family.kind, m)}
                </option>
              ))}
            </Select>
          )}
        </>
      }
      actions={
        <>
          <HardwareButton
            variant="accent"
            label="Print"
            disabled={!sheet}
            title="Print this page, or save it as PDF from the print dialog"
            onClick={printSheet}
          />
          <HardwareButton
            label="Download"
            disabled={!sheet}
            title="Save this page as a standalone HTML file"
            onClick={downloadSheet}
          />
        </>
      }
    >
      <div className={styles.summary} aria-live="polite">
        {sheet && (
          <>
            <strong>{sheet.title}</strong>
            <span className={styles.dim}>
              {sheet.cells.length} {family.kind === 'chords' ? 'chords' : 'scales'} ·{' '}
              {keys ? 'piano' : 'guitar'}
            </span>
          </>
        )}
      </div>
      <iframe
        ref={sheetFrame}
        className={styles.sheetFrame}
        title="Reference sheet preview"
        srcDoc={sheetDoc}
      />
    </TheoryFrame>
  )
}
