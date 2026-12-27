import { useEffect } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { Button } from '../Button/Button'
import { Toaster } from './Toaster'
import { toast } from './toast'

const meta = {
  title: 'Shared/Toaster',
  component: Toaster,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
} satisfies Meta<typeof Toaster>

export default meta
type Story = StoryObj<typeof meta>

function ToasterPlayground() {
  useEffect(() => {
    return () => {
      toast.dismiss()
    }
  }, [])

  return (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
        <Button size="sm" variant="ghost" onClick={() => toast.info('Rig synced to storage')}>
          Info
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => toast.success('Preset saved', { description: 'Clean Twin Reverb' })}
        >
          Success
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            toast.warning('High CPU load', {
              description: 'Consider increasing buffer size in Audio Settings.',
            })
          }
        >
          Warning
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            toast.error('Failed to load model', {
              description: 'The .nam file could not be parsed.',
              action: {
                label: 'Retry',
                onClick: () => toast.info('Retrying model load'),
              },
            })
          }
        >
          Error with action
        </Button>
        <Button size="sm" variant="ghost" onClick={() => toast.dismiss()}>
          Dismiss all
        </Button>
      </div>
      <Toaster />
    </>
  )
}

export const Interactive: Story = {
  render: () => <ToasterPlayground />,
}
