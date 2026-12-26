/**
 * A rehype plugin for the docs' Markdown, fixing two things Markdown can't say:
 *
 * - Tables scroll sideways when they're wider than the page (Starlight sets
 *   `overflow: auto` on them), so they need `tabindex="0"` to be reachable
 *   from the keyboard.
 * - GitHub task lists (`- [x] Done`) render as disabled checkboxes with no
 *   label. Synced repo docs use them as status lists.
 */
export interface HastNode {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

function walk(node: HastNode, visit: (node: HastNode) => void): void {
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

export function rehypeA11y() {
  return (tree: HastNode): void => {
    walk(tree, (node) => {
      if (node.type !== 'element') return
      if (node.tagName === 'table') {
        node.properties = { ...node.properties, tabIndex: 0 }
      } else if (node.tagName === 'input' && node.properties?.type === 'checkbox') {
        node.properties = {
          ...node.properties,
          ariaLabel: node.properties.checked ? 'Done' : 'Not done',
        }
      }
    })
  }
}
