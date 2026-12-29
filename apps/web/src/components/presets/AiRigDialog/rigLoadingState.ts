import type { LoadingStateProps, LoadingStep } from '@openaxe/ui'
import type { AiActivity } from '../../../ai/aiStore'

const MESSAGES: Record<AiActivity['phase'], string> = {
  preparing: 'Starting the AI model',
  download: 'Downloading the AI model',
  gpu: 'Loading the model onto your GPU',
  designing: 'Designing your rig and scenes',
  retrying: 'The first rig was not usable, trying again',
}

/** Puts what the generation is doing into words and steps for the dialog. */
export function rigLoadingState(
  activity: AiActivity,
  { downloadedModel, onCancel }: { downloadedModel: boolean; onCancel: () => void },
): LoadingStateProps {
  const designing = activity.phase === 'designing' || activity.phase === 'retrying'
  const refining = designing && activity.refining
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
    message:
      activity.phase === 'designing' && refining ? 'Refining your rig' : MESSAGES[activity.phase],
    steps,
    // Full means this part is over and the next has not reported yet.
    ...('progress' in activity && activity.progress < 1 && { progress: activity.progress }),
    ...('detail' in activity && activity.detail && { detail: activity.detail }),
    onCancel,
  }
}
