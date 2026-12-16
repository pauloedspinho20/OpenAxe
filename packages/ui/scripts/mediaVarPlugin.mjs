import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const TOKENS_JSON = join(THIS_DIR, '../tokens/design-tokens.json')

function camelToKebab(value) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}

function loadContainerReplacements() {
  const tokens = JSON.parse(readFileSync(TOKENS_JSON, 'utf8'))
  const container = tokens.container ?? {}
  return Object.entries(container).map(([key, px]) => ({
    pattern: new RegExp(`var\\(--${camelToKebab(key)}\\)`, 'g'),
    replacement: String(px),
  }))
}

/**
 * Replaces `var(--mw-*)` inside CSS files (including `@media` conditions) with
 * the concrete pixel values from `packages/ui/tokens/design-tokens.json`.
 */
export function mediaVarPlugin() {
  const replacements = loadContainerReplacements()
  return {
    name: 'media-var-replace',
    transform(code, id) {
      const cleanId = id.split('?')[0]
      if (!cleanId || !cleanId.endsWith('.css')) return undefined
      let out = code
      for (const { pattern, replacement } of replacements) {
        out = out.replace(pattern, replacement)
      }
      return out
    },
  }
}
