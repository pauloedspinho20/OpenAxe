import { parseRigBlueprint, RIG_BLUEPRINT_JSON_SCHEMA } from './blueprint'
import {
  buildGenerateUserPrompt,
  buildRefineUserPrompt,
  buildRigSystemPrompt,
} from './catalogPrompt'
import {
  getChromeLanguageModel,
  type AiLoadProgress,
  type GenerateRigParams,
  type GenerateRigResult,
  type RigAiBackend,
} from './backend'

/**
 * Optional zero-download adapter for Chrome's Built-in AI (`LanguageModel` / Prompt API).
 */
export class BuiltinAiRigBackend implements RigAiBackend {
  readonly kind = 'builtin' as const

  async ensureLoaded(
    _modelId: string,
    onProgress?: (p: AiLoadProgress) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const lm = getChromeLanguageModel()
    if (!lm?.create) {
      throw new Error('Browser Built-in AI (LanguageModel API) is not available.')
    }
    onProgress?.({ progress: 1, text: 'Browser Built-in AI ready' })
  }

  async generate(_modelId: string, params: GenerateRigParams): Promise<GenerateRigResult> {
    if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const lm = getChromeLanguageModel()
    if (!lm?.create) {
      throw new Error('Browser Built-in AI (LanguageModel API) is not available.')
    }

    const systemPrompt = buildRigSystemPrompt(params.library)
    const userPrompt = params.previousBlueprint
      ? buildRefineUserPrompt(params.previousBlueprint, params.prompt)
      : buildGenerateUserPrompt(params.prompt)

    const session = await lm.create({
      initialPrompts: [{ role: 'system', content: systemPrompt }],
      signal: params.signal,
    })

    try {
      const raw = await session.prompt(userPrompt, {
        responseConstraint: RIG_BLUEPRINT_JSON_SCHEMA,
        signal: params.signal,
      })
      return parseRigBlueprint(raw)
    } finally {
      session.destroy?.()
    }
  }

  async unload(): Promise<void> {
    // Session is destroyed after every prompt
  }

  async isCached(): Promise<boolean> {
    return true
  }

  async clearCache(): Promise<void> {
    // Managed by the browser
  }
}
