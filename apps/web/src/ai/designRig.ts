import type { GenerateRigParams, GenerateRigResult } from './backend'
import { describeMisfit, parseRigBlueprint, type ParseBlueprintResult } from './blueprint'
import { buildRigPrompts } from './catalogPrompt'

export interface RigPrompts {
  system: string
  user: string
}

/**
 * Asks a model for a rig, and once more with the reason if the reply cannot be read or
 * the rig does not fit the grid. A rig that still does not fit is returned as it is: the
 * compiler leaves out what has no room and says so.
 */
export async function designRig(
  params: GenerateRigParams,
  ask: (prompts: RigPrompts) => Promise<string>,
): Promise<GenerateRigResult> {
  const prompts = buildRigPrompts(params)
  const reply = await ask(prompts)
  let first: ParseBlueprintResult | undefined
  let problem: string
  try {
    first = parseRigBlueprint(reply)
    const misfit = describeMisfit(first.blueprint)
    if (!misfit) return first
    problem = `The rig does not fit: ${misfit}. Use fewer blocks.`
  } catch (err) {
    problem = `Your previous output was invalid (${err instanceof Error ? err.message : String(err)}).`
  }

  params.onRetry?.(first ? 'misfit' : 'unreadable')
  const retry = await ask({
    ...prompts,
    user: `${prompts.user}\n\n${problem} Return ONLY valid RigBlueprint JSON.`,
  })
  try {
    return parseRigBlueprint(retry)
  } catch (err) {
    if (first) return first
    throw err
  }
}
