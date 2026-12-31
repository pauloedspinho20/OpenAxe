import type { Meta, StoryObj } from '@storybook/react'
import { Dialog } from './Dialog'
import { HardwareButton } from '../../primitives'
import { HelpIcon } from '../../icons/HeaderIcons'

const meta = {
  title: 'Shared/Dialog',
  component: Dialog,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    onClose: { action: 'closed' },
  },
} satisfies Meta<typeof Dialog>

export default meta
type Story = StoryObj<typeof meta>

export const Small: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: 'INPUT',
    width: 'min(360px, 90vw)',
    children: <div style={{ color: 'var(--ink-3)' }}>Dialog content here.</div>,
  },
}

export const Medium: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: 'SETTINGS',
    width: 'min(520px, 90vw)',
    children: <div style={{ color: 'var(--ink-3)' }}>Settings content.</div>,
  },
}

/** A help button in `headerActions` sits just left of the close button. */
export const WithHeaderActions: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: 'SETTINGS',
    width: 'min(520px, 90vw)',
    headerActions: (
      <HardwareButton
        size="small"
        icon={<HelpIcon size={14} />}
        iconOnly
        label="Tour this dialog"
      />
    ),
    children: <div style={{ color: 'var(--ink-3)' }}>Settings content.</div>,
  },
}

export const Scrollable: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: 'LONG LIST',
    maxHeight: '300px',
    children: Array.from({ length: 20 }, (_, i) => (
      <div
        key={i}
        style={{ padding: '8px 0', color: 'var(--ink-2)', borderBottom: '1px solid var(--seam)' }}
      >
        Item {i + 1}
      </div>
    )),
  },
}

export const MobileSheet: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: 'BLOCK ACTIONS',
    mobilePresentation: 'sheet',
    children: (
      <div style={{ color: 'var(--ink-2)' }}>
        Presents as a bottom sheet on viewports &lt;= 920px and a centered dialog on desktop.
      </div>
    ),
  },
}

/** `loading` replaces the content, which stays mounted underneath. */
export const Loading: Story = {
  args: {
    open: true,
    onClose: () => {},
    title: 'AI RIG BUILDER',
    width: 'min(520px, 90vw)',
    loading: {
      message: 'Downloading the AI model',
      detail: '412 MB',
      progress: 0.4,
      steps: [
        { id: 'download', label: 'Download the AI model', status: 'active' },
        { id: 'design', label: 'Design the rig', status: 'pending' },
      ],
      onCancel: () => {},
    },
    children: <div style={{ color: 'var(--ink-3)' }}>Hidden while loading.</div>,
  },
}
