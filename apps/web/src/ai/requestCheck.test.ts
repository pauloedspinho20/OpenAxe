import { describe, expect, it } from 'vitest'
import type { RigBlueprint } from './blueprint'
import { ampsByScene, asksForSeveralAmps, effectsByScene, missingFromRig } from './requestCheck'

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
  scenes: Array.from({ length: scenes }, () => ({ name: 's', on: ['amp'] })),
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

describe('ampsByScene', () => {
  const names = ['Clean', 'Crunch', 'Lead']
  it.each([
    [
      'Peavey 5150 for scene 1 and a Marshall JCM 900 for scene 2',
      ['Peavey 5150', 'Marshall JCM 900'],
    ],
    [
      'Fender Twin clean for scene 1, Vox AC30 crunch for scene 2 and Soldano SLO-100 lead for scene 3',
      ['Fender Twin', 'Vox AC30', 'Soldano SLO-100'],
    ],
    [
      'Fender Deluxe for the clean, Marshall Plexi for the crunch and the lead, with delay only on the lead',
      ['Fender Deluxe', 'Marshall Plexi', 'Marshall Plexi'],
    ],
    ['scene 1: Vox AC30; scenes 2 and 3: 5150 with a boost', ['Vox AC30', '5150', '5150']],
    ['use a JCM 900 in scene two instead of the 5150', [undefined, 'JCM 900']],
    // Which of the two goes where can't be told.
    ['swap the 5150 with a JCM 900 in scene 2', []],
    ['Vox for scene 1, Marshall for scene 1', []],
    ['Peavey 5150 into a Mesa 4x12', []],
    ['Peavey 5150 for scene 7', []],
  ])('%s', (request, gear) => {
    const found = ampsByScene(request, names)
    expect(names.map((_, i) => found.get(i)?.gear)).toEqual(names.map((_, i) => gear[i]))
  })
})

it('counts an amp that no scene plays as missing', () => {
  const unheard: RigBlueprint = {
    name: 'R',
    blocks: [{ id: 'amp', kind: 'amp', channelQueries: { A: '5150', B: 'Vox AC30' } }],
    scenes: [{ name: '1', on: ['amp'] }],
  }
  expect(missingFromRig('5150 and a Vox', unheard)).toEqual(['Vox'])
})

describe('effectsByScene', () => {
  const names = ['Clean', 'Crunch', 'Lead']
  const ALL = [0, 1, 2]
  it.each<[string, [effect: string, scenes: number[], only?: true][]]>([
    ['Plexi for the crunch and the lead, with delay only on the lead', [['delay', [2], true]]],
    [
      'compressor and reverb for scene 1, slapback for scene 2',
      [
        ['reverb', [0]],
        ['compressor', [0]],
        ['delay', [1]],
      ],
    ],
    ['a 5150 with delay for scene 1 and a Marshall for scene 2', [['delay', [0]]]],
    ['delay in scenes 2 and 3', [['delay', [1, 2]]]],
    ['chorus on scene 1 only', [['chorus', [0], true]]],
    [
      '80s tone with chorus and delay',
      [
        ['delay', ALL],
        ['chorus', ALL],
      ],
    ],
    ['a Fender Twin Reverb', []],
    // What is not wanted, or can't be told, is the model's to decide.
    ['no chorus or delay in scene 1', []],
    ['delay on everything except scene 1', []],
    ['turn the delay off in scene 2', []],
    ['remove the delay', []],
    ['three scenes with chorus', []],
    ['delay for scene 9', []],
  ])('%s', (request, wanted) => {
    expect(effectsByScene(request, names).map((e) => [e.kinds[0], e.scenes, e.only])).toEqual(
      wanted.map(([effect, scenes, only]) => [effect, scenes, Boolean(only)]),
    )
  })
})
