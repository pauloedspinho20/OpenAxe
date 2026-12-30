/** Puts back gear the model lost while it made a change that was not about it. */
import { channelQueriesOf, groupBlocks, type BlueprintBlock, type RigBlueprint } from './blueprint'
import { isAmp, isGear } from './gearNames'
import { ampMakers } from './requestCheck'
import { orderOf } from './rigEffects'

/** The change can be to the gear, so what is gone may be gone for a reason. */
const ABOUT_GEAR =
  /\b(remove|delete|drop|ditch|lose|get rid|take|without|no|only|just|replace|swap|change|switch|instead|another|different|new|use|amps?|cabs?|pedals?|gear|simpler|fewer|less|strip\w*|minimal|overdrive|distortion|fuzz|boost|drive)\b/i

export function keepGear(rig: RigBlueprint, before: RigBlueprint, request: string): RigBlueprint {
  // With paths, where it was may not be there any more.
  if (rig.paths || before.paths) return rig
  if (ABOUT_GEAR.test(request) || ampMakers(request).length > 0) return rig
  const has = (own: BlueprintBlock) =>
    rig.blocks.some(
      (b) =>
        (isAmp(own.kind) && isAmp(b.kind)) ||
        (b.kind === own.kind &&
          (b.id === own.id || channelQueriesOf(b).A === channelQueriesOf(own).A)),
    )
  const lost = before.blocks.filter((b) => (isGear(b.kind) || b.kind === 'cab') && !has(b))
  let { blocks, scenes } = rig
  for (const block of lost) {
    if (blocks.some((b) => b.id === block.id)) continue
    const row = groupBlocks({ ...rig, blocks }).before
    const at = row.findLastIndex((b) => orderOf(b.kind) <= orderOf(block.kind)) + 1
    blocks = blocks.toSpliced(at, 0, block)
    scenes = scenes.map((scene, i) => {
      const was = before.scenes[i]
      if (was && !was.on.includes(block.id)) return scene
      const channel = was?.channels?.[block.id]
      return {
        ...scene,
        on: [...scene.on, block.id],
        ...(channel && { channels: { ...scene.channels, [block.id]: channel } }),
      }
    })
  }
  return { ...rig, blocks, scenes }
}
