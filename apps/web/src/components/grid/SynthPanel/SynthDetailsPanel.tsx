import { BlockMonitorControls } from '../BlockMonitorControls/BlockMonitorControls'
import { SynthPanel } from './SynthPanel'
import { SynthCard, synthControls, type SynthDetailsPanelProps } from './synthControls'
import styles from './SynthDetailsPanel.module.css'

/**
 * The Synth's console (#596): every control on one notebook screen, in three
 * rows that each read left to right like the signal.
 *  1. What plays it, and how the voice answers
 *  2. Oscillators, each with its own level -> noise and input -> filter -> contours
 *  3. Modulation and output
 */
export function SynthDetailsPanel(props: SynthDetailsPanelProps) {
  const { open, blockId, block, rig, label, values } = props
  const { renderKnob, renderSwitch, renderSelect, renderToggle } = synthControls(props)

  const tracks = values.source !== 'midi'
  const hearsMidi = values.source !== 'pitch'

  return (
    <div className={styles.console} data-tour="synth-console">
      <div className={styles.row} data-tour="synth-tracking">
        <SynthCard title="Note Source">
          {renderSelect('source', undefined, 118)}
          <div className={`${styles.cluster} ${!hearsMidi ? styles.dimmed : ''}`}>
            {renderSelect('midiChannel', 'Channel', 72)}
          </div>
          <div className={`${styles.cluster} ${!tracks ? styles.dimmed : ''}`}>
            {renderSelect('trackProfile')}
            {renderSelect('pitchMode', undefined, 132)}
            {renderKnob('tracking_sens')}
            {rig && blockId && <SynthPanel active={open && tracks} blockId={blockId} rig={rig} />}
          </div>
        </SynthCard>

        <SynthCard title="Voice" note="1 note at a time">
          {renderSelect('octave', undefined, 58)}
          {renderSelect('keyPriority', 'Priority', 100)}
          {renderSelect('trigger')}
          {renderKnob('glide')}
          {renderKnob('velocity')}
          {renderKnob('bend_range', 'Bend')}
        </SynthCard>
      </div>

      <div className={styles.row} data-tour="synth-sound-engine">
        <SynthCard title="Osc 1">
          <div className={styles.stack}>
            <div className={styles.pair}>
              {renderSelect('osc1Range', 'Range', 62)}
              {renderSelect('osc1Wave', 'Wave', 92)}
            </div>
            <div className={styles.pair}>
              {renderKnob('tune')}
              {renderKnob('osc1_level', 'Level')}
            </div>
          </div>
        </SynthCard>
        <SynthCard title="Osc 2">
          <div className={styles.stack}>
            <div className={styles.pair}>
              {renderSelect('osc2Range', 'Range', 62)}
              {renderSelect('osc2Wave', 'Wave', 92)}
            </div>
            <div className={styles.pair}>
              {renderKnob('osc2_detune', 'Detune')}
              {renderKnob('osc2_level', 'Level')}
            </div>
          </div>
        </SynthCard>
        <SynthCard title="Osc 3" note={values.osc3Range === 'lo' ? 'LFO' : undefined}>
          <div className={styles.stack}>
            <div className={styles.pair}>
              {renderSelect('osc3Range', 'Range', 62)}
              {renderSelect('osc3Wave', 'Wave', 92)}
            </div>
            <div className={styles.pair}>
              {renderKnob('osc3_detune', 'Detune')}
              {renderKnob('osc3_level', 'Level')}
            </div>
          </div>
        </SynthCard>
        <SynthCard title="Noise & Input">
          <div className={styles.stack}>
            <div className={styles.pair}>
              {renderSelect('noiseColor', 'Colour', 78)}
              {renderKnob('noise_level')}
            </div>
            <div className={styles.pair}>
              {renderKnob('ext_level', 'Input')}
              {renderKnob('character')}
            </div>
          </div>
        </SynthCard>
        <SynthCard title="Filter" note="24 dB">
          <div className={styles.gridTwo}>
            {renderKnob('cutoff')}
            {renderKnob('emphasis')}
            {renderKnob('contour_amount', 'Contour')}
            {renderKnob('kbd_track', 'Keys')}
          </div>
        </SynthCard>
        <SynthCard title="Contours" note={renderSwitch('release', undefined, true)}>
          <div className={`${styles.envelopes} ${styles.threeStage}`}>
            <div role="group" aria-label="Filter contour" className={styles.envelope}>
              <span className={styles.rowTitle}>Filter</span>
              {renderKnob('f_attack', 'Attack')}
              {renderKnob('f_decay', 'Decay')}
              {renderKnob('f_sustain', 'Sustain')}
            </div>
            <div role="group" aria-label="Volume contour" className={styles.envelope}>
              <span className={styles.rowTitle}>Volume</span>
              {renderKnob('a_attack', 'Attack')}
              {renderKnob('a_decay', 'Decay')}
              {renderKnob('a_sustain', 'Sustain')}
            </div>
          </div>
        </SynthCard>
      </div>

      <div className={styles.row} data-tour="synth-shaping">
        <SynthCard title="Modulation" note="From Osc 3 or noise">
          {renderKnob('mod_mix')}
          {renderKnob('mod_amount', 'Amount')}
          {renderKnob('lfo_rate')}
          {renderToggle('osc3KeyTrack')}
          {renderSwitch('mod_osc')}
          {renderSwitch('mod_filter')}
        </SynthCard>
        <SynthCard title="Output">
          {renderSelect('ampSource', 'Volume follows', 122)}
          {renderKnob('blend')}
          {renderKnob('level')}
          <BlockMonitorControls
            active={open}
            blockId={blockId}
            block={block}
            rig={rig}
            label={label}
          />
        </SynthCard>
      </div>
    </div>
  )
}
