// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { reloadThemeForTest, useTheme } from './useTheme'

describe('hooks/useTheme', () => {
  beforeEach(() => {
    localStorage.clear()
    delete document.documentElement.dataset.theme
    document.querySelector('meta[name="theme-color"]')?.remove()
    reloadThemeForTest()
  })

  it('defaults to the dark theme', () => {
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('dark')
  })

  it('restores a stored light theme', () => {
    localStorage.setItem('openaxe:theme', 'light')
    reloadThemeForTest()
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('light')
  })

  it('toggles the theme and persists it to storage and the DOM', () => {
    const { result } = renderHook(() => useTheme())
    act(() => result.current.toggleTheme())
    expect(result.current.theme).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem('openaxe:theme')).toBe('light')

    act(() => result.current.toggleTheme())
    expect(result.current.theme).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('syncs meta[name="theme-color"] with the active chassis finish', () => {
    const { result } = renderHook(() => useTheme())
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    expect(meta?.content).toBe('#101010')

    act(() => result.current.toggleTheme())
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe(
      '#e7e2d6',
    )

    act(() => result.current.toggleTheme())
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe(
      '#101010',
    )
  })

  it('is one theme for every component that uses it', () => {
    const header = renderHook(() => useTheme())
    const settings = renderHook(() => useTheme())
    act(() => settings.result.current.setTheme('light'))
    expect(header.result.current.theme).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})
