/**
 * THEORY settings that survive leaving the view.
 *
 * TheoryView unmounts when the LEARN sub-view changes, so plain `useState`
 * reset the root, scale, tuning, typed chart and so on. Each setting is kept
 * under one localStorage record (`openaxe:theory`); a stored value is used
 * only if it has the default's type and passes the optional check, so a
 * renamed scale or a hand-edited record falls back to the default.
 */
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'

export const THEORY_STORAGE_KEY = 'openaxe:theory'

export function readAll(): Record<string, unknown> {
  try {
    const raw =
      typeof localStorage === 'undefined' ? null : localStorage.getItem(THEORY_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function writeOne(name: string, value: unknown): void {
  writeStored({ [name]: value })
}

/**
 * Several settings at once. A mode that hands off to another one (Scales →
 * Chords with a chord picked) writes the target's settings first, then
 * switches: the new mode reads them when it mounts.
 */
export function writeStored(patch: Record<string, unknown>): void {
  try {
    localStorage.setItem(THEORY_STORAGE_KEY, JSON.stringify({ ...readAll(), ...patch }))
  } catch {
    // Private mode / quota: the setting just doesn't persist.
  }
}

type Stored<T> = [T, Dispatch<SetStateAction<T>>]

// Plain defaults widen to string / number; pass a type argument for unions.
export function useStored(
  name: string,
  initial: string,
  valid?: (value: string) => boolean,
): Stored<string>
export function useStored(
  name: string,
  initial: number,
  valid?: (value: number) => boolean,
): Stored<number>
export function useStored<T extends string | number | boolean>(
  name: string,
  initial: T,
  valid?: (value: T) => boolean,
): Stored<T>
export function useStored<T extends string | number | boolean>(
  name: string,
  initial: T,
  valid?: (value: T) => boolean,
): Stored<T> {
  const [value, setValue] = useState<T>(() => {
    const stored = readAll()[name]
    return typeof stored === typeof initial && (!valid || valid(stored as T))
      ? (stored as T)
      : initial
  })
  useEffect(() => writeOne(name, value), [name, value])
  return [value, setValue]
}
