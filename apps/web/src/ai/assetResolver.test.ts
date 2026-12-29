import { describe, expect, it } from 'vitest'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import { resolveBlueprintAsset } from './assetResolver'

function entry(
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
    creator: 'creator',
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
      downloads_count: 10,
      favorites_count: 2,
      models_count: 1,
      user: { id: 'u1', username: 'creator', avatar_url: null, url: '' },
      created_at: null,
      url: 'https://www.tone3000.com/tones/1',
    },
    model: null,
  }
}

describe('resolveBlueprintAsset', () => {
  const lib: Tone3000LibraryEntry[] = [
    entry('ts9', 'Ibanez TS9 Tube Screamer', 'pedal', ['Ibanez'], ['overdrive']),
    entry('5150', 'Full Rig Peavey 5150 + Mesa 4x12', 'amp-cab', ['Peavey'], ['metal']),
    entry('v30', 'Mesa Oversized 4x12 V30', 'cab', ['Mesa'], ['v30']),
  ]

  it('matches gear synonyms in the local library', () => {
    const ts = resolveBlueprintAsset('pedal', 'tubescreamer', lib)
    expect(ts.source).toBe('local')
    expect(ts.assetId).toBe('ts9')

    const peavey = resolveBlueprintAsset('amp-cab', '6505', lib)
    expect(peavey.source).toBe('local')
    expect(peavey.assetId).toBe('5150')
  })

  it('respects gear compatibility so a cab IR is never matched for an amp block', () => {
    const amp = resolveBlueprintAsset('amp-cab', 'Mesa Oversized 4x12 V30', [lib[2]!])
    expect(amp.source).not.toBe('local')

    const cab = resolveBlueprintAsset('cab', 'Mesa 4x12 V30', lib)
    expect(cab.source).toBe('local')
    expect(cab.assetId).toBe('v30')
  })

  it('matches a file the user added to any block that takes a model', () => {
    const file = (id: string, kind: 'model' | 'ir'): Tone3000LibraryEntry => ({
      ...entry(id, 'Boss Metal Zone', 'pedal'),
      kind,
      tone: null,
    })
    const mine = [file('nam', 'model'), file('ir', 'ir')]
    expect(resolveBlueprintAsset('pedal', 'Boss Metal Zone', mine).assetId).toBe('nam')
    expect(resolveBlueprintAsset('amp', 'Boss Metal Zone', mine).assetId).toBe('nam')
    expect(resolveBlueprintAsset('cab', 'Boss Metal Zone', mine).assetId).toBe('ir')
    // One that says it is a pedal is the safer choice for a pedal.
    const known = entry('known', 'Boss Metal Zone', 'pedal')
    expect(resolveBlueprintAsset('pedal', 'Boss Metal Zone', [...mine, known]).assetId).toBe(
      'known',
    )
  })

  it('falls back to Factory Pack when local library lacks the capture', () => {
    const match = resolveBlueprintAsset('pedal', 'Boss SD-1 Super Overdrive', [])
    expect(match.source).toBe('factory-pack')
    expect(match.factoryModel?.toneId).toBe(87914)
  })

  it('returns unmatched placeholder for unknown gear when offline', () => {
    const match = resolveBlueprintAsset('pedal', 'Unobtainium Boutique Overdrive XYZ', [])
    expect(match.source).toBe('unmatched')
    expect(match.query).toBe('Unobtainium Boutique Overdrive XYZ')
  })

  it.each([
    ['Peavey 5150', 'Peavey Classic 30'],
    ['Marshall JCM800', 'Marshall Plexi 1959'],
    ['Marshall JCM 800', 'Marshall JCM 900'],
    ['Fender Twin', 'Fender Bassman'],
    ['constructor', 'Fender Bassman'],
  ])('does not take %s for %s', (query, name) => {
    const match = resolveBlueprintAsset('amp-cab', query, [entry('x', name, 'amp-cab')])
    expect(match.source).not.toBe('local')
  })

  it.each([
    ['Darkglass bass preamp', 'Dark Glass B7K Ultra'],
    ['dark glass bass preamp pedal', 'Darkglass Microtubes'],
    ['Boss Metal Zone', 'Boss MT-2'],
    ['MT-2', 'BOSS Metal Zone (modded)'],
    ['Boss MT2', 'MT-2 all knobs at noon'],
    ['Big Muff', 'EHX BigMuff Pi'],
    ['Electro-Harmonix Big Muff', 'EHX Big Muff Green Russian'],
    ['Boss HM-2 Heavy Metal', 'HM2 chainsaw'],
    ['Tech 21 SansAmp Bass Driver', 'SansAmp Bass Driver DI'],
  ])('takes the pedal %s for %s', (query, name) => {
    expect(resolveBlueprintAsset('pedal', query, [entry('x', name, 'pedal')]).source).toBe('local')
  })

  it.each([
    ['Darkglass bass preamp', 'Ampeg SCR-DI bass preamp'],
    ['bass preamp', 'Bass Big Muff'],
    ['Boss Metal Zone', 'Boss Metal Core'],
  ])('does not take the pedal %s for %s', (query, name) => {
    expect(resolveBlueprintAsset('pedal', query, [entry('x', name, 'pedal')]).source).not.toBe(
      'local',
    )
  })

  it('prefers a bass capture when any amp of the maker will do', () => {
    const amps = [entry('twin', 'Fender Twin', 'amp-cab'), entry('b', 'Fender Bass 400', 'amp-cab')]
    expect(resolveBlueprintAsset('amp-cab', 'Fender bass amp', amps).assetId).toBe('b')
    const ampeg = [entry('svt', 'Ampeg SVT', 'amp-cab')]
    expect(resolveBlueprintAsset('amp-cab', 'Ampeg bass amp', ampeg).assetId).toBe('svt')
  })

  it.each([
    ['Peavey 5150', 'EVH 5150III'],
    ['Marshall JCM800', 'Marshall JCM 800 2203'],
    ['Marshall JCM 800', 'Marshall JCM800 crunch'],
    ['Vox AC30 Top Boost', 'VOX AC30 CH'],
    ['Fender', 'Fender Bassman'],
  ])('takes %s for %s', (query, name) => {
    const match = resolveBlueprintAsset('amp-cab', query, [entry('x', name, 'amp-cab')])
    expect(match.source).toBe('local')
  })
})
