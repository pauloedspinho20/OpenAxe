/**
 * Markdown to plain text, for structured data (JSON-LD) where markup isn't
 * allowed: drops emphasis, code ticks and link targets, keeps the words.
 */
export function markdownToText(markdown: string): string {
  return (
    markdown
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/\*(.+?)\*/g, '$1')
      // Underscore emphasis only at word edges, so `my_file_name` keeps its underscores.
      .replace(/(^|\W)__(.+?)__(?=\W|$)/g, '$1$2')
      .replace(/(^|\W)_(.+?)_(?=\W|$)/g, '$1$2')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  )
}
