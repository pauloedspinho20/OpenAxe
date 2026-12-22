import { CHANNEL_COUNT, scenesOnChannels } from '../../../presets/channels'
import type { GraphState } from '../../../state/graphStore'

export const channelLetter = (channel: number): string => 'ABCD'[channel] ?? ''

/** Which scenes, as the player counts them: "Scenes 1, 3, 4". */
export function scenesText(scenes: readonly number[], count: number): string {
  if (scenes.length === 0) return 'No scenes'
  if (scenes.length === count) return 'All scenes'
  return `${scenes.length === 1 ? 'Scene' : 'Scenes'} ${scenes.map((i) => i + 1).join(', ')}`
}

/** The letter for the grid card: only once there is more than one to tell apart. */
export function cardLetter(block: {
  channel?: number
  channels?: readonly unknown[]
}): string | null {
  const used = block.channels?.filter(Boolean).length ?? 0
  return used > 1 ? channelLetter(block.channel ?? 0) : null
}

/**
 * The current channel and one text for each: its scenes, or '' if never used. Flat, so
 * that a shallow comparison keeps knob moves from drawing the selector again.
 */
export function channelTexts(state: GraphState, id: string): [number, ...string[]] | null {
  const block = state.blocks.find((b) => b.id === id)
  if (!block?.channels) return null
  const users = scenesOnChannels(block, state.scenes, state.activeScene)
  const texts = Array.from({ length: CHANNEL_COUNT }, (_, i) =>
    block.channels![i] ? scenesText(users[i]!, state.scenes.length) : '',
  )
  return [block.channel ?? 0, ...texts]
}
