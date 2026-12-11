// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useBlockPresetStore } from '../../../blockPresets'
import { useGraphStore } from '../../../state/graphStore'
import { STORE_BLOCK_PRESETS } from '../../../storage/db'
import { kvClear } from '../../../storage/kv'
import { BlockPresetBar } from './BlockPresetBar'

describe('BlockPresetBar (#596)', () => {
  let synthId = ''

  beforeEach(async () => {
    await kvClear(STORE_BLOCK_PRESETS)
    useBlockPresetStore.setState({
      hydrated: true,
      userPresets: [],
      activeByBlockId: {},
    })
    useGraphStore.getState().loadGraph([], [], 1, false)
    synthId = useGraphStore.getState().addBlock('synth', 0, 0)
  })

  afterEach(async () => {
    cleanup()
    await kvClear(STORE_BLOCK_PRESETS)
  })

  it('loads a Synth factory preset and allows saving a modified copy as a user preset', async () => {
    const { rerender } = render(
      <BlockPresetBar
        kind="synth"
        blockId={synthId}
        values={useGraphStore.getState().blocks[0]!.params}
      />,
    )

    const combo = screen.getByRole('combobox', { name: 'Block preset' })
    fireEvent.click(combo)
    fireEvent.click(screen.getByRole('option', { name: 'Warm Synth Brass' }))

    const paramsAfterPick = useGraphStore.getState().blocks[0]!.params
    expect(paramsAfterPick.cutoff).toBe(360)
    expect(paramsAfterPick.f_attack).toBe(55)

    // Modify cutoff -> preset becomes dirty and offers Revert
    useGraphStore.getState().setBlockParams(synthId, { cutoff: 900 })
    rerender(
      <BlockPresetBar
        kind="synth"
        blockId={synthId}
        values={useGraphStore.getState().blocks[0]!.params}
      />,
    )
    expect(screen.getByRole('button', { name: 'Revert' })).toBeTruthy()

    // Save as a new user preset
    fireEvent.click(screen.getByRole('button', { name: 'Save as…' }))
    const input = screen.getByRole('textbox', { name: 'Block preset name' })
    fireEvent.change(input, { target: { value: 'Brighter Brass' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(useBlockPresetStore.getState().userPresets.map((p) => p.name)).toContain(
        'Brighter Brass',
      )
    })
  })
})
