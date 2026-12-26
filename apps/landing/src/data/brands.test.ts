import { describe, expect, it } from 'vitest'

import { BRANDS, brandTint } from './brands'

describe('BRANDS', () => {
  it('has a path or is a text mark, and a #rrggbb colour', () => {
    for (const brand of Object.values(BRANDS)) {
      expect(brand.hex).toMatch(/^#[0-9a-f]{6}$/i)
      if (brand.path !== null) expect(brand.path.length).toBeGreaterThan(10)
    }
  })
})

describe('brandTint', () => {
  it('keeps a readable brand colour', () => {
    expect(brandTint(BRANDS.firefox)).toBe(BRANDS.firefox.hex)
  })

  it('swaps a black mark for the text colour', () => {
    expect(brandTint(BRANDS.github)).toBe('currentColor')
    expect(brandTint(BRANDS.apple)).toBe('currentColor')
  })
})
