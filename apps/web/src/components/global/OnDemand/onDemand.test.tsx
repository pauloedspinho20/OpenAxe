// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { toast } from '@openaxe/ui'
import { onDemand } from './onDemand'

const Panel = ({ text }: { text: string }) => <p>{text}</p>
const settle = () => act(async () => {})

it('loads when first wanted, then stays mounted', async () => {
  const load = vi.fn(async () => Panel)
  const Lazy = onDemand('Panel', load)
  const view = render(<Lazy when={false} onLoadError={() => {}} text="hello" />)
  expect(load).not.toHaveBeenCalled()

  view.rerender(<Lazy when onLoadError={() => {}} text="hello" />)
  await settle()
  expect(screen.getByText('hello')).toBeInTheDocument()

  view.rerender(<Lazy when={false} onLoadError={() => {}} text="still here" />)
  expect(screen.getByText('still here')).toBeInTheDocument()
  expect(load).toHaveBeenCalledOnce()
})

it('does not preload without a connection', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValueOnce(false)
  const load = vi.fn(async () => Panel)
  const Lazy = onDemand('Panel', load)
  Lazy.preload()
  expect(load).not.toHaveBeenCalled()
  Lazy.preload()
  expect(load).toHaveBeenCalledOnce()
})

it('shows at once when it was preloaded', async () => {
  const Lazy = onDemand('Panel', async () => Panel)
  Lazy.preload()
  await settle()
  render(<Lazy when onLoadError={() => {}} text="ready" />)
  expect(screen.getByText('ready')).toBeInTheDocument()
})

it('reports a failed load, and offers to reload the app', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(toast, 'error')
  const load = vi.fn(async () => Panel).mockRejectedValueOnce(new Error('offline'))
  const Lazy = onDemand('Panel', load)
  const onLoadError = vi.fn()
  const view = render(<Lazy when onLoadError={onLoadError} text="hello" />)
  await settle()
  expect(error).toHaveBeenCalledOnce()
  expect(error.mock.calls[0]![1]).toMatchObject({ action: { label: 'Reload' } })
  expect(onLoadError).toHaveBeenCalledOnce()

  view.rerender(<Lazy when={false} onLoadError={onLoadError} text="hello" />)
  view.rerender(<Lazy when onLoadError={onLoadError} text="hello" />)
  await settle()
  expect(screen.getByText('hello')).toBeInTheDocument()
})
