#!/usr/bin/env node
// Drift guard for the channel-routing mode strings that are parsed in two
// languages: TS (apps/web/src/state/channelRouting.ts) and the desktop C++
// shell (packages/shared/audio/audio.{h,cpp}). The UI persists strings such as
// 'l' | 'r' | 'stereo' | 'sum' | 'chN' | 'pairA-B' and the desktop bridge
// re-parses them, so the grammar and the channel cap must agree.
// Also: the Send/Return relay hardware codes (issue #566) - TS relays.ts vs
// packages/core's engine.h and api.h - must use the same pair base and cap.
//
// Usage: node scripts/check-channel-modes.mjs   # exit 1 on drift
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const ts = readFileSync(join(ROOT, 'apps/web/src/state/channelRouting.ts'), 'utf8')
const h = readFileSync(join(ROOT, 'packages/shared/audio/audio.h'), 'utf8')
const cpp = readFileSync(join(ROOT, 'packages/shared/audio/audio.cpp'), 'utf8')

const errors = []
const tsMax = Number(ts.match(/MAX_EXPOSED_CHANNELS\s*=\s*(\d+)/)?.[1])
const cppMax = Number(h.match(/kMaxIoChannels\s*=\s*(\d+)/)?.[1])
if (!tsMax || !cppMax) errors.push('could not read MAX_EXPOSED_CHANNELS / kMaxIoChannels')
else if (tsMax !== cppMax) {
  errors.push(`channel cap differs: TS MAX_EXPOSED_CHANNELS=${tsMax}, C++ kMaxIoChannels=${cppMax}`)
}

// Every literal mode / prefix the TS parser understands must appear in both
// the input and the output C++ parsers.
for (const fn of ['ParseInputChannelRoute', 'ParseOutputChannelRoute']) {
  const start = cpp.indexOf(`void ${fn}(`)
  const body = start < 0 ? '' : cpp.slice(start, cpp.indexOf('\n}\n', start))
  if (!body) {
    errors.push(`${fn} not found in audio.cpp`)
    continue
  }
  for (const tok of ['"l"', '"r"', '"sum"', '"stereo"', '"ch"', '"pair"']) {
    if (!body.includes(tok)) errors.push(`${fn} does not handle ${tok}`)
  }
}
for (const tok of ["'l'", "'r'", "'sum'", "'stereo'", '^ch(\\d+)$', '^pair(\\d+)-(\\d+)$']) {
  if (!ts.includes(tok)) errors.push(`channelRouting.ts parser is missing ${tok}`)
}

// Capture legacy send codes must map identically (TS legacySendMask vs C++).
const tsLegacy = ts
  .match(/legacySendMask[\s\S]*?\[([^\]]+)\]\[code\]/)?.[1]
  ?.split(',')
  .map((x) => Number(x.trim()))
const cppLegacy = [...cpp.matchAll(/case (\d): return (0x[0-9A-Fa-f]+);/g)].map((m) => [
  Number(m[1]),
  Number(m[2]),
])
if (!tsLegacy || tsLegacy.length !== 6) errors.push('could not read TS legacySendMask table')
else {
  for (const [code, mask] of cppLegacy) {
    if (tsLegacy[code] !== mask) {
      errors.push(`legacy send code ${code}: TS=${tsLegacy[code]} C++=${mask}`)
    }
  }
  if (cppLegacy.length !== 6) errors.push('C++ CaptureSendMaskFromLegacy should map 6 codes')
}

// Relay hardware codes (issue #566): 1..N mono, PAIR_BASE + N pair N, N+1.
const relays = readFileSync(join(ROOT, 'apps/web/src/engine/blocks/relays.ts'), 'utf8')
const engineH = readFileSync(join(ROOT, 'packages/core/include/openaxe/engine.h'), 'utf8')
const apiH = readFileSync(join(ROOT, 'packages/core/include/openaxe/api.h'), 'utf8')
const hwCodes = {
  'TS RELAY_HW_PAIR_BASE': relays.match(/RELAY_HW_PAIR_BASE\s*=\s*(\d+)/)?.[1],
  'C++ kRelayHwPairBase': engineH.match(/kRelayHwPairBase\s*=\s*(\d+)/)?.[1],
  'ABI OPENAXE_RELAY_HW_PAIR_BASE': apiH.match(/#define OPENAXE_RELAY_HW_PAIR_BASE\s+(\d+)/)?.[1],
}
const hwMax = {
  'TS RELAY_HW_MAX_CHANNELS': relays.match(/RELAY_HW_MAX_CHANNELS\s*=\s*(\d+)/)?.[1],
  'C++ kMaxHardwareChannels': engineH.match(/kMaxHardwareChannels\s*=\s*(\d+)/)?.[1],
  'channel cap': String(tsMax),
}
for (const table of [hwCodes, hwMax]) {
  const values = Object.entries(table)
  if (values.some(([, v]) => !v)) {
    errors.push(
      `could not read ${values
        .filter(([, v]) => !v)
        .map(([k]) => k)
        .join(', ')}`,
    )
  } else if (new Set(values.map(([, v]) => v)).size !== 1) {
    errors.push(
      `relay hardware constants differ: ${values.map(([k, v]) => `${k}=${v}`).join(', ')}`,
    )
  }
}

if (errors.length) {
  console.error('check-channel-modes: drift detected')
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}
console.log('check-channel-modes: ok')
