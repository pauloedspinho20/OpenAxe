import type { Meta, StoryObj } from '@storybook/react'
import { HardwareKnob } from '../HardwareKnob/HardwareKnob'
import { ParamGroup } from './ParamGroup'

const knobs = (disabled = false) => (
  <div style={{ display: 'flex', gap: 12 }}>
    <HardwareKnob label="Volume" value={0.5} size={36} disabled={disabled} onChange={() => {}} />
    <HardwareKnob label="Pan" value={0.5} size={36} disabled={disabled} onChange={() => {}} />
  </div>
)

const meta = {
  title: 'Primitives/ParamGroup',
  component: ParamGroup,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
} satisfies Meta<typeof ParamGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = { args: { label: 'Amp/Cab', children: knobs() } }

export const Disabled: Story = {
  args: { label: 'Input 3', disabled: true, children: knobs(true) },
}

export const LongLabel: Story = {
  args: { label: 'A very long source block name', children: knobs() },
}
