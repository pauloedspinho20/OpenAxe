import { describe, expect, it } from 'vitest'
import { simpleToneNames } from './simpleNames'

describe('simpleToneNames', () => {
  it('removes what every name starts and ends with', () => {
    expect(
      simpleToneNames([
        'SLAMMIN_VOX_AC30_TB_V7_TC8_B7_T8_PUSH_S',
        'SLAMMIN_VOX_AC30_TB_V7_TC7_B7_T3_WARM_S',
        'SLAMMIN_VOX_AC30_TB_V7_TC5_B10_T10_CRANKED_S',
      ]),
    ).toEqual(['TC8 B7 T8 PUSH', 'TC7 B7 T3 WARM', 'TC5 B10 T10 CRANKED'])
  })

  it('compares whole words, whatever separates them', () => {
    expect(simpleToneNames(['JCM800 - Clean.nam', 'jcm800_Crunch.nam'])).toEqual([
      'Clean',
      'Crunch',
    ])
    expect(simpleToneNames(['Amp Bright', 'Amp Brown'])).toEqual(['Bright', 'Brown'])
  })

  it('keeps the word a number belongs to', () => {
    expect(simpleToneNames(['SLO Gain 3', 'SLO Gain 7'])).toEqual(['Gain 3', 'Gain 7'])
  })

  it('removes what they repeat in the middle too', () => {
    expect(
      simpleToneNames([
        '5150 No boost Mesa OS SM57',
        '5150 MXR Mesa OS SM58',
        '5150 MXR Mesa OS SM57',
      ]),
    ).toEqual(['No boost SM57', 'MXR SM58', 'MXR SM57'])
  })

  it('keeps a repeated word that a number follows, or that tells two names apart', () => {
    expect(simpleToneNames(['Bass 5 Treble 3', 'Bass 3 Treble 5'])).toEqual([
      'Bass 5 Treble 3',
      'Bass 3 Treble 5',
    ])
    expect(simpleToneNames(['A X B C', 'A B X D', 'B A X C'])).toHaveLength(3)
    expect(simpleToneNames(['A mid B', 'mid A B2', 'A B mid'])).toEqual([
      'A mid B',
      'mid A B2',
      'A B mid',
    ])
  })

  it('never leaves a name empty', () => {
    expect(simpleToneNames(['JCM800', 'JCM800 Boost'])).toEqual(['JCM800', 'JCM800 Boost'])
    expect(simpleToneNames(['Same Name', 'Same Name'])).toEqual(['Name', 'Name'])
    expect(simpleToneNames(['___', 'A B'])).toEqual(['___', 'A B'])
  })

  it('leaves names with nothing in common, and a single name, as they are', () => {
    expect(simpleToneNames(['Clean', 'Lead Boost'])).toEqual(['Clean', 'Lead Boost'])
    expect(simpleToneNames(['AC30_TB'])).toEqual(['AC30_TB'])
  })
})
