import { describe, expect, it } from 'vitest'
import type { BlueprintBlock, RigBlueprint } from './blueprint'
import { missingFromRig, onlyAmpNamed, unwantedKinds } from './requestCheck'
import { repairRig } from './rigChannels'

const AMP: BlueprintBlock = { id: 'amp', kind: 'amp-cab', assetQuery: 'Fender Deluxe Reverb' }
const rig = (scenes = ['Rhythm'], blocks = [AMP]): RigBlueprint => ({
  name: 'R',
  blocks,
  scenes: scenes.map((name) => ({ name, on: ['amp'] })),
})
const kinds = (request: string, from = rig()) =>
  repairRig(from, request, true).blocks.map((b) => b.kind)

describe('effects a request names', () => {
  it('are added in signal order when the model left them out', () => {
    const request = 'shoegaze with chorus, granular delay, huge hall reverb, a gate and compressor'
    const fixed = repairRig(rig(), request, true)
    expect(fixed.blocks.map((b) => b.kind)).toEqual([
      'noise-gate',
      'compressor',
      'amp-cab',
      'chorus',
      'granular-delay',
      'reverb',
    ])
    expect(fixed.blocks.at(-1)!.preset).toBe('concert-hall')
    expect(fixed.scenes[0]!.on).toHaveLength(6)
    expect(missingFromRig(request, rig())).toContain('reverb')
    expect(missingFromRig(request, fixed)).toEqual([])
    // Nothing is added twice.
    expect(repairRig(fixed, request, true)).toEqual(fixed)
  })

  it('are on in the scenes they are for', () => {
    const request =
      'JCM800 crunch for scene 1, chorus clean for scene 2, solo with delay and hall reverb for scene 3'
    const scenes = repairRig(rig(['1', '2', '3']), request, true).scenes
    expect(scenes.map((s) => s.on)).toEqual([
      ['amp'],
      ['amp', 'chorus'],
      ['amp', 'delay', 'reverb'],
    ])
    // The rig has no scene 3 to put them in.
    expect(kinds(request, rig(['1', '2']))).toEqual(['amp-cab', 'chorus'])
  })

  it.each([
    ['no chorus, delay or reverb', []],
    ['a compressor in front, no delay and no reverb', ['compressor']],
    ['delay off in scene 1', []],
    ['delay on everything except scene 1', []],
    ['a Fender Super Reverb', []],
    ['delay on the solo', []],
  ])('are left alone in "%s"', (request, added) => {
    expect(kinds(request).filter((kind) => kind !== 'amp-cab')).toEqual(added)
  })

  it('are added as long as they fit, and not to a change or to paths', () => {
    const pedals = Array.from({ length: 9 }, (_, i) => ({
      id: `p${i}`,
      kind: 'pedal' as const,
      assetQuery: 'ProCo Rat',
    }))
    expect(kinds('chorus and flanger', rig(undefined, pedals))).toHaveLength(10)
    expect(repairRig(rig(), 'less chorus and more delay').blocks).toHaveLength(1)
    const paths = { ...rig(), paths: [{ name: '1' }, { name: '2' }] }
    expect(kinds('2 paths with chorus', paths)).toEqual(['amp-cab'])
  })
})

describe('what a request says no to', () => {
  it.each([
    ['Ampeg SVT with a compressor, no delay and no reverb', ['delay', 'reverb']],
    ['Vox AC30, no chorus, delay or reverb', ['chorus', 'delay', 'reverb']],
    ['a dry Plexi without any reverb', ['reverb']],
    ['no reverb, a Tube Screamer with delay', ['reverb']],
    ['no delay in scene 1, delay in scene 2', []],
    ['reverb, but no reverb on the lead', []],
    ['a delay with no feedback', []],
    ['Fender Twin with no Deluxe Reverb', []],
    ['no nonsense rig with delay', []],
  ])('is left out: %s', (request, kinds) => {
    const gone = unwantedKinds(request).filter((k) => k !== 'space' && k !== 'granular-delay')
    expect(gone).toEqual(kinds)
  })

  // What Qwen3 1.7B wrote.
  it('goes, with what no scene turns on, and the rest is on', () => {
    const written: RigBlueprint = {
      name: 'R',
      blocks: [
        { id: 'gate', kind: 'noise-gate' },
        { id: 'comp', kind: 'compressor' },
        { id: 'amp', kind: 'amp-cab', assetQuery: 'Ampeg SVT' },
        { id: 'comp_2', kind: 'compressor' },
        { id: 'pitch', kind: 'pitch-shifter' },
        { id: 'reverb', kind: 'reverb' },
        { id: 'delay', kind: 'delay' },
      ],
      scenes: [
        { name: 'Drive', on: ['gate', 'amp'] },
        { name: 'Solo', on: ['gate', 'amp', 'delay', 'reverb'], params: { delay: { time: 400 } } },
      ],
    }
    const request = 'Ampeg SVT bass rig with a compressor in front, no delay and no reverb'
    const { blocks, scenes } = repairRig(written, request, true)
    expect(blocks.map((b) => b.id)).toEqual(['gate', 'comp', 'amp'])
    expect(scenes.map((s) => s.on)).toEqual([
      ['gate', 'amp', 'comp'],
      ['gate', 'amp', 'comp'],
    ])
    // A change can be to add them back.
    expect(repairRig(written, 'no delay on the drive').blocks).toHaveLength(7)
  })
})

