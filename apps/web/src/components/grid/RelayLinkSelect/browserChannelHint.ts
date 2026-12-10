/**
 * Why a browser lists no interface channels (issue #566), or null when it
 * isn't the browser's doing. Safari/WebKit always reports stereo outputs and
 * never says what an input device supports; Chromium and Firefox say, so a
 * hint only shows when the device has more than the browser delivers.
 */
export function browserChannelHint(
  side: 'in' | 'out',
  delivered: number,
  deviceChannels: number,
  webKit: boolean,
): string | null {
  if (delivered > 2) return null
  const where = 'Use Chromium or the desktop app to reach the rest.'
  if (side === 'in' && deviceChannels > delivered) {
    return `Your interface has ${deviceChannels} inputs, but this browser passes only ${delivered} to the app. ${where}`
  }
  if (webKit) {
    return side === 'out'
      ? `This browser passes only stereo outputs to the app, so no interface outputs are listed. ${where}`
      : `This browser passes at most ${delivered} inputs to the app, so no interface inputs are listed. ${where}`
  }
  return null
}
