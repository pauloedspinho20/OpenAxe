import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { HardwareFader, type HardwareFaderProps } from './HardwareFader'
import type { HardwareFaderVariantRenderProps } from './variants'

function InteractiveFader(props: HardwareFaderProps) {
  const [value, setValue] = useState(props.value)
  return (
    <HardwareFader
      {...props}
      value={value}
      onChange={(next) => {
        setValue(next)
        props.onChange(next)
      }}
    />
  )
}

function VariantShowcase() {
  const [v1, setV1] = useState(0.85)
  const [v2, setV2] = useState(0.5)
  const [v3, setV3] = useState(0.2)
  const [h, setH] = useState(0.65)
  return (
    <div style={{ display: 'grid', gap: '28px', justifyItems: 'center' }}>
      <div style={{ display: 'flex', gap: '28px', alignItems: 'flex-end' }}>
        <HardwareFader
          label="DEFAULT TOP"
          value={v1}
          min={0}
          max={1}
          snapTo={0.5}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={setV1}
        />
        <HardwareFader
          label="DEFAULT MID"
          value={v2}
          min={0}
          max={1}
          snapTo={0.5}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={setV2}
        />
        <HardwareFader
          label="DARK LOW"
          variant="dark"
          value={v3}
          min={0}
          max={1}
          snapTo={0.5}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={setV3}
        />
      </div>
      <HardwareFader
        label="HORIZONTAL"
        orientation="horizontal"
        length={180}
        value={h}
        min={0}
        max={1}
        snapTo={0.5}
        formatValue={(v) => `${Math.round(v * 100)}%`}
        onChange={setH}
      />
    </div>
  )
}

function renderCustomBrass({ normalized }: HardwareFaderVariantRenderProps) {
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        borderRadius: '3px',
        background: `linear-gradient(180deg, #ecd6a8 ${Math.round(normalized * 30)}%, #9c8150 100%)`,
        border: '1px solid #2b2110',
      }}
    />
  )
}

const meta = {
  title: 'Primitives/HardwareFader',
  component: HardwareFader,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    value: { control: { type: 'range', min: 0, max: 1.5, step: 0.01 } },
    size: { control: 'radio', options: ['small', 'medium', 'large'] },
    variant: { control: 'radio', options: ['default', 'dark'] },
    orientation: { control: 'radio', options: ['vertical', 'horizontal'] },
  },
  args: {
    label: 'VOL',
    value: 0.75,
    min: 0,
    max: 1.5,
    onChange: () => {},
  },
} satisfies Meta<typeof HardwareFader>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: (args) => <InteractiveFader {...args} />,
}

export const LargeConsole: Story = {
  render: (args) => (
    <InteractiveFader {...args} size="large" label="CH 1" snapTo={1} value={0.85} />
  ),
}

export const LargeConsoleDark: Story = {
  render: (args) => (
    <InteractiveFader
      {...args}
      size="large"
      variant="dark"
      label="MASTER"
      snapTo={1}
      value={0.75}
    />
  ),
}

export const Dark: Story = {
  render: (args) => <InteractiveFader {...args} variant="dark" label="DRIVE" />,
}

export const Horizontal: Story = {
  render: (args) => (
    <InteractiveFader
      {...args}
      orientation="horizontal"
      length={180}
      label="PAN"
      min={-1}
      max={1}
      value={0}
      snapTo={0}
    />
  ),
}

export const Showcase: Story = {
  render: () => <VariantShowcase />,
}

export const Disabled: Story = {
  args: { label: 'OUT', value: 0.6, disabled: true },
}

export const CustomVariantOverride: Story = {
  render: (args) => (
    <InteractiveFader
      {...args}
      label="BRASS"
      variant="brass"
      variantMap={{ brass: renderCustomBrass }}
    />
  ),
}
