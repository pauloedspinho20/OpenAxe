import { toast } from '@openaxe/ui'

/**
 * Tell the user that a part of the app did not load. Chromium remembers a failed import
 * until the page reloads (docs/known-issues.md), so opening it again is not enough.
 */
export function reportLoadFailure(name: string, error: unknown): void {
  console.warn(`[onDemand] ${name} did not load`, error)
  toast.error(`${name} could not be loaded`, {
    description: 'Check your connection, then reload the app.',
    action: { label: 'Reload', onClick: () => window.location.reload() },
  })
}

/**
 * Whether to fetch code ahead of time. Not without a connection: the failure would last
 * after the connection is back. (Opening a part still tries: the desktop app's files are local.)
 */
export const canPreload = (): boolean => navigator.onLine
