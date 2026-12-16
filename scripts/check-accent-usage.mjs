#!/usr/bin/env node
// Drift guard for semantic colour separation (issue #520):
//   - Selected/pressed/current selectors (outside :focus/:focus-visible) must
//     use neutral raised or --state-on (green), never --accent (orange).
//   - Plain :hover selectors in packages/ui must use neutral/green/orange hover,
//     never --led-hot or --state-danger (reserved for .danger).
//
// Usage:
//   node scripts/check-accent-usage.mjs

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const TARGET_DIRS = ['packages/ui/src', 'apps/web/src']

const SELECTED_SELECTOR_RE =
  /(\[aria-(?:pressed|checked|selected|current)\b|\.(?:selected|current|optionSelected)\b)/
const FOCUS_SELECTOR_RE = /:focus(?:-visible)?\b/
const ACCENT_VAR_RE = /var\(--accent(?:-dim|-ink)?\b/
const DANGER_VAR_RE = /var\(--(?:led-hot(?:-bright)?|state-danger(?:-ink)?)\b/

function collectCssFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectCssFiles(full))
    else if (entry.endsWith('.css')) out.push(full)
  }
  return out
}

// Replace /* ... */ comments with spaces while keeping newlines intact so line
// numbers stay exact, and record lines carrying `accent-ok:` exemptions.
function stripCommentsPreservingLines(src) {
  const exemptLines = new Set()
  let out = ''
  let i = 0
  let line = 1
  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const close = end === -1 ? src.length : end + 2
      const chunk = src.slice(i, close)
      if (chunk.includes('accent-ok:')) exemptLines.add(line)
      for (const ch of chunk) {
        if (ch === '\n') {
          out += '\n'
          line++
        } else {
          out += ' '
        }
      }
      i = close
      continue
    }
    if (src[i] === '\n') line++
    out += src[i]
    i++
  }
  return { stripped: out, exemptLines }
}

// Split a CSS selector list on commas outside (...) and [...].
function splitSelectors(selectorText) {
  const parts = []
  let cur = ''
  let paren = 0
  let bracket = 0
  for (const ch of selectorText) {
    if (ch === '(') paren++
    else if (ch === ')') paren = Math.max(0, paren - 1)
    else if (ch === '[') bracket++
    else if (ch === ']') bracket = Math.max(0, bracket - 1)
    else if (ch === ',' && paren === 0 && bracket === 0) {
      if (cur.trim()) parts.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

function lineOfOffset(text, offset) {
  let line = 1
  for (let i = 0; i < offset; i++) {
    if (text[i] === '\n') line++
  }
  return line
}

// Walk CSS rule blocks recursively (descends into @media/@supports/@container/@layer).
function extractRules(text, baseOffset = 0) {
  const rules = []
  let i = 0
  let headerStart = 0

  while (i < text.length) {
    const ch = text[i]
    if (ch === ';' && text.slice(headerStart, i).trim().startsWith('@')) {
      headerStart = i + 1
      i++
      continue
    }
    if (ch === '{') {
      const header = text.slice(headerStart, i).trim()
      const headerLine = lineOfOffset(text, headerStart) + baseOffset
      let depth = 1
      const bodyStart = i + 1
      i++
      while (i < text.length && depth > 0) {
        if (text[i] === '{') depth++
        else if (text[i] === '}') depth--
        i++
      }
      const bodyEnd = i - 1
      const body = text.slice(bodyStart, bodyEnd)
      if (header.startsWith('@')) {
        if (/^@(?:media|supports|container|layer)\b/i.test(header)) {
          rules.push(...extractRules(body, lineOfOffset(text, bodyStart) - 1 + baseOffset))
        }
      } else if (header) {
        rules.push({
          header,
          headerLine,
          body,
          bodyStartLine: lineOfOffset(text, bodyStart) + baseOffset,
        })
      }
      headerStart = i
      continue
    }
    i++
  }
  return rules
}

const violations = []
let filesChecked = 0

for (const dir of TARGET_DIRS) {
  const absDir = join(ROOT, dir)
  const files = collectCssFiles(absDir)
  for (const file of files) {
    filesChecked++
    const rel = relative(ROOT, file)
    const isUiPkg = rel.startsWith('packages/ui/')
    const raw = readFileSync(file, 'utf8')
    const { stripped, exemptLines } = stripCommentsPreservingLines(raw)
    const rules = extractRules(stripped)

    for (const rule of rules) {
      const selectors = splitSelectors(rule.header)
      const hasSelectedSelector = selectors.some(
        (sel) =>
          SELECTED_SELECTOR_RE.test(sel) &&
          !FOCUS_SELECTOR_RE.test(sel) &&
          !sel.includes("[data-tone='on']"),
      )
      const hasNonDangerHover =
        isUiPkg &&
        selectors.some((sel) => /:hover\b/.test(sel) && !/(?:\.danger\b|Danger\b)/.test(sel))

      if (!hasSelectedSelector && !hasNonDangerHover) continue

      const bodyLines = rule.body.split('\n')
      bodyLines.forEach((lineText, idx) => {
        const lineNum = rule.bodyStartLine + idx
        if (exemptLines.has(lineNum) || exemptLines.has(lineNum - 1)) return

        if (hasSelectedSelector && ACCENT_VAR_RE.test(lineText)) {
          violations.push(
            `${rel}:${lineNum}: selected/pressed selector "${rule.header.replace(/\s+/g, ' ')}" uses --accent (${lineText.trim()})`,
          )
        }
        if (hasNonDangerHover && DANGER_VAR_RE.test(lineText)) {
          violations.push(
            `${rel}:${lineNum}: non-danger :hover selector "${rule.header.replace(/\s+/g, ' ')}" uses danger/hot token (${lineText.trim()})`,
          )
        }
      })
    }
  }
}

if (violations.length > 0) {
  console.error('Accent semantics drift check failed (issue #520):')
  for (const v of violations) console.error(`  ${v}`)
  process.exit(1)
}

console.log(`Accent semantics check passed (${filesChecked} CSS files checked).`)
