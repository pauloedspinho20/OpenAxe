/**
 * Song -> rig tone (issue #205): which scene a song uses and which of its
 * slots each section plays. Pure helpers; the follower and UI build on them.
 */
import type { RigTone, SongTone } from './mediaDb'

export interface ToneSection {
  /** "start", "bar:<index>" for tabs, or a marker id for backing tracks. */
  key: string
  label: string
  /** Where the section starts on the song's timeline (seconds or bar index). */
  at: number
}

export const START_KEY = 'start'

/**
 * The slot to play at `at` (same unit as the sections): the slot of the last
 * section starting at or before it that has one, else the start slot.
 */
export function slotAt(
  tone: SongTone | null | undefined,
  sections: ToneSection[],
  at: number,
): number | null {
  if (!tone || tone.scene === null) return null
  return assignedAt(tone.sections, sections, at)
}

/** The preset and scene to play at `at`, by the same rule (issue #712). */
export function rigAt(
  tone: SongTone | null | undefined,
  sections: ToneSection[],
  at: number,
): RigTone | null {
  return tone?.rig ? assignedAt(tone.rig, sections, at) : null
}

function assignedAt<T>(assigned: Record<string, T>, sections: ToneSection[], at: number): T | null {
  let found = assigned[START_KEY] ?? null
  let best = -Infinity
  for (const s of sections) {
    const value = assigned[s.key]
    if (s.key === START_KEY || value === undefined) continue
    if (s.at <= at && s.at >= best) {
      best = s.at
      found = value
    }
  }
  return found
}

export function withRig(
  tone: SongTone | null | undefined,
  key: string,
  value: RigTone | null,
): SongTone {
  const base: SongTone = tone ?? { scene: null, sections: {}, follow: true }
  const rig = { ...base.rig }
  if (value === null) delete rig[key]
  else rig[key] = value
  return { ...base, rig }
}

export function withSection(
  tone: SongTone | null | undefined,
  key: string,
  slot: number | null,
): SongTone {
  const base: SongTone = tone ?? { scene: null, sections: {}, follow: true }
  const sections = { ...base.sections }
  if (slot === null) delete sections[key]
  else sections[key] = slot
  return { ...base, sections }
}
