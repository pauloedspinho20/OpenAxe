/**
 * Gate for the Mini-DAW Studio feature (issue #701).
 * Hidden by default; set `VITE_ENABLE_STUDIO=1` (or `true`) to enable.
 */
export function isStudioEnabled(): boolean {
  const raw = (import.meta.env.VITE_ENABLE_STUDIO as string | undefined)?.trim().toLowerCase()
  return raw === '1' || raw === 'true'
}
