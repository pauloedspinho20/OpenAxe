import { SCENE_KINDS, type SceneDefinition, type SceneKind } from './types'

export interface SceneFilter {
  readonly query: string
  readonly kind: SceneKind | ''
  readonly creator: string
}

export const NO_FILTER: SceneFilter = { query: '', kind: '', creator: '' }

/** Lower case, without accents. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const kindLabel = (kind: SceneKind) => SCENE_KINDS.find((k) => k.id === kind)?.label ?? ''

/** Scenes that match every filter and every word of the search. */
export function filterScenes(scenes: readonly SceneDefinition[], filter: SceneFilter) {
  const words = fold(filter.query).split(/\s+/).filter(Boolean)
  return scenes.filter((s) => {
    if (filter.kind && s.kind !== filter.kind) return false
    if (filter.creator && s.credit.author !== filter.creator) return false
    const text = fold([s.name, s.credit.author, kindLabel(s.kind), s.description ?? ''].join(' '))
    return words.every((w) => text.includes(w))
  })
}

/** Every creator once, in the order their first scene is listed. */
export function creatorsOf(scenes: readonly SceneDefinition[]): string[] {
  return [...new Set(scenes.map((s) => s.credit.author))]
}
