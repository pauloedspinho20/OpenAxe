import { create } from 'zustand'
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { useGraphStore } from '../state/graphStore'
import { STORE_BLOCK_PRESETS } from '../storage/db'
import { kvDelete, kvGet, kvGetAll, kvPut } from '../storage/kv'
import {
  captureBlockPresetParams,
  defaultBlockParams,
  resolveBlockPresetParams,
} from './blockPresetParams'
import { getFactoryBlockPresets } from './factoryBlockPresets'
import type { BlockPreset } from './types'

/** Save (or overwrite) a user block preset in persistent storage. */
export async function saveUserBlockPreset(preset: BlockPreset): Promise<void> {
  if (preset.factory) throw new Error('Cannot overwrite a factory block preset')
  await kvPut(STORE_BLOCK_PRESETS, { ...preset, factory: false })
}

/** Read a user block preset by id, or null if absent. */
export async function getUserBlockPreset(id: string): Promise<BlockPreset | null> {
  const result = await kvGet<BlockPreset>(STORE_BLOCK_PRESETS, id)
  return result ?? null
}

/** Delete a user block preset by id. */
export async function deleteUserBlockPreset(id: string): Promise<void> {
  await kvDelete(STORE_BLOCK_PRESETS, id)
}

/** List all user-saved block presets across every block kind. */
export async function listUserBlockPresets(): Promise<BlockPreset[]> {
  const rows = await kvGetAll<BlockPreset>(STORE_BLOCK_PRESETS)
  return rows
    .filter((r): r is BlockPreset =>
      Boolean(r && typeof r.id === 'string' && typeof r.kind === 'string' && r.params),
    )
    .map((r) => ({ ...r, factory: false }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export interface BlockPresetStoreState {
  hydrated: boolean
  userPresets: BlockPreset[]
  /** Last loaded or saved preset id per placed block instance id. */
  activeByBlockId: Record<string, string>

  hydrate: () => Promise<void>
  applyPreset: (blockId: string, preset: BlockPreset) => void
  resetToDefaults: (blockId: string, kind: BlockKind) => void
  createPreset: (
    blockId: string,
    kind: BlockKind,
    name: string,
    currentValues: EffectParams,
    category?: string,
  ) => Promise<BlockPreset>
  updatePreset: (id: string, currentValues: EffectParams) => Promise<void>
  renamePreset: (id: string, name: string) => Promise<void>
  deletePreset: (id: string) => Promise<void>
}

let hydrateInFlight: Promise<void> | null = null

export const useBlockPresetStore = create<BlockPresetStoreState>()((set, get) => ({
  hydrated: false,
  userPresets: [],
  activeByBlockId: {},

  hydrate: async () => {
    if (get().hydrated) return
    if (hydrateInFlight) return hydrateInFlight
    hydrateInFlight = listUserBlockPresets()
      .then((userPresets) => {
        set({ userPresets, hydrated: true })
      })
      .finally(() => {
        hydrateInFlight = null
      })
    return hydrateInFlight
  },

  applyPreset: (blockId, preset) => {
    const resolved = resolveBlockPresetParams(preset.kind, preset.params)
    useGraphStore.getState().setBlockParams(blockId, resolved)
    set((s) => ({
      activeByBlockId: { ...s.activeByBlockId, [blockId]: preset.id },
    }))
  },

  resetToDefaults: (blockId, kind) => {
    useGraphStore.getState().setBlockParams(blockId, defaultBlockParams(kind))
    set((s) => {
      if (!(blockId in s.activeByBlockId)) return s
      const next = { ...s.activeByBlockId }
      delete next[blockId]
      return { activeByBlockId: next }
    })
  },

  createPreset: async (blockId, kind, name, currentValues, category) => {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('Preset name cannot be empty')
    const now = Date.now()
    const preset: BlockPreset = {
      id: `user:${kind}:${crypto.randomUUID()}`,
      kind,
      name: trimmed,
      ...(category ? { category } : {}),
      factory: false,
      params: captureBlockPresetParams(kind, currentValues),
      createdAt: now,
      updatedAt: now,
    }
    await saveUserBlockPreset(preset)
    set((s) => ({
      userPresets: [...s.userPresets, preset].sort((a, b) => a.name.localeCompare(b.name)),
      activeByBlockId: { ...s.activeByBlockId, [blockId]: preset.id },
    }))
    return preset
  },

  updatePreset: async (id, currentValues) => {
    const existing = get().userPresets.find((p) => p.id === id)
    if (!existing || existing.factory) return
    const updated: BlockPreset = {
      ...existing,
      params: captureBlockPresetParams(existing.kind, currentValues),
      updatedAt: Date.now(),
    }
    await saveUserBlockPreset(updated)
    set((s) => ({
      userPresets: s.userPresets.map((p) => (p.id === id ? updated : p)),
    }))
  },

  renamePreset: async (id, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const existing = get().userPresets.find((p) => p.id === id)
    if (!existing || existing.factory) return
    const updated: BlockPreset = {
      ...existing,
      name: trimmed,
      updatedAt: Date.now(),
    }
    await saveUserBlockPreset(updated)
    set((s) => ({
      userPresets: s.userPresets
        .map((p) => (p.id === id ? updated : p))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
  },

  deletePreset: async (id) => {
    const existing = get().userPresets.find((p) => p.id === id)
    if (!existing || existing.factory) return
    await deleteUserBlockPreset(id)
    set((s) => {
      const activeByBlockId: Record<string, string> = {}
      for (const [blockId, presetId] of Object.entries(s.activeByBlockId)) {
        if (presetId !== id) activeByBlockId[blockId] = presetId
      }
      return {
        userPresets: s.userPresets.filter((p) => p.id !== id),
        activeByBlockId,
      }
    })
  },
}))

/** Combined factory + user presets for a single `BlockKind`. */
export function getBlockPresetsForKind(
  kind: BlockKind,
  userPresets: readonly BlockPreset[],
): BlockPreset[] {
  return [...getFactoryBlockPresets(kind), ...userPresets.filter((p) => p.kind === kind)]
}
