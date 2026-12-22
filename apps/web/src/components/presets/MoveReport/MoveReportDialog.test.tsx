// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ChannelReport } from '../../../presets/move/planChannels'
import { ChannelReportDialog } from './MoveReportDialog'

const report: ChannelReport = {
  presets: 3,
  added: [{ presetName: 'Rock', kind: 'amp', scenes: [4, 5] }],
  split: [
    { presetName: 'Big', place: 0, secondName: 'Big 2', secondPlace: 1, scenes: [6, 7] },
    { presetName: 'Loose', place: null, secondName: 'Loose 2', secondPlace: null, scenes: [7] },
  ],
  lostKnobs: [{ knob: 'bass', presetName: 'Rock', scenes: [4, 5] }],
  presetMappings: [
    { from: 1, to: 2 },
    { from: 511, to: null },
  ],
  songs: ['Tune'],
  unreadable: ['Broken'],
}

describe('the report about channels', () => {
  it('says what is in another place now', () => {
    const onClose = vi.fn()
    render(<ChannelReportDialog report={report} onClose={onClose} />)
    const text = screen.getByRole('dialog').textContent
    for (const part of [
      '3 presets were converted and sound the same',
      'Rock: another amp, for scenes 5, 6',
      'Big: scenes 7, 8 are now in preset 2 (Big 2)',
      'Loose: scene 8 is now in Loose 2, under Unplaced',
      'bass in Rock, scenes 5, 6',
      'Preset 2: now chooses preset 3',
      'Preset 512: it no longer fits in the list',
      'Tune',
      'Broken',
    ]) {
      expect(text).toContain(part)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('is short when nothing moved', () => {
    const quiet = { added: [], split: [], lostKnobs: [], presetMappings: [], songs: [] }
    render(
      <ChannelReportDialog report={{ ...quiet, presets: 1, unreadable: [] }} onClose={() => {}} />,
    )
    expect(screen.getByRole('dialog').textContent).toContain(
      '1 preset was converted and sounds the same',
    )
    expect(screen.queryAllByRole('heading', { level: 3 })).toEqual([])
  })
})
