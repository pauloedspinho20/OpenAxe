import { useEffect, useMemo, useState } from 'react'
import { HardwareButton, Select, toast } from '@openaxe/ui'
import {
  blockParamsEqual,
  defaultBlockParams,
  getFactoryBlockPresets,
  supportsBlockPresets,
  useBlockPresetStore,
  type BlockPreset,
} from '../../../blockPresets'
import type { Block, BlockKind, EffectParams } from '../../../engine/blocks/Block'
import { useBlockParamValues } from '../../../effects/useBlockParamValues'
import styles from './BlockPresetBar.module.css'

const NONE_VALUE = ''

export interface BlockPresetBarProps {
  kind: BlockKind
  blockId: string | null
  values: EffectParams
  /**
   * `full` renders the complete preset management toolbar (Select, Save, Revert,
   * Save as, Rename, Delete, Reset) inside details dialogs.
   * `compact` renders a space-saving preset Select for the main BlockInspector
   * strip whenever at least one preset exists for `kind`.
   */
  variant?: 'full' | 'compact'
}

export function BlockPresetBar({ kind, blockId, values, variant = 'full' }: BlockPresetBarProps) {
  const hydrated = useBlockPresetStore((s) => s.hydrated)
  const hydrate = useBlockPresetStore((s) => s.hydrate)
  const allUserPresets = useBlockPresetStore((s) => s.userPresets)
  const trackedActiveId = useBlockPresetStore((s) =>
    blockId ? (s.activeByBlockId[blockId] ?? null) : null,
  )

  useEffect(() => {
    if (!hydrated) void hydrate()
  }, [hydrated, hydrate])

  const factoryPresets = useMemo(() => getFactoryBlockPresets(kind), [kind])
  const userPresets = useMemo(
    () => allUserPresets.filter((p) => p.kind === kind),
    [allUserPresets, kind],
  )
  const allPresets = useMemo(
    () => [...factoryPresets, ...userPresets],
    [factoryPresets, userPresets],
  )

  // Group factory presets by category so <Select> renders clean <optgroup> sections.
  const factoryGroups = useMemo(() => {
    const groups = new Map<string, BlockPreset[]>()
    for (const p of factoryPresets) {
      const cat = p.category ?? 'Factory'
      const list = groups.get(cat)
      if (list) list.push(p)
      else groups.set(cat, [p])
    }
    return Array.from(groups.entries())
  }, [factoryPresets])

  // Resolve active preset: prefer the explicitly loaded/saved preset for this
  // blockId; if none was chosen yet in this session, auto-match if current
  // values exactly match a known preset.
  const activePreset = useMemo(() => {
    if (trackedActiveId) {
      const found = allPresets.find((p) => p.id === trackedActiveId)
      if (found) return found
    }
    return allPresets.find((p) => blockParamsEqual(kind, values, p.params)) ?? null
  }, [trackedActiveId, allPresets, kind, values])

  const defaults = useMemo(() => defaultBlockParams(kind), [kind])
  const isAtDefaults = useMemo(
    () => blockParamsEqual(kind, values, defaults),
    [kind, values, defaults],
  )
  const isDirty = useMemo(
    () => (activePreset ? !blockParamsEqual(kind, values, activePreset.params) : false),
    [activePreset, kind, values],
  )

  const [editing, setEditing] = useState<{ mode: 'new' | 'rename'; name: string } | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  useEffect(() => {
    setEditing(null)
    setConfirmingDelete(false)
  }, [blockId, kind])

  if (!blockId || !supportsBlockPresets(kind)) return null
  if (variant === 'compact' && allPresets.length === 0) return null

  const { applyPreset, resetToDefaults, createPreset, updatePreset, renamePreset, deletePreset } =
    useBlockPresetStore.getState()

  const handleSelectChange = (presetId: string) => {
    setConfirmingDelete(false)
    if (presetId === NONE_VALUE) {
      resetToDefaults(blockId, kind)
      return
    }
    const picked = allPresets.find((p) => p.id === presetId)
    if (picked) applyPreset(blockId, picked)
  }

  const placeholderLabel = isAtDefaults ? 'Init / Default' : 'Custom settings'

  const selectControl = (
    <Select
      value={activePreset?.id ?? NONE_VALUE}
      aria-label="Block preset"
      title={activePreset?.description ?? 'Load a preset for this block'}
      onChange={(e) => handleSelectChange(e.target.value)}
      className={variant === 'compact' ? styles.selectCompact : undefined}
    >
      <option value={NONE_VALUE}>{placeholderLabel}</option>
      {factoryGroups.map(([groupLabel, items]) => (
        <optgroup key={`factory:${groupLabel}`} label={groupLabel}>
          {items.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </optgroup>
      ))}
      {userPresets.length > 0 && (
        <optgroup label="User">
          {userPresets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </optgroup>
      )}
    </Select>
  )

  if (variant === 'compact') {
    return (
      <div className={styles.barCompact}>
        {selectControl}
        <span className={`label ${styles.compactLabel}`}>Block Preset</span>
      </div>
    )
  }

  const commitEdit = async () => {
    if (!editing) return
    const trimmed = editing.name.trim()
    if (!trimmed) return
    if (editing.mode === 'new') {
      await createPreset(blockId, kind, trimmed, values)
      toast.success(`Saved block preset “${trimmed}”`)
    } else if (activePreset && !activePreset.factory) {
      await renamePreset(activePreset.id, trimmed)
      toast.success(`Renamed preset to “${trimmed}”`)
    }
    setEditing(null)
  }

  if (editing) {
    return (
      <div className={`${styles.bar} ${styles.barFull}`}>
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault()
            void commitEdit()
          }}
        >
          <span className={styles.prefixLabel}>
            {editing.mode === 'new' ? 'New Preset' : 'Rename Preset'}
          </span>
          <input
            className={styles.nameInput}
            type="text"
            name="blockPresetName"
            autoFocus
            maxLength={60}
            value={editing.name}
            placeholder="Preset name"
            aria-label="Block preset name"
            autoComplete="off"
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                setEditing(null)
              }
            }}
          />
          <HardwareButton
            type="submit"
            size="small"
            variant="accent"
            label={editing.mode === 'new' ? 'Save' : 'Rename'}
            disabled={!editing.name.trim()}
          />
          <HardwareButton
            type="button"
            size="small"
            label="Cancel"
            onClick={() => setEditing(null)}
          />
        </form>
      </div>
    )
  }

  if (confirmingDelete && activePreset && !activePreset.factory) {
    return (
      <div className={`${styles.bar} ${styles.barFull}`}>
        <span className={styles.confirmPrompt}>Delete “{activePreset.name}”?</span>
        <HardwareButton
          type="button"
          size="small"
          variant="danger"
          label="Confirm Delete"
          onClick={() => {
            const name = activePreset.name
            void deletePreset(activePreset.id).then(() => {
              toast.success(`Deleted block preset “${name}”`)
            })
            setConfirmingDelete(false)
          }}
        />
        <HardwareButton
          type="button"
          size="small"
          label="Cancel"
          onClick={() => setConfirmingDelete(false)}
        />
      </div>
    )
  }

  return (
    <div className={`${styles.bar} ${styles.barFull}`}>
      <span className={styles.prefixLabel}>Block Preset</span>
      <div className={styles.selectWrap}>{selectControl}</div>
      {isDirty && (
        <span
          className={styles.dirtyDot}
          title="Modified since preset was loaded"
          aria-label="Modified preset"
        />
      )}
      <div className={styles.actions}>
        {activePreset && !activePreset.factory && isDirty && (
          <HardwareButton
            type="button"
            size="small"
            variant="accent"
            label="Save"
            title={`Overwrite “${activePreset.name}” with current controls`}
            onClick={() => {
              void updatePreset(activePreset.id, values).then(() => {
                toast.success(`Updated block preset “${activePreset.name}”`)
              })
            }}
          />
        )}
        {activePreset && isDirty && (
          <HardwareButton
            type="button"
            size="small"
            label="Revert"
            title={`Restore “${activePreset.name}”`}
            onClick={() => applyPreset(blockId, activePreset)}
          />
        )}
        <HardwareButton
          type="button"
          size="small"
          label="SAVE AS"
          title="Save current block settings as a reusable user preset"
          onClick={() =>
            setEditing({
              mode: 'new',
              name: activePreset ? `${activePreset.name} Copy` : '',
            })
          }
        />
        {activePreset && !activePreset.factory && (
          <>
            <HardwareButton
              type="button"
              size="small"
              label="Rename"
              onClick={() => setEditing({ mode: 'rename', name: activePreset.name })}
            />
            <HardwareButton
              type="button"
              size="small"
              variant="danger"
              label="Delete"
              onClick={() => setConfirmingDelete(true)}
            />
          </>
        )}
        <HardwareButton
          type="button"
          size="small"
          label="Reset"
          title="Reset all controls on this block to their defaults"
          disabled={isAtDefaults && !activePreset}
          onClick={() => resetToDefaults(blockId, kind)}
        />
      </div>
      {activePreset?.description && (
        <p className={styles.description} title={activePreset.description}>
          {activePreset.description}
        </p>
      )}
    </div>
  )
}

/**
 * Self-subscribing wrapper for `BlockInspector` and `NamModelDetails`, keeping
 * parameter subscriptions isolated from the parent inspector layout.
 */
export function LiveBlockPresetBar({
  kind,
  blockId,
  block,
  variant = 'compact',
}: {
  kind: BlockKind
  blockId: string
  block: Block | null
  variant?: 'full' | 'compact'
}) {
  const { values } = useBlockParamValues(blockId, block)
  return <BlockPresetBar kind={kind} blockId={blockId} values={values} variant={variant} />
}
