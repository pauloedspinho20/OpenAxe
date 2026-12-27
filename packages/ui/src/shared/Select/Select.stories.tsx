import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { Select, type SelectProps } from './Select'

const meta = {
  title: 'Shared/Select',
  component: Select,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    onChange: { action: 'changed' },
    children: { control: false },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 260 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Select>

export default meta
type Story = StoryObj<typeof meta>

function ControlledSelect(args: SelectProps) {
  const [value, setValue] = useState('interface')
  return (
    <Select
      {...args}
      value={value}
      onChange={(e) => {
        setValue(e.target.value)
        args.onChange?.(e)
      }}
    />
  )
}

export const Default: Story = {
  args: {
    'aria-label': 'Cabinet impulse response',
    defaultValue: '4x12-v30',
    children: (
      <>
        <option value="4x12-v30">4x12 Vintage 30</option>
        <option value="2x12-greenback">2x12 Greenback</option>
        <option value="1x12-deluxe">1x12 Open Back</option>
      </>
    ),
  },
}

export const WithLabel: Story = {
  args: {
    label: 'AUDIO INPUT',
    defaultValue: 'interface',
    children: (
      <>
        <option value="default">System Default</option>
        <option value="interface">USB Audio Interface</option>
        <option value="mic">Built-in Microphone</option>
      </>
    ),
  },
  render: (args) => <ControlledSelect {...args} />,
}

export const WithGroups: Story = {
  args: {
    label: 'ROUTING MODE',
    defaultValue: 'mono-l',
    children: (
      <>
        <optgroup label="Mono">
          <option value="mono-l">Left (Ch 1)</option>
          <option value="mono-r">Right (Ch 2)</option>
        </optgroup>
        <optgroup label="Stereo">
          <option value="stereo">Stereo (Ch 1 + 2)</option>
          <option value="dual-mono" disabled>
            Dual Mono (Unavailable)
          </option>
        </optgroup>
      </>
    ),
  },
}

export const Disabled: Story = {
  args: {
    label: 'SAMPLE RATE',
    defaultValue: '48000',
    disabled: true,
    children: (
      <>
        <option value="44100">44.1 kHz</option>
        <option value="48000">48 kHz</option>
      </>
    ),
  },
}
