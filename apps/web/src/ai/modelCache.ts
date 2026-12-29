export const AI_TIER_STORAGE_KEY = 'openaxe:ai:modelTier'

/**
 * Deletes every downloaded AI model and the saved model choice. Works on the
 * caches WebLLM names `webllm/...` directly, so a reset doesn't have to
 * download the library first.
 */
export async function clearAiModelData(): Promise<void> {
  localStorage.removeItem(AI_TIER_STORAGE_KEY)
  if (typeof caches === 'undefined') return
  const names = (await caches.keys()).filter((name) => name.startsWith('webllm/'))
  await Promise.all(names.map((name) => caches.delete(name)))
}
