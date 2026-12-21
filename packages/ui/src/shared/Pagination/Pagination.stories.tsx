import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { Pagination, type PaginationProps } from './Pagination'

const meta = {
  title: 'Shared/Pagination',
  component: Pagination,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    onPageChange: { action: 'pageChanged' },
  },
} satisfies Meta<typeof Pagination>

export default meta
type Story = StoryObj<typeof meta>

function InteractivePagination(args: PaginationProps) {
  const [page, setPage] = useState(args.page)
  return (
    <Pagination
      {...args}
      page={page}
      onPageChange={(next) => {
        setPage(next)
        args.onPageChange(next)
      }}
    />
  )
}

export const Interactive: Story = {
  args: {
    page: 2,
    totalPages: 8,
    onPageChange: () => {},
  },
  render: (args) => <InteractivePagination {...args} />,
}

export const FirstPage: Story = {
  args: {
    page: 1,
    totalPages: 5,
    onPageChange: () => {},
  },
}

export const LastPage: Story = {
  args: {
    page: 5,
    totalPages: 5,
    onPageChange: () => {},
  },
}
