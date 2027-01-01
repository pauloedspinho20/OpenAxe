import { useState } from 'react'
import { HardwareButton, Stepper } from '@openaxe/ui'
import { fmAlgorithm, fmTargets } from '../../../effects/fmAlgorithms'
import type { FmOperator } from '../../../effects/fmConfig'
import type { EffectParams } from '../../../engine/blocks/Block'
import { SynthCard, synthControls, type SynthDetailsPanelProps } from '../SynthPanel/synthControls'
import shared from '../SynthPanel/SynthDetailsPanel.module.css'
import { FmAlgorithmDiagram, FmAlgorithmIcon } from './FmAlgorithmDiagram'
import { FmEnvelope } from './FmEnvelope'
import { FmNumber } from './FmNumber'
import { FmScaling } from './FmScaling'
import type { FmCurve } from './levelScaling'
import { copyOperator, hasOperatorCopy, pasteOperator } from './operatorClipboard'
import { useFmSolo } from './useFmEditor'
import styles from './FmSynthDetailsPanel.module.css'

interface Props extends SynthDetailsPanelProps {
  algorithm: number
  off: ReadonlySet<FmOperator>
  operator: FmOperator
  setOperator: (op: FmOperator) => void
  /** Several settings as one change. */
  setParams: (params: EffectParams) => void
}

const ALGORITHMS = Array.from({ length: 32 }, (_, i) => i + 1)
const STAGES = [1, 2, 3, 4]

function frequencyText(fixed: boolean, coarse: number, fine: number): string {
  if (!fixed) return `× ${((coarse || 0.5) * (1 + fine / 100)).toFixed(2)}`
  const hz = 10 ** ((coarse & 3) + fine / 100)
  return `${hz < 100 ? hz.toFixed(2) : hz.toFixed(0)} Hz`
}

