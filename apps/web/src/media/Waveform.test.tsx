import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import styles from './MediaCenter.module.css'
import { useMediaStore } from './mediaStore'
import { Waveform } from './Waveform'

const move = (position: number) => act(() => useMediaStore.setState({ position }))

function setup(playing = false) {
  const onSeek = vi.fn()
  const view = render(
    <Waveform
      peaks={[-0.5, 0.5]}
      duration={100}
      playing={playing}
      loopStart={null}
      loopEnd={null}
      loopEnabled={false}
      onSeek={onSeek}
      onLoopChange={() => {}}
      zoomable
    />,
  )
  const style = (name: string) =>
    view.container.querySelector<HTMLElement>(`.${styles[name]}`)?.style
  return { ...view, onSeek, style }
}

describe('Waveform', () => {
  beforeEach(() => {
    useMediaStore.setState({ position: 0 })
  })

  it('moves the playhead and the played part with the position', () => {
    const { style } = setup()
    move(25)
    expect(style('playhead')?.left).toBe('25%')
    expect(style('wavePlayed')?.width).toBe('25%')
    expect(screen.getByRole('slider', { name: 'Track position' })).toHaveAttribute(
      'aria-valuenow',
      '25',
    )
  })

  it('leaves the rest alone while the position moves within a second', () => {
    const { container } = setup()
    move(10)
    const seen: Node[] = []
    const observer = new MutationObserver((list) => seen.push(...list.map((m) => m.target)))
    observer.observe(container, { subtree: true, attributes: true, childList: true })
    move(10.2)
    seen.push(...observer.takeRecords().map((m) => m.target))
    observer.disconnect()
    expect(new Set(seen.map((n) => (n as HTMLElement).className))).toEqual(
      new Set([styles.playhead, styles.wavePlayed]),
    )
  })

  it('pages forward when the playhead leaves a zoomed view', () => {
    const { style } = setup(true)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(style('miniWindow')?.left).toBe('0%')
    move(80)
    expect(parseFloat(style('miniWindow')!.left)).toBeGreaterThan(30)
    expect(style('playhead')).toBeDefined()
    expect(style('miniPlayhead')?.left).toBe('80%')
  })

  it('seeks from the current position with the arrow keys', () => {
    const { onSeek } = setup()
    move(40)
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Track position' }), {
      key: 'ArrowRight',
    })
    expect(onSeek).toHaveBeenCalledWith(42)
  })
})
