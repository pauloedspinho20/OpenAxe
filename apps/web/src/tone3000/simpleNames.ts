const SEPARATORS = /[\s_-]+/

const isNumber = (word: string | undefined) => word !== undefined && /^\d+([.,]\d+)?$/.test(word)

/** How many words every list starts with, leaving at least one in each. */
function sharedStart(lists: readonly string[][]): number {
  const [first = []] = lists
  const most = Math.min(...lists.map((l) => l.length)) - 1
  let n = 0
  while (n < most && lists.every((l) => l[n]!.toLowerCase() === first[n]!.toLowerCase())) n++
  return n
}

/**
 * Take out the words in the middle that every name has once, in the same order. One that a
 * number follows stays, as in "Bass 5 Treble 3", and all do if two names would become the same.
 */
function withoutSharedMiddle(lists: string[][]): string[][] {
  const lower = lists.map((l) => l.map((w) => w.toLowerCase()))
  const shared = new Set(
    lower[0]!.filter(
      (word) =>
        !isNumber(word) &&
        lower.every(
          (l) => l.filter((w) => w === word).length === 1 && !isNumber(l[l.indexOf(word) + 1]),
        ),
    ),
  )
  const order = (l: string[]) => l.filter((w) => shared.has(w)).join(' ')
  if (shared.size === 0 || lower.some((l) => order(l) !== order(lower[0]!))) return lists
  const rest = lists.map((l) => l.filter((w) => !shared.has(w.toLowerCase())))
  const distinct = (ls: string[][]) => new Set(ls.map((l) => l.join(' '))).size
  const clear = rest.every((l) => l.length > 0) && distinct(rest) === distinct(lists)
  return clear ? rest : lists
}

/**
 * The names of one tone's files without the words that all of them repeat, in the same order:
 * "AC30_TB_TC8_PUSH_S" and "AC30_TB_TC5_WARM_S" become "TC8 PUSH" and "TC5 WARM".
 */
export function simpleToneNames(names: readonly string[]): string[] {
  if (names.length < 2) return [...names]
  const words = names.map((name) =>
    name
      .replace(/\.(nam|wav|json)$/i, '')
      .split(SEPARATORS)
      .filter(Boolean),
  )
  if (words.some((w) => w.length === 0)) return [...names]

  let start = sharedStart(words)
  // "Gain 3" and "Gain 7" say more than "3" and "7".
  if (start > 0 && words.some((w) => isNumber(w[start])) && !isNumber(words[0]![start - 1])) start--
  const rest = words.map((w) => w.slice(start))
  const end = sharedStart(rest.map((w) => [...w].reverse()))
  return withoutSharedMiddle(rest.map((w) => w.slice(0, w.length - end))).map((w) => w.join(' '))
}
