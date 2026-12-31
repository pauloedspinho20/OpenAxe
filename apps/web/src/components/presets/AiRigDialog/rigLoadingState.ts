import type { LoadingStateProps, LoadingStep } from '@openaxe/ui'
import type { AiActivity } from '../../../ai/aiStore'
import type { RetryReason } from '../../../ai/backend'
import type { DesignStep } from '../../../ai/designProgress'
import { BLOCK_KIND_LABELS } from '../../grid/blockOptions'

const MESSAGES = {
  preparing: 'Starting the AI model',
  download: 'Downloading the AI model',
  gpu: 'Loading the model onto your GPU',
}

const RETRY_MESSAGES: Record<RetryReason, string> = {
  misfit: 'The rig did not fit the grid, trying again',
  incomplete: 'The rig left out something you asked for, trying again',
  unreadable: 'The first rig was not usable, trying again',
}

function describeStep(step: DesignStep): string {
  if (step.type === 'scene') return `Setting up scene ${step.number}, ${step.name}`
  const label =
    step.gear ?? (BLOCK_KIND_LABELS as Record<string, string | undefined>)[step.kind] ?? step.kind
  return `Adding ${label}${step.path ? ` to path ${step.path}` : ''}`
}

function describeActivity(activity: AiActivity): string {
  if (activity.phase === 'retrying') {
    return RETRY_MESSAGES[activity.reason]
  }
  if (activity.phase !== 'designing') return MESSAGES[activity.phase]
  if (activity.step) return describeStep(activity.step)
  return activity.refining ? 'Reading your change' : 'Reading your request'
}

/** Puts what the generation is doing into words and steps for the dialog. */
export function rigLoadingState(
  activity: AiActivity,
  { downloadedModel, onCancel }: { downloadedModel: boolean; onCancel: () => void },
): LoadingStateProps {
  const designing = activity.phase === 'designing' || activity.phase === 'retrying'
  const steps: LoadingStep[] = [
    { id: 'gpu', label: 'Load the AI model', status: designing ? 'done' : 'active' },
    { id: 'design', label: 'Design the rig', status: designing ? 'active' : 'pending' },
  ]
  if (downloadedModel) {
    const downloading = activity.phase === 'download'
    if (downloading) steps[0]!.status = 'pending'
    steps.unshift({
      id: 'download',
      label: 'Download the AI model, once',
      status: downloading ? 'active' : 'done',
    })
  }
  return {
    message: describeActivity(activity),
    steps,
    // Full means this part is over and the next has not reported yet.
    ...('progress' in activity && activity.progress < 1 && { progress: activity.progress }),
    ...('detail' in activity && activity.detail && { detail: activity.detail }),
    onCancel,
  }
}
