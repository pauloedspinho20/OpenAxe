/**
 * Song -> rig tone (issue #205): the scene a song uses, the slot each section
 * plays, and the follower that switches the rig while the song plays.
 * Switching goes through SceneNavigator, the same serialized path the scene
 * bar, keyboard and MIDI footswitches use.
 */
import { HardwareButton, HardwareSwitch, Select } from '@openaxe/ui'
import { useEffect, useRef, useState } from 'react'

import { presetScenesEnabled } from '../config/presetScenes'
import { getPreset, listPresets } from '../presets/presetStore'
import { PRESET_SCENE_COUNT } from '../presets/scenes'
import type { Preset } from '../presets/types'
import { SceneNavigator } from '../scenes/sceneNavigator'
import { SLOTS_PER_SCENE } from '../scenes/types'
import { usePresetBankStore } from '../state/presetBankStore'
import { useSceneStore } from '../state/sceneStore'
import styles from './MediaCenter.module.css'
import type { RigTone, SongTone } from './mediaDb'
import * as I from './tabs/tabIcons'
import t from './tabs/TabWorkspace.module.css'
import { rigAt, slotAt, START_KEY, withRig, withSection, type ToneSection } from './tone'

/** Names of the presets a song's tone uses (its sections' slots), for a practice pack. */
export async function tonePresetNames(tone: SongTone | null | undefined): Promise<string[]> {
  if (presetScenesEnabled()) {
    const ids = [...new Set(Object.values(tone?.rig ?? {}).map((r) => r.presetId))]
    const presets = await Promise.all(ids.map((id) => getPreset(id)))
    return presets.flatMap((p) => (p ? [p.name] : []))
  }
  if (!tone || tone.scene === null) return []
  const slots = useSceneStore.getState().scenes[tone.scene]?.slots ?? []
  const bank = usePresetBankStore.getState().slots
  const used = [...new Set(Object.values(tone.sections))]
  const names = await Promise.all(
    (used.length ? used : [0]).map(async (i) => {
      const bankSlot = slots[i]
      const id = bankSlot != null ? bank[bankSlot] : null
      return id ? ((await getPreset(id))?.name ?? null) : null
    }),
  )
  return names.filter((n): n is string => !!n)
}

/** Preset names for the 8 slots of a scene (null = empty slot). */
function useSlotNames(scene: number | null): (string | null)[] {
  const scenes = useSceneStore((s) => s.scenes)
  const bank = usePresetBankStore((s) => s.slots)
  const [names, setNames] = useState<(string | null)[]>([])
  useEffect(() => {
    let cancelled = false
    const slots = scene === null ? [] : (scenes[scene]?.slots ?? [])
    void Promise.all(
      Array.from({ length: SLOTS_PER_SCENE }, async (_, i) => {
        const bankSlot = slots[i]
        const id = bankSlot != null ? bank[bankSlot] : null
        return id ? ((await getPreset(id))?.name ?? null) : null
      }),
    ).then((n) => {
      if (!cancelled) setNames(n)
    })
    return () => {
      cancelled = true
    }
  }, [scene, scenes, bank])
  return names
}

interface ToneLinkProps {
  tone: SongTone | null
  sections: ToneSection[]
  onChange: (tone: SongTone) => void
}

export function ToneLink(props: ToneLinkProps) {
  return presetScenesEnabled() ? <RigToneLink {...props} /> : <SlotToneLink {...props} />
}

