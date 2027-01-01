// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultBlockParams } from '../../../blockPresets'
import { getParamSchema } from '../../../effects/paramSchema'
import type { EffectParams } from '../../../engine/blocks/Block'
import { useGraphStore } from '../../../state/graphStore'
import type { SynthDetailsPanelProps } from '../SynthPanel/synthControls'
import { FmSynthDetailsPanel } from './FmSynthDetailsPanel'

const setBlockParams = vi.fn()
const original = useGraphStore.getState().setBlockParams

beforeEach(() => {
  setBlockParams.mockClear()
  useGraphStore.setState({ setBlockParams })
})
afterEach(() => {
  cleanup()
  useGraphStore.setState({ setBlockParams: original })
})

function open(values: EffectParams = {}, rig: unknown = null, stored?: EffectParams) {
  const setParam = vi.fn()
  const view = render(
    <FmSynthDetailsPanel
      open
      presetBar={null}
      blockId="f1"
      block={null}
      rig={rig as SynthDetailsPanelProps['rig']}
      label="FM Synth"
      schema={getParamSchema('fm-synth')}
      values={stored ?? { ...defaultBlockParams('fm-synth'), ...values }}
      setParam={setParam}
      learningKey={undefined}
      onOpenMidiMenu={() => () => {}}
      onOpenKnobMidiMenu={() => {}}
    />,
  )
  return { setParam, ...view }
}
const edit = () => fireEvent.click(screen.getByRole('tab', { name: 'Edit' }))
const button = (name: string | RegExp) => screen.getByRole('button', { name })

describe('FmSynthDetailsPanel', () => {
  it('opens an operator for editing from the drawing on the Play tab', () => {
    open({ algorithm: 5 })
    fireEvent.click(button('Operator 4, modulates 3'))
    expect(screen.getByRole('heading', { name: 'Operator 4' })).toBeTruthy()
    expect(button('Operator 4, modulates 3').getAttribute('aria-pressed')).toBe('true')
  })

  it('shows what is on by default as on, in a block that has stored nothing', () => {
    open({}, null, {})
    edit()
    const on = (name: string) =>
      screen.getByRole('switch', { name }).getAttribute('aria-checked') === 'true'
    expect(on('On')).toBe(true)
    expect(on('Key Sync')).toBe(true)
  })

  it('picks an algorithm from all 32', () => {
    const { setParam } = open()
    edit()
    fireEvent.click(button('All 32'))
    const all = within(screen.getByRole('group', { name: 'All algorithms' }))
    expect(all.getAllByRole('button')).toHaveLength(32)
    fireEvent.click(all.getByRole('button', { name: 'Algorithm 32' }))
    expect(setParam).toHaveBeenLastCalledWith('algorithm', 32)
  })

  it('moves an envelope point with the arrow keys, and stops at the ends', () => {
    open({ op1Rate2: 40, op1Level2: 99 })
    edit()
    const point = button(/^Operator 1 envelope, stage 2/)
    fireEvent.keyDown(point, { key: 'ArrowDown' })
    expect(setBlockParams).toHaveBeenLastCalledWith('f1', { op1Level2: 98 })
    fireEvent.keyDown(point, { key: 'ArrowRight' })
    expect(setBlockParams).toHaveBeenLastCalledWith('f1', { op1Rate2: 39 })
    setBlockParams.mockClear()
    fireEvent.keyDown(point, { key: 'ArrowUp' })
    expect(setBlockParams).not.toHaveBeenCalled()
  })

  it('takes a typed number only once it is in range', () => {
    const { setParam } = open()
    edit()
    const field = screen.getByRole('spinbutton', { name: /Op 1.*Rate 1/ })
    fireEvent.change(field, { target: { value: '120' } })
    fireEvent.change(field, { target: { value: '' } })
    expect(setParam).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: '12' } })
    expect(setParam).toHaveBeenLastCalledWith('op1Rate1', 12)
  })

  it('copies every setting of an operator to another, as one change', () => {
    open({ op1Coarse: 7, op1_level: 81, op1Wave: 'sine' })
    edit()
    fireEvent.click(button('Copy'))
    fireEvent.click(button(/^Operator 3,/))
    fireEvent.click(button('Paste'))
    expect(setBlockParams).toHaveBeenCalledTimes(1)
    const [, params] = setBlockParams.mock.calls[0]!
    expect(params).toMatchObject({ op3Coarse: 7, op3_level: 81 })
    const own = getParamSchema('fm-synth').filter((f) => f.key.startsWith('op3'))
    expect(Object.keys(params).sort()).toEqual(own.map((f) => f.key).sort())
  })

  it('solos the operator being edited, and ends it with the editor', () => {
    const setFmSolo = vi.fn()
    const rig = {
      setFmSolo,
      getFmOperatorLevels: async () => null,
      getSynthTracking: async () => null,
      getBlockAnalyser: () => null,
      getBlockInputAnalyser: () => null,
    }
    const { unmount } = open({}, rig)
    edit()
    fireEvent.click(button('Solo'))
    expect(setFmSolo).toHaveBeenLastCalledWith('f1', 0)
    fireEvent.click(button(/^Operator 3,/))
    expect(setFmSolo).toHaveBeenLastCalledWith('f1', 2)
    window.dispatchEvent(new Event('pagehide'))
    expect(setFmSolo).toHaveBeenLastCalledWith('f1', -1)
    unmount()
    expect(setFmSolo).toHaveBeenLastCalledWith('f1', -1)
  })

  const voiceFile = (name: string, bytes: number[]) => {
    const file = new File([Uint8Array.from(bytes)], name)
    // jsdom's File has no arrayBuffer().
    file.arrayBuffer = async () => Uint8Array.from(bytes).buffer
    return file
  }
  const voice = (name: string) => {
    const data = [
      ...Array<number>(145).fill(1),
      ...[...name.padEnd(10)].map((c) => c.charCodeAt(0)),
    ]
    return [0xf0, 0x43, 0, 0, 1, 0x1b, ...data, -data.reduce((a, b) => a + b) & 0x7f, 0xf7]
  }

  it('plays a DX7 voice as soon as its file opens, and the next when it is chosen', async () => {
    open({ source: 'midi' })
    const file = voiceFile('My bank.syx', [...voice('ONE'), ...voice('TWO')])
    fireEvent.change(screen.getByTestId('dx7-file-input'), { target: { files: [file] } })
    await waitFor(() => expect(setBlockParams).toHaveBeenCalledTimes(1))
    expect(setBlockParams.mock.calls[0]![1]).toMatchObject({ algorithm: 2, source: 'midi' })
    expect(screen.getByRole('combobox', { name: 'DX7 voice' }).textContent).toContain('1. ONE')
    fireEvent.click(button('Next'))
    expect(setBlockParams).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('combobox', { name: 'DX7 voice' }).textContent).toContain('2. TWO')
    fireEvent.click(button('Done'))
    expect(screen.queryByRole('combobox', { name: 'DX7 voice' })).toBeNull()
  })

  it('leaves the patch alone when a dropped file is something else', async () => {
    const { container } = open()
    const dataTransfer = { types: ['Files'], files: [voiceFile('song.mid', [1, 2, 3])] }
    fireEvent.drop(container.firstElementChild!, { dataTransfer })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(setBlockParams).not.toHaveBeenCalled()
    expect(screen.queryByRole('group', { name: 'DX7 import' })).toBeNull()
  })
})
