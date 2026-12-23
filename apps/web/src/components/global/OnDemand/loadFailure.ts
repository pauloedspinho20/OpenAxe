import { toast } from '@openaxe/ui'

/**
 * Tell the user that a part of the app did not load. Browsers remember a failed import
 * until the page reloads (docs/known-issues.md), so opening it again is not enough.
 */
export function reportLoadFailure(name: string, error: unknown): void {
  console.warn(`[onDemand] ${name} did not load`, error)
  toast.error(`${name} could not be loaded`, {
    description: 'Check your connection, then reload the app.',
    action: { label: 'Reload', onClick: () => void reloadApp() },
  })
}

/** The longest to wait for the files before reloading anyway. */
const REFETCH_MS = 5000

/**
 * Reload the page, fetching the on-demand files again first: WebKit remembers a failed one
 * even after a reload. Vite leaves a preload link for each file it tried to import.
 */
export async function reloadApp(
  reload: () => void = () => window.location.reload(),
): Promise<void> {
  const links = document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')
  const urls = new Set([...links].map((link) => link.href))
  const signal = AbortSignal.timeout(REFETCH_MS)
  await Promise.allSettled([...urls].map((url) => fetch(url, { cache: 'reload', signal })))
  reload()
}

/**
 * Whether to fetch code ahead of time. Not without a connection: the failure would last
 * after the connection is back. (Opening a part still tries: the desktop app's files are local.)
 */
export const canPreload = (): boolean => navigator.onLine
