import type { Meta, StoryObj } from '@storybook/react'
import { Kbd } from './Kbd'

const meta = {
  title: 'Primitives/Kbd',
  component: Kbd,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
} satisfies Meta<typeof Kbd>

export default meta
type Story = StoryObj<typeof meta>

export const SingleKey: Story = { args: { keys: 'Space' } }
export const Combination: Story = { args: { keys: ['⌘', 'Shift', 'K'] } }