describe('the amp a request names', () => {
  const amp = (request: string, assetQuery: string) =>
    repairRig(rig(undefined, [{ ...AMP, assetQuery }]), request, true).blocks[0]!.assetQuery

  it('is not a cab of the same maker', () => {
    const mesa = 'Full Rig Peavey 5150 + Mesa 4x12'
    expect(amp('Mesa Rectifier with a tube screamer for rhythm', mesa)).toBe('Mesa Rectifier')
    expect(amp('a Peavey 5150 with a Mesa 4x12', mesa)).toBe(mesa)
    expect(amp('Marshall JCM800 crunch', 'JCM800 4x12 V30')).toBe('JCM800 4x12 V30')
    expect(amp('high gain metal', mesa)).toBe(mesa)
    expect(
      missingFromRig('Mesa Rectifier', rig(undefined, [{ ...AMP, assetQuery: mesa }])),
    ).toEqual(['Mesa Boogie'])
  })
})

describe('an amp written as a pedal', () => {
  const pedal = (assetQuery: string) => ({ id: 'drive', kind: 'pedal' as const, assetQuery })
  const written = (...blocks: RigBlueprint['blocks']): RigBlueprint => ({
    name: 'R',
    blocks,
    scenes: [{ name: 'Drive', on: blocks.map((b) => b.id), params: { drive: { level: 1 } } }],
  })
  const gear = (request: string, ...blocks: RigBlueprint['blocks']) =>
    repairRig(written(...blocks), request, true).blocks.map((b) => `${b.kind} ${b.assetQuery}`)
  const diezel = { ...AMP, assetQuery: 'Diezel VH4' }

  it('is the amp, or goes when that is there', () => {
    expect(gear('Vox AC30 without any delay', pedal('VOX AC30 CH'))).toEqual(['amp-cab Vox AC30'])
    expect(gear('Diezel VH4 through a Mesa cab', pedal('Diezel VH4'), diezel)).toEqual([
      `${AMP.kind} Diezel VH4`,
    ])
    const { scenes } = repairRig(written(pedal('VOX AC30 CH')), 'Vox AC30', true)
    expect(scenes[0]!.on).toEqual(['drive'])
    expect(scenes[0]!.params?.drive).toBeUndefined()
  })

  it('goes when it is another amp', () => {
    const bogner = { ...AMP, assetQuery: 'Bogner Ecstasy' }
    const peavey = pedal('Peavey 5150')
    const both = [`${AMP.kind} Bogner Ecstasy`]
    // What Qwen3 1.7B wrote.
    expect(gear('Bogner Ecstasy hard rock tone', peavey, bogner)).toEqual(both)
    expect(gear('hard rock tone', peavey, bogner)).toEqual(both)
    expect(gear('Bogner Ecstasy with an overdrive', peavey, bogner)).toEqual([
      'pedal overdrive',
      ...both,
    ])
    expect(gear('high gain metal', peavey)).toEqual(['amp-cab Peavey 5150'])
  })

  it('stays when the request names it and no amp has it', () => {
    const bogner = { ...AMP, assetQuery: 'Bogner Ecstasy' }
    const request = 'a Peavey 5150 into a Bogner Ecstasy'
    expect(gear(request, pedal('Peavey 5150'), bogner)).toHaveLength(2)
  })

  it('stays when it can be a pedal', () => {
    const plexi = { ...AMP, assetQuery: 'Marshall Plexi' }
    for (const name of ['Marshall Bluesbreaker', 'Fender Blender', 'Orange Fuzz'])
      expect(gear('Marshall Plexi crunch', pedal(name), plexi)).toHaveLength(2)
    const rat = gear('Diezel VH4 with a Rat', pedal('ProCo Rat'), diezel)
    expect(rat).toHaveLength(2)
    expect(gear('Diezel VH4 with a Diezel pedal', pedal('Diezel VH4'), diezel)).toHaveLength(2)
  })
})

describe('the name of an amp', () => {
  it('stops at what it goes through', () => {
    expect(onlyAmpNamed('Diezel VH4 through a Mesa cab, tight')?.gear).toBe('Diezel VH4')
  })
})
