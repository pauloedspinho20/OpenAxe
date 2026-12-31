import { describe, expect, it } from 'vitest'
import { parseRigBlueprint, type RigBlueprint } from './blueprint'
import { buildRigPrompts, MAX_PROMPT_CHARS } from './catalogPrompt'
import { readDesignStep } from './designProgress'
import { pathsRigSchema, toPathsRig } from './pathsFormat'
import { missingFromRig, pathsAsked } from './requestCheck'

const RIG: RigBlueprint = {
  name: 'Two amps',
  paths: [{ name: 'Vox' }, { name: 'Plexi', levelDb: -3 }],
  blocks: [
    { id: 'gate', kind: 'noise-gate' },
    { id: 'vox', kind: 'amp-cab', path: 1, assetQuery: 'Vox AC30' },
    { id: 'plexi', kind: 'amp-cab', path: 2, assetQuery: 'Marshall Plexi' },
    { id: 'chorus', kind: 'chorus', path: 2 },
    { id: 'reverb', kind: 'reverb' },
  ],
  scenes: [
    { name: 'Both', on: ['gate', 'vox', 'plexi', 'reverb'], paths: [1, 2] },
    { name: 'Vox', on: ['gate', 'vox', 'reverb'], paths: [1], levelDb: 2 },
  ],
}

const schemaOf = (request: string, previous?: RigBlueprint) =>
  pathsRigSchema(request, previous) as {
    properties: {
      paths: {
        minItems: number
        maxItems: number
        items: { properties: { blocks: { minItems: number } } }
      }
      scenes: { minItems: number }
    }
  }

describe('paths format', () => {
  it('holds the blocks of each path, and reads back as the same rig', () => {
    const written = toPathsRig(RIG)
    expect(written.paths.map((p) => p.blocks.map((b) => b.id))).toEqual([
      ['vox'],
      ['plexi', 'chorus'],
    ])
    expect(written.scenes[0]!.off).toEqual(['chorus'])
    expect(written.scenes[1]!.off).toBeUndefined()
    expect(parseRigBlueprint(JSON.stringify(written)).blueprint).toEqual(RIG)
  })

  it('tells blocks with the same id on two paths apart', () => {
    const amp = (assetQuery: string) => ({ id: 'amp', kind: 'amp-cab', assetQuery })
    const { blueprint } = parseRigBlueprint(
      JSON.stringify({
        name: 'R',
        before: [],
        paths: [
          { name: '1', blocks: [amp('Vox AC30')] },
          { name: '2', blocks: [amp('Peavey 5150')] },
        ],
        after: [],
        scenes: [
          { name: 'A', paths: [1, 2] },
          { name: 'B', paths: [2] },
        ],
      }),
    )
    expect(blueprint.blocks.map((b) => [b.id, b.path])).toEqual([
      ['amp', 1],
      ['amp_2', 2],
    ])
    expect(blueprint.scenes.map((s) => s.on)).toEqual([['amp', 'amp_2'], ['amp_2']])
  })

  it('keeps the settings a scene has for a block whose id was changed', () => {
    const long = 'tube_screamer_overdrive'
    const { blueprint } = parseRigBlueprint(
      JSON.stringify({
        name: 'R',
        before: [],
        paths: [
          {
            name: '1',
            blocks: [
              { id: long, kind: 'delay' },
              { id: 'amp', kind: 'amp-cab' },
            ],
          },
          { name: '2', blocks: [{ id: 'amp', kind: 'amp-cab' }] },
        ],
        after: [],
        scenes: [
          {
            name: 'A',
            paths: [1, 2],
            channels: { amp: 'B' },
            presets: { [long]: 'slapback' },
            params: { [long]: { time: 500 }, amp_2: { input_level: 2 } },
          },
        ],
      }),
    )
    const delay = blueprint.blocks[0]!.id
    expect(blueprint.scenes[0]).toMatchObject({
      channels: { amp: 'B', amp_2: 'B' },
      presets: { [delay]: 'slapback' },
      params: { [delay]: { time: 500 }, amp_2: { input_level: 2 } },
    })
  })

  it.each([
    ['split into 3 different flows', 3],
    ['Two parallel paths, a Vox and a 5150', 2],
    ['into 5 parallel paths', 4],
    ['a Vox and a Plexi in parallel', undefined],
    ['the clean path', undefined],
  ])('counts the paths in "%s"', (request, count) => {
    expect(pathsAsked(request)).toBe(count)
    const { minItems, maxItems } = schemaOf(request).properties.paths
    expect([minItems, maxItems]).toEqual(count ? [count, count] : [2, 4])
  })

  it('lets a path be empty only when it can be a dry one, and a change drop a path', () => {
    const fewest = (request: string) =>
      schemaOf(request).properties.paths.items.properties.blocks.minItems
    expect(fewest('2 paths, a Vox and a 5150')).toBe(1)
    expect(fewest('2 paths, one dry and a 5150')).toBe(0)
    expect(schemaOf('2 paths. Scene 3 is dry').properties.scenes.minItems).toBe(3)
    expect(schemaOf('make it 3 paths', RIG).properties.paths.minItems).toBe(2)
  })

  it('counts a path that is not there as missing', () => {
    expect(missingFromRig('3 paths with a Vox', RIG)).toEqual(['3 paths'])
  })

  it('is used for a new parallel rig and for changes to one', () => {
    const chain = buildRigPrompts({ prompt: 'a Vox AC30', library: [] })
    expect(chain.schema).toHaveProperty('properties.blocks')
    const change = buildRigPrompts({ prompt: 'louder', library: [], previousBlueprint: RIG })
    expect(change.schema).toHaveProperty('properties.before')
    expect(change.user).toContain('"before":[')
    const long = buildRigPrompts({ prompt: 'split it '.repeat(200), library: [] })
    expect(long.system.length + long.user.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS)
    expect(long.system).toContain('Example output')
  })

  it('tells what is being written while the reply is incomplete', () => {
    const reply = JSON.stringify(toPathsRig(RIG))
    const until = (text: string) => readDesignStep(reply.slice(0, reply.indexOf(text)))
    expect(until('"id":"vox"')).toBeNull()
    expect(until('"id":"plexi"')).toEqual({
      type: 'block',
      kind: 'amp-cab',
      gear: 'Vox AC30',
      path: 1,
    })
    expect(until('"before"')).toMatchObject({ kind: 'chorus', path: 2 })
    expect(until('"after"')).toMatchObject({ kind: 'noise-gate' })
    expect(until('"scenes"')).toMatchObject({ kind: 'reverb' })
  })
})