function SlotToneLink({ tone, sections, onChange }: ToneLinkProps) {
  const scenes = useSceneStore((s) => s.scenes)
  const scene = tone?.scene ?? null
  const names = useSlotNames(scene)
  const base: SongTone = tone ?? { scene: null, sections: {}, follow: true }
  const slotLabel = (i: number) => `${i + 1}${names[i] ? ` · ${names[i]}` : ' · (empty)'}`
  return (
    <div className={t.recPanel}>
      <label className={t.textField} title="The rig scene (bank of 8 presets) this song uses">
        <I.ToneIcon size={14} />
        <Select
          value={scene ?? ''}
          onChange={(e) =>
            onChange({ ...base, scene: e.target.value === '' ? null : Number(e.target.value) })
          }
          aria-label="Rig scene for this song"
        >
          <option value="">No linked tone</option>
          {scenes.map((s) => (
            <option key={s.index} value={s.index}>
              Scene {s.index + 1}
              {s.name ? ` · ${s.name}` : ''}
            </option>
          ))}
        </Select>
      </label>
      {scene !== null && (
        <>
          <div className={t.tapRow}>
            <HardwareButton
              size="small"
              label="Apply now"
              title="Switch the rig to this song's tone"
              onClick={() => {
                void SceneNavigator.goToScene(scene).then(() => {
                  const slot = slotAt(base, sections, 0)
                  if (slot !== null) void SceneNavigator.goToSlot(slot)
                })
              }}
            />
            <label
              className={styles.check}
              title="Switch slots at each section while the song plays"
            >
              <input
                type="checkbox"
                checked={base.follow}
                onChange={(e) => onChange({ ...base, follow: e.target.checked })}
              />
              Follow sections
            </label>
          </div>
          <ul className={t.toneList}>
            {sections.map((s) => (
              <li key={s.key}>
                <span title={s.label}>{s.label}</span>
                <Select
                  value={base.sections[s.key] ?? ''}
                  onChange={(e) =>
                    onChange(
                      withSection(
                        base,
                        s.key,
                        e.target.value === '' ? null : Number(e.target.value),
                      ),
                    )
                  }
                  aria-label={`Slot for ${s.label}`}
                >
                  <option value="">{s.key === START_KEY ? '(scene default)' : '(keep)'}</option>
                  {Array.from({ length: SLOTS_PER_SCENE }, (_, i) => (
                    <option key={i} value={i}>
                      {slotLabel(i)}
                    </option>
                  ))}
                </Select>
              </li>
            ))}
          </ul>
          {sections.length <= 1 && (
            <p className={t.hint}>Add section markers to switch tones as the song moves on.</p>
          )}
        </>
      )}
    </div>
  )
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
function RigToneLink({ tone, sections, onChange }: ToneLinkProps) {
  const presets = usePlacedPresets()
  const linked = Object.keys(tone?.rig ?? {}).length > 0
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

export function useToneFollower(
  tone: SongTone | null | undefined,
  sections: ToneSection[],
  at: number,
  playing: boolean,
): void {
  const withScenes = presetScenesEnabled()
  useSlotFollower(withScenes ? null : tone, sections, at, playing)
  useRigFollower(withScenes ? tone : null, sections, at, playing)
}

/** Follow the song through presets and scenes: its start when it opens, then each section. */
function useRigFollower(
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

/**
 * Follow the song: switch to its scene when it opens, then to each section's
 * slot while it plays. `at` is the playback position on the sections' scale,
 * already looked ahead a little so the preset is in place on the downbeat.
 */
function useSlotFollower(
  tone: SongTone | null | undefined,
  sections: ToneSection[],
  at: number,
  playing: boolean,
): void {
  const scene = tone?.scene ?? null
  const busy = useRef(false)
  // Opening the song (or linking a scene) switches the rig to it.
  useEffect(() => {
    if (scene === null || !SceneNavigator.isReady()) return
    if (SceneNavigator.getActive().scene === scene) return
    busy.current = true
    void SceneNavigator.goToScene(scene).finally(() => {
      busy.current = false
    })
  }, [scene])

  const wanted = playing && tone?.follow ? slotAt(tone, sections, at) : null
  useEffect(() => {
    if (wanted === null || scene === null || busy.current || !SceneNavigator.isReady()) return
    const active = SceneNavigator.getActive()
    if (active.scene === scene && active.slot === wanted) return
    busy.current = true
    const go =
      active.scene === scene
        ? SceneNavigator.goToSlot(wanted)
        : SceneNavigator.goToScene(scene).then(() => SceneNavigator.goToSlot(wanted))
    void go.finally(() => {
      busy.current = false
    })
  }, [wanted, scene])
}
