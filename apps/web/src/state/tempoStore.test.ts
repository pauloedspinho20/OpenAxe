import { beforeEach, describe, expect, it } from 'vitest'
import {
  bpmFromTaps,
  clampBpm,
  clampTimeSignaturePart,
  divisionToHz,
  divisionToMs,
  resetTapsForTest,
  useTempoStore,
} from './tempoStore'

describe('tempoStore', () => {
  beforeEach(() => {
    resetTapsForTest()
    useTempoStore.setState({
      bpm: 120,
      metronomeOn: false,
      metronomeVolume: 0.5,
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 4,
    })
  })

  it('clamps and rounds bpm', () => {
    expect(clampBpm(5)).toBe(30)
    expect(clampBpm(999)).toBe(300)
    expect(clampBpm(100.04)).toBe(100)
    expect(clampBpm(102.9)).toBe(103)
    expect(clampBpm(NaN)).toBe(120)
  })

  it('derives bpm from tap intervals', () => {
    expect(bpmFromTaps([0])).toBeNull()
    expect(bpmFromTaps([0, 500, 1000, 1500])).toBe(120)
    expect(Number.isInteger(bpmFromTaps([0, 585, 1170])!)).toBe(true) // 102.56 -> 103
  })

  it('tap sets bpm from the second tap and restarts after a pause', () => {
    const { tap } = useTempoStore.getState()
    tap(0)
    expect(useTempoStore.getState().bpm).toBe(120)
    tap(600)
    expect(useTempoStore.getState().bpm).toBe(100)
    tap(10_000)
    expect(useTempoStore.getState().bpm).toBe(100) // new sequence, one tap: unchanged
    tap(10_500)
    expect(useTempoStore.getState().bpm).toBe(120)
  })

  it('clamps the metronome volume', () => {
    useTempoStore.getState().setMetronomeVolume(3)
    expect(useTempoStore.getState().metronomeVolume).toBe(1)
    useTempoStore.getState().setMetronomeVolume(-1)
    expect(useTempoStore.getState().metronomeVolume).toBe(0)
  })

  it('converts note divisions', () => {
    expect(divisionToMs(120, '1/4')).toBe(500)
    expect(divisionToMs(120, '1/8d')).toBe(375)
    expect(divisionToHz(120, '1/4')).toBe(2)
  })

  it('supports arbitrary time signatures and clamps out-of-range parts', () => {
    expect(clampTimeSignaturePart(0, 1, 64, 4)).toBe(1)
    expect(clampTimeSignaturePart(99, 1, 64, 4)).toBe(64)
    expect(clampTimeSignaturePart(Number.NaN, 1, 64, 4)).toBe(4)

    const store = useTempoStore.getState()
    store.setTimeSignatureNumerator(7)
    store.setTimeSignatureDenominator(8)
    expect(useTempoStore.getState().timeSignatureNumerator).toBe(7)
    expect(useTempoStore.getState().timeSignatureDenominator).toBe(8)

    store.setTimeSignature(11, 16)
    expect(useTempoStore.getState().timeSignatureNumerator).toBe(11)
    expect(useTempoStore.getState().timeSignatureDenominator).toBe(16)

    // Non-power-of-two irrational denominators work too
    store.setTimeSignature(5, 6)
    expect(useTempoStore.getState().timeSignatureNumerator).toBe(5)
    expect(useTempoStore.getState().timeSignatureDenominator).toBe(6)

    store.setTimeSignature(0, 200)
    expect(useTempoStore.getState().timeSignatureNumerator).toBe(1)
    expect(useTempoStore.getState().timeSignatureDenominator).toBe(64)
  })
})
