import type { GraphRig } from '../../../../engine/GraphRig'
import { getShellKind } from '../../../../native/openaxe'
import { useCaptureOversampling } from '../../../../hooks/useCaptureOversampling'
import { useSettingsStore } from '../../../../state/settingsStore'
import { MidiSoundEnginePanel } from '../../../../media/tabs/MidiSoundEnginePanel'
import { HardwareKnob, HardwareSwitch } from '@openaxe/ui'
import styles from '../SettingsDialog.module.css'

/** Applies a slim-size fraction to every currently-loaded NAM model on the rig. */
function applyQualityToLoadedModels(rig: GraphRig | null, quality: number): void {
  if (!rig) return
  for (const id of rig.listBlockIds()) {
    const block = rig.getBlock(id) as { setModelSlimSize?: (n: number) => Promise<void> } | null
    void block?.setModelSlimSize?.(quality)
  }
}

/** NAM model quality and oversampling, loudness matching for new blocks, and the synth used for tab playback. */
export function SoundPanel({ rig }: { rig: GraphRig | null }) {
  const namQuality = useSettingsStore((s) => s.namQuality)
  const setNamQuality = useSettingsStore((s) => s.setNamQuality)
  const matchNewBlocks = useSettingsStore((s) => s.matchNewBlocks)
  const setMatchNewBlocks = useSettingsStore((s) => s.setMatchNewBlocks)
  const [oversampling, setOversampling] = useCaptureOversampling()
  const isPluginShell = getShellKind() === 'plugin'

  const handleQualityChange = (value: number) => {
    setNamQuality(value)
    applyQualityToLoadedModels(rig, value)
  }

  return (
    <>
      <section className={styles.section} data-tour="settings-quality">
        <span className={`label ${styles.sectionLabel}`}>Neural Amp Modeler Quality</span>
        <p className={styles.sectionHint}>
          Lower quality uses a smaller neural network per model, reducing CPU load at some cost to
          fidelity. Applies immediately to every loaded amp/pedal/outboard/space model, and becomes
          the default for anything you load next.
        </p>
        <div className={styles.qualityRow}>
          <HardwareKnob
            label="Quality"
            value={namQuality}
            min={0.01}
            max={1}
            step={0.01}
            defaultValue={1}
            onChange={handleQualityChange}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            size={56}
          />
          <p className={styles.sectionHint}>
            100% is full fidelity. Only affects models captured as "slimmable" (e.g. most Tone3000
            A2 captures) - other models are unaffected.
          </p>
        </div>
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Capture Oversampling</span>
        <div className={styles.row}>
          <HardwareSwitch
            label="2x oversampling"
            labelPosition="left"
            checked={oversampling ?? false}
            onChange={setOversampling}
          />
        </div>
        <p className={styles.sectionHint}>
          Runs every capture at twice its sample rate, which removes most of the harsh, out of tune
          overtones that high notes get from high-gain captures. It doubles the CPU each capture
          uses and adds 0.5 ms of latency. Audio pauses for a moment when you switch it.
          {isPluginShell && ' Saved with your project, for this instance of the plugin only.'}
        </p>
      </section>

      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Capture Loudness</span>
        <div className={styles.row}>
          <HardwareSwitch
            label="Match new blocks"
            labelPosition="left"
            checked={matchNewBlocks}
            onChange={setMatchNewBlocks}
          />
        </div>
        <p className={styles.sectionHint}>
          {matchNewBlocks
            ? 'Every amp, pedal, outboard or space block you add starts with Match on, so captures play about equally loud. Blocks already on the grid and saved presets keep their own setting.'
            : 'Blocks you add play each capture at its own level. Match in a block’s Model Details turns loudness matching on for that block alone.'}
        </p>
      </section>

      {!isPluginShell && (
        <section className={styles.section}>
          <span className={`label ${styles.sectionLabel}`}>Tab MIDI Sound Engine</span>
          <p className={styles.sectionHint}>
            Choose the synthesizer and SoundFont bank used for guitar tab playback.
          </p>
          <MidiSoundEnginePanel />
        </section>
      )}
    </>
  )
}
