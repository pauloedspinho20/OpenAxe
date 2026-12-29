import type { BlockKind } from '../engine/blocks/Block'

/** What the model has just finished writing, read from its reply while it is incomplete. */
export type DesignStep =
  | { type: 'block'; kind: BlockKind | (string & {}); gear?: string; path?: number }
  | { type: 'scene'; number: number; name: string }

interface PartialJson {
  value: unknown
  /** How many objects and arrays are still open where the text was cut. */
  depth: number
}

/** Parses JSON that stops midway, up to its last complete value. */
function parsePartialJson(text: string): PartialJson | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  const closers: string[] = []
  let inString = false
  let cut = 0
  let cutClosers = ''
  for (let i = start; i < text.length; i++) {
    const c = text[i]!
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '{' || c === '[') closers.push(c === '{' ? '}' : ']')
    else if (c === '}' || c === ']') closers.pop()
    else if (c !== ',') continue
    if (c === '"') continue
    // A comma ends the value before it, so it is left off.
    cut = c === ',' ? i : i + 1
    cutClosers = closers.toReversed().join('')
    if (closers.length === 0) break
  }
  try {
    return { value: JSON.parse(text.slice(start, cut) + cutClosers), depth: cutClosers.length }
  } catch {
    return null
  }
}

/** The newest block or scene in a reply that is still being written, or null before the first. */
export function readDesignStep(reply: string): DesignStep | null {
  const partial = parsePartialJson(reply)
  const rig = partial?.value as { blocks?: unknown; scenes?: unknown } | undefined
  if (!partial || !rig) return null

  const scenes = Array.isArray(rig.scenes) ? (rig.scenes as { name?: unknown }[]) : []
  // The newest scene may be open with no name yet.
  const number = scenes.findLastIndex((scene) => typeof scene?.name === 'string') + 1
  if (number > 0) return { type: 'scene', number, name: scenes[number - 1]!.name as string }

  const blocks = Array.isArray(rig.blocks)
    ? (rig.blocks as { kind?: unknown; assetQuery?: unknown; path?: unknown }[])
    : []
  // Inside the rig, its block list and a block: that last block is not finished.
  const writingBlock = scenes.length === 0 && !rig.scenes && partial.depth >= 3
  const block = blocks.at(writingBlock ? -2 : -1)
  if (typeof block?.kind !== 'string') return null
  return {
    type: 'block',
    kind: block.kind,
    ...(typeof block.assetQuery === 'string' && { gear: block.assetQuery }),
    ...(typeof block.path === 'number' && { path: block.path }),
  }
}
