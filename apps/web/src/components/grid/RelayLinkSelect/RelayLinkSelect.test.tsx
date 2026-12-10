// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useGraphStore } from '../../../state/graphStore'
import { RelayLinkSelect } from './RelayLinkSelect'

describe('RelayLinkSelect', () => {
  beforeEach(() => {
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
})
