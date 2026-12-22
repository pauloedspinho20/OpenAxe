import { useEffect, useState } from 'react'
import { Dialog, HardwareButton } from '@openaxe/ui'
import {
  loadChannelReport,
  loadMoveReport,
  markChannelReportSeen,
  markMoveReportSeen,
} from '../../../presets/move/movePresets'
import type { AddedReport, ChannelReport, SplitReport } from '../../../presets/move/planChannels'
import type { LostKnob, MovedScene, MoveReport } from '../../../presets/move/planMove'
import { PRESET_SLOT_COUNT } from '../../../presets/presetBank'
import styles from './MoveReport.module.css'

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function sceneTitle(scene: MovedScene): string {
  return scene.name ? `Scene ${scene.index + 1}, ${scene.name}` : `Scene ${scene.index + 1}`
}

/** "1 to 8", or "1, 4" when there are gaps. */
function listPlaces(places: number[]): string {
  const [first, last] = [places[0]!, places.at(-1)!]
  const run = places.length > 2 && last - first === places.length - 1
  return run ? `${first} to ${last}` : places.join(', ')
}

function SceneMove({ scene }: { scene: MovedScene }) {
  const places = [...new Set(scene.slots.map((s) => s.place + 1))].sort((a, b) => a - b)
  return (
    <details className={styles.scene}>
      <summary>
        {sceneTitle(scene)}:{' '}
        {places.length === 1
          ? `now preset ${places[0]}`
          : `split into ${count(places.length, 'preset')} (${listPlaces(places)})`}
      </summary>
      <ul className={styles.list}>
        {scene.slots.map((s) => (
          <li key={s.slot}>
            Slot {s.slot + 1}, {s.name}: preset {s.place + 1} ({s.presetName}), scene {s.scene + 1}
          </li>
        ))}
      </ul>
    </details>
  )
}

const KIND_NAMES: Partial<Record<AddedReport['kind'], string>> = {
  amp: 'amp',
  'amp-cab': 'amp and cab',
  pedal: 'pedal',
  outboard: 'outboard',
  space: 'space',
  cab: 'cab',
}

const listNumbers = (zeroBased: readonly number[]) => zeroBased.map((n) => n + 1).join(', ')
const inScenes = (scenes: readonly number[]) =>
  `${scenes.length === 1 ? 'scene' : 'scenes'} ${listNumbers(scenes)}`

