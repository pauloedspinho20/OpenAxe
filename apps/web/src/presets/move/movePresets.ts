/**
 * Runs the move to presets with eight scenes (issue #713), and the one that gives those
 * channels (issue #732), against the stores.
 *
 * The old stores are only read, so they are the copy of the old data. The new list is
 * written last, and its presence is what says the move is done: interrupted before
 * that, the next start runs it again and writes the same records.
 */
import { listMedia, saveMedia, type SongTone } from '../../media/mediaDb'
import {
  DEFAULT_MIDI_CONFIG,
  loadMidiConfig,
  migrateMidiConfig,
  saveMidiConfig,
  type MidiConfig,
  type StoredMidiConfig,
} from '../../midi/midiConfigStore'
import { loadSceneBank } from '../../scenes/sceneBankStore'
import type { SceneBank } from '../../scenes/types'
import { useMotionStore } from '../../state/motionStore'
import {
  STORE_MIDI,
  STORE_PRESET_BANK,
  STORE_PRESETS,
  STORE_RIG_LIST,
  STORE_RIG_MIDI,
  STORE_RIGS,
  STORE_SCENES,
} from '../../storage/db'
import { kvClear, kvDelete, kvGet, kvGetAll, kvGetAllKeys, kvPut } from '../../storage/kv'
import type { PresetBank } from '../presetBank'
import {
  clearPresetBank,
  createEmptyPresetBank,
  loadPresetBank,
  normalizePresetBank,
  savePresetBank,
} from '../presetBankStore'
import { listPresets, savePreset } from '../presetStore'
import type { Preset } from '../types'
import { planChannels, relinkTone, type ChannelReport } from './planChannels'
import { moveTone, planMove, type MoveReport } from './planMove'

const REPORT_ID = 'move-report'
const CHANNEL_REPORT_ID = 'channel-report'
const CHANNEL_COPY_ID = 'before-channels'

interface StoredReport {
  id: typeof REPORT_ID
  seen: boolean
  report: MoveReport
}

export interface OldStores {
  presets: Preset[]
  presetBank: PresetBank | null
  sceneBank: SceneBank | null
  midiConfig: MidiConfig
}

export async function readOldStores(): Promise<OldStores> {
  const [presets, bank, sceneBank, midi] = await Promise.all([
    kvGetAll<Preset>(STORE_PRESETS),
    kvGet<PresetBank>(STORE_PRESET_BANK, 'default'),
    loadSceneBank(),
    kvGet<StoredMidiConfig>(STORE_MIDI, 'midi-config'),
  ])
  return {
    presets,
    presetBank: bank ? normalizePresetBank(bank) : null,
    sceneBank,
    midiConfig: midi ? migrateMidiConfig(midi) : { ...DEFAULT_MIDI_CONFIG },
  }
}

/** Whether there is anything from before presets had scenes. */
export async function hasOldPresets(): Promise<boolean> {
  const [presets, banks, scenes] = await Promise.all(
    [STORE_PRESETS, STORE_PRESET_BANK, STORE_SCENES].map(kvGetAllKeys),
  )
  return presets!.length + banks!.length + scenes!.length > 0
}

/** Convert old data into the new stores, which must be empty or left by an interrupted run. */
export async function writeMoved(old: OldStores): Promise<void> {
  const plan = planMove({
    presets: old.presets,
    bank: old.presetBank,
    scenes: old.sceneBank,
    mappings: old.midiConfig.mappings,
    cameraTargets: useMotionStore.getState().rigMappings,
  })
  for (const preset of plan.presets) await savePreset(preset)
  await saveMidiConfig({ ...old.midiConfig, mappings: plan.mappings })

  for (const song of await listMedia()) {
    const moved = song.tone && moveTone(song.tone, plan.slotMap)
    if (!moved) continue
    await saveMedia({ ...song, tone: moved.tone })
    if (Object.keys(moved.tone.rig!).length > 0) plan.report.songs.push(song.name)
    if (moved.gaps) plan.report.songsWithGaps.push(song.name)
  }

  // The desktop app and a plugin can start together: whoever is second stops here.
  if (await loadPresetBank()) return
  const report: StoredReport = {
    id: REPORT_ID,
    seen: plan.report.presetsBefore === 0 && plan.report.unreadable.length === 0,
    report: plan.report,
  }
  await kvPut(STORE_RIG_LIST, report)
  await savePresetBank({
    ...createEmptyPresetBank(),
    slots: plan.slots,
    ...(plan.active !== null && { active: plan.active }),
  })
}

/** Move the presets if there are any and it has not been done. Safe to call on every start. */
export async function movePresetsOnce(): Promise<void> {
  if ((await loadPresetBank()) || !(await hasOldPresets())) return
  await writeMoved(await readOldStores())
}

export interface RigStores {
  presets: Preset[]
  presetBank: PresetBank | null
  midiConfig: MidiConfig
}

/**
 * The presets, list and mappings from before channels, kept once they are converted. It
 * is written first, and `pending` until the last write: an interrupted conversion starts
 * again from it, and not from what is half done.
 */
interface ChannelCopy extends RigStores {
  id: typeof CHANNEL_COPY_ID
  pending: boolean
}

