import type { Meta, StoryObj } from '@storybook/react'
import { Spinner } from './Spinner'

const meta = {
  title: 'Primitives/Spinner',
  component: Spinner,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
} satisfies Meta<typeof Spinner>

export default meta
type Story = StoryObj<typeof meta>

export const Small: Story = { args: { size: 'small', label: 'Loading' } }
export const Medium: Story = { args: { label: 'Loading' } }
export const Large: Story = { args: { size: 'large', label: 'Loading' } }
