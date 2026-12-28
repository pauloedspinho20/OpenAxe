// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { BlockInstance } from '../../../state/graphStore'
import { useGraphStore } from '../../../state/graphStore'
import { KeySelect } from './KeySelect'

const block = (id: string, kind: BlockInstance['kind'], relayLink?: number): BlockInstance => ({
  id,
  kind,
  row: 0,
  col: 1,
  params: relayLink === undefined ? {} : { relayLink },
})
const link = (id: string) =>
  useGraphStore.getState().blocks.find((b) => b.id === id)!.params.relayLink

describe('KeySelect (#723)', () => {
  beforeEach(() => {
    useGraphStore.setState({
      blocks: [
        block('gate', 'noise-gate'),
        block('s1', 'send', 1),
        block('s2', 'send', 2),
        block('eq', 'eq'),
      ],
      edges: [],
    })
  })

  it('picks a Send, and goes back to the own input', () => {
    render(<KeySelect blockId="gate" />)
    const combo = screen.getByLabelText('Key')
    expect(combo).toHaveTextContent('Own input')
    for (const [name, bus] of [
      ['Send 2', 2],
      ['Own input', 0],
    ] as const) {
      fireEvent.click(combo)
      const option = screen.getByRole('option', { name })
      fireEvent.mouseDown(option)
      fireEvent.click(option)
      expect(link('gate')).toBe(bus)
    }
  })

  it('is only for the gate and the compressor', () => {
    render(<KeySelect blockId="eq" />)
    expect(screen.queryByLabelText('Key')).toBeNull()
    useGraphStore.getState().setKeySource('eq', 's1')
    expect(link('eq')).toBeUndefined()
  })

  it('goes back to the own input when its Send is removed', () => {
    useGraphStore.getState().setKeySource('gate', 's1')
    expect(link('gate')).toBe(1)
    useGraphStore.getState().removeBlock('s1')
    expect(link('gate')).toBe(0)
  })
})
