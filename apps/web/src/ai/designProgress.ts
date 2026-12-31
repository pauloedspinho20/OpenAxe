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

type PartialBlock = { kind?: unknown; assetQuery?: unknown; path?: unknown }
type PartialRig = Partial<Record<'blocks' | 'before' | 'paths' | 'after' | 'scenes', unknown>>

/** The blocks in the order they are written, and how deep the JSON is inside the last of them. */
function blocksSoFar(rig: PartialRig): { blocks: PartialBlock[]; depth: number } {
  const list = (raw: unknown) => (Array.isArray(raw) ? (raw as PartialBlock[]) : [])
  if (rig.blocks) return { blocks: list(rig.blocks), depth: 3 }
  const inPaths = list(rig.paths).flatMap((path, i) =>
    list((path as { blocks?: unknown }).blocks).map((block) => ({ ...block, path: i + 1 })),
  )
  return {
    blocks: [...inPaths, ...list(rig.before), ...list(rig.after)],
    // Path blocks are inside a path and its list too.
    depth: rig.paths && !rig.before ? 5 : 3,
  }
}

/** The newest block or scene in a reply that is still being written, or null before the first. */
export function readDesignStep(reply: string): DesignStep | null {
  const partial = parsePartialJson(reply)
  const rig = partial?.value as PartialRig | undefined
  if (!partial || !rig) return null

  const scenes = Array.isArray(rig.scenes) ? (rig.scenes as { name?: unknown }[]) : []
  // The newest scene may be open with no name yet.
  const number = scenes.findLastIndex((scene) => typeof scene?.name === 'string') + 1
  if (number > 0) return { type: 'scene', number, name: scenes[number - 1]!.name as string }

  const { blocks, depth } = blocksSoFar(rig)
  // Still inside a block: that last one is not finished.
  const writingBlock = scenes.length === 0 && !rig.scenes && partial.depth >= depth
  const block = blocks.at(writingBlock ? -2 : -1)
  if (typeof block?.kind !== 'string') return null
  return {
    type: 'block',
    kind: block.kind,
    ...(typeof block.assetQuery === 'string' && { gear: block.assetQuery }),
    ...(typeof block.path === 'number' && { path: block.path }),
  }
}
