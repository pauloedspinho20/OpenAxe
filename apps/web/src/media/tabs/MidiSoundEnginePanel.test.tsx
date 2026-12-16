// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useSettingsStore } from '../../state/settingsStore'
import { MidiSoundEnginePanel } from './MidiSoundEnginePanel'

describe('MidiSoundEnginePanel', () => {
  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.setState({
      midiEngine: 'builtin',
      activeSoundFontId: null,
      soundFonts: [],
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('lists Built-in (Sonivox) and HD SoundFont without C++ Studio Synth', () => {
    render(<MidiSoundEnginePanel />)

    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(2)
    expect(screen.getByRole('radio', { name: /Built-in \(Sonivox\)/i })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /HD SoundFont/i })).toBeTruthy()
    expect(screen.queryByText(/C\+\+ Studio Synth/i)).toBeNull()
    expect(screen.queryByText(/Studio Synth Effects/i)).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: /HD SoundFont/i }))
    expect(useSettingsStore.getState().midiEngine).toBe('soundfont')
  })
})
