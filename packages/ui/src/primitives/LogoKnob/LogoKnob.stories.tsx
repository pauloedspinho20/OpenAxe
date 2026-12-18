import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { LogoKnob, type LogoKnobProps } from './LogoKnob'

function InteractiveLogoKnob(props: LogoKnobProps) {
  const [value, setValue] = useState(props.value)
  return (
    <LogoKnob
      {...props}
      value={value}
      onChange={(next) => {
        setValue(next)
        props.onChange(next)
      }}
    />
  )
}

const meta: Meta<typeof LogoKnob> = {
  title: 'Primitives/LogoKnob',
  component: LogoKnob,
  render: (args) => <InteractiveLogoKnob {...args} />,
  args: {
    label: 'OpenAxe',
    value: 0.66,
    defaultValue: 0.66,
    size: 200,
    onChange: () => {},
  },
  argTypes: {
    variant: { control: 'inline-radio', options: ['cap', 'knob'] },
  },
}

export default meta
type Story = StoryObj<typeof LogoKnob>

export const Cap: Story = { args: { variant: 'cap' } }

export const Knob: Story = { args: { variant: 'knob' } }

export const Sizes: Story = {
  render: (args) => (
    <div style={{ display: 'flex', alignItems: 'end', gap: 24 }}>
      {(['cap', 'knob'] as const).flatMap((variant) =>
        (['small', 'medium', 'big', 120] as const).map((size) => (
          <InteractiveLogoKnob
            key={`${variant}-${size}`}
            {...args}
            variant={variant}
            size={size}
            label={variant}
          />
        )),
      )}
    </div>
  ),
}
