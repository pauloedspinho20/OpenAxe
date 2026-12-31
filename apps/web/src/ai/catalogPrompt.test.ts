import { describe, expect, it } from 'vitest'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import type { RigBlueprint } from './blueprint'
import { parseRigBlueprint } from './blueprint'
import { buildRigPrompts, MAX_PROMPT_CHARS } from './catalogPrompt'

const capture = (name: string): Tone3000LibraryEntry => ({
  id: name,
  kind: 'model',
  name,
  creator: 'c',
  sourceUrl: '',
  toneTitle: name,
  imageUrl: null,
  importedAt: 0,
  tone: null,
  model: null,
})

describe('buildRigPrompts', () => {
  it('names the captures the request is about, however large the library', () => {
    const library = [
      ...Array.from({ length: 300 }, (_, i) => capture(`Fender Twin number ${i}`)),
      capture('Boss MT-2'),
      capture('Dark Glass B7K'),
    ]
    const { system } = buildRigPrompts({ prompt: 'darkglass into a metal zone', library })
    expect(system).toContain('Boss MT-2')
    expect(system).toContain('Dark Glass B7K')
    expect(system).not.toContain('number 250')
  })

  it('leaves out captures the request is not about, so a download does not change the rig', () => {
    const prompt = 'Peavey 5150 with delay'
    const before = buildRigPrompts({ prompt, library: [] })
    expect(buildRigPrompts({ prompt, library: [capture('Vox AC30')] })).toEqual(before)
    expect(buildRigPrompts({ prompt, library: [capture('My 5150')] })).not.toEqual(before)
  })

  it('stays inside the context window with a long request, a big rig and a big library', () => {
    const previousBlueprint: RigBlueprint = {
      name: 'x'.repeat(60),
      blocks: Array.from({ length: 14 }, (_, i) => ({
        id: `block_${i}`,
        kind: 'pedal' as const,
        assetQuery: 'q'.repeat(60),
      })),
      scenes: Array.from({ length: 4 }, () => ({ name: 's', on: ['block_1', 'block_2'] })),
    }
    const library = Array.from({ length: 200 }, (_, i) => capture(`${i} ${'long name '.repeat(9)}`))
    for (const previous of [null, previousBlueprint]) {
      const { system, user } = buildRigPrompts({
        prompt: 'make it louder '.repeat(300),
        library,
        previousBlueprint: previous,
      })
      expect(system.length + user.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS)
    }
  })

  it.each([
    ['split into 3 flows', true],
    ['Peavey 5150 with delay', false],
    ['5150 for scene 1 and a Fender Twin for scene 2', false],
  ])('shows an example shaped like "%s", which parses cleanly', (prompt, parallel) => {
    const { system } = buildRigPrompts({ prompt, library: [] })
    const example = /Example output:\n(.*)/.exec(system)![1]!
    const { blueprint, warnings } = parseRigBlueprint(example)
    expect(Boolean(blueprint.paths)).toBe(parallel)
    expect(warnings).toEqual([])
  })
})
