import { HardwareButton } from '@openaxe/ui'
import { lazy, Suspense, useMemo, useState } from 'react'

import type { MediaItem } from '../mediaDb'
import styles from '../MediaCenter.module.css'
import { TurntableFallback } from './TurntableFallback'
import {
  detectSimpleDevice,
  loadStageModePref,
  saveStageModePref,
  type StageModePref,
} from './turntableTimeline'

const TurntableScene3D = lazy(() => import('./TurntableScene3D'))

export interface PlayerVisualStageProps {
  item: MediaItem
  viewActive: boolean
}

export function PlayerVisualStage({ item, viewActive }: PlayerVisualStageProps) {
  const simpleDevice = useMemo(() => detectSimpleDevice(), [])
  const [pref, setPref] = useState<StageModePref>(loadStageModePref)
  const [webglFailed, setWebglFailed] = useState(false)
  const [cameraView, setCameraView] = useState<'deck' | 'stylus'>('deck')

  const effectiveMode: '3d' | 'simple' =
    webglFailed || pref === 'simple' || (pref === 'auto' && simpleDevice) ? 'simple' : '3d'

  const toggleMode = () => {
    const next: StageModePref = effectiveMode === '3d' ? 'simple' : '3d'
    setWebglFailed(false)
    setPref(next)
    saveStageModePref(next)
  }

  return (
    <div
      className={styles.turntableShell}
      data-stage-mode={effectiveMode}
      data-tour="player-turntable"
    >
      {effectiveMode === '3d' ? (
        <Suspense
          fallback={
            <TurntableFallback
              title={item.name}
              artist={item.artist}
              peaks={item.peaks}
              viewActive={viewActive}
            />
          }
        >
          <TurntableScene3D
            title={item.name}
            artist={item.artist}
            peaks={item.peaks}
            cameraView={cameraView}
            viewActive={viewActive}
            onWebGLFailed={() => setWebglFailed(true)}
          />
        </Suspense>
      ) : (
        <TurntableFallback
          title={item.name}
          artist={item.artist}
          peaks={item.peaks}
          viewActive={viewActive}
        />
      )}

      <div className={styles.stageModeToggle}>
        {effectiveMode === '3d' && (
          <HardwareButton
            size="small"
            label={cameraView === 'deck' ? 'Stylus' : 'Deck'}
            title={
              cameraView === 'deck'
                ? 'Zoom into macro stylus & groove view'
                : 'Return to full turntable deck view'
            }
            onClick={() => setCameraView((v) => (v === 'deck' ? 'stylus' : 'deck'))}
          />
        )}
        <HardwareButton
          size="small"
          label={effectiveMode === '3d' ? 'Simple' : '3D'}
          title={
            effectiveMode === '3d'
              ? 'Switch to lightweight 2D turntable view'
              : 'Switch to 3D vinyl turntable view'
          }
          onClick={toggleMode}
        />
      </div>

      <div className={styles.turntableCredit}>
        Vinyl deck by{' '}
        <a
          href="https://github.com/rauchg/vinyl"
          target="_blank"
          rel="noopener noreferrer"
          className={styles.turntableCreditLink}
        >
          Guillermo Rauch (rauchg/vinyl)
        </a>
      </div>
    </div>
  )
}
