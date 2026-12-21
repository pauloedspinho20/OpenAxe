import type { Meta, StoryObj } from '@storybook/react'
import { StatusLed } from './StatusLed'

const meta = {
  title: 'Primitives/StatusLed',
  component: StatusLed,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
} satisfies Meta<typeof StatusLed>

export default meta
type Story = StoryObj<typeof meta>

export const Live: Story = { args: { status: 'live', label: 'macOS' } }
export const Beta: Story = { args: { status: 'beta', label: 'VST3 · CLAP · AU' } }
export const Planned: Story = { args: { status: 'planned', label: 'iOS & Android' } }
