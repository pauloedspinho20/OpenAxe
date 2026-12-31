import { HardwareKnob, Select } from '@openaxe/ui'
import { useAiRigStore } from '../../../ai/aiStore'
import { findFactoryPreset, type CompileBlueprintResult } from '../../../ai/blueprintToPreset'
import type { RigBlueprint } from '../../../ai/blueprint'
import { getFactoryBlockPresets } from '../../../blockPresets/factoryBlockPresets'
import { CapturePicker } from './CapturePicker'
import { ChannelPicker } from './ChannelPicker'
import { mutedPaths, type RigBlock } from './rigBlocks'
import styles from './AiRigDialog.module.css'

const formatDb = (db: number) => `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`
const formatPan = (pan: number) => {
  const percent = Math.round(Math.abs(pan) * 100)
  return percent === 0 ? 'C' : `${pan < 0 ? 'L' : 'R'}${percent}`
}

export interface RigBlockPanelProps {
  rig: RigBlock
  blueprint: RigBlueprint
  compiled: CompileBlueprintResult
  scene: number
}

/** What can be changed on one block: its captures, its block preset, or the Mixer's levels. */
export function RigBlockPanel(props: RigBlockPanelProps) {
  const { rig, blueprint, compiled, scene } = props
  const { block } = rig
  if (block.id === compiled.paths?.mixerId) return <PathLevels {...props} />

  const captures = compiled.resolutions.filter((r) => r.blockId === block.id)
  const current = captures.find((r) => r.scenes.includes(scene))
  if (current) {
    return (
      <>
        <ChannelPicker
          captures={captures}
          current={current}
          scene={scene}
          sceneCount={blueprint.scenes.length}
        />
        <CapturePicker
          // A refine can ask for other gear on the same channel, which is a new search.
          key={`${block.id}:${current.channel}:${current.match.query}`}
          capture={current}
          showChannel={captures.length > 1}
        />
      </>
    )
  }
  return <PresetPicker rig={rig} blueprint={blueprint} scene={scene} />
}

function PresetPicker({
  rig: { block },
  blueprint,
  scene,
}: Pick<RigBlockPanelProps, 'rig' | 'blueprint' | 'scene'>) {
  const setBlockPreset = useAiRigStore((s) => s.setBlockPreset)
  const presets = getFactoryBlockPresets(block.kind)
  if (presets.length === 0) {
    return <p className={styles.text}>You can edit its settings after you apply the rig.</p>
  }
  const source = blueprint.blocks.find((b) => b.id === block.id)
  const forScene = blueprint.scenes[scene]?.presets?.[block.id]
  const chosen = findFactoryPreset(block.kind, forScene ?? source?.preset)
  const adjusted = Boolean(source?.params || blueprint.scenes[scene]?.params?.[block.id])
  return (
    <>
      <Select
        label="Block preset"
        value={chosen?.id ?? ''}
        onChange={(e) => {
          const slug = e.target.value.split(':')[2]
          if (slug) setBlockPreset(block.id, slug, scene)
        }}
      >
        <option value="" disabled>
          {adjusted ? 'Set by the AI' : 'Default settings'}
        </option>
        {presets.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {preset.name}
          </option>
        ))}
      </Select>
      {chosen?.description && <p className={styles.text}>{chosen.description}</p>}
      {chosen && adjusted && (
        <p className={styles.text}>The AI changed some of its settings for your request.</p>
      )}
      {forScene && blueprint.scenes.length > 1 && (
        <p className={styles.text}>This preset is for this scene only.</p>
      )}
    </>
  )
}

function PathLevels({
  blueprint,
  compiled,
  scene,
}: Pick<RigBlockPanelProps, 'blueprint' | 'compiled' | 'scene'>) {
  const setPathMix = useAiRigStore((s) => s.setPathMix)
  const muted = mutedPaths(compiled, scene)
  return (
    <>
      {compiled.paths?.paths.map((path, i) => {
        const { levelDb = 0, pan = 0 } = blueprint.paths?.[i] ?? {}
        return (
          <div key={i} role="group" aria-label={path.name} className={styles.pathMix}>
            <span className={styles.pathMixName}>
              {i + 1} {path.name}
              {muted[i] && <span className={styles.meta}>Muted in this scene</span>}
            </span>
            <HardwareKnob
              label="Level"
              size={46}
              value={levelDb}
              min={-24}
              max={6}
              step={0.5}
              defaultValue={0}
              formatValue={formatDb}
              onChange={(value) => setPathMix(i, { levelDb: value })}
            />
            <HardwareKnob
              label="Pan"
              size={46}
              value={pan}
              min={-1}
              max={1}
              step={0.05}
              defaultValue={0}
              formatValue={formatPan}
              onChange={(value) => setPathMix(i, { pan: value })}
            />
          </div>
        )
      })}
      <p className={styles.text}>
        If the paths sound thin together, try the Ø button on one of the Mixer’s inputs after you
        apply the rig.
      </p>
    </>
  )
}
