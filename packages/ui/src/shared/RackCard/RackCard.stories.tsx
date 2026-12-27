import type { Meta, StoryObj } from '@storybook/react'
import { RackCard } from './RackCard'

const meta = {
  title: 'Shared/RackCard',
  component: RackCard,
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 360 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RackCard>

export default meta
type Story = StoryObj<typeof meta>

export const Basic: Story = {
  args: {
    title: 'Amps, cabs and effects',
    eyebrow: 'Rig',
    children: <p>NAM captures, cab IRs and 14 C++ effects on a 4×10 grid.</p>,
  },
}

export const Linked: Story = {
  args: { ...Basic.args, href: '#rig', status: 'live' },
}

export const Planned: Story = {
  args: {
    title: 'iOS & Android',
    status: 'planned',
    children: <p>The same engine in a native mobile shell.</p>,
  },
}
