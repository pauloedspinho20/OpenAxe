/**
 * Saving a generated file (the Sheet's HTML page, a loop) as dependably as the
 * browser allows (issue #522):
 *
 * - Chromium offers a real Save dialog (`showSaveFilePicker`), so the user
 *   picks where it goes.
 * - Elsewhere an `<a download>` click. Safari ignores a link that is not in
 *   the document and fails if the blob URL is revoked before the download
 *   has started, so the link is attached and the URL kept for a while.
 *
 * The desktop webview (WKWebView / WebKitGTK) has no download or print
 * handler wired up, so `canSaveOrPrint()` says so and the UI explains
 * instead of offering buttons that do nothing.
 */
import { getShellKind } from '../../native/openaxe'

export type SaveResult = 'saved' | 'cancelled' | 'started'

interface PickerWindow {
  showSaveFilePicker?: (o: {
    suggestedName: string
    types?: { description: string; accept: Record<string, string[]> }[]
  }) => Promise<{
    createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }>
  }>
}

export async function saveFile(
  blob: Blob,
  name: string,
  w: Window = window,
  kind = 'Page',
): Promise<SaveResult> {
  const picker = (w as unknown as PickerWindow).showSaveFilePicker
  if (picker) {
    const ext = name.slice(name.lastIndexOf('.'))
    try {
      const handle = await picker.call(w, {
        suggestedName: name,
        types: [{ description: kind, accept: { [blob.type || 'text/html']: [ext] } }],
      })
      const out = await handle.createWritable()
      await out.write(blob)
      await out.close()
      return 'saved'
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
      // Blocked (cross-origin frame, permissions): fall back to a plain download.
    }
  }
  const doc = w.document
  const url = URL.createObjectURL(blob)
  const a = doc.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  a.style.display = 'none'
  doc.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return 'started'
}

/** Print the document in an iframe. False if the browser refused. */
export function printFrame(frame: HTMLIFrameElement | null): boolean {
  const w = frame?.contentWindow
  if (!w) return false
  try {
    w.focus()
    w.print()
    return true
  } catch {
    return false
  }
}

/** Whether this shell can save files and print from the page. */
export const canSaveOrPrint = () => getShellKind() === 'web'
