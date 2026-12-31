/**
 * The browser half of the AI rig benchmark: runs a case through the backend the builder uses.
 * `scripts/ai-rig-benchmark.mjs` loads it from the dev server.
 */
import { changeRig } from '../changeRig'
import type { AiLoadProgress } from '../backend'
import type { RigBlueprint } from '../blueprint'
import { WebLlmRigBackend } from '../webllmBackend'
import { RIG_CASES } from './cases'
import { scoreRig, type Check } from './score'

export interface CaseResult {
  id: string
  group: string
  prompt: string
  /** Every check passed. */
  ok: boolean
  checks: Check[]
  /** Why the model was asked again, if it was. */
  retried: string | null
  error: string | null
  ms: number
  /** The longest time without anything new to show the user. */
  longestSilenceMs: number
  blueprint: RigBlueprint | null
  warnings: string[]
}

const backend = new WebLlmRigBackend()

export const caseList = () => RIG_CASES.map(({ id, group }) => ({ id, group }))

export const load = (modelId: string, onProgress: (p: AiLoadProgress) => void) =>
  backend.ensureLoaded(modelId, onProgress)

export async function runCase(modelId: string, id: string): Promise<CaseResult> {
  const rigCase = RIG_CASES.find((c) => c.id === id)!
  const started = performance.now()
  let last = started
  let longestSilenceMs = 0
  let retried: string | null = null
  const heard = () => {
    const now = performance.now()
    longestSilenceMs = Math.max(longestSilenceMs, now - last)
    last = now
  }
  const base = { id, group: rigCase.group, prompt: rigCase.prompt }
  try {
    // As the builder does: a plain change does not reach the model.
    const changed = rigCase.start && changeRig(rigCase.start, rigCase.prompt)
    const { blueprint, warnings } = changed
      ? { blueprint: changed, warnings: [] }
      : await backend.generate(modelId, {
          prompt: rigCase.prompt,
          // Empty, so that every computer asks the same.
          library: [],
          previousBlueprint: rigCase.start ?? null,
          onDesignStep: heard,
          onRetry: (reason) => {
            retried = reason
            heard()
          },
        })
    heard()
    const checks = scoreRig(rigCase, blueprint)
    const ok = checks.every((c) => c.ok)
    const ms = performance.now() - started
    return { ...base, ok, checks, retried, error: null, ms, longestSilenceMs, blueprint, warnings }
  } catch (err) {
    heard()
    return {
      ...base,
      ok: false,
      checks: [{ about: 'valid', what: 'gives a rig', ok: false }],
      retried,
      error: err instanceof Error ? err.message : String(err),
      ms: performance.now() - started,
      longestSilenceMs,
      blueprint: null,
      warnings: [],
    }
  }
}
