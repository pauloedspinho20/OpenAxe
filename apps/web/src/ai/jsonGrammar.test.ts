import { describe, expect, it } from 'vitest'
import { RIG_BLUEPRINT_JSON_SCHEMA } from './blueprint'
import { jsonGrammar } from './jsonGrammar'
import { pathsRigSchema } from './pathsFormat'

describe('jsonGrammar', () => {
  it('writes required and optional keys in order, with their commas', () => {
    const grammar = jsonGrammar({
      type: 'object',
      required: ['kind', 'path'],
      properties: {
        kind: { enum: ['amp', 'cab'] },
        on: { type: 'boolean' },
        path: { type: 'integer', minimum: 1, maximum: 3 },
      },
    })
    const [, on, path] = ['kind', 'on', 'path'].map((key) => grammar.indexOf(`\\"${key}\\":`))
    expect(on).toBeLessThan(path!)
    expect(grammar).toMatch(/\("," "\\"on\\":" r\d+\)\?/)
    expect(grammar).toMatch(/\("," "\\"path\\":" r\d+\)[^?]/)
    expect(grammar).toContain('"\\"amp\\"" | "\\"cab\\""')
    expect(grammar).toContain('"1" | "2" | "3"')
  })

  it('counts the items of a list', () => {
    const list = (minItems: number, maxItems: number) =>
      jsonGrammar({ type: 'array', items: { type: 'boolean' }, minItems, maxItems })
    expect(list(2, 4)).toMatch(/"\[" (r\d) \("," \1\)\{1,3\} "\]"/)
    expect(list(0, 4)).toMatch(/"\[" \((r\d) \("," \1\)\{0,3\}\)\? "\]"/)
  })

  // Each repeat in a grammar is a state the compiler goes through the whole vocabulary for.
  it.each([
    ['a chain', RIG_BLUEPRINT_JSON_SCHEMA],
    ['paths', pathsRigSchema('4 paths, one clean, on channels')],
  ])('stays small for %s', (_, schema) => {
    const grammar = jsonGrammar(schema)
    expect(grammar.length).toBeLessThan(6000)
    const limits = [...grammar.matchAll(/\{\d+,(\d+)\}/g)].map(([, max]) => Number(max))
    expect(Math.max(...limits)).toBeLessThanOrEqual(30)
  })
})
