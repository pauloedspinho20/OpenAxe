import type { GenerateRigParams, GenerateRigResult, RetryReason } from './backend'
import { describeMisfit, parseRigBlueprint } from './blueprint'
import { buildRigPrompts, dropExampleText } from './catalogPrompt'
import { followPlan } from './followPlan'
import type { GrammarSchema } from './jsonGrammar'
import { keepGear } from './keepGear'
import { describePlan, pathPlanPrompts, readPathPlan, type PathPlan } from './pathPlan'
import { asksForSeveralAmps, missingFromRig } from './requestCheck'
import { repairRig } from './rigChannels'

export interface RigPrompts {
  system: string
  user: string
  /** JSON Schema of the reply. */
  schema: GrammarSchema
}

interface Draft extends GenerateRigResult {
  misfit: string | null
  /** What the request names and the rig lacks. */
  missing: string[]
}

/**
 * Asks a model for a rig, and once more with the reason if the reply cannot be read, does not
 * fit the grid, or leaves out something the request names. The better of the two is returned:
 * the compiler leaves out what has no room, and the user is told what is missing.
 *
 * A new rig with parallel paths takes a short question first, about which gear goes where.
 */
export async function designRig(
  params: GenerateRigParams,
  ask: (prompts: RigPrompts) => Promise<string>,
): Promise<GenerateRigResult> {
  const plan = params.previousBlueprint ? null : await planPaths(params.prompt, ask)
  const written = buildRigPrompts(params)
  const prompts = plan ? { ...written, user: `${written.user}\n\n${describePlan(plan)}` } : written
  const read = (reply: string): Draft => {
    const { blueprint: written, warnings } = parseRigBlueprint(reply)
    const before = params.previousBlueprint
    const kept = before ? keepGear(written, before, params.prompt) : written
    const repaired = repairRig(kept, params.prompt, !before)
    const blueprint = dropExampleText(plan ? followPlan(repaired, plan, params.prompt) : repaired)
    return {
      blueprint,
      warnings,
      misfit: describeMisfit(blueprint),
      // A change can be to remove what it names.
      missing: params.previousBlueprint ? [] : missingFromRig(params.prompt, blueprint),
    }
  }

  let first: Draft | undefined
  let reason: RetryReason
  let problem: string
  const reply = await ask(prompts)
  try {
    first = read(reply)
    if (first.misfit) {
      reason = 'misfit'
      problem = `The rig does not fit: ${first.misfit}. Use fewer blocks.`
    } else if (first.missing.length > 0) {
      reason = 'incomplete'
      problem = `Your previous rig left out: ${first.missing.join(', ')}. Include everything the request names.${
        asksForSeveralAmps(params.prompt)
          ? ' Put the amps on one block with "channelQueries", and choose one in each scene with "channels".'
          : ''
      }`
    } else {
      return finish(first)
    }
  } catch (err) {
    reason = 'unreadable'
    problem = `Your previous output was invalid (${err instanceof Error ? err.message : String(err)}).`
  }

  params.onRetry?.(reason)
  const retry = await ask({
    ...prompts,
    user: `${prompts.user}\n\n${problem} Return ONLY valid RigBlueprint JSON.`,
  })
  try {
    const second = read(retry)
    return finish(first && flaws(first) < flaws(second) ? first : second)
  } catch (err) {
    if (first) return finish(first)
    throw err
  }
}

/** Which gear goes on which path, or null if there are none or the model can't sort it. */
async function planPaths(
  request: string,
  ask: (prompts: RigPrompts) => Promise<string>,
): Promise<PathPlan | null> {
  for (const again of [false, true]) {
    const prompts = pathPlanPrompts(request, again)
    const plan = prompts && readPathPlan(await ask(prompts), request)
    if (plan || !prompts) return plan
  }
  return null
}

/** Not fitting is worse than any one thing missing. */
const flaws = ({ misfit, missing }: Draft): number => (misfit ? 100 : 0) + missing.length

const finish = ({ blueprint, warnings, missing }: Draft): GenerateRigResult => ({
  blueprint,
  warnings:
    missing.length > 0
      ? [...warnings, `Not in this rig, though you asked for it: ${missing.join(', ')}`]
      : warnings,
})
