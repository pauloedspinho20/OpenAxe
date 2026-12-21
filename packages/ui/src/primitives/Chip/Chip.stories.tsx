import type { Meta, StoryObj } from '@storybook/react'
import { Chip } from './Chip'

const meta = {
  title: 'Primitives/Chip',
  component: Chip,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    onPick: { action: 'picked' },
  },
  decorators: [
    (Story) => (
      <div role="menu" aria-label="Add block" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Chip>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: {
    label: 'Amp',
    kind: 'amp',
    onPick: () => {},
  },
}

export const Disabled: Story = {
  args: {
    label: 'Synth',
    kind: 'synth',
    disabled: true,
    onPick: () => {},
  },
}

export const Palette: Story = {
  args: {
    label: 'Amp',
    kind: 'amp',
    onPick: () => {},
  },
  render: (args) => (
    <>
      <Chip {...args} kind="amp" label="Amp" />
      <Chip {...args} kind="cab" label="Cab" />
      <Chip {...args} kind="pedal" label="Pedal" />
      <Chip {...args} kind="delay" label="Delay" />
      <Chip {...args} kind="reverb" label="Reverb" />
      <Chip {...args} kind="eq" label="EQ" disabled />
    </>
  ),
}
