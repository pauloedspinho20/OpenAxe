import { Dialog, HardwareButton } from '@openaxe/ui'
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

export function KeyboardShortcutsDialog({
  open,
  onClose,
  showMedia,
}: KeyboardShortcutsDialogProps) {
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

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="KEYBOARD SHORTCUTS"
      width="min(520px, 92vw)"
      zIndex={320}
      mobilePresentation="sheet"
    >
      <div className={styles.groups}>
        <section className={styles.group}>
          <h3 className={`label ${styles.groupTitle}`}>Global</h3>
          <dl className={styles.list}>
            {globalRows.map((row) => (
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
        </section>

        <section className={styles.group}>
          <h3 className={`label ${styles.groupTitle}`}>RIG View</h3>
          <dl className={styles.list}>
            {rigRows.map((row) => (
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
        </section>

        {showMedia && (
          <section className={styles.group}>
            <h3 className={`label ${styles.groupTitle}`}>TABS &amp; PLAYER Views</h3>
            <dl className={styles.list}>
              {mediaRows.map((row) => (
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
            <p className={styles.note}>
              While editing notation inside the Tab Editor, press{' '}
              <kbd className={styles.kbd}>?</kbd> for tab-specific editing shortcuts.
            </p>
          </section>
        )}
      </div>

      <div className={styles.footer}>
        <HardwareButton label="Done" onClick={onClose} />
      </div>
    </Dialog>
  )
}
