import type { Meta, StoryObj } from '@storybook/react'
import { Callout } from './Callout'

const meta = {
  title: 'Shared/Callout',
  component: Callout,
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
} satisfies Meta<typeof Callout>

export default meta
type Story = StoryObj<typeof meta>

export const Note: Story = { args: { children: 'Presets are stored in this browser only.' } }
export const Tip: Story = {
  args: { variant: 'tip', children: 'Hold Shift while dragging a knob for fine control.' },
}
export const Warning: Story = {
  args: {
    variant: 'warning',
    title: 'Unsigned build',
    children: 'macOS asks you to confirm the first launch in System Settings.',
  },
}
