/**
 * Switch for presets with eight scenes (issue #712), while they are being built.
 * Development builds only: open the app with `?preset-scenes=1` to turn it on and
 * `?preset-scenes=0` to turn it off. It must not reach users before the data move
 * (#713), as the preset format can still change.
 */
const KEY = 'openaxe:preset-scenes'

function read(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false
  try {
    const param = new URLSearchParams(window.location.search).get('preset-scenes')
    if (param !== null) window.localStorage.setItem(KEY, param === '1' ? '1' : '0')
    return window.localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

let enabled = read()

export function presetScenesEnabled(): boolean {
  return enabled
}

export function setPresetScenesForTests(on: boolean): void {
  enabled = on
}
