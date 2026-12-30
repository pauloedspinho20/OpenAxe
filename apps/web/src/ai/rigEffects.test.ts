import { describe, expect, it } from 'vitest'
import type { BlueprintBlock, RigBlueprint } from './blueprint'
import { missingFromRig } from './requestCheck'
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
      ...AMP,
      id: `p${i}`,
      kind: 'pedal' as const,
    }))
    expect(kinds('chorus and flanger', rig(undefined, pedals))).toHaveLength(10)
    expect(repairRig(rig(), 'less chorus and more delay').blocks).toHaveLength(1)
    const paths = { ...rig(), paths: [{ name: '1' }, { name: '2' }] }
    expect(kinds('2 paths with chorus', paths)).toEqual(['amp-cab'])
  })
})
