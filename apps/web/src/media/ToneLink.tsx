/**
 * Song -> rig tone (issue #205): the preset and scene each section of a
 * song plays, and the follower that switches the rig while the song plays.
 * Switching goes through SceneNavigator, the same serialized path the scene
 * bar, keyboard and MIDI footswitches use.
 */
import { HardwareButton, HardwareSwitch, Select } from '@openaxe/ui'
import { useEffect, useState } from 'react'

import { getPreset, listPresets } from '../presets/presetStore'
import { PRESET_SCENE_COUNT } from '../presets/scenes'
import type { Preset } from '../presets/types'
import { SceneNavigator } from '../scenes/sceneNavigator'
import { usePresetBankStore } from '../state/presetBankStore'
import type { RigTone, SongTone } from './mediaDb'
import * as I from './tabs/tabIcons'
import t from './tabs/TabWorkspace.module.css'
import { linkCount, rigAt, START_KEY, withRig, type ToneSection } from './tone'

/** Names of the presets a song's tone uses , for a practice pack. */
export async function tonePresetNames(tone: SongTone | null | undefined): Promise<string[]> {
  const ids = [...new Set(Object.values(tone?.rig ?? {}).map((r) => r.presetId))]
  const presets = await Promise.all(ids.map((id) => getPreset(id)))
  return presets.flatMap((p) => (p ? [p.name] : []))
}

interface ToneLinkProps {
  tone: SongTone | null
  sections: ToneSection[]
  onChange: (tone: SongTone) => void
}

/** The presets in the list, in its order. */
function usePlacedPresets(): Preset[] {
  const bank = usePresetBankStore((s) => s.slots)
  const [presets, setPresets] = useState<Preset[]>([])
  useEffect(() => {
    let cancelled = false
    void listPresets().then((all) => {
      if (cancelled) return
      const byId = new Map(all.map((p) => [p.id, p]))
      setPresets(bank.flatMap((id) => (id && byId.get(id)) || []))
    })
    return () => {
      cancelled = true
    }
  }, [bank])
  return presets
}

/** Each section of the song on a preset and one of its eight scenes (issue #712). */
export function ToneLink({ tone, sections, onChange }: ToneLinkProps) {
  const presets = usePlacedPresets()
  const linked = linkCount(tone) > 0
  return (
    <div className={t.recPanel}>
      <div className={t.tapRow}>
        <I.ToneIcon size={14} />
        <HardwareButton
          size="small"
          label="Apply now"
          title="Switch the rig to this song's tone"
          disabled={!rigAt(tone, sections, 0)}
          onClick={() => {
            const rig = rigAt(tone, sections, 0)
            if (rig) void SceneNavigator.goToRig(rig.presetId, rig.scene)
          }}
        />
        {linked && tone && (
          <HardwareSwitch
            labelPosition="left"
            label="Follow sections"
            checked={tone.follow}
            onChange={(follow) => onChange({ ...tone, follow })}
          />
        )}
      </div>
      <ul className={t.toneList}>
        {sections.map((s) => {
          const rig = tone?.rig?.[s.key]
          const preset = presets.find((p) => p.id === rig?.presetId)
          return (
            <li key={s.key}>
              <span title={s.label}>{s.label}</span>
              <div className={t.toneRig}>
                <Select
                  value={rig?.presetId ?? ''}
                  onChange={(e) =>
                    onChange(
                      withRig(
                        tone,
                        s.key,
                        e.target.value
                          ? { presetId: e.target.value, scene: rig?.scene ?? 0 }
                          : null,
                      ),
                    )
                  }
                  aria-label={`Preset for ${s.label}`}
                >
                  <option value="">{s.key === START_KEY ? 'No linked tone' : '(keep)'}</option>
                  {rig && !preset && <option value={rig.presetId}>Missing preset</option>}
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                {rig && (
                  <Select
                    value={rig.scene}
                    onChange={(e) =>
                      onChange(withRig(tone, s.key, { ...rig, scene: Number(e.target.value) }))
                    }
                    aria-label={`Scene for ${s.label}`}
                  >
                    {Array.from({ length: PRESET_SCENE_COUNT }, (_, i) => (
                      <option key={i} value={i}>
                        {preset?.scenes?.[i]?.name
                          ? `${i + 1} · ${preset.scenes[i].name}`
                          : `Scene ${i + 1}`}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {sections.length <= 1 && (
        <p className={t.hint}>Add section markers to switch tones as the song moves on.</p>
      )}
    </div>
  )
}

/** Follow the song through presets and scenes: its start when it opens, then each section. */
export function useToneFollower(
  tone: SongTone | null | undefined,
  sections: ToneSection[],
  at: number,
  playing: boolean,
): void {
  useRig(tone?.rig?.[START_KEY])
  // Nothing when stopped: the rig stays on the section it was playing.
  useRig(playing && tone?.follow ? rigAt(tone, sections, at) : null)
}

/** Go to a preset and scene when they change. */
function useRig(rig: RigTone | null | undefined): void {
  const presetId = rig?.presetId
  const scene = rig?.scene
  useEffect(() => {
    if (presetId === undefined || scene === undefined || !SceneNavigator.isReady()) return
    void SceneNavigator.goToRig(presetId, scene)
  }, [presetId, scene])
}
