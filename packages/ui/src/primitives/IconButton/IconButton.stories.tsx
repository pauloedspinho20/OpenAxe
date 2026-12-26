import type { Meta, StoryObj } from '@storybook/react'
import { CloseIcon, MidiIcon, PlusIcon, SettingsIcon } from '../../icons'
import { IconButton } from './IconButton'

const meta = {
  title: 'Primitives/IconButton',
  component: IconButton,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    onClick: { action: 'clicked' },
    children: { control: false },
  },
} satisfies Meta<typeof IconButton>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: {
    label: 'Settings',
    onClick: () => {},
    children: <SettingsIcon size={16} />,
  },
}

export const Accent: Story = {
  args: {
    label: 'MIDI learn',
    variant: 'accent',
    onClick: () => {},
    children: <MidiIcon size={16} />,
  },
}

export const Small: Story = {
  args: {
    label: 'Close',
    size: 'sm',
    onClick: () => {},
    children: <CloseIcon size={14} />,
  },
}

export const Disabled: Story = {
  args: {
    label: 'Add block',
    disabled: true,
    onClick: () => {},
    children: <PlusIcon size={16} />,
  },
}

export const Variants: Story = {
  args: {
    label: 'Settings',
    onClick: () => {},
    children: <SettingsIcon size={16} />,
  },
  render: (args) => (
    <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
      <IconButton {...args} label="Default medium" variant="default" size="md">
        <SettingsIcon size={16} />
      </IconButton>
      <IconButton {...args} label="Default small" variant="default" size="sm">
        <SettingsIcon size={14} />
      </IconButton>
      <IconButton {...args} label="Accent medium" variant="accent" size="md">
        <MidiIcon size={16} />
      </IconButton>
      <IconButton {...args} label="Accent small" variant="accent" size="sm">
        <MidiIcon size={14} />
      </IconButton>
      <IconButton {...args} label="Disabled" disabled>
        <CloseIcon size={16} />
      </IconButton>
    </div>
  ),
}
