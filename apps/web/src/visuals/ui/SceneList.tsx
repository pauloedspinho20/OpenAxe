import { useMemo } from 'react'
import { HardwareButton, InputField, Select } from '@openaxe/ui'

import { SCENES } from '../registry'
import { NO_FILTER, creatorsOf, filterScenes, type SceneFilter } from '../sceneFilter'
import { SCENE_KINDS, type SceneKind } from '../types'
import styles from './Visuals.module.css'

const CREATORS = creatorsOf(SCENES)

export interface SceneListProps {
  sceneId: string
  filter: SceneFilter
  onFilter: (filter: SceneFilter) => void
  onSelect: (id: string) => void
}

/** The visuals, with a search and filters above them. */
export function SceneList({ sceneId, filter, onFilter, onSelect }: SceneListProps) {
  const scenes = useMemo(() => filterScenes(SCENES, filter), [filter])
  const filtered = filter.query.trim() !== '' || filter.kind !== '' || filter.creator !== ''

  return (
    <>
      <div className={styles.sceneFilters} role="search" aria-label="Find visuals">
        <InputField
          className={styles.sceneSearch}
          type="search"
          placeholder="Search visuals"
          aria-label="Search visuals"
          value={filter.query}
          onChange={(e) => onFilter({ ...filter, query: e.target.value })}
        />
        <Select
          aria-label="Filter by type"
          value={filter.kind}
          onChange={(e) => onFilter({ ...filter, kind: e.target.value as SceneKind | '' })}
        >
          <option value="">All types</option>
          {SCENE_KINDS.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Filter by creator"
          value={filter.creator}
          onChange={(e) => onFilter({ ...filter, creator: e.target.value })}
        >
          <option value="">All creators</option>
          {CREATORS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        {filtered && (
          <HardwareButton
            label="Clear filters"
            size="small"
            fullWidth
            onClick={() => onFilter(NO_FILTER)}
          />
        )}
      </div>
      <nav className={styles.sceneButtons} aria-label="Visuals">
        {scenes.length === 0 && (
          <p className={styles.hint} role="status">
            No visuals match.
          </p>
        )}
        {scenes.map((s) => (
          <HardwareButton
            key={s.id}
            label={s.name}
            fullWidth
            ariaCurrent={s.id === sceneId ? 'page' : false}
            title={s.description}
            onClick={() => onSelect(s.id)}
          />
        ))}
      </nav>
    </>
  )
}
