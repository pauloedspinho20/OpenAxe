import { useLoopStore } from '../../looper/loopStore'

const WORDS = { save: 'Saving', load: 'Loading', export: 'Exporting' } as const

/** What the loop library is doing. A screen reader hears it once, without the count. */
export function LoopActivityText() {
  const activity = useLoopStore((s) => s.activity)
  if (!activity) return null
  return (
    <>
      {WORDS[activity.kind]} “{activity.name}”{' '}
      <span aria-hidden="true">{Math.round(activity.progress * 100)}%</span>
    </>
  )
}
