import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LoadingState } from './LoadingState'

describe('LoadingState', () => {
  it('announces the message but not the figures, and shows steps and Cancel', () => {
    const onCancel = vi.fn()
    render(
      <LoadingState
        message="Downloading the model"
        detail="412 MB"
        progress={0.4}
        steps={[
          { id: 'a', label: 'Check', status: 'done' },
          { id: 'b', label: 'Download', status: 'active' },
        ]}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent(/^Downloading the model$/)
    expect(screen.getByText('412 MB')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40')
    const [check, download] = screen.getAllByRole('listitem')
    expect(check).toHaveTextContent('Check, done')
    expect(download).toHaveAttribute('aria-current', 'step')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('draws no bar when progress cannot be measured', () => {
    render(<LoadingState message="Designing" />)
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
