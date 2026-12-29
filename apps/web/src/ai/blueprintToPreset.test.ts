import { describe, expect, it } from 'vitest'
import { presetFromJson, presetToJson } from '../presets/presetIO'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import { parseRigBlueprint } from './blueprint'
import { compileBlueprintToPreset } from './blueprintToPreset'
import { buildRigPrompts } from './catalogPrompt'

function makeLibraryEntry(
  id: string,
  name: string,
  gear: 'amp' | 'amp-cab' | 'pedal' | 'cab',
  makes: string[] = [],
  tags: string[] = [],
): Tone3000LibraryEntry {
  return {
    id,
    kind: gear === 'cab' ? 'ir' : 'model',
    name,
    creator: 'testcreator',
    sourceUrl: 'https://www.tone3000.com/tones/1',
    toneTitle: name,
    imageUrl: null,
    importedAt: 1000,
    tone: {
      id: 1,
      title: name,
      description: null,
      gear,
      format: gear === 'cab' ? 'ir' : 'nam',
      license: 't3k',
      images: null,
      sizes: ['standard'],
      makes,
      tags,
      downloads_count: 100,
      favorites_count: 10,
      models_count: 1,
      user: { id: 'u1', username: 'testcreator', avatar_url: null, url: '' },
      created_at: null,
      url: 'https://www.tone3000.com/tones/1',
    },
    model: null,
  }
}

