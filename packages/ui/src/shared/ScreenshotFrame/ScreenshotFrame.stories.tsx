import type { Meta, StoryObj } from '@storybook/react'
import { ScreenshotFrame } from './ScreenshotFrame'

const meta = {
  title: 'Shared/ScreenshotFrame',
  component: ScreenshotFrame,
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
} satisfies Meta<typeof ScreenshotFrame>

export default meta
type Story = StoryObj<typeof meta>

const placeholder =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="100%" height="100%" fill="#151515"/><text x="50%" y="50%" fill="#666" font-family="monospace" font-size="48" text-anchor="middle">screenshot</text></svg>',
  )

export const WithLabel: Story = {
  args: { src: placeholder, alt: 'Placeholder', width: 1600, height: 900, label: 'Rig' },
}

export const WithCaption: Story = {
  args: { ...WithLabel.args, caption: 'The rig view with a full signal chain.' },
}
