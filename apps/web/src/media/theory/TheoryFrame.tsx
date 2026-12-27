/**
 * The THEORY layout every mode shares (issue #522): a toolbar (library
 * toggle, mode, note names, the selects modes share, the controls toggle),
 * the stage, and the controls sidebar on the right (key, the mode's own
 * settings, capo, then its actions), docked when wide and a drawer when narrow. Plus the pieces several modes reuse: Play,
 * Copy link, the Degrees/Notes toggle and the Study-in-tabs actions.
 */
import { ButtonGroup, Drawer, HardwareButton, PlayIcon, Select, Stepper } from '@openaxe/ui'
import { useState, type ReactNode } from 'react'

import { STATUSES } from '../library'
import type { LearnStatus } from '../mediaDb'
import { useMediaStore } from '../mediaStore'
import { tuningLabel } from '../tabs/scoreOps'
import { LibraryIcon, SidebarIcon } from '../tabs/tabIcons'
import { useNarrowViewport } from '../useMediaQuery'
import { ROOT_NAMES, SPELLINGS } from './pitch'
import { theoryLink } from './shareLink'
import { useTheory } from './theoryContext'
import { CHOICES, NECK_RANGES, type Mode, type NeckRangeId, type StudyPlan } from './theoryShared'
import styles from './TheoryView.module.css'
import { useStored } from './useStored'

/** Same breakpoint the media workspace uses to turn the library into a drawer. */
const NARROW = '(max-width: 920px)'

export function ModeTabs() {
  const { mode, switchMode } = useTheory()
  return (
    <ButtonGroup
      mode="radiogroup"
      label="Theory mode"
      size="medium"
      uppercase
      value={mode}
      onChange={(m: Mode) => switchMode(m)}
      items={[
        { value: 'scales', label: 'Scales' },
        { value: 'chords', label: 'Chords' },
        { value: 'circle', label: 'Circle' },
        { value: 'progressions', label: 'Progressions' },
        { value: 'sheet', label: 'Sheet' },
        { value: 'ear', label: 'Ear' },
      ]}
    />
  )
}

/** The twelve keys. `asKey` names them as keys (Progressions) rather than roots. */
export function RootPicker({ asKey = false }: { asKey?: boolean }) {
  const { root, setRoot, audition, say } = useTheory()
  return (
    <div className={styles.roots} role="group" aria-label={asKey ? 'Key' : 'Root note'}>
      {ROOT_NAMES.map((r) => (
        <HardwareButton
          key={r}
          size="small"
          label={say(r)}
          active={r === root}
          tone="led-on"
          title={asKey ? `Key of ${say(r)}` : `Root ${say(r)}`}
          onClick={() => {
            audition.stop()
            setRoot(r)
          }}
        />
      ))}
    </div>
  )
}

/** Modes whose note names follow the Note names preference. */
const SPELLED: readonly Mode[] = ['scales', 'chords', 'circle', 'progressions']

const MODE_GROUP_TITLE: Record<Mode, string> = {
  scales: 'Key & Scale',
  chords: 'Root & Chord',
  circle: 'Key',
  progressions: 'Key & Progression',
  sheet: 'Sheet',
  ear: 'Ear Trainer',
}

/**
 * The selects several modes share, in the right Controls sidebar: instrument,
 * its tuning, and (for the neck modes) which frets are drawn.
 */
