import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { BottomSheet, type BottomSheetDetent } from './BottomSheet'
import { Button } from '../Button/Button'

const meta: Meta<typeof BottomSheet> = {
  title: 'Shared/BottomSheet',
  component: BottomSheet,
}
export default meta

type Story = StoryObj<typeof BottomSheet>

function ModalSheetDemo() {
  const [open, setOpen] = useState(true)
  return (
    <div>
      <Button onClick={() => setOpen(true)}>Open sheet</Button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title="Mobile Tools">
        <p>Swipe down on the handle or tap the backdrop to close.</p>
      </BottomSheet>
    </div>
  )
}

function DockedDetentsDemo() {
  const [open, setOpen] = useState(true)
  const [detent, setDetent] = useState<BottomSheetDetent>('half')
  return (
    <div style={{ minHeight: 360 }}>
      <Button onClick={() => setOpen(true)}>Reopen docked sheet</Button>
      <BottomSheet
        open={open}
        modal={false}
        detent={detent}
        detents={['peek', 'half', 'full']}
        onDetentChange={setDetent}
        onClose={() => setOpen(false)}
        title={`Block Inspector (${detent})`}
      >
        <p>Tap or drag the handle to cycle between peek, half, and full height.</p>
      </BottomSheet>
    </div>
  )
}

export const ModalSheet: Story = {
  render: () => <ModalSheetDemo />,
}

export const DockedDetents: Story = {
  render: () => <DockedDetentsDemo />,
}