/** Presets that needed more than the four channels of a block. */
function MoreThanFour({
  added,
  split,
}: {
  added: readonly AddedReport[]
  split: readonly SplitReport[]
}) {
  return (
    <>
      {split.length > 0 && (
        <section className={styles.section}>
          <h3 className={styles.heading}>Presets that became two</h3>
          <p className={styles.text}>
            A block in these needed more than 4 settings, and there was no room for a second one.
            Their last scenes are in a new preset, with the same scene numbers.
          </p>
          <ul className={styles.list}>
            {split.map((s, i) => (
              <li key={i}>
                {s.presetName}: {inScenes(s.scenes)} {s.scenes.length === 1 ? 'is' : 'are'} now in{' '}
                {s.secondPlace === null || s.secondPlace >= PRESET_SLOT_COUNT
                  ? `${s.secondName}, under Unplaced`
                  : `preset ${s.secondPlace + 1} (${s.secondName})`}
              </li>
            ))}
          </ul>
        </section>
      )}
      {added.length > 0 && (
        <section className={styles.section}>
          <h3 className={styles.heading}>Blocks that were added</h3>
          <p className={styles.text}>
            A block has 4 channels. These needed more settings, so there is another next to them
            now, and each scene switches on one.
          </p>
          <ul className={styles.list}>
            {added.map((a, i) => (
              <li key={i}>
                {a.presetName}: another {KIND_NAMES[a.kind] ?? a.kind}, for {inScenes(a.scenes)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function LostKnobs({ knobs }: { knobs: readonly LostKnob[] }) {
  if (knobs.length === 0) return null
  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Knob mappings to set again</h3>
      <ul className={styles.list}>
        {knobs.map((k, i) => (
          <li key={i}>
            {k.knob} in {k.presetName}
            {k.scenes && `, ${inScenes(k.scenes)}`}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** What giving presets with eight scenes channels did (issue #732). */
export function ChannelReportDialog({
  report,
  onClose,
}: {
  report: ChannelReport | null
  onClose: () => void
}) {
  if (!report) return null
  return (
    <Dialog
      open
      onClose={onClose}
      title="Your presets have channels"
      width="min(600px, 94vw)"
      zIndex={120}
      mobilePresentation="sheet"
    >
      <div className={styles.body}>
        <p className={styles.text}>
          Amp, pedal and cab blocks now have 4 channels, each with its own model and knobs, and a
          scene chooses one. {count(report.presets, 'preset')}{' '}
          {report.presets === 1 ? 'was' : 'were'} converted and{' '}
          {report.presets === 1 ? 'sounds' : 'sound'} the same. The old ones are kept, and you can
          export or restore them in Settings, under Storage.
        </p>
        <MoreThanFour added={report.added} split={report.split} />
        {report.presetMappings.length > 0 && (
          <section className={styles.section}>
            <h3 className={styles.heading}>MIDI mappings changed</h3>
            <ul className={styles.list}>
              {report.presetMappings.map((m, i) => (
                <li key={i}>
                  Preset {m.from + 1}:{' '}
                  {m.to === null
                    ? 'it no longer fits in the list, so the mapping was removed'
                    : `now chooses preset ${m.to + 1}, where that preset is now`}
                </li>
              ))}
            </ul>
          </section>
        )}
        <LostKnobs knobs={report.lostKnobs} />
        {report.songs.length > 0 && (
          <section className={styles.section}>
            <h3 className={styles.heading}>Songs</h3>
            <p className={styles.text}>
              These songs now link to the new presets: {report.songs.join(', ')}.
            </p>
          </section>
        )}
        {report.unreadable.length > 0 && (
          <p className={styles.text}>
            These presets are damaged and were left as they are: {report.unreadable.join(', ')}.
          </p>
        )}
        <div className={styles.actions}>
          <HardwareButton label="Done" onClick={onClose} />
        </div>
      </div>
    </Dialog>
  )
}

/** What the move to presets with eight scenes did (issue #713). */
export function MoveReportDialog({
  report,
  onClose,
}: {
  report: MoveReport | null
  onClose: () => void
}) {
  if (!report) return null
  const isSplit = (s: MovedScene) => new Set(s.slots.map((slot) => slot.place)).size > 1
  const split = report.scenes.filter(isSplit)
  const whole = report.scenes.filter((s) => !isSplit(s))
  return (
    <Dialog
      open
      onClose={onClose}
      title="Your presets have moved"
      width="min(600px, 94vw)"
      zIndex={120}
      mobilePresentation="sheet"
    >
      <div className={styles.body}>
        <p className={styles.text}>
          A preset now holds 8 scenes: 8 sounds on the same blocks. Your{' '}
          {count(report.presetsBefore, 'preset')} became {count(report.presetsAfter, 'preset')} that
          sound the same. The old ones are kept, and you can export or restore them in Settings,
          under Storage.
        </p>

        {split.length > 0 && (
          <section className={styles.section}>
            <h3 className={styles.heading}>Check your footswitches</h3>
            <p className={styles.text}>
              Switches 1 to 8 now choose a scene of the current preset. These old scenes held
              different rigs, so some of their sounds now need a preset change.
            </p>
            {split.map((s) => (
              <SceneMove key={s.index} scene={s} />
            ))}
          </section>
        )}

        {whole.length > 0 && (
          <section className={styles.section}>
            <h3 className={styles.heading}>Scenes that became one preset</h3>
            {whole.map((s) => (
              <SceneMove key={s.index} scene={s} />
            ))}
          </section>
        )}

        {report.sceneMappings.length > 0 && (
          <section className={styles.section}>
            <h3 className={styles.heading}>MIDI mappings changed</h3>
            <ul className={styles.list}>
              {report.sceneMappings.map((m, i) => (
                <li key={i}>
                  Scene {m.from + 1}:{' '}
                  {m.to === null
                    ? 'the scene was empty, so the mapping was removed'
                    : `now chooses preset ${m.to + 1}`}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* A report stored by an earlier build has neither. */}
        <MoreThanFour added={report.added ?? []} split={report.split ?? []} />
        <LostKnobs knobs={report.lostKnobs} />

        {report.songs.length > 0 && (
          <section className={styles.section}>
            <h3 className={styles.heading}>Songs</h3>
            <p className={styles.text}>
              These songs now link to the new presets and scenes: {report.songs.join(', ')}.
            </p>
          </section>
        )}
        {report.songsWithGaps.length > 0 && (
          <p className={styles.text}>
            A section in these songs pointed at an empty slot and has no link now:{' '}
            {report.songsWithGaps.join(', ')}.
          </p>
        )}

        {report.unplaced > 0 && (
          <p className={styles.text}>
            The list holds 512 presets. The other {report.unplaced} are saved under Unplaced in the
            preset list.
          </p>
        )}
        {report.unreadable.length > 0 && (
          <p className={styles.text}>
            These presets are damaged and could not be moved: {report.unreadable.join(', ')}. They
            are still in the old copy.
          </p>
        )}

        <div className={styles.actions}>
          <HardwareButton label="Done" onClick={onClose} />
        </div>
      </div>
    </Dialog>
  )
}

/** Shows the report once, on the first start after the move. */
export function MoveReportOnStart({ ready }: { ready: boolean }) {
  const [report, setReport] = useState<MoveReport | null>(null)
  const [channels, setChannels] = useState<ChannelReport | null>(null)
  useEffect(() => {
    if (!ready) return
    void loadMoveReport().then((stored) => {
      if (stored && !stored.seen) setReport(stored.report)
    })
    void loadChannelReport().then((stored) => {
      if (stored && !stored.seen) setChannels(stored.report)
    })
  }, [ready])
  if (!report) {
    return (
      <ChannelReportDialog
        report={channels}
        onClose={() => {
          setChannels(null)
          void markChannelReportSeen()
        }}
      />
    )
  }
  return (
    <MoveReportDialog
      report={report}
      onClose={() => {
        setReport(null)
        void markMoveReportSeen()
      }}
    />
  )
}
