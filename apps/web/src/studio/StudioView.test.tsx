import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { StudioView } from './StudioView'
import { GlobalMixerDialog } from '../components/global/GlobalMixerDialog/GlobalMixerDialog'

describe('StudioView & GlobalMixerDialog render stability', () => {
  it('mounts StudioView without triggering an update depth loop', () => {
    const { getByText } = render(<StudioView onEditTrackInRig={vi.fn()} />)
    expect(getByText('TRACKS (1)')).toBeTruthy()
  })

  it('mounts GlobalMixerDialog cleanly when closed', () => {
    const { container } = render(<GlobalMixerDialog rig={null} />)
    expect(container).toBeTruthy()
  })
})
