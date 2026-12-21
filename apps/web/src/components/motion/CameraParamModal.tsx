import { useState } from 'react'
import { create } from 'zustand'
import { Dialog, HardwareButton, HardwareSwitch, HelpIcon, Select } from '@openaxe/ui'
import { startTour } from '../../onboarding/tourRunner'
import { MOTION_FEATURES } from '../../motion/features'
import type { RigCurve } from '../../motion/rigControl'
import type { MotionFeatureId } from '../../motion/types'
import { getShellKind } from '../../native/openaxe'
import { useMotionStore } from '../../state/motionStore'
import styles from './camera.module.css'

export interface CameraParamTarget {
  blockId: string
  paramKey: string
  paramLabel: string
}

interface CameraParamModalState {
  target: CameraParamTarget | null
  openFor: (target: CameraParamTarget) => void
  close: () => void
}

export const useCameraParamModal = create<CameraParamModalState>()((set) => ({
  target: null,
  openFor: (target) => set({ target }),
  close: () => set({ target: null }),
}))

/**
 * Right-click knob → "Control with camera…" modal (PRD §6.4 R1, R2, R5).
 */
export function CameraParamModal() {
  const target = useCameraParamModal((s) => s.target)
  const close = useCameraParamModal((s) => s.close)
  if (!target || getShellKind() === 'plugin') return null
  return <CameraParamModalBody target={target} onClose={close} />
}

function CameraParamModalBody({
  target,
  onClose,
}: {
  target: CameraParamTarget
  onClose: () => void
}) {
  const existing = useMotionStore((s) =>
    s.rigMappings.find((m) => m.blockId === target.blockId && m.paramKey === target.paramKey),
  )
  const upsertRigMapping = useMotionStore((s) => s.upsertRigMapping)
  const removeRigMapping = useMotionStore((s) => s.removeRigMapping)

  const [featureId, setFeatureId] = useState<MotionFeatureId>(existing?.featureId ?? 'mouthOpen')
  const [min, setMin] = useState(existing?.min ?? 0)
  const [max, setMax] = useState(existing?.max ?? 1)
  const [invert, setInvert] = useState(existing?.invert ?? false)
  const [curve, setCurve] = useState<RigCurve>(existing?.curve ?? 'ease')

  const handleSave = () => {
    upsertRigMapping({
      id: existing?.id ?? `rig:${target.blockId}:${target.paramKey}`,
      blockId: target.blockId,
      paramKey: target.paramKey,
      paramLabel: target.paramLabel,
      featureId,
      min,
      max,
      invert,
      curve,
    })
    onClose()
  }

  const handleRemove = () => {
    if (existing) removeRigMapping(existing.id)
    onClose()
  }

  return (
    <Dialog
      open={true}
      onClose={onClose}
      title={`CAMERA CONTROL · ${target.paramLabel.toUpperCase()}`}
      width="min(460px, 92vw)"
      zIndex={320}
      headerActions={
        <HardwareButton
          size="small"
          icon={<HelpIcon size={14} />}
          iconOnly
          label="Tour this dialog"
          title="Tour Camera & Motion Control"
          onClick={() => void startTour('camera-control')}
        />
      }
    >
      <div className={styles.layout} data-tour="camera-param-modal">
        <Select
          label="Movement source"
          value={featureId}
          aria-label="Movement source"
          onChange={(e) => setFeatureId(e.target.value as MotionFeatureId)}
        >
          {MOTION_FEATURES.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label} — {f.description}
            </option>
          ))}
        </Select>

        <div className={styles.controlsGrid}>
          <label className={styles.hintText}>
            <span>Min range ({Math.round(min * 100)}%)</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={min}
              aria-label="Minimum range"
              onChange={(e) => setMin(Number(e.target.value))}
            />
          </label>
          <label className={styles.hintText}>
            <span>Max range ({Math.round(max * 100)}%)</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={max}
              aria-label="Maximum range"
              onChange={(e) => setMax(Number(e.target.value))}
            />
          </label>
        </div>

        <div className={styles.controlsGrid}>
          <Select
            label="Curve"
            value={curve}
            aria-label="Response curve"
            onChange={(e) => setCurve(e.target.value as RigCurve)}
          >
            <option value="linear">Linear</option>
            <option value="ease">Ease</option>
            <option value="expo">Exponential</option>
          </Select>
          <HardwareSwitch label="Invert direction" checked={invert} onChange={setInvert} />
        </div>

        <p className={styles.hintText}>
          Nothing moves until you press &ldquo;Arm RIG&rdquo; while the camera is on.
        </p>

        <div className={styles.row}>
          <HardwareButton label="Save mapping" tone="on" onClick={handleSave} />
          {existing && <HardwareButton label="Remove" variant="danger" onClick={handleRemove} />}
          <HardwareButton label="Cancel" onClick={onClose} />
        </div>
      </div>
    </Dialog>
  )
}
