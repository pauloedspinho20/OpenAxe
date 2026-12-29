import type { Meta, StoryObj } from '@storybook/react'
import { HardwareButton } from './HardwareButton'
import { ChevronRightIcon, MidiIcon, PowerIcon, SettingsIcon } from '../../icons'

const meta = {
  title: 'Primitives/HardwareButton',
  component: HardwareButton,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  args: { onClick: () => {} },
} satisfies Meta<typeof HardwareButton>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = { args: { label: 'POWER' } }

export const Accent: Story = { args: { label: 'IMPORT', variant: 'accent' } }

export const Active: Story = { args: { label: 'SELECTED', active: true } }

export const ActiveOn: Story = { args: { label: 'POWER', active: true, tone: 'on' } }

export const Disabled: Story = { args: { label: 'SAVE', disabled: true } }

export const Loading: Story = { args: { label: 'IMPORT', loading: true } }

export const Danger: Story = { args: { label: 'DELETE', variant: 'danger' } }

export const DangerActive: Story = { args: { label: 'DELETE', variant: 'danger', active: true } }

export const WithIcon: Story = {
  args: { label: 'SETTINGS', icon: <SettingsIcon size={16} />, onClick: () => {} },
}

export const WithBadgeAndTrailingIcon: Story = {
  args: {
    size: 'small',
    label: 'Count',
    badge: 2,
    active: true,
    trailingIcon: <ChevronRightIcon size={12} />,
    onClick: () => {},
  },
}

export const IconOnly: Story = {
  args: { label: 'Settings', icon: <SettingsIcon size={16} />, iconOnly: true, onClick: () => {} },
}

export const IconOnlyActive: Story = {
  args: {
    label: 'MIDI',
    icon: <MidiIcon size={16} />,
    iconOnly: true,
    active: true,
    onClick: () => {},
  },
}

export const IconOnlyOn: Story = {
  args: {
    label: 'MIDI',
    icon: <MidiIcon size={16} />,
    iconOnly: true,
    active: true,
    tone: 'on',
    onClick: () => {},
  },
}

export const PowerIconOnly: Story = {
  args: { label: 'Power off', icon: <PowerIcon size={16} />, iconOnly: true, onClick: () => {} },
}

export const AsLink: Story = {
  args: { label: 'OPEN THE APP', variant: 'accent', href: 'https://openaxe.pages.dev' },
}

export const NavLinkCurrent: Story = {
  args: { label: 'DOCS', href: '/docs', ariaCurrent: 'page', size: 'small' },
}
