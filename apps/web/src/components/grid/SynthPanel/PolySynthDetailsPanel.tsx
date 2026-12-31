import { HardwareButton } from '@openaxe/ui'
import { hasPolyShape, togglePolyShape } from '../../../effects/synthConfig'
import { BlockMonitorControls } from '../BlockMonitorControls/BlockMonitorControls'
import { SynthPanel } from './SynthPanel'
import { SynthCard, synthControls, type SynthDetailsPanelProps } from './synthControls'
import styles from './SynthDetailsPanel.module.css'

const WAVES = [
  { bit: 1, label: 'Saw' },
  { bit: 2, label: 'Tri' },
  { bit: 4, label: 'Pulse' },
] as const

/** The P-Synth's console, in the same three rows as the Synth's (SynthDetailsPanel). */
export function PolySynthDetailsPanel(props: SynthDetailsPanelProps) {
  const { open, blockId, block, rig, label, values, setParam } = props
  const { renderKnob, renderSelect, renderToggle } = synthControls(props)

  const tracks = values.source !== 'midi'
  const hearsMidi = values.source !== 'pitch'
  const unison = values.unison === 'on'

  /** An oscillator's waves add up, so each has a button of its own. */
  const renderWaves = (osc: 'A' | 'B') => {
    const key = `osc${osc}Shape`
    const shape = String(values[key] ?? 'saw')
    return (
      <div className={styles.waveCell}>
        <div className={styles.waveRow} role="group" aria-label={`Osc ${osc} Wave`}>
          {WAVES.map(({ bit, label: wave }) => (
            <HardwareButton
              key={wave}
              size="small"
              tone="on"
              label={wave}
              active={hasPolyShape(shape, bit)}
              onClick={() => setParam(key, togglePolyShape(shape, bit))}
            />
          ))}
        </div>
        <span className={`label ${styles.selectCaption}`} aria-hidden="true">
          Waves
        </span>
      </div>
    )
  }

  const renderWidth = (osc: 'A' | 'B') => (
    <div className={hasPolyShape(String(values[`osc${osc}Shape`]), 4) ? '' : styles.dimmed}>
      {renderKnob(`pw_${osc.toLowerCase()}`, 'Width')}
    </div>
  )

  return (
    <div className={styles.console}>
      <div className={styles.row}>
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

        <SynthCard title="Voices" note={unison ? '8 on 1 note' : '8 notes'}>
          {renderSelect('octave', undefined, 58)}
          {renderKnob('tune')}
          {renderKnob('glide')}
          {renderKnob('velocity')}
          {renderKnob('bend_range', 'Bend')}
          {renderToggle('unison')}
          <div className={unison ? '' : styles.dimmed}>{renderKnob('unison_detune', 'Detune')}</div>
        </SynthCard>
      </div>

      <div className={styles.row}>
        <SynthCard title="Osc A">
          <div className={styles.stack}>
            <div className={styles.pair}>
              {renderSelect('oscARange', 'Range', 62)}
              {renderWaves('A')}
            </div>
            <div className={styles.pair}>
              {renderWidth('A')}
              {renderKnob('osc_a_level', 'Level')}
              {renderToggle('sync', 'Sync to B')}
            </div>
          </div>
        </SynthCard>
        <SynthCard title="Osc B">
          <div className={styles.stack}>
            <div className={styles.pair}>
              {renderSelect('oscBRange', 'Range', 62)}
              {renderWaves('B')}
            </div>
            <div className={styles.pair}>
              {renderWidth('B')}
              {renderKnob('osc_b_level', 'Level')}
              {renderKnob('osc_b_detune', 'Detune')}
            </div>
          </div>
        </SynthCard>
        <SynthCard title="Mix">
          <div className={styles.stack}>
            {renderKnob('noise_level')}
            {renderKnob('character')}
          </div>
        </SynthCard>
        <SynthCard title="Filter" note="24 dB">
          <div className={styles.gridTwo}>
            {renderKnob('cutoff')}
            {renderKnob('resonance')}
            {renderKnob('env_amount', 'Envelope')}
            {renderKnob('kbd_track', 'Keys')}
          </div>
        </SynthCard>
        <SynthCard title="Envelopes">
          <div className={styles.envelopes}>
            {(['f', 'a'] as const).map((env) => {
              const name = env === 'f' ? 'Filter' : 'Volume'
              return (
                <div
                  key={env}
                  role="group"
                  aria-label={`${name} envelope`}
                  className={styles.envelope}
                >
                  <span className={styles.rowTitle}>{name}</span>
                  {renderKnob(`${env}_attack`, 'Attack')}
                  {renderKnob(`${env}_decay`, 'Decay')}
                  {renderKnob(`${env}_sustain`, 'Sustain')}
                  {renderKnob(`${env}_release`, 'Release')}
                </div>
              )
            })}
          </div>
        </SynthCard>
      </div>

      <div className={styles.row}>
        <SynthCard title="LFO" note="All voices">
          {renderSelect('lfoShape', 'Shape', 94)}
          {renderKnob('lfo_rate', 'Rate')}
          {renderKnob('lfo_amount', 'Amount')}
          {renderToggle('lfoPitch', 'To pitch')}
          {renderToggle('lfoPw', 'To width')}
          {renderToggle('lfoFilter', 'To filter')}
        </SynthCard>
        <SynthCard title="Poly Mod" note="Each voice">
          {renderKnob('pmod_env')}
          {renderKnob('pmod_osc_b')}
          {renderToggle('pmodPitch', 'To osc A')}
          {renderToggle('pmodFilter', 'To filter')}
        </SynthCard>
        <SynthCard title="Output">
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
