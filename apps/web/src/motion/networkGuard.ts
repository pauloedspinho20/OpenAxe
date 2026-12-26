/**
 * Refuses every request that leaves our own origin (PRD §8.3).
 *
 * MediaPipe's bundle posts usage metrics to Google by default. The page's CSP
 * is a <meta> tag, and a <meta> policy does not apply inside a worker loaded
 * from a URL, so the vision worker has to block the request itself. Install it
 * before importing MediaPipe.
 */
interface GuardScope {
  location: { href: string; origin: string }
  fetch?: typeof fetch
  XMLHttpRequest?: typeof XMLHttpRequest
  WebSocket?: unknown
  navigator?: { sendBeacon?: unknown }
}

export function isSameOriginUrl(url: string, base: { href: string; origin: string }): boolean {
  try {
    const resolved = new URL(url, base.href)
    if (resolved.protocol === 'data:') return true
    // A blob: URL's origin is the origin that created it.
    return resolved.origin === base.origin
  } catch {
    return false
  }
}

export function installNetworkGuard(scope: GuardScope): void {
  const refuse = (url: string) => new TypeError(`Blocked request to another origin: ${url}`)

  const realFetch = scope.fetch
  if (realFetch) {
    scope.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!isSameOriginUrl(url, scope.location)) return Promise.reject(refuse(url))
      return realFetch.call(scope, input, init)
    }) as typeof fetch
  }

  const Xhr = scope.XMLHttpRequest
  if (Xhr) {
    const open = Xhr.prototype.open as (...args: unknown[]) => void
    Xhr.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
      const url = String(args[1])
      if (!isSameOriginUrl(url, scope.location)) throw refuse(url)
      open.apply(this, args)
    } as typeof Xhr.prototype.open
  }

  // Nothing in the vision worker needs these.
  if (scope.navigator && 'sendBeacon' in scope.navigator) {
    Object.defineProperty(scope.navigator, 'sendBeacon', { value: () => false })
  }
  if ('WebSocket' in scope) scope.WebSocket = undefined
}
