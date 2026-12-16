/**
 * WebKit (Safari, iOS browsers, WebKitGTK) freezes or crashes the page when
 * `AudioDestinationNode.maxChannelCount` is read on a live context: push CI's
 * WebKitGTK run reaches 'ready' and then stops responding at exactly that read
 * (docs/known-issues.md). Chromium-based browsers also say "AppleWebKit" in
 * their UA but carry a `Chrome/` or `Chromium/` token; Firefox has neither.
 */
export function isWebKitEngine(userAgent: string = globalThis.navigator?.userAgent ?? ''): boolean {
  return /AppleWebKit\//.test(userAgent) && !/(Chrome|Chromium)\//.test(userAgent)
}

/**
 * The destination's usable output channel count, or plain stereo on WebKit,
 * where the property is never read (see `isWebKitEngine`).
 */
export function readMaxOutputChannels(ctx: BaseAudioContext, userAgent?: string): number {
  if (isWebKitEngine(userAgent)) return 2
  return Math.max(1, ctx.destination.maxChannelCount || 2)
}