export function SharedSelects({ instrument }: { instrument: boolean }) {
  const t = useTheory()
  if (!instrument) return null
  const neck = !t.keys && (t.mode === 'scales' || t.mode === 'chords')
  return (
    <>
      <Select
        value={t.instrumentId}
        onChange={(e) => {
          t.audition.stop()
          t.chooseInstrument(e.target.value)
        }}
        label="Instrument"
        aria-label="Instrument"
        title="Instrument"
      >
        {CHOICES.map((i) => (
          <option key={i.id} value={i.id}>
            {i.label}
          </option>
        ))}
      </Select>
      {!t.keys && (
        <Select
          value={t.tuningKey || t.defaultPreset}
          onChange={(e) => t.setTuningKey(e.target.value)}
          aria-label="Tuning"
          label="Tuning"
          title="Tuning"
        >
          {t.tuningGroups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.options.map((o) => (
                <option key={o.preset.name} value={o.preset.name}>
                  {o.label} ({tuningLabel(o.preset.tunings)})
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      )}
      {neck && (
        <Select
          value={t.neckRange}
          onChange={(e) => t.setNeckRange(e.target.value as NeckRangeId)}
          label="Frets shown"
          aria-label="Frets shown"
          title="Frets shown"
        >
          {NECK_RANGES.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </Select>
      )}
    </>
  )
}

/** The rest of a fretted instrument's setup, in the sidebar: capo and a mirrored neck. */
export function NeckControls({ instrument }: { instrument: boolean }) {
  const t = useTheory()
  if (!instrument || t.keys) return null
  return (
    <div className={styles.sideRow}>
      <Stepper
        label="Capo"
        value={t.capo === 0 ? 'No capo' : `Capo ${t.capo}`}
        onDecrement={() => t.setCapo((c) => Math.max(0, c - 1))}
        onIncrement={() => t.setCapo((c) => Math.min(9, c + 1))}
        decrementLabel="Capo down"
        incrementLabel="Capo up"
        decrementDisabled={t.capo === 0}
        incrementDisabled={t.capo === 9}
      />
      {(t.mode === 'scales' || t.mode === 'chords') && (
        <HardwareButton
          size="small"
          label="Left-handed"
          active={t.leftHanded}
          ariaLabel="Left-handed neck"
          title="Mirror the neck: the nut on the right"
          onClick={() => t.setLeftHanded((v) => !v)}
        />
      )}
    </div>
  )
}

interface FrameProps {
  /** The mode's own settings, under the key. */
  controls?: ReactNode
  /** Hide the key buttons (the Sheet's twelve-keys layout). */
  noRoots?: boolean
  /** Name the key buttons as keys. */
  asKey?: boolean
  /** Show instrument / tuning / capo (all but Progressions). */
  instrument?: boolean
  /** The second column: tempo, generate, print... */
  actions?: ReactNode
  /** The stage. */
  children: ReactNode
}

export function TheoryFrame({
  controls,
  noRoots = false,
  asKey = false,
  instrument = true,
  actions,
  children,
}: FrameProps) {
  const t = useTheory()
  const narrow = useNarrowViewport(NARROW)
  // Docked on wide screens (remembered); a drawer on narrow ones, closed until asked for.
  const [dockOpen, setDockOpen] = useStored<boolean>('controlsOpen', true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const open = narrow ? drawerOpen : dockOpen
  const setOpen = narrow ? setDrawerOpen : setDockOpen
  const hasSide = !noRoots || !!controls || !!actions || instrument
  const docked = hasSide && open && !narrow

  return (
    <div className={styles.theory} data-tour="theory-view">
      <header className={styles.topbar} role="toolbar" aria-label="Theory toolbar">
        <div className={styles.toolLead}>
          {t.toggleLibrary && (
            <HardwareButton
              size="small"
              label="Library"
              ariaLabel={t.libraryOpen ? 'Hide library' : 'Show library'}
              title={t.libraryOpen ? 'Hide the library' : 'Show the library'}
              hideLabelBelow="md"
              icon={<LibraryIcon size={15} />}
              active={t.libraryOpen}
              onClick={t.toggleLibrary}
            />
          )}
        </div>
        <div className={styles.modeScroll} data-tour="theory-modes">
          <ModeTabs />
        </div>
        <div className={styles.toolExtras}>{SPELLED.includes(t.mode) && <SpellingToggle />}</div>
        <div className={styles.toolTail}>
          {hasSide && (
            <HardwareButton
              size="small"
              label="Controls"
              ariaLabel={open ? 'Hide theory controls' : 'Show theory controls'}
              title={open ? 'Hide the controls' : 'Show the controls'}
              hideLabelBelow="md"
              icon={
                <span className={styles.flipIcon}>
                  <SidebarIcon size={15} />
                </span>
              }
              active={open}
              ariaControls="theory-controls"
              ariaExpanded={open}
              onClick={() => setOpen((v) => !v)}
            />
          )}
        </div>
      </header>
      <div
        className={`${styles.body} ${t.libraryDocked ? styles.bodyLibrary : ''} ${docked ? styles.bodyDocked : ''}`}
      >
        {t.librarySidebar &&
          (t.libraryDocked ? (
            <div className={styles.libraryDock} data-tour="media-library">
              {t.librarySidebar}
            </div>
          ) : (
            <div data-tour="media-library" style={{ display: 'contents' }}>
              {t.librarySidebar}
            </div>
          ))}
        <section className={styles.stage} aria-label="Theory" data-tour="theory-stage">
          {children}
        </section>
        {hasSide && open && (
          <Drawer
            open
            side="right"
            overlay={narrow}
            showHeader={narrow}
            title="Theory controls"
            icon={<SidebarIcon size={15} />}
            width="min(340px, 90vw)"
            className={narrow ? undefined : styles.dock}
            onClose={() => setOpen(false)}
          >
            <div
              id="theory-controls"
              data-tour="theory-controls"
              className={`${styles.controls} ${narrow ? styles.controlsInDrawer : ''}`}
            >
              {(!noRoots || controls) && (
                <div className={styles.controlCol}>
                  <p className={`label ${styles.groupTitle}`}>{MODE_GROUP_TITLE[t.mode]}</p>
                  {!noRoots && <RootPicker asKey={asKey} />}
                  {controls}
                </div>
              )}
              {instrument && (
                <div className={styles.controlCol} data-tour="theory-instrument">
                  <p className={`label ${styles.groupTitle}`}>Instrument</p>
                  <SharedSelects instrument={instrument} />
                  <NeckControls instrument={instrument} />
                </div>
              )}
              {actions && (
                <div className={styles.controlCol}>
                  <p className={`label ${styles.groupTitle}`}>Create Tab</p>
                  {actions}
                </div>
              )}
            </div>
          </Drawer>
        )}
      </div>
    </div>
  )
}

export function PlayButton({
  canPlay,
  onPlay,
  label = 'Play',
  title = 'Hear it (click a fret or key to hear one note)',
}: {
  canPlay: boolean
  onPlay: () => void
  label?: string
  title?: string
}) {
  const { audition } = useTheory()
  return (
    <HardwareButton
      label={audition.playing ? 'Stop' : label}
      active={audition.playing}
      icon={<PlayIcon />}
      iconOnly
      tone="led-on"
      disabled={!canPlay}
      title={title}
      onClick={() => (audition.playing ? audition.stop() : onPlay())}
    />
  )
}

export function CopyLinkButton() {
  const { setError } = useTheory()
  const [copied, setCopied] = useState(false)
  return (
    <HardwareButton
      size="small"
      label={copied ? 'Link copied' : 'Copy link'}
      title="Copy a link that opens THEORY with these settings"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(theoryLink())
          .then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1500)
          })
          .catch(() => setError('Could not copy the link'))
      }}
    />
  )
}

