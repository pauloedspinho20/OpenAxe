import { describe, expect, it } from 'vitest'
import { rehypeA11y, type HastNode } from './rehypeA11y'

const el = (
  tagName: string,
  properties: Record<string, unknown> = {},
  children: HastNode[] = [],
): HastNode & { properties: Record<string, unknown> } => ({
  type: 'element',
  tagName,
  properties,
  children,
})

describe('rehypeA11y', () => {
  it('makes tables focusable and labels task-list checkboxes', () => {
    const table = el('table')
    const done = el('input', { type: 'checkbox', checked: true, disabled: true })
    const todo = el('input', { type: 'checkbox', checked: false, disabled: true })
    const tree: HastNode = {
      type: 'root',
      children: [table, el('ul', {}, [el('li', {}, [done]), el('li', {}, [todo])])],
    }
    rehypeA11y()(tree)
    expect(table.properties.tabIndex).toBe(0)
    expect(done.properties.ariaLabel).toBe('Done')
    expect(todo.properties.ariaLabel).toBe('Not done')
  })
})
