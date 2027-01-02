import { describe, expect, it } from 'vitest'
import granularSource from '../../../../packages/core/src/dsp/granular_delay.cpp?raw'
import { EFFECT_PARAM_SCHEMAS } from './paramSchema'
import { unmapStringParam } from './stringParamMaps'
import { TEMPO_SYNC_KEY, tempoSyncedParams } from './tempoSync'

describe('granular delay', () => {
  const fields = EFFECT_PARAM_SCHEMAS['granular-delay'] ?? []

  // A block the app never sent a value for plays the engine's default, so the
  // knob has to start there too.
  it('starts at the engine defaults', () => {
    const match = granularSource.match(/kParamCount> params\{([^}]*)\}/)
    expect(match, 'the defaults in granular_delay.cpp moved; update this test').not.toBeNull()
    const engine = (match?.[1] ?? '').split(',').map((n) => Number.parseFloat(n))
    // The engine owns Mix, and Sync only exists here.
    const web = fields
      .filter((f) => f.key !== 'mix' && f.key !== TEMPO_SYNC_KEY)
      .map((f) => f.defaultValue)
    expect(web).toEqual(engine)
  })

  // MIDI can reach knobs and toggles, not dropdowns.
  it('has Freeze as a toggle, so a footswitch can press it', () => {
    expect(fields.find((f) => f.key === 'freeze')?.control).toBe('toggle')
  })

  it('syncs Time to the tempo', () => {
    const params = { [TEMPO_SYNC_KEY]: '1/4', time: 400 }
    expect(tempoSyncedParams('granular-delay', params, 120)).toEqual({ time: 500 })
  })

  it('reads Character and Freeze back from the engine as numbers, not names', () => {
    expect(unmapStringParam('granular-delay', 'character', 0)).toBeUndefined()
    expect(unmapStringParam('granular-delay', 'freeze', 1)).toBeUndefined()
  })
})
