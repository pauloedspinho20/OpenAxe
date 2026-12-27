import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ParamGroup } from './ParamGroup'

describe('ParamGroup', () => {
  it('names the group after its label and holds its controls', () => {
    render(
      <ParamGroup label="Synth">
        <button>Volume</button>
      </ParamGroup>,
    )
    const group = screen.getByRole('group', { name: 'Synth' })
    expect(within(group).getByText('Synth')).toBeVisible()
    expect(within(group).getByRole('button', { name: 'Volume' })).toBeVisible()
  })
})
