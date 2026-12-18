import { useEffect } from 'react'
import { useGraphStore } from '../../../state/graphStore'
import { Tuner } from '../../Tuner/Tuner'
import { Dialog, HardwareButton, HelpIcon } from '@openaxe/ui'
import { startTour } from '../../../onboarding/tourRunner'

export interface TunerDialogProps {
  open: boolean
  onClose: () => void
  analyser: AnalyserNode | null
}

export function TunerDialog({ open, onClose, analyser }: TunerDialogProps) {
  useEffect(() => {
    useGraphStore.getState().setTunerMuted(open)
    return () => {
      if (open) useGraphStore.getState().setTunerMuted(false)
    }
  }, [open])

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Tuner"
      width="min(480px, 90vw)"
      mobilePresentation="sheet"
      headerActions={
        <HardwareButton
          size="small"
          icon={<HelpIcon size={14} />}
          iconOnly
          label="Tour this dialog"
          title="Tour Audio I/O & Tuner"
          onClick={() => void startTour('audio-io')}
        />
      }
    >
      <div data-tour="tuner-dialog">
        <Tuner analyser={analyser} size="full" />
        <p className="label" style={{ color: 'var(--ink-3)', textAlign: 'center' }}>
          Output muted while tuning
        </p>
      </div>
    </Dialog>
  )
}
