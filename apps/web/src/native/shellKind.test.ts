// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { getShellKind, shellOwnsAudioDevice } from './openaxe'

const w = window as unknown as Record<string, unknown>

afterEach(() => {
  delete w['openAxe.version']
  delete w.openAxe
})

describe('getShellKind', () => {
  it.each([
    ['web', undefined, false],
    ['desktop', {}, true],
    ['plugin', { shell: 'plugin' }, false],
    ['mobile', { shell: 'mobile' }, true],
  ])('is %s', (kind, openAxe, ownsDevice) => {
    if (openAxe) {
      w['openAxe.version'] = () => Promise.resolve('1')
      w.openAxe = openAxe
    }
    expect(getShellKind()).toBe(kind)
    expect(shellOwnsAudioDevice()).toBe(ownsDevice)
  })
})
