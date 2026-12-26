import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { HardwareKnob, type HardwareKnobProps } from './HardwareKnob'
import type { HardwareKnobVariantRenderProps } from './variants'

function InteractiveKnob(props: HardwareKnobProps) {
  const [value, setValue] = useState(props.value)
  return (
    <HardwareKnob
      {...props}
      value={value}
      onChange={(next) => {
        setValue(next)
        props.onChange(next)
      }}
    />
  )
}

function SizeVariantMatrix() {
  const [value, setValue] = useState(0.5)
  const sizes = ['small', 'medium', 'big'] as const
  const variants = ['default', 'dark'] as const
  return (
    <div style={{ display: 'grid', gap: '20px' }}>
      {variants.map((variant) => (
        <div key={variant} style={{ display: 'flex', alignItems: 'end', gap: '24px' }}>
          {sizes.map((size) => (
            <HardwareKnob
              key={`${variant}-${size}`}
              label={`${variant.toUpperCase()} ${size.toUpperCase()}`}
              size={size}
              variant={variant}
              value={value}
              defaultValue={0.5}
              onChange={setValue}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

function renderCustomChrome({ angle }: HardwareKnobVariantRenderProps) {
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        borderRadius: '50%',
        background: 'radial-gradient(circle at 35% 30%, #e7edf5, #7d8794 70%, #3b424c)',
        boxShadow: '0 2px 5px rgba(0, 0, 0, 0.45), inset 0 1px 1px rgba(255, 255, 255, 0.6)',
        position: 'relative',
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          transform: `rotate(${angle}deg)`,
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '12%',
            width: '6%',
            height: '28%',
            transform: 'translateX(-50%)',
            borderRadius: '999px',
            background: '#16181c',
          }}
        />
      </div>
    </div>
  )
}

const meta = {
  title: 'Primitives/HardwareKnob',
  component: HardwareKnob,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    value: { control: { type: 'range', min: 0, max: 1, step: 0.01 } },
    size: { control: 'radio', options: ['small', 'medium', 'big'] },
    variant: { control: 'radio', options: ['default', 'dark'] },
  },
  args: {
    label: 'GAIN',
    value: 0.5,
    defaultValue: 0.5,
    onChange: () => {},
  },
} satisfies Meta<typeof HardwareKnob>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: (args) => <InteractiveKnob {...args} />,
}

export const Dark: Story = {
  render: (args) => <InteractiveKnob {...args} variant="dark" label="DRIVE" />,
}

export const SizeAndVariantMatrix: Story = {
  render: () => <SizeVariantMatrix />,
}

export const MinValue: Story = { args: { value: 0, label: 'LEVEL' } }
export const MaxValue: Story = { args: { value: 1, label: 'DRIVE' } }
export const Disabled: Story = { args: { value: 0.4, label: 'TONE', disabled: true } }
export const WithValue: Story = {
  render: (args) => (
    <InteractiveKnob
      {...args}
      label="DRIVE"
      value={0.65}
      formatValue={(v) => `${Math.round(v * 100)}%`}
    />
  ),
}
export const LabelAtSide: Story = {
  render: (args) => (
    <InteractiveKnob
      {...args}
      label="TRIM"
      size={30}
      value={0.65}
      labelPlacement="side"
      formatValue={(v) => `${Math.round(v * 100)}%`}
    />
  ),
}
export const Highlighted: Story = {
  args: { value: 0.5, label: 'GAIN', highlighted: true },
}
export const CustomVariantOverride: Story = {
  render: (args) => (
    <InteractiveKnob
      {...args}
      label="CHROME"
      variant="chrome"
      variantMap={{ chrome: renderCustomChrome }}
    />
  ),
}
