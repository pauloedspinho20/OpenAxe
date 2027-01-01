import { useState, type ReactNode } from 'react'
import { ButtonGroup } from '@openaxe/ui'
import type { FmOperator } from '../../../effects/fmConfig'
import type { EffectParams } from '../../../engine/blocks/Block'
import { useGraphStore } from '../../../state/graphStore'
import type { SynthDetailsPanelProps } from '../SynthPanel/synthControls'
import shared from '../SynthPanel/SynthDetailsPanel.module.css'
import { FmEditTab } from './FmEditTab'
import { FmPlayTab } from './FmPlayTab'
import { operatorsOff } from './operatorClipboard'
import { useDx7Import } from './useDx7Import'
import styles from './FmSynthDetailsPanel.module.css'

const TABS = [
  { value: 'play', label: 'Play' },
  { value: 'edit', label: 'Edit' },
] as const
type Tab = (typeof TABS)[number]['value']

/** The FM Synth's console: Play for performing, Edit for building a sound operator by operator. */
export function FmSynthDetailsPanel({
  presetBar,
  ...props
}: SynthDetailsPanelProps & { presetBar: ReactNode }) {
  const { blockId, values } = props
  const [tab, setTab] = useState<Tab>('play')
  const [operator, setOperator] = useState<FmOperator>(1)
  const algorithm = typeof values.algorithm === 'number' ? values.algorithm : 5
  const off = operatorsOff(values)
  const dx7 = useDx7Import(blockId, values)
  const setParams = (params: EffectParams) => {
    if (blockId) useGraphStore.getState().setBlockParams(blockId, params)
  }

  return (
    <div
      className={`${shared.console} ${styles.panel} ${dx7.dropping ? styles.dropping : ''}`}
      data-tour="fm-synth-console"
      {...dx7.drop}
    >
      <div className={styles.head} data-tour="fm-synth-head">
        <ButtonGroup
          label="FM Synth view"
          mode="tablist"
          items={TABS}
          value={tab}
          onChange={setTab}
        />
        <div className={styles.presetBar}>{dx7.bar ?? presetBar}</div>
        {dx7.button}
      </div>
      <div className={shared.console} role="tabpanel" aria-label={tab === 'play' ? 'Play' : 'Edit'}>
        {tab === 'play' ? (
          <FmPlayTab
            {...props}
            algorithm={algorithm}
            off={off}
            onEdit={(op) => {
              setOperator(op)
              setTab('edit')
            }}
          />
        ) : (
          <FmEditTab
            {...props}
            algorithm={algorithm}
            off={off}
            operator={operator}
            setOperator={setOperator}
            setParams={setParams}
          />
        )}
      </div>
    </div>
  )
}