describe('parseRigBlueprint & compileBlueprintToPreset', () => {
  const sampleLibrary: Tone3000LibraryEntry[] = [
    makeLibraryEntry(
      'lib-5150',
      'Full Rig Peavey 5150 + Mesa 4x12',
      'amp-cab',
      ['Peavey'],
      ['metal'],
    ),
    makeLibraryEntry('lib-ts9', 'Ibanez TS9 Tube Screamer', 'pedal', ['Ibanez'], ['overdrive']),
    makeLibraryEntry('lib-jcm', 'Marshall JCM 800 2203', 'amp', ['Marshall'], ['rock']),
    makeLibraryEntry('lib-v30', 'Mesa Oversized 4x12 V30', 'cab', ['Mesa'], ['v30']),
  ]

  it('compiles the 5150 + tubescreamer (scene 1) + delay/reverb (scene 2) blueprint into a valid Preset', () => {
    const raw = JSON.stringify({
      name: '5150 Rhythm & Lead',
      tags: ['metal'],
      blocks: [
        // Deliberately out of order to verify canonical sorting
        {
          id: 'rev',
          kind: 'reverb',
          params: { reverbAlgorithm: 'hall', roomSize: 0.7, wetLevel: 35 },
        },
        { id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' },
        {
          id: 'dly',
          kind: 'delay',
          params: { model: 'tape', time: 400, feedback: 0.35, mix: 0.25 },
        },
        { id: 'ts', kind: 'pedal', assetQuery: 'tubescreamer' },
      ],
      scenes: [
        { name: 'Rhythm', on: ['ts', 'amp'] },
        { name: 'Lead', on: ['ts', 'amp', 'dly', 'rev'], levelDb: 3 },
      ],
    })

    const { blueprint } = parseRigBlueprint(raw)
    const { preset, resolutions } = compileBlueprintToPreset(blueprint, sampleLibrary, {
      id: 'test-5150',
      now: 123456,
    })

    // Round-trips cleanly through presetIO validator
    const roundTripped = presetFromJson(presetToJson(preset))
    expect(roundTripped.name).toBe('5150 Rhythm & Lead')
    expect(roundTripped.hasChannels).toBe(true)
    expect(roundTripped.scenes).toHaveLength(8)

    // Canonical signal order: pedal -> amp-cab -> delay -> reverb
    expect(roundTripped.blocks.map((b) => b.id)).toEqual(['ts', 'amp', 'dly', 'rev'])
    expect(roundTripped.blocks.map((b) => b.col)).toEqual([0, 1, 2, 3])

    // Valid left-to-right cables IN -> ts -> amp -> dly -> rev -> OUT
    expect(roundTripped.edges.map((e) => `${e.from.blockId}->${e.to.blockId}`)).toEqual([
      'IN->ts',
      'ts->amp',
      'amp->dly',
      'dly->rev',
      'rev->OUT',
    ])

    // Local captures resolved
    const tsBlock = roundTripped.blocks.find((b) => b.id === 'ts')!
    const ampBlock = roundTripped.blocks.find((b) => b.id === 'amp')!
    expect(tsBlock.modelId).toBe('lib-ts9')
    expect(ampBlock.modelId).toBe('lib-5150')
    expect(resolutions.every((r) => r.match.source === 'local')).toBe(true)

    // Scene 1: ts & amp active, dly & rev bypassed
    const s1 = roundTripped.scenes![0]!
    expect(s1.name).toBe('Rhythm')
    expect(s1.blocks['ts']?.bypass).toBe(false)
    expect(s1.blocks['amp']?.bypass).toBe(false)
    expect(s1.blocks['dly']?.bypass).toBe(true)
    expect(s1.blocks['rev']?.bypass).toBe(true)

    // Scene 2: all 4 active + ~+3 dB boost
    const s2 = roundTripped.scenes![1]!
    expect(s2.name).toBe('Lead')
    expect(s2.blocks['dly']?.bypass).toBe(false)
    expect(s2.blocks['rev']?.bypass).toBe(false)
    expect(s2.level).toBeCloseTo(10 ** (3 / 20), 3)
  })

  it('clamps out-of-range parameters, drops unknown keys, and tolerates markdown-fenced JSON', () => {
    const fenced = [
      'Here is your rig:',
      '```json',
      JSON.stringify({
        name: 'Clamped Test',
        blocks: [
          {
            id: 'dly',
            kind: 'delay',
            params: { model: 'tape', time: 999999, feedback: -5, hallucinatedParam: 42 },
          },
        ],
        scenes: [{ name: 'Main', on: ['dly'] }],
      }),
      '```',
    ].join('\n')

    const { blueprint } = parseRigBlueprint(fenced)
    const { preset, warnings } = compileBlueprintToPreset(blueprint, [])

    const dly = preset.blocks[0]!
    expect(typeof dly.params.time).toBe('number')
    expect((dly.params.time as number) <= 2000).toBe(true)
    expect((dly.params.feedback as number) >= 0).toBe(true)
    expect('hallucinatedParam' in dly.params).toBe(false)
    expect(warnings.some((w) => w.includes('hallucinatedParam'))).toBe(true)
  })

  it('supports multi-channel amp switching across scenes', () => {
    const { blueprint } = parseRigBlueprint(
      JSON.stringify({
        name: 'Dual Amp Channels',
        blocks: [
          {
            id: 'amp',
            kind: 'amp-cab',
            channelQueries: { A: 'Peavey 5150', B: 'Marshall JCM 800' },
          },
        ],
        scenes: [
          { name: 'Metal', on: ['amp'], channels: { amp: 'A' } },
          { name: 'Crunch', on: ['amp'], channels: { amp: 'B' } },
        ],
      }),
    )

    const { preset } = compileBlueprintToPreset(blueprint, sampleLibrary)
    const amp = preset.blocks[0]!
    expect(amp.channels?.[0]?.modelId).toBe('lib-5150')
    expect(amp.channels?.[1]?.modelId).toBe('lib-jcm')
    expect(preset.scenes?.[0]?.blocks['amp']?.channel).toBe(0)
    expect(preset.scenes?.[1]?.blocks['amp']?.channel).toBe(1)
  })

  it('falls back to factory-pack or unmatched placeholders when local library is empty', () => {
    const { blueprint } = parseRigBlueprint(
      JSON.stringify({
        name: 'Offline 5150',
        blocks: [
          { id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' },
          { id: 'pedal', kind: 'pedal', assetQuery: 'Obscure Custom Boutique Fuzz 9000' },
        ],
        scenes: [{ name: 'Main', on: ['amp', 'pedal'] }],
      }),
    )

    const { preset, resolutions } = compileBlueprintToPreset(blueprint, [])
    expect(resolutions.find((r) => r.blockId === 'amp')?.match.source).toBe('factory-pack')
    expect(resolutions.find((r) => r.blockId === 'pedal')?.match.source).toBe('unmatched')
    // Preset is still structurally valid even without local models
    expect(() => presetFromJson(presetToJson(preset))).not.toThrow()
  })

  it('builds a concise grounded system prompt', () => {
    const prompt = buildRigPrompts({
      prompt: 'Peavey 5150',
      library: sampleLibrary,
    }).system
    expect(prompt).toContain('RigBlueprint')
    expect(prompt).toContain('amp-cab')
    expect(prompt).toContain('Peavey 5150')
  })

  it('gives a scene with its own amp settings a channel, and warns when none is free', () => {
    const scene = (name: string, input?: number) => ({
      name,
      on: ['amp'],
      ...(input !== undefined && { params: { amp: { input_level: input } } }),
    })
    const { blueprint } = parseRigBlueprint(
      JSON.stringify({
        name: 'Gain stages',
        blocks: [{ id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' }],
        scenes: [
          scene('Rhythm'),
          scene('Lead', 1.5),
          scene('Lead again', 1.5),
          scene('Low', 0.5),
          scene('Lower', 0.4),
          scene('Lowest', 0.3),
        ],
      }),
    )
    const { preset, warnings } = compileBlueprintToPreset(blueprint, sampleLibrary)
    const amp = preset.blocks[0]!
    const saved = presetFromJson(presetToJson(preset))
    const channels = saved.scenes!.map((s) => s.blocks['amp']?.channel)
    // Unused scenes 7 and 8 mirror scene 1.
    expect(channels).toEqual([0, 1, 1, 2, 3, 0, 0, 0])
    expect(amp.channels?.map((c) => c?.params.input_level)).toEqual([1, 1.5, 0.5, 0.4])
    expect(amp.channels?.every((c) => c?.modelId === 'lib-5150')).toBe(true)
    expect(warnings).toEqual(['No free channel on amp for its settings in "Lowest"'])
  })
})