/** Everything about one operator, the algorithm it works in, and the pitch envelope. */
export function FmEditTab({
  algorithm,
  off,
  operator: op,
  setOperator,
  setParams,
  ...props
}: Props) {
  const { open, blockId, rig, schema, values, setParam } = props
  const { renderKnob, renderSelect, renderToggle } = synthControls(props)
  const [choosing, setChoosing] = useState(false)
  const [solo, setSolo] = useState(false)
  const [canPaste, setCanPaste] = useState(hasOperatorCopy)
  useFmSolo(blockId, rig, open && solo ? op - 1 : -1)

  const fields = new Map(schema.map((f) => [f.key, f]))
  const num = (key: string): number => {
    const value = values[key] ?? fields.get(key)?.defaultValue
    return typeof value === 'number' ? value : 0
  }
  const text = (key: string) => String(values[key] ?? fields.get(key)?.defaultValue)
  const numbers = (key: string, captions: string[]) =>
    STAGES.map((i) => {
      const field = fields.get(`${key}${i}`)
      return (
        field?.control === 'knob' && (
          <FmNumber
            key={field.key}
            field={field}
            value={num(field.key)}
            caption={captions[i - 1]!}
            setParam={setParam}
          />
        )
      )
    })
  const rates = ['R1', 'R2', 'R3', 'R4']
  const levels = ['L1', 'L2', 'L3', 'L4']

  const shape = fmAlgorithm(algorithm)
  const own = `op${op}`
  const targets = fmTargets(shape, op)
  const role = shape.carriers.includes(op) ? 'You hear it' : `Modulates ${targets.join(', ')}`
  const isOff = off.has(op)

  return (
    <div className={styles.edit}>
      <div className={styles.side}>
        <SynthCard title="Algorithm">
          <div className={styles.stack}>
            <div className={styles.toolbar}>
              <Stepper
                label="Algorithm"
                value={String(algorithm)}
                decrementLabel="Previous algorithm"
                incrementLabel="Next algorithm"
                decrementDisabled={algorithm <= 1}
                incrementDisabled={algorithm >= 32}
                onDecrement={() => setParam('algorithm', algorithm - 1)}
                onIncrement={() => setParam('algorithm', algorithm + 1)}
              />
              <HardwareButton
                size="small"
                label="All 32"
                active={choosing}
                aria-expanded={choosing}
                onClick={() => setChoosing(!choosing)}
              />
              {renderToggle('oscSync')}
            </div>
            <div className={styles.diagramRow}>
              <div className={styles.diagramBox} data-tour="fm-synth-operators">
                <FmAlgorithmDiagram
                  algorithm={algorithm}
                  off={off}
                  selected={op}
                  onSelect={setOperator}
                  active={open}
                  blockId={blockId}
                  rig={rig}
                />
              </div>
              {renderKnob('feedback')}
            </div>
          </div>
        </SynthCard>
        <SynthCard title="Pitch Envelope" note="All operators">
          <div className={styles.stack}>
            <div className={styles.pitchGraph}>
              <FmEnvelope
                label="Pitch envelope"
                rateKey="pitchRate"
                levelKey="pitchLevel"
                value={num}
                setParams={setParams}
                centre={50}
              />
            </div>
            <div className={styles.numbers}>
              {numbers('pitchRate', rates)}
              {numbers('pitchLevel', levels)}
            </div>
          </div>
        </SynthCard>
      </div>

      {choosing ? (
        <SynthCard title="Choose an algorithm" note="Squares are heard, circles modulate">
          <div className={styles.picker} role="group" aria-label="All algorithms">
            {ALGORITHMS.map((n) => (
              <button
                key={n}
                type="button"
                className={styles.choice}
                aria-label={`Algorithm ${n}`}
                aria-pressed={n === algorithm}
                onClick={() => {
                  setParam('algorithm', n)
                  setChoosing(false)
                }}
              >
                <span className={styles.choiceNumber}>{n}</span>
                <FmAlgorithmIcon number={n} />
              </button>
            ))}
          </div>
        </SynthCard>
      ) : (
        <div className={styles.main}>
          <SynthCard title={`Operator ${op}`} note={role}>
            <div className={styles.stack}>
              <div className={styles.toolbar}>
                {renderToggle(`${own}On`, 'On')}
                <HardwareButton
                  size="small"
                  tone="on"
                  label="Solo"
                  title="Hear this operator alone while you edit. Never saved."
                  active={solo}
                  onClick={() => setSolo(!solo)}
                />
                <HardwareButton
                  size="small"
                  label="Copy"
                  title={`Copy operator ${op}`}
                  onClick={() => {
                    copyOperator(op, values)
                    setCanPaste(true)
                  }}
                />
                <HardwareButton
                  size="small"
                  label="Paste"
                  title={`Replace operator ${op} with the copied one`}
                  disabled={!canPaste}
                  onClick={() => setParams(pasteOperator(op))}
                />
                <output className={styles.frequency} aria-label="Frequency">
                  {frequencyText(
                    text(`${own}Mode`) === 'fixed',
                    num(`${own}Coarse`),
                    num(`${own}Fine`),
                  )}
                </output>
              </div>
              <div className={`${shared.cluster} ${isOff ? shared.dimmed : ''}`}>
                {renderSelect(`${own}Wave`, 'Wave', 128)}
                {renderSelect(`${own}Mode`, 'Pitch', 78)}
                {renderKnob(`${own}Coarse`, 'Coarse')}
                {renderKnob(`${own}Fine`, 'Fine')}
                {renderKnob(`${own}Detune`, 'Detune')}
                {renderKnob(`${own}_level`, 'Level')}
                {renderKnob(`${own}VelSens`, 'Velocity')}
                {renderKnob(`${own}AmpSens`, 'LFO Amp')}
                {renderKnob(`${own}RateScaling`, 'Key Rate')}
              </div>
            </div>
          </SynthCard>
          <div className={shared.row}>
            <SynthCard title="Envelope" dimmed={isOff}>
              <div className={styles.stack}>
                <div className={styles.graph}>
                  <FmEnvelope
                    label={`Operator ${op} envelope`}
                    rateKey={`${own}Rate`}
                    levelKey={`${own}Level`}
                    value={num}
                    setParams={setParams}
                  />
                </div>
                <div className={styles.numbers}>
                  {numbers(`${own}Rate`, rates)}
                  {numbers(`${own}Level`, levels)}
                </div>
              </div>
            </SynthCard>
            <SynthCard title="Level along the keyboard" dimmed={isOff}>
              <div className={styles.stack}>
                <div className={styles.graph}>
                  <FmScaling
                    label={`Operator ${op} keyboard scaling`}
                    breakPoint={num(`${own}BreakPoint`)}
                    leftDepth={num(`${own}LeftDepth`)}
                    rightDepth={num(`${own}RightDepth`)}
                    leftCurve={text(`${own}LeftCurve`) as FmCurve}
                    rightCurve={text(`${own}RightCurve`) as FmCurve}
                    onChange={(change) =>
                      setParams(
                        Object.fromEntries(
                          Object.entries(change).map(([key, v]) => [
                            `${own}${key[0]!.toUpperCase()}${key.slice(1)}`,
                            v,
                          ]),
                        ),
                      )
                    }
                  />
                </div>
                <div className={shared.cluster}>
                  {renderSelect(`${own}LeftCurve`, 'Left', 70)}
                  {renderKnob(`${own}LeftDepth`, 'Depth', 32)}
                  {renderKnob(`${own}BreakPoint`, 'Break', 32)}
                  {renderKnob(`${own}RightDepth`, 'Depth', 32)}
                  {renderSelect(`${own}RightCurve`, 'Right', 70)}
                </div>
              </div>
            </SynthCard>
          </div>
        </div>
      )}
    </div>
  )
}
