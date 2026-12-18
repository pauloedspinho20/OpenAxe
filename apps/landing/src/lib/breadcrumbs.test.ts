import { describe, expect, it } from 'vitest'
import { breadcrumbList } from './breadcrumbs'

describe('breadcrumbList', () => {
  it('numbers the trail from 1 with absolute URLs', () => {
    const list = breadcrumbList(
      [
        { name: 'Home', path: '/' },
        { name: 'Features', path: '/features' },
        { name: 'Rig', path: '/features/rig' },
      ],
      new URL('https://example.dev'),
    )
    expect(list['@type']).toBe('BreadcrumbList')
    expect(list.itemListElement.map((i) => [i.position, i.item])).toEqual([
      [1, 'https://example.dev/'],
      [2, 'https://example.dev/features'],
      [3, 'https://example.dev/features/rig'],
    ])
  })
})
