import type { Meta, StoryObj } from '@storybook/react'
import { LoadingState } from './LoadingState'

const meta = {
  title: 'Shared/LoadingState',
  component: LoadingState,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
} satisfies Meta<typeof LoadingState>

export default meta
type Story = StoryObj<typeof meta>

export const MessageOnly: Story = { args: { message: 'Reading your request' } }

export const Measured: Story = {
  args: {
    message: 'Downloading the AI model',
    detail: '412 MB',
    progress: 0.4,
    onCancel: () => {},
  },
}

export const Steps: Story = {
  args: {
    message: 'Designing your rig and scenes',
    steps: [
      { id: 'download', label: 'Download the AI model', status: 'done' },
      { id: 'gpu', label: 'Load the AI model', status: 'done' },
      { id: 'design', label: 'Design the rig', status: 'active' },
      { id: 'match', label: 'Find captures', status: 'pending' },
    ],
    onCancel: () => {},
  },
}