/** Spell notes by key, or always with sharps or flats. */
export function SpellingToggle() {
  const { spelling, setSpelling } = useTheory()
  return (
    <ButtonGroup
      mode="radiogroup"
      label="Note names"
      size="small"
      value={spelling}
      onChange={setSpelling}
      items={SPELLINGS.map((s) => ({
        value: s.id,
        label: s.label,
        title: s.title,
        ariaLabel: s.name,
      }))}
    />
  )
}

export function LabelsToggle() {
  const { labels, setLabels } = useTheory()
  return (
    <ButtonGroup
      mode="radiogroup"
      label="Labels"
      size="small"
      value={labels}
      onChange={setLabels}
      items={[
        { value: 'degrees', label: 'Degrees' },
        { value: 'notes', label: 'Notes' },
      ]}
    />
  )
}

export function TempoStepper({
  tempo,
  setTempo,
  max = 240,
}: {
  tempo: number
  setTempo: (fn: (t: number) => number) => void
  max?: number
}) {
  return (
    <div className={styles.sideRow}>
      <Stepper
        label="Tempo"
        value={`${tempo} bpm`}
        onDecrement={() => setTempo((t) => Math.max(40, t - 5))}
        onIncrement={() => setTempo((t) => Math.min(max, t + 5))}
        decrementLabel="Slower"
        incrementLabel="Faster"
        decrementDisabled={tempo <= 40}
        incrementDisabled={tempo >= max}
      />
    </div>
  )
}

/**
 * The learning status of the exercise (once it is in the library), the
 * Study / Generate button and any error.
 */
export function StudyActions({
  plan,
  tex,
  tags,
  generateLabel,
}: {
  plan: StudyPlan | null
  tex: (title: string) => string
  tags?: readonly string[]
  /** Overrides "Study in tabs" / "Open in tabs" (e.g. "Generate backing track"). */
  generateLabel?: string
}) {
  const { busy, error, keys, study } = useTheory()
  const items = useMediaStore((st) => st.items)
  const existing = plan ? items.find((i) => i.fileName === plan.fileName) : undefined
  return (
    <>
      {existing && (
        <Select
          value={existing.status ?? ''}
          onChange={(e) =>
            void useMediaStore.getState().updateItem(existing.id, {
              status: (e.target.value || null) as LearnStatus | null,
            })
          }
          label="Learning status"
          title="Track how well you know this exercise (also filters the library)"
        >
          <option value="">Not tracked</option>
          {STATUSES.map((st) => (
            <option key={st.id} value={st.id}>
              {st.label}
            </option>
          ))}
        </Select>
      )}
      <HardwareButton
        variant="accent"
        label={busy ? 'Creating' : (generateLabel ?? (existing ? 'Open in tabs' : 'Study in tabs'))}
        disabled={busy || !plan}
        title={
          keys
            ? 'Write this as a score, open it in the Tabs view to play, loop and practise'
            : 'Write this as a tab, open it in the Tabs view to play, loop and practise'
        }
        onClick={() => plan && study(plan, tex, tags)}
      />
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </>
  )
}
