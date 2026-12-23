import { useState } from 'react'
import { Dialog, HardwareButton, InputField } from '@openaxe/ui'
import { APP_VIEWS } from '../../../appViews'
import { getShellKind } from '../../../native/openaxe'
import { SHORTCUTS, shortcutKeys, type Shortcut } from '../../../shortcuts/shortcuts'
import styles from './KeyboardShortcutsDialog.module.css'

export interface KeyboardShortcutsDialogProps {
  open: boolean
  onClose: () => void
  showMedia: boolean
}

interface ShortcutRow {
  keys: string[]
  description: string
}

function rowsFor(scope: Shortcut['scope']): ShortcutRow[] {
  const isPlugin = getShellKind() === 'plugin'
  return SHORTCUTS.filter((s) => s.scope === scope && !(isPlugin && s.notInPlugin)).map((s) => ({
    keys: shortcutKeys(s),
    description: s.description,
  }))
}

interface ShortcutGroup {
  title: string
  rows: ShortcutRow[]
  isMedia?: boolean
}

/**
 * The rows that match a search. One character finds the shortcuts on that key; anything
 * else, or a character no shortcut uses, has to be in the row's text, keys or group title,
 * each word anywhere ("shift c", "tuner").
 */
function searchGroups(groups: ShortcutGroup[], query: string): ShortcutGroup[] {
  const text = query.trim().toLowerCase()
  if (!text) return groups
  const keep = (matches: (row: ShortcutRow, group: ShortcutGroup) => boolean) =>
    groups
      .map((group) => ({ ...group, rows: group.rows.filter((row) => matches(row, group)) }))
      .filter((group) => group.rows.length > 0)

  if (text.length === 1) {
    const onKey = keep((row) => row.keys.some((key) => key.toLowerCase() === text))
    if (onKey.length > 0) return onKey
  }
  const words = text.split(/[\s+]+/).filter(Boolean)
  return keep((row, group) => {
    const all = [...row.keys, row.description, group.title].join(' ').toLowerCase()
    return words.every((word) => all.includes(word))
  })
}

/** Inside the dialog, so that a search is gone when it closes. */
function ShortcutList({ showMedia }: { showMedia: boolean }) {
  const [query, setQuery] = useState('')
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
  const viewCount = APP_VIEWS.filter((v) => v.available()).length
  const mod = isMac ? '⌘' : 'Ctrl'

  const globalRows: ShortcutRow[] = [
    { keys: [`${mod}Z`], description: 'Undo active view change' },
    { keys: [isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z', 'Ctrl+Y'], description: 'Redo active view change' },
    ...rowsFor('global'),
    { keys: ['Shift', '1', '–', String(viewCount)], description: 'Switch view' },
    ...(getShellKind() === 'plugin'
      ? []
      : [
          { keys: ['Enter'], description: 'Start screen: power on' },
          { keys: ['Shift', 'Enter'], description: 'Start screen: power on muted' },
        ]),
    { keys: ['?'], description: 'Open Help & Tours menu' },
    { keys: ['Esc'], description: 'Close active tour or dialog' },
  ]

  const rigRows: ShortcutRow[] = [
    { keys: ['1', '–', '8'], description: 'Switch scene of the current preset' },
    ...rowsFor('rig'),
    { keys: ['Arrow keys'], description: 'Move selected block across grid cells' },
  ]

  const mediaRows: ShortcutRow[] = [
    { keys: ['Space'], description: 'Play / Pause track' },
    { keys: ['Home'], description: 'Jump to start (or loop start)' },
    { keys: ['←', '→'], description: 'Skip back / forward 5s (Shift: 15s)' },
    { keys: ['[', ']'], description: 'Set A-B loop start / end at playhead' },
    { keys: ['L'], description: 'Toggle A-B loop' },
    { keys: ['−', '+'], description: 'Adjust playback speed (±5%)' },
  ]

  const groups: ShortcutGroup[] = [
    { title: 'Global', rows: globalRows },
    { title: 'RIG View', rows: rigRows },
    ...(showMedia ? [{ title: 'TABS & PLAYER Views', rows: mediaRows, isMedia: true }] : []),
  ]
  const found = searchGroups(groups, query)
  // A phone would open its on-screen keyboard over the list.
  const hasMouse = window.matchMedia?.('(pointer: fine)').matches ?? false

  return (
    <div className={styles.groups}>
      <div className={styles.search}>
        <InputField
          type="search"
          placeholder="Search by action or key"
          aria-label="Search shortcuts"
          autoFocus={hasMouse}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {found.map((group) => (
        <section key={group.title} className={styles.group}>
          <h3 className={`label ${styles.groupTitle}`}>{group.title}</h3>
          <dl className={styles.list}>
            {group.rows.map((row) => (
              <div key={row.description} className={styles.row}>
                <dt className={styles.keys}>
                  {row.keys.map((k, idx) => (
                    <kbd key={`${k}-${idx}`} className={styles.kbd}>
                      {k}
                    </kbd>
                  ))}
                </dt>
                <dd className={styles.desc}>{row.description}</dd>
              </div>
            ))}
          </dl>
          {group.isMedia && (
            <p className={styles.note}>
              While editing notation inside the Tab Editor, press{' '}
              <kbd className={styles.kbd}>?</kbd> for tab-specific editing shortcuts.
            </p>
          )}
        </section>
      ))}
      {found.length === 0 && (
        <p className={styles.note} role="status">
          No shortcuts match "{query.trim()}".
        </p>
      )}
    </div>
  )
}

export function KeyboardShortcutsDialog({
  open,
  onClose,
  showMedia,
}: KeyboardShortcutsDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="KEYBOARD SHORTCUTS"
      width="min(520px, 92vw)"
      zIndex={320}
      mobilePresentation="sheet"
    >
      <ShortcutList showMedia={showMedia} />
      <div className={styles.footer}>
        <HardwareButton label="Done" onClick={onClose} />
      </div>
    </Dialog>
  )
}
