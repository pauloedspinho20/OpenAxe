import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { HardwareSwitch, type HardwareSwitchProps } from './HardwareSwitch'
import type { HardwareSwitchVariantRenderProps } from './variants'

function InteractiveSwitch(props: HardwareSwitchProps) {
  const [checked, setChecked] = useState(props.checked)
  return (
    <HardwareSwitch
      {...props}
      checked={checked}
      onChange={(next) => {
        setChecked(next)
        props.onChange(next)
      }}
    />
  )
}

function SizeVariantMatrix() {
  const [checked, setChecked] = useState(false)
  const sizes = ['small', 'medium', 'big'] as const
  const variants = ['default', 'dark'] as const
  return (
    <div style={{ display: 'grid', gap: '24px' }}>
      {variants.map((variant) => (
        <div key={variant} style={{ display: 'flex', alignItems: 'end', gap: '28px' }}>
          {sizes.map((size) => (
            <HardwareSwitch
              key={`${variant}-${size}`}
              label={`${variant.toUpperCase()} ${size.toUpperCase()}`}
              size={size}
              variant={variant}
              checked={checked}
              onChange={setChecked}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

function renderCustomBrass({ checked }: HardwareSwitchVariantRenderProps) {
  return (
    <svg viewBox="0 0 128 84" style={{ width: '100%', height: '100%', display: 'block' }}>
      <circle cx="64" cy="42" r="28" fill="#b79658" stroke="#2a2112" strokeWidth="2" />
      <circle cx="64" cy="42" r="14" fill="#14110b" />
      <line
        x1="64"
        y1="42"
        x2={checked ? 104 : 24}
        y2="42"
        stroke="#e6c989"
        strokeWidth="12"
        strokeLinecap="round"
      />
    </svg>
  )
}

const meta = {
  title: 'Primitives/HardwareSwitch',
  component: HardwareSwitch,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    size: { control: 'radio', options: ['small', 'medium', 'big'] },
    variant: { control: 'radio', options: ['default', 'dark'] },
    labelPosition: { control: 'radio', options: ['top', 'left', 'right'] },
  },
  args: {
    label: 'BYPASS',
    checked: false,
    onChange: () => {},
  },
} satisfies Meta<typeof HardwareSwitch>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: (args) => <InteractiveSwitch {...args} />,
}

export const Checked: Story = {
  render: (args) => <InteractiveSwitch {...args} checked label="BRIGHT" />,
}

export const Dark: Story = {
  render: (args) => <InteractiveSwitch {...args} variant="dark" label="POWER" />,
}

export const SizeAndVariantMatrix: Story = {
  render: () => <SizeVariantMatrix />,
}

export const LabelLeft: Story = {
  render: (args) => <InteractiveSwitch {...args} labelPosition="left" label="Mirror preview" />,
}

export const Disabled: Story = {
  args: { label: 'STANDBY', checked: false, disabled: true },
}

export const Highlighted: Story = {
  args: { label: 'GATE', checked: true, highlighted: true },
}

export const WithoutLed: Story = {
  render: (args) => <InteractiveSwitch {...args} label="BRIGHT" led={false} />,
}

export const CustomVariantOverride: Story = {
  render: (args) => (
    <InteractiveSwitch
      {...args}
      label="BRASS"
      variant="brass"
      variantMap={{ brass: renderCustomBrass }}
    />
  ),
}
