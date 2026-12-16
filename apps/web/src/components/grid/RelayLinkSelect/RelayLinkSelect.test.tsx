// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useGraphStore } from '../../../state/graphStore'
import { useIOStore } from '../../../state/ioStore'
import { RelayLinkSelect } from './RelayLinkSelect'
import { browserChannelHint } from './browserChannelHint'

describe('RelayLinkSelect', () => {
  beforeEach(() => {
    useIOStore.setState({
      deviceInputChannels: 0,
      maxInputChannels: 2,
      maxOutputChannels: 2,
      inputChannel: 'stereo',
      outputChannel: 'stereo',
    })
    useGraphStore.setState({
      edges: [],
      blocks: [
        { id: 's1', kind: 'send', row: 0, col: 1, params: { relayLink: 1 } },
        { id: 's2', kind: 'send', row: 1, col: 1, params: { relayLink: 2 } },
        { id: 'r', kind: 'return', row: 0, col: 4, params: { relayLink: 1, relayIndex: 1 } },
      ],
    })
  })

  const params = (id: string) => useGraphStore.getState().blocks.find((b) => b.id === id)!.params
  const pick = (combo: HTMLElement, name: string) => {
    fireEvent.click(combo)
    const opt = screen.getByRole('option', { name })
    fireEvent.mouseDown(opt)
    fireEvent.click(opt)
  }

  it('lets a Return pick the Send it reads', () => {
    render(<RelayLinkSelect blockId="r" />)
    const combo = screen.getByLabelText('Receives from')
    expect(combo).toHaveTextContent('Send 1')
    pick(combo, 'Send 2')
    expect(params('r').relayLink).toBe(2)
    pick(combo, 'None')
    expect(params('r').relayLink).toBe(0)
  })

  it('lets a Send pick the Return it feeds', () => {
    render(<RelayLinkSelect blockId="s2" />)
    const combo = screen.getByLabelText('Sends to')
    expect(combo).toHaveTextContent('None')
    pick(combo, 'Return')
    expect(params('r').relayLink).toBe(2)
  })

  it('offers interface outputs on a multichannel device and patches a Send to one (#566)', () => {
    useIOStore.setState({ maxOutputChannels: 4 })
    render(<RelayLinkSelect blockId="s1" />)
    const combo = screen.getByLabelText('Sends to')
    pick(combo, 'Interface out 3+4')
    expect(params('s1').relayHardware).toBe(103)
    expect(params('r').relayLink).toBe(0)
    expect(combo).toHaveTextContent('Interface out 3+4')
  })

  it('lists no interface channels on a stereo device', () => {
    render(<RelayLinkSelect blockId="r" />)
    fireEvent.click(screen.getByLabelText('Receives from'))
    expect(screen.queryByRole('option', { name: /Interface/ })).toBeNull()
  })

  it('explains a browser that holds interface channels back (#566)', () => {
    // The device says it has 8 inputs; the browser delivers 2.
    expect(browserChannelHint('in', 2, 8, false)).toMatch(
      /Your interface has 8 inputs, but this browser passes only 2/,
    )
    // A plain stereo device on Chromium/Firefox: nothing to explain.
    expect(browserChannelHint('in', 2, 2, false)).toBeNull()
    expect(browserChannelHint('out', 2, 0, false)).toBeNull()
    // WebKit never reports more than stereo out, nor what an input supports.
    expect(browserChannelHint('out', 2, 0, true)).toMatch(/only stereo outputs/)
    expect(browserChannelHint('in', 2, 0, true)).toMatch(/no interface inputs are listed/)
    // Channels listed: no hint.
    expect(browserChannelHint('in', 8, 8, true)).toBeNull()
  })

  it('shows the hint under the select on the web', () => {
    useIOStore.setState({ maxInputChannels: 2, deviceInputChannels: 4 })
    render(<RelayLinkSelect blockId="r" />)
    expect(screen.getByText(/Your interface has 4 inputs/)).toBeInTheDocument()
  })
})