interface StoredChannelReport {
  id: typeof CHANNEL_REPORT_ID
  seen: boolean
  report: ChannelReport
}

/** Write presets that hold eight scenes, giving channels to those without. */
export async function writeWithChannels(old: RigStores): Promise<void> {
  const plan = planChannels({
    presets: old.presets,
    bank: old.presetBank,
    mappings: old.midiConfig.mappings,
    knobs: [
      ...old.midiConfig.mappings.flatMap(({ action }) =>
        action.kind === 'param' ? [{ blockId: action.blockId, knob: action.paramKey }] : [],
      ),
      ...useMotionStore
        .getState()
        .rigMappings.map((m) => ({ blockId: m.blockId, knob: m.paramLabel })),
    ],
  })
  for (const preset of plan.presets) await savePreset(preset)
  await saveMidiConfig({ ...old.midiConfig, mappings: plan.mappings })
  if (plan.links.size > 0) {
    await relinkSongs((tone) => relinkTone(tone, plan.links), plan.report.songs)
  }
  if (plan.report.presets + plan.report.unreadable.length > 0) {
    const report: StoredChannelReport = { id: CHANNEL_REPORT_ID, seen: false, report: plan.report }
    await kvPut(STORE_RIG_LIST, report)
  }
  await savePresetBank(plan.bank)
}

async function relinkSongs(relink: (tone: SongTone) => SongTone | null, names: string[]) {
  for (const song of await listMedia()) {
    const tone = song.tone && relink(song.tone)
    if (!tone) continue
    await saveMedia({ ...song, tone })
    names.push(song.name)
  }
}

const loadChannelCopy = () => kvGet<ChannelCopy>(STORE_RIG_LIST, CHANNEL_COPY_ID)

/** Give the presets channels if that has not been done. Safe to call on every start. */
export async function addChannelsOnce(): Promise<void> {
  let copy = await loadChannelCopy()
  if (copy && !copy.pending) return
  if (!copy) {
    const presets = await listPresets()
    const none = presets.every((p) => p.hasChannels)
    copy = {
      id: CHANNEL_COPY_ID,
      pending: !none,
      presets: none ? [] : presets,
      presetBank: none ? null : await loadPresetBank(),
      midiConfig: none ? DEFAULT_MIDI_CONFIG : await loadMidiConfig(),
    }
    await kvPut(STORE_RIG_LIST, copy)
    if (none) return
  }
  await writeWithChannels(copy)
  await kvPut(STORE_RIG_LIST, { ...copy, pending: false })
}

/** The presets from before channels, or null when there were none or they were deleted. */
export async function readChannelCopy(): Promise<RigStores | null> {
  const copy = await loadChannelCopy()
  return copy && copy.presets.length > 0 ? copy : null
}

/** Convert the copy again over the presets in use. Presets made since stay, out of the list. */
export async function restoreChannelCopy(): Promise<void> {
  const copy = await loadChannelCopy()
  if (!copy || copy.presets.length === 0) throw new Error('There are no old presets to restore')
  await kvPut(STORE_RIG_LIST, { ...copy, pending: true })
  for (const preset of copy.presets) await savePreset(preset)
  await addChannelsOnce()
}

export async function deleteChannelCopy(): Promise<void> {
  const copy = await loadChannelCopy()
  if (copy) await kvPut(STORE_RIG_LIST, { ...copy, presets: [], presetBank: null })
}

/**
 * Forget the presets, list and mappings of the new kind. The list goes first (see above).
 * The copy from before channels stays.
 */
export async function clearRigStores(): Promise<void> {
  await clearPresetBank()
  await kvDelete(STORE_RIG_LIST, REPORT_ID)
  await kvDelete(STORE_RIG_LIST, CHANNEL_REPORT_ID)
  await kvClear(STORE_RIGS)
  await kvClear(STORE_RIG_MIDI)
}

/** Replace the current presets with a new conversion of the old ones. Reload afterwards. */
export async function restoreOldPresets(): Promise<void> {
  if (!(await hasOldPresets())) throw new Error('There are no old presets to restore')
  await clearRigStores()
  await movePresetsOnce()
}

/** Delete the copy of the old data. The presets in use are not touched. */
export async function deleteOldPresets(): Promise<void> {
  for (const store of [STORE_PRESETS, STORE_PRESET_BANK, STORE_SCENES, STORE_MIDI]) {
    await kvClear(store)
  }
}

export async function loadMoveReport(): Promise<{ report: MoveReport; seen: boolean } | null> {
  return (await kvGet<StoredReport>(STORE_RIG_LIST, REPORT_ID)) ?? null
}

export async function loadChannelReport(): Promise<{
  report: ChannelReport
  seen: boolean
} | null> {
  return (await kvGet<StoredChannelReport>(STORE_RIG_LIST, CHANNEL_REPORT_ID)) ?? null
}

async function markSeen(id: string): Promise<void> {
  const stored = await kvGet<{ seen: boolean }>(STORE_RIG_LIST, id)
  if (stored && !stored.seen) await kvPut(STORE_RIG_LIST, { ...stored, seen: true })
}

export const markMoveReportSeen = () => markSeen(REPORT_ID)
export const markChannelReportSeen = () => markSeen(CHANNEL_REPORT_ID)
