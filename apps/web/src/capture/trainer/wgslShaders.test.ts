// @vitest-environment node
import { describe, expect, it } from 'vitest'

import * as shaders from './wgslShaders'

// WGSL reserved words that read like ordinary identifiers. A shader that uses
// one fails to compile, and WebGPU reports that only as an invalid pipeline:
// training then silently does nothing (see docs/known-issues.md).
const RESERVED_LOOKALIKES = [
  'target',
  'filter',
  'sample',
  'handle',
  'active',
  'module',
  'layout',
  'common',
  'resource',
  'self',
  'static',
  'super',
  'type',
  'unless',
  'using',
  'with',
  'where',
  'yield',
  'precision',
  'packoffset',
  'demote',
  'premerge',
  'regardless',
  'smooth',
  'nointerpolation',
  'noperspective',
  'centroid',
  'mutable',
  'namespace',
  'new',
  'null',
  'set',
  'shared',
  'typedef',
  'typename',
  'virtual',
  'volatile',
]

function declaredIdentifiers(code: string): string[] {
  const names: string[] = []
  const patterns = [
    /\bvar(?:<[^>]*>)?\s+([A-Za-z_]\w*)\s*:/g,
    /\blet\s+([A-Za-z_]\w*)\b/g,
    /\bconst\s+([A-Za-z_]\w*)\b/g,
    /^\s*([A-Za-z_]\w*)\s*:\s*[A-Za-z]/gm,
  ]
  for (const re of patterns) {
    for (const m of code.matchAll(re)) names.push(m[1]!)
  }
  return names
}

describe('WGSL trainer shaders', () => {
  const entries: Array<[string, string]> = Object.entries(
    shaders as Record<string, unknown>,
  ).filter((e): e is [string, string] => typeof e[1] === 'string')

  it('exports shader sources', () => {
    expect(entries.length).toBeGreaterThan(5)
  })

  // tanh() returns NaN for |x| >= ~45 on Apple GPUs (docs/known-issues.md).
  it.each(entries)('%s clamps every tanh() argument', (_name, code) => {
    const noComments = code.replace(/\/\/.*$/gm, '')
    const calls = [...noComments.matchAll(/\btanh\(([^;]*)\);/g)].map((m) => m[1]!)
    expect(calls.length).toBeLessThan(10)
    for (const arg of calls) expect(arg).toMatch(/^clamp\(/)
  })

  it.each(entries)('%s declares no reserved-word identifiers', (_name, code) => {
    const bad = declaredIdentifiers(code).filter((n) => RESERVED_LOOKALIKES.includes(n))
    expect(bad).toEqual([])
  })
})
