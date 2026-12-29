import { describe, expect, it } from 'vitest'
import type { RigBlueprint } from './blueprint'
import { asksForSeveralAmps, missingFromRig } from './requestCheck'

const rig = (
  amp: string,
  kinds: RigBlueprint['blocks'][number]['kind'][],
  scenes = 1,
): RigBlueprint => ({
  name: 'R',
  blocks: [
    { id: 'amp', kind: 'amp-cab', assetQuery: amp },
    ...kinds.map((kind, i) => ({ id: `b${i}`, kind })),
  ],
  scenes: Array.from({ length: scenes }, () => ({ name: 's', on: [] })),
})

describe('asksForSeveralAmps', () => {
  it.each([
    ['5150 for scene 1, JCM 900 for scene 2', true],
    ['Fender clean and a Mesa Rectifier lead', true],
    ['Peavey 5150 with a tubescreamer', false],
    ['Peavey 5150 into a Mesa 4x12', false],
    ['Marshall JCM800 with an Orange cab', false],
    ['a Fender Twin instead of a Marshall', false],
  ])('%s: %s', (request, several) => expect(asksForSeveralAmps(request)).toBe(several))
})

describe('missingFromRig', () => {
  it.each([
    ['Peavey 5150 with delay and reverb', rig('Peavey 5150', ['delay']), ['reverb']],
    ['EVH 5150 with echo', rig('Peavey 6505', ['delay']), []],
    ['Fender Twin Reverb with chorus', rig('Fender Twin', ['chorus']), []],
    ['5150 with no reverb', rig('5150', []), []],
    ['5150, solo in scene 3', rig('5150', [], 2), ['3 scenes']],
    ['5150 with three scenes', rig('5150', [], 3), []],
    ['5150 with a scene for solos', rig('5150', []), []],
    ['something ambient', rig('Vox AC30', []), []],
  ])('%s', (request, made, missing) => expect(missingFromRig(request, made)).toEqual(missing))

  it.each([
    [
      'Marshall JCM800 crunch for scene 1, chorus clean for scene 2, solo boost with delay and hall reverb for scene 3',
      3,
    ],
    ['Fender clean with compressor and spring reverb for scene 1, slapback delay for scene 2', 2],
  ])('finds nothing missing in a full answer to the example "%s"', (request, scenes) => {
    const full = rig('Marshall Fender', ['chorus', 'delay', 'reverb', 'compressor'], scenes)
    expect(missingFromRig(request, full)).toEqual([])
  })
})
