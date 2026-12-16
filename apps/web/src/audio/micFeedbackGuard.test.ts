import { describe, expect, it } from 'vitest'
import {
  builtinFeedbackPair,
  feedbackPairKey,
  isBuiltinMicLabel,
  isBuiltinSpeakersLabel,
  isMicFeedbackMuted,
  liveInputGain,
  resolveDevice,
  type MicFeedbackPairState,
} from './micFeedbackGuard'
import type { IODevice } from '../state/ioStore'

function dev(deviceId: string, label: string, extra: Partial<IODevice> = {}): IODevice {
  return { deviceId, label, groupId: '', ...extra }
}

function pairState(
  input: IODevice,
  output: IODevice,
  extra: Partial<MicFeedbackPairState> = {},
): MicFeedbackPairState {
  return {
    inputDeviceId: input.deviceId,
    outputDeviceId: output.deviceId,
    inputDevices: [input],
    outputDevices: [output],
    micFeedbackAckedPairs: [],
    ...extra,
  }
}

describe('built-in label detection', () => {
  it('recognises laptop mics across platforms and browsers', () => {
    for (const label of [
      'MacBook Pro Microphone',
      'MacBook Air Microphone (Built-in)',
      'Default - MacBook Pro Microphone (Built-in)',
      'Built-in Microphone',
      'Built-in Audio Analog Stereo',
      'Microphone Array (Realtek(R) Audio)',
      'Microphone Array (Intel® Smart Sound Technology for Digital Microphones)',
      'Internal Microphone (Conexant ISST Audio)',
      'FaceTime HD Camera',
    ]) {
      expect(isBuiltinMicLabel(label), label).toBe(true)
    }
  })

  it('leaves interfaces, headsets and hidden names alone', () => {
    for (const label of [
      'Scarlett 2i2 USB',
      'UMC204HD 192k',
      'Headset Microphone (Built-in)',
      'External Microphone',
      'Audio 3f9a1c…',
      '',
    ]) {
      expect(isBuiltinMicLabel(label), label).toBe(false)
    }
  })

  it('recognises laptop speakers but not headphones or external outputs', () => {
    for (const label of [
      'MacBook Pro Speakers',
      'Default - MacBook Pro Speakers (Built-in)',
      'Built-in Output',
      'Speakers (Realtek(R) Audio)',
    ]) {
      expect(isBuiltinSpeakersLabel(label), label).toBe(true)
    }
    for (const label of [
      'External Headphones',
      'Headphones (Built-in)',
      'LG HDR 4K (HDMI)',
      'Scarlett 2i2 USB',
      'AirPods Pro',
      'Audio 3f9a1c…',
    ]) {
      expect(isBuiltinSpeakersLabel(label), label).toBe(false)
    }
  })
})

describe('resolveDevice', () => {
  const list = [dev('a', 'First'), dev('default', 'Default - Second'), dev('c', 'Third')]

  it('returns the selected device, or null when it is gone', () => {
    expect(resolveDevice('c', list)?.label).toBe('Third')
    expect(resolveDevice('gone', list)).toBeNull()
  })

  it("resolves Default to the native default, then Chrome's alias, then the first", () => {
    expect(resolveDevice('', [dev('x', 'X'), dev('y', 'Y', { isDefault: true })])?.deviceId).toBe(
      'y',
    )
    expect(resolveDevice('', list)?.deviceId).toBe('default')
    expect(resolveDevice('', [dev('x', 'X')])?.deviceId).toBe('x')
    expect(resolveDevice('', [])).toBeNull()
  })
})

describe('builtinFeedbackPair', () => {
  const mic = dev('mic', 'MacBook Pro Microphone')
  const speakers = dev('spk', 'MacBook Pro Speakers')

  it('fires only when both ends are built in', () => {
    expect(builtinFeedbackPair(pairState(mic, speakers))).toBe(
      feedbackPairKey('MacBook Pro Microphone', 'MacBook Pro Speakers'),
    )
    expect(builtinFeedbackPair(pairState(mic, dev('hp', 'External Headphones')))).toBeNull()
    expect(builtinFeedbackPair(pairState(dev('s', 'Scarlett 2i2 USB'), speakers))).toBeNull()
  })

  it('stays quiet until the browser reveals device names', () => {
    expect(builtinFeedbackPair(pairState(dev('m', 'Audio 3f9a1c…'), dev('o', 'Audio 77…')))).toBe(
      null,
    )
  })

  it('resolves Default on both ends', () => {
    const state = pairState(mic, speakers, { inputDeviceId: '', outputDeviceId: '' })
    expect(builtinFeedbackPair(state)).not.toBeNull()
  })

  it("keys Chrome's Default alias to the same pair as the device itself", () => {
    expect(feedbackPairKey('Default - MacBook Pro Microphone', 'MacBook Pro Speakers')).toBe(
      feedbackPairKey('MacBook Pro Microphone', 'MacBook Pro Speakers'),
    )
  })
})

describe('isMicFeedbackMuted / liveInputGain', () => {
  const mic = dev('mic', 'Microphone Array (Realtek(R) Audio)')
  const speakers = dev('spk', 'Speakers (Realtek(R) Audio)')

  it('mutes the live input until the pair is acknowledged', () => {
    const state = pairState(mic, speakers)
    expect(isMicFeedbackMuted(state)).toBe(true)
    expect(liveInputGain({ ...state, inputGain: 1.5 })).toBe(0)

    const acked = { ...state, micFeedbackAckedPairs: [builtinFeedbackPair(state)!] }
    expect(isMicFeedbackMuted(acked)).toBe(false)
    expect(liveInputGain({ ...acked, inputGain: 1.5 })).toBe(1.5)
  })

  it('passes the gain through for a safe pair', () => {
    const state = pairState(dev('s', 'Scarlett 2i2 USB'), speakers)
    expect(liveInputGain({ ...state, inputGain: 0.8 })).toBe(0.8)
  })
})
