import { FM_OPERATORS, type FmOperator } from '../../../effects/fmConfig'
import { BlockMonitorControls } from '../BlockMonitorControls/BlockMonitorControls'
import { SynthPanel } from '../SynthPanel/SynthPanel'
import { SynthCard, synthControls, type SynthDetailsPanelProps } from '../SynthPanel/synthControls'
import shared from '../SynthPanel/SynthDetailsPanel.module.css'
import { FmAlgorithmDiagram } from './FmAlgorithmDiagram'
import styles from './FmSynthDetailsPanel.module.css'

interface Props extends SynthDetailsPanelProps {
  algorithm: number
  off: ReadonlySet<FmOperator>
  onEdit: (op: FmOperator) => void
}

/** What you reach for while playing: who plays it, macros, LFO, filter and output. */
export function FmPlayTab({ algorithm, off, onEdit, ...props }: Props) {
  const { open, blockId, block, rig, label, values } = props
  const { renderKnob, renderSelect, renderToggle } = synthControls(props)
  const tracks = values.source !== 'midi'
  const hearsMidi = values.source !== 'pitch'
  const unison = values.unison === 'on'
  const filter = values.filterOn === 'on'
  const synced = typeof values.lfoDivision === 'string' && values.lfoDivision !== 'off'
  const dim = (on: boolean) => (on ? '' : shared.dimmed)

  return (
    <>
      <div className={shared.row}>
        <SynthCard title="Note Source">
          {renderSelect('source', undefined, 118)}
          <div className={`${shared.cluster} ${dim(hearsMidi)}`}>
            {renderSelect('midiChannel', 'Channel', 72)}
          </div>
          <div className={`${shared.cluster} ${dim(tracks)}`}>
            {renderSelect('trackProfile')}
            {renderSelect('pitchMode', undefined, 132)}
            {renderKnob('tracking_sens')}
            {rig && blockId && <SynthPanel active={open && tracks} blockId={blockId} rig={rig} />}
          </div>
        </SynthCard>
        <SynthCard title="Voices" note={unison ? '4 notes of 4' : '16 notes'}>
          {renderKnob('transpose')}
          {renderKnob('fineTune')}
          {renderKnob('glide')}
          {renderKnob('velocity')}
          {renderKnob('bendRange', 'Bend')}
          {renderToggle('unison')}
          <div className={dim(unison)}>{renderKnob('unison_detune', 'Detune')}</div>
        </SynthCard>
      </div>

      <div className={shared.row}>
        <SynthCard title="Operators" note={`Algorithm ${algorithm}`}>
          <div className={styles.operators}>
            <div className={styles.diagramBox} data-tour="fm-synth-operators">
              <FmAlgorithmDiagram
                algorithm={algorithm}
                off={off}
                onSelect={onEdit}
                active={open}
                blockId={blockId}
                rig={rig}
              />
            </div>
            <div className={styles.levels}>
              {FM_OPERATORS.map((op) => renderKnob(`op${op}_level`, `Op ${op}`))}
            </div>
          </div>
        </SynthCard>
        <SynthCard title="Tone">
          <div className={styles.macros}>
            {renderKnob('brightness')}
            {renderKnob('feedback')}
            {renderKnob('character')}
            {renderKnob('input_mod')}
            {renderKnob('attack')}
            {renderKnob('decay')}
            {renderKnob('release')}
            {renderSelect('inputTarget', 'Input to', 96)}
          </div>
        </SynthCard>
        <SynthCard title="Filter" note="24 dB">
          <div className={styles.filter}>
            {renderToggle('filterOn', 'On')}
            <div className={`${styles.macros} ${dim(filter)}`}>
              {renderKnob('cutoff')}
              {renderKnob('resonance')}
              {renderKnob('filter_env', 'Envelope')}
              {renderKnob('filterKeys', 'Keys')}
              {renderKnob('f_attack', 'Attack')}
              {renderKnob('f_decay', 'Decay')}
              {renderKnob('f_sustain', 'Sustain')}
              {renderKnob('f_release', 'Release')}
            </div>
          </div>
        </SynthCard>
      </div>

      <div className={shared.row}>
        <SynthCard title="LFO">
          {renderSelect('lfoWave', 'Wave', 90)}
          {renderSelect('lfoDivision', 'Tempo', 90)}
          <div className={dim(!synced)}>{renderKnob('lfo_rate', 'Rate')}</div>
          {renderKnob('lfoDelay', 'Delay')}
          {renderKnob('lfo_pitch', 'Pitch')}
          {renderKnob('lfoPitchSens', 'Range')}
          {renderKnob('lfo_amp', 'Amp')}
          {renderToggle('lfoSync', 'Key sync')}
        </SynthCard>
        <SynthCard title="Output">
          {renderKnob('spread')}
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
    </>
  )
}
