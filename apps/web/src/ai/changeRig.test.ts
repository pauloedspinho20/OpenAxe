import { describe, expect, it } from 'vitest'
import { RIG_CASES } from './benchmark/cases'
import { scoreRig } from './benchmark/score'
import type { RigBlueprint } from './blueprint'
import { changeRig } from './changeRig'
import { keepGear } from './keepGear'

const METAL: RigBlueprint = {
  name: 'Metal',
  notes: 'A 5150 with a delay for leads.',
  blocks: [
    { id: 'gate', kind: 'noise-gate' },
    { id: 'ts', kind: 'pedal', assetQuery: 'Ibanez TS9 Tube Screamer' },
    { id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150', params: { input_level: 1 } },
    { id: 'delay', kind: 'delay', preset: 'analog-lead' },
  ],
  scenes: [
    { name: 'Rhythm', on: ['gate', 'ts', 'amp'] },
    { name: 'Lead', on: ['gate', 'ts', 'amp', 'delay'], params: { delay: { time: 400 } } },
  ],
}
const BASS: RigBlueprint = {
  name: 'Bass',
  paths: [{ name: 'Clean' }, { name: 'Metal', levelDb: -2 }],
  blocks: [
    { id: 'gate', kind: 'noise-gate' },
    { id: 'comp', kind: 'compressor', path: 1 },
    { id: 'mt', kind: 'pedal', path: 2, assetQuery: 'Boss MT-2 Metal Zone' },
  ],
  scenes: [{ name: 'Full', on: ['gate', 'comp', 'mt'], paths: [1, 2] }],
}

/** The blocks in order, with their path, and what is on in each scene. */
const show = (rig: RigBlueprint | null) =>
  rig && [
    rig.blocks.map((b) => `${b.path ?? ''}${b.assetQuery ?? b.preset ?? b.kind}`).join(' '),
    ...rig.scenes.map(
      (s) =>
        `${s.name}${s.paths ? ` ${s.paths.join('+')}` : ''}: ${rig.blocks.flatMap((b) => (s.on.includes(b.id) ? [b.id] : [])).join(' ')}`,
    ),
  ]
const short = (rig: RigBlueprint, request: string) => show(changeRig(rig, request))

describe('a plain change to a rig', () => {
  it('gives a swapped effect none of the old one’s settings, in any scene', () => {
    const [rhythm, lead] = METAL.scenes
    const rig = {
      ...METAL,
      scenes: [
        rhythm!,
        {
          ...lead!,
          presets: { delay: 'tape-echo', gate: 'tight' },
          params: { delay: { time: 400 }, amp: { input_level: 2 } },
        },
      ],
    }
    const swapped = changeRig(rig, 'swap the delay for a chorus')!
    expect(swapped.blocks.at(-1)).toMatchObject({ id: 'delay', kind: 'chorus' })
    expect(swapped.scenes[1]).toMatchObject({
      on: lead!.on,
      presets: { gate: 'tight' },
      params: { amp: { input_level: 2 } },
    })
    expect(swapped.scenes[1]!.presets).not.toHaveProperty('delay')
    expect(swapped.scenes[1]!.params).not.toHaveProperty('delay')
    // Other gear keeps the levels set for it.
    expect(changeRig(rig, 'swap the 5150 for a Soldano SLO-100')!.scenes).toEqual(rig.scenes)
  })

  it('removes a block with everything about it', () => {
    const changed = changeRig(METAL, 'Please remove the delay.')!
    expect(show(changed)!.slice(1)).toEqual(['Rhythm: gate ts amp', 'Lead: gate ts amp'])
    expect(changed.scenes[1]!.params).toEqual({})
    // They are about the rig as it was.
    expect(changed.notes).toBeUndefined()
    expect(changed.blocks).toEqual(METAL.blocks.slice(0, 3))
  })

  it.each([
    ['turn off the tube screamer in the lead scene', 'gate ts amp', 'gate amp delay'],
    ['delete the delay from scene 2', 'gate ts amp', 'gate ts amp'],
    ['I want the delay on in both scenes', 'gate ts amp delay', 'gate ts amp delay'],
    ['turn the gate and the screamer off in scene 1', 'amp', 'gate ts amp delay'],
    ['turn on the delay only in scene 1', 'gate ts amp delay', 'gate ts amp'],
    ['mute the pedal on the lead, keep everything else', 'gate ts amp', 'gate amp delay'],
  ])('turns blocks on and off: %s', (request, rhythm, lead) => {
    expect(short(METAL, request)!.slice(1)).toEqual([`Rhythm: ${rhythm}`, `Lead: ${lead}`])
  })

  it.each([
    [
      'put a phaser before the amp and a spring reverb at the end',
      'noise-gate Ibanez TS9 Tube Screamer phaser Peavey 5150 analog-lead amp-spring',
    ],
    ['add a big muff', 'noise-gate Ibanez TS9 Tube Screamer big muff Peavey 5150 analog-lead'],
    [
      'swap the 5150 for a Soldano SLO-100',
      'noise-gate Ibanez TS9 Tube Screamer Soldano SLO-100 analog-lead',
    ],
    ['replace the delay with a chorus', 'noise-gate Ibanez TS9 Tube Screamer Peavey 5150 chorus'],
  ])('adds and swaps: %s', (request, blocks) => {
    expect(short(METAL, request)![0]).toBe(blocks)
  })

  it('renames a rig that was named after the gear it loses', () => {
    const named = (name: string) =>
      changeRig({ ...METAL, name }, 'swap the 5150 for a Soldano SLO-100')!.name
    expect(named('5150 Lead')).toBe('Soldano SLO-100 Rig')
    expect(named('Metal')).toBe('Metal')
  })

  it('works on one path', () => {
    expect(short(BASS, 'add a chorus to the clean path')).toEqual([
      'noise-gate 1compressor 1chorus 2Boss MT-2 Metal Zone',
      'Full 1+2: gate comp chorus mt',
    ])
    expect(short(BASS, 'add an Ampeg SVT after the metal zone')![0]).toBe(
      'noise-gate 1compressor 2Boss MT-2 Metal Zone 2Ampeg SVT',
    )
    expect(changeRig(BASS, 'make the metal path quieter')!.paths![1]!.levelDb).toBe(-5)
    expect(changeRig(BASS, 'bring path 1 up 4 dB')!.paths![0]!.levelDb).toBe(4)
    expect(short(BASS, 'add a scene with only the clean path')!.slice(1)).toEqual([
      'Full 1+2: gate comp mt',
      'Clean 1: gate comp mt',
    ])
  })

  it('adds a scene', () => {
    expect(
      short(METAL, 'add a third scene with the tube screamer off and a reverb on')!.slice(1),
    ).toEqual(['Rhythm: gate ts amp', 'Lead: gate ts amp delay', 'Scene 3: gate amp delay reverb'])
    expect(
      short(METAL, 'give me a solo scene that is like the rhythm one but with chorus')!.at(-1),
    ).toBe('Solo: gate ts amp chorus')
  })

  it.each([
    'make it more spacey and ambient',
    'use a Marshall JCM 900 in scene 2 and keep the 5150 in scene 1',
    'remove the delay and make it heavier',
    'remove the chorus',
    'add more delay',
    'add delay',
    'add a longer delay',
    'add a Fender Twin',
    'add some bite',
    'add a clean scene',
    'add a compressor and an eq after the amp',
    'add a boost for solos',
    'add a delay in scene 1',
    'move the delay before the amp',
    'replace the tube screamer in scene 2 with a rat',
    'have the delay on in scene 1 but not in scene 2',
    'less delay on the lead',
    "don't remove the delay",
    'make the delay quieter',
    'turn up the gain',
    'turn off the delay in scene 5',
    'turn the delay time down',
    'add a scene that sounds like Pantera',
    'swap the amp for something with more gain',
    'remove everything except the amp',
    'add chorus unless the delay is on',
    'quero mais reverb',
  ])('leaves the rest to the model: %s', (request) => {
    expect(changeRig(METAL, request)).toBeNull()
  })

  it('asks the model which path an effect is for', () => {
    expect(changeRig(BASS, 'add a chorus')).toBeNull()
    expect(changeRig(BASS, 'remove the metal path')).toBeNull()
  })

  it('makes a right rig of the benchmark changes it takes on', () => {
    const wrong = RIG_CASES.flatMap((c) => {
      const changed = c.start && changeRig(c.start, c.prompt)
      if (!changed) return c.start ? [`${c.id}: model`] : []
      return scoreRig(c, changed)
        .filter((x) => !x.ok)
        .map((x) => `${c.id}: ${x.what}`)
    })
    expect(wrong).toEqual(['refine-amp-in-scene: model', 'change-spacey: model'])
  })
})

describe('a change by the model', () => {
  const written: RigBlueprint = {
    name: 'Spacey',
    blocks: [
      { id: 'gate', kind: 'noise-gate' },
      { id: 'reverb', kind: 'reverb' },
    ],
    scenes: [
      { name: 'Rhythm', on: ['gate', 'reverb'] },
      { name: 'Lead', on: ['gate', 'reverb'] },
    ],
  }

  it('keeps the gear it was not about', () => {
    expect(show(keepGear(written, METAL, 'make it more spacey'))).toEqual([
      'noise-gate Ibanez TS9 Tube Screamer Peavey 5150 reverb',
      'Rhythm: gate ts amp reverb',
      'Lead: gate ts amp reverb',
    ])
    const klon = METAL.blocks.map((b) => (b.id === 'amp' ? { ...b, assetQuery: 'Vox AC30' } : b))
    const other = { ...METAL, blocks: klon }
    expect(keepGear(other, METAL, 'make it chime')).toEqual(other)
  })

  it('may drop gear when the change can be about that', () => {
    expect(keepGear(written, METAL, 'make it spacey without the screamer')).toBe(written)
    expect(keepGear(written, METAL, 'a simpler rig')).toBe(written)
  })
})
