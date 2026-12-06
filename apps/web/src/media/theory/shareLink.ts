/**
 * Shareable THEORY links (issue #522): the current settings (the same record
 * `useStored` keeps) travel in the URL hash, `#theory=<base64url JSON>`, so a
 * teacher can send a student the exact scale, chord, chart or sheet.
 *
 * Opening such a link copies the settings into storage before the app
 * mounts, opens LEARN on THEORY, and clears the hash. Only plain strings,
 * numbers and booleans are kept; `useStored` still checks each value's type
 * and validity when it reads it, so a hand-made link can't break the view.
 */
import { saveSubview } from '../learnSubviews'
import { readAll, THEORY_STORAGE_KEY } from './useStored'

const PREFIX = '#theory='
/** Hash longer than this is ignored: settings are tiny, a huge one is junk. */
const MAX = 8000

const toBase64Url = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const fromBase64Url = (code: string) =>
  new TextDecoder().decode(
    Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
  )

/** Keep only primitive values: the shape `useStored` can read. */
function clean(record: Record<string, unknown>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(record)) {
    if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && isFinite(v)))
      out[k] = v
  }
  return out
}

export function encodeTheory(record: Record<string, unknown>): string {
  return toBase64Url(JSON.stringify(clean(record)))
}

export function decodeTheory(code: string): Record<string, string | number | boolean> | null {
  try {
    const parsed: unknown = JSON.parse(fromBase64Url(code))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? clean(parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** A link to this page that reopens THEORY with the current settings. */
export function theoryLink(href: string = window.location.href): string {
  return `${href.split('#')[0]}${PREFIX}${encodeTheory(readAll())}`
}

/**
 * If the page was opened from a THEORY link, load its settings and point
 * LEARN at THEORY. Returns true when it did (the app then opens LEARN).
 */
export function takeSharedTheory(): boolean {
  if (typeof window === 'undefined') return false
  const hash = window.location.hash
  if (!hash.startsWith(PREFIX) || hash.length > MAX) return false
  const settings = decodeTheory(hash.slice(PREFIX.length))
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
  if (!settings) return false
  try {
    localStorage.setItem(THEORY_STORAGE_KEY, JSON.stringify({ ...readAll(), ...settings }))
  } catch {
    return false
  }
  saveSubview('theory')
  return true
}
