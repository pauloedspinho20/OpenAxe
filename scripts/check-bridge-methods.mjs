#!/usr/bin/env node
// Verifies that every window.openAxe.* method the React app calls is actually
// exposed by both native shells (issue #300 follow-up).
//
// The two shells expose the bridge in completely different ways, and only one
// of them fails loudly when a method is missing:
//
//   - The desktop shell calls webview::bind() for each entry of the table in
//     packages/shared/bridge/methods.cpp, so a missing one leaves the function
//     undefined and the call rejects with a clear error.
//   - The plugin has no such API. Its webview gets a hand-written polyfill
//     (packages/vst3/src/bridge_polyfill.cpp) that walks a literal array of
//     method names and defines one stub per entry. A handler added to
//     VstBridge but not named in that array simply does not exist as far as
//     the UI is concerned - and because the app treats "no bridge method" as
//     "we must be on the web", it silently falls back to browser storage
//     instead of the shared library. That is not a crash, it is data quietly
//     going to the wrong place, which is exactly how the storage bridge was
//     nearly shipped dead.
//
// So: parse the method names out of native/openaxe.ts, and diff them against
// the polyfill array and the dispatch table.
//
// Usage:
//   node scripts/check-bridge-methods.mjs   # exit 1 on drift, no writes
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const TS_BRIDGE = join(ROOT, 'apps/web/src/native/openaxe.ts')
const POLYFILL = join(ROOT, 'packages/vst3/src/bridge_polyfill.cpp')
const VST_DISPATCH = join(ROOT, 'packages/vst3/src/vst_bridge.cpp')
const DESKTOP_BINDS = join(ROOT, 'packages/shared/bridge/methods.cpp')

/** Every method the TS bridge actually invokes: this.call<...>('name', ...). */
function methodsCalledByTheApp() {
  const source = readFileSync(TS_BRIDGE, 'utf8')
  const names = new Set()
  for (const match of source.matchAll(/this\.call<[^>]*>\(\s*'([a-zA-Z]+)'/g)) {
    names.add(match[1])
  }
  for (const match of source.matchAll(/this\.call\(\s*'([a-zA-Z]+)'/g)) {
    names.add(match[1])
  }
  return names
}

/** The literal array the plugin's polyfill binds. */
function methodsInPolyfill() {
  const source = readFileSync(POLYFILL, 'utf8')
  const start = source.indexOf('var methods = [')
  if (start === -1) throw new Error('check-bridge-methods: no `var methods = [` in the polyfill')
  const end = source.indexOf('];', start)
  if (end === -1) throw new Error('check-bridge-methods: unterminated methods array')
  const names = new Set()
  for (const match of source.slice(start, end).matchAll(/"([a-zA-Z]+)"/g)) names.add(match[1])
  return names
}

function namesMatching(path, pattern) {
  const source = readFileSync(path, 'utf8')
  const names = new Set()
  for (const match of source.matchAll(pattern)) names.add(match[1])
  return names
}

const called = methodsCalledByTheApp()
const polyfill = methodsInPolyfill()
const vstDispatch = namesMatching(VST_DISPATCH, /method == "openAxe\.([a-zA-Z]+)"/g)
const desktopBinds = namesMatching(DESKTOP_BINDS, /"openAxe\.([a-zA-Z]+)"/g)

/**
 * Methods a shell legitimately does not implement, with the reason. Kept
 * explicit rather than letting the check be loose: the whole point is that a
 * missing method is invisible at runtime, so "we meant to skip that one" has
 * to be written down somewhere the next person will see.
 */
const EXPECTED_ABSENT = {
  desktop: {
    hostMidi:
      "plugin-only (#712): the DAW's MIDI for the plugin window; the desktop shell reads MIDI ports itself",
    getState:
      'plugin-only: useNativeAudioEngine calls adoptFromCore() behind ' +
      '!shellOwnsAudioDevice(), so the desktop shell never reaches it — there ' +
      'the browser store, not the core graph, is the source of truth',
  },
  plugin: {
    stageBegin:
      'desktop and Android only (#367): beginStage() finds it missing and applyPreset rebuilds the live rig',
    stageCommit: 'desktop and Android only (#367): only reached after stageBegin succeeded',
    stageDiscard: 'desktop and Android only (#367): only reached after stageBegin succeeded',
    switchActive:
      'desktop and Android only (#367): reports a staged switch, which a plugin never has',
    loadDIWav: 'needs an own audio device: the DI player is hidden in plugins, where the DAW plays',
    playDI: 'needs an own audio device: the DI player is hidden in plugins, where the DAW plays',
    stopDI: 'needs an own audio device: power-off clean-up, whose rejection is caught',
    player: 'needs an own audio device: PLAYER and TABS audio, views the plugin does not have',
    capture:
      'desktop-only: hardware duplex re-amping and optional local nam CLI bridge; DAW owns I/O in plugins',
    setOutputChannel:
      'desktop-only: selects physical device output channels; DAW owns output bus routing in plugins',
    midiInputs:
      'desktop-only: the shell reads MIDI ports natively (issue #594); a plugin gets MIDI from the host event bus',
    midiSelectInput:
      'desktop-only: native MIDI port selection (issue #594); the DAW routes MIDI to a plugin',
    midiSetDevices:
      'desktop-only: multi-device MIDI routing rules (issue #663); the DAW routes MIDI to a plugin',
    midiAllNotesOff:
      'desktop-only: native all-notes-off release (issue #663); the DAW owns MIDI in a plugin',
    midiPoll:
      'desktop-only: drains natively received MIDI for the UI (issue #594); plugins have no MIDI ports',
    setRailInputConfig:
      'desktop-only (Phase 1 of #697): multi-input rail routing; VST3/CLAP/AU multi-bus is Phase 2',
    setRailOutputConfig:
      'desktop-only (Phase 1 of #697): multi-output rail routing; VST3/CLAP/AU multi-bus is Phase 2',
    setRailLiveState:
      'desktop-only (#697): DI / tuner target port and the IN 2-4 feedback mute; the DAW owns inputs in plugins',
    metronome:
      'standalone-only (#700): core metronome is hidden/uninstantiated in plugins (DAW owns click)',
    globalMixer:
      'standalone-only (#700): Global Mixer is hidden/uninstantiated in plugins (DAW owns mixing)',
  },
}

const problems = []
const report = (label, missing, hint) => {
  if (missing.length) problems.push(`  ${label}: ${missing.join(', ')}\n      ${hint}`)
}

report(
  'missing from the plugin polyfill',
  [...called].filter((m) => !polyfill.has(m) && !EXPECTED_ABSENT.plugin[m]).sort(),
  `add them to the methods array in packages/vst3/src/bridge_polyfill.cpp`,
)
report(
  'missing from the plugin dispatch',
  [...called].filter((m) => !vstDispatch.has(m) && !EXPECTED_ABSENT.plugin[m]).sort(),
  `add an else-if branch in packages/vst3/src/vst_bridge.cpp`,
)
report(
  'missing from the desktop binds',
  [...called].filter((m) => !desktopBinds.has(m) && !EXPECTED_ABSENT.desktop[m]).sort(),
  `add it to BridgeMethods() in packages/shared/bridge/methods.cpp`,
)
// The reverse direction is worth knowing about but is not a failure: a shell
// may expose something the current UI has no use for yet.
const unused = [...polyfill].filter((m) => !called.has(m)).sort()

// A stale exception is its own kind of drift: if the shell grew the method
// after all, the note is now misleading.
const staleDesktop = Object.keys(EXPECTED_ABSENT.desktop).filter((m) => desktopBinds.has(m))
const stalePlugin = Object.keys(EXPECTED_ABSENT.plugin).filter((m) => polyfill.has(m))
if (staleDesktop.length || stalePlugin.length) {
  problems.push(
    `  stale EXPECTED_ABSENT entries: ${[...staleDesktop, ...stalePlugin].join(', ')}\n` +
      `      the shell exposes these now — drop them from EXPECTED_ABSENT`,
  )
}

if (problems.length) {
  console.error('Bridge method drift - the UI calls methods a shell does not expose:\n')
  console.error(problems.join('\n'))
  console.error('')
  process.exit(1)
}

console.log(
  `Bridge methods in sync: ${called.size} called by the app, all present in the plugin polyfill, ` +
    `the plugin dispatch and the desktop binds.`,
)
if (unused.length) console.log(`  (exposed but currently unused: ${unused.join(', ')})`)
