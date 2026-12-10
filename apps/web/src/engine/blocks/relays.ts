import type { BlockKind, EffectParams } from './Block'

/**
 * Send/Return relays (issue #274, generalized in #566).
 *
 * A Send owns a bus number, stored as its `relayLink` param (>= 1, unique
 * among Sends - the core enforces the same rule and numbers a new Send max+1,
 * exactly like {@link nextSendBus}). A Return's `relayLink` is the bus it
 * reads, 0 meaning unlinked. Several Returns may read one Send.
 *
 * Display numbers are per kind and stable: a Send shows its bus, a Return
 * its own `relayIndex` (UI-only, never sent to the core). The number appears
 * only once two or more relays of that kind are placed.
 */

export const RELAY_LINK_KEY = 'relayLink'
/** UI-only display number of a Return; the facades never forward it to the core. */
export const RELAY_INDEX_KEY = 'relayIndex'

/** The kinds rigs saved before #566 used, with the pair number they carried. */
const LEGACY_RELAY_KINDS: Record<string, { kind: 'send' | 'return'; link: number }> = {
  'send-1': { kind: 'send', link: 1 },
  'return-1': { kind: 'return', link: 1 },
  'send-2': { kind: 'send', link: 2 },
  'return-2': { kind: 'return', link: 2 },
}

/** The slice of a block instance the relay helpers read. */
export interface RelayBlock {
  id: string
  kind: BlockKind
  params: EffectParams
}

export const isSendKind = (kind: BlockKind): boolean => kind === 'send'
export const isReturnKind = (kind: BlockKind): boolean => kind === 'return'
export const isRelayKind = (kind: BlockKind): boolean => isSendKind(kind) || isReturnKind(kind)

function intParam(params: EffectParams, key: string): number {
  const value = params[key]
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0
}

/** A Send's bus, the bus a Return reads (0 = unlinked), 0 for any other kind. */
export function relayLinkOf(block: RelayBlock): number {
  return isRelayKind(block.kind) ? intParam(block.params, RELAY_LINK_KEY) : 0
}

/** The bus a newly placed Send takes: one past the highest in use. */
export function nextSendBus(blocks: readonly RelayBlock[]): number {
  let highest = 0
  for (const b of blocks) if (isSendKind(b.kind)) highest = Math.max(highest, relayLinkOf(b))
  return highest + 1
}

/** The display number a newly placed Return takes: one past the highest in use. */
export function nextReturnIndex(blocks: readonly RelayBlock[]): number {
  let highest = 0
  for (const b of blocks) {
    if (isReturnKind(b.kind)) highest = Math.max(highest, intParam(b.params, RELAY_INDEX_KEY))
  }
  return highest + 1
}

/** The Send that owns `bus`, if any. */
export function sendForBus<T extends RelayBlock>(blocks: readonly T[], bus: number): T | undefined {
  if (bus <= 0) return undefined
  return blocks.find((b) => isSendKind(b.kind) && relayLinkOf(b) === bus)
}

/** Every Return reading the given Send. */
export function returnsReading<T extends RelayBlock>(blocks: readonly T[], send: RelayBlock): T[] {
  const bus = relayLinkOf(send)
  if (!isSendKind(send.kind) || bus <= 0) return []
  return blocks.filter((b) => isReturnKind(b.kind) && relayLinkOf(b) === bus)
}

/**
 * The bus a newly placed Return links to: the most recently created Send
 * (highest bus) that no Return reads yet, or 0 when every Send is taken. This
 * makes the common one-pair case need no clicks at all.
 */
export function autoLinkBus(blocks: readonly RelayBlock[]): number {
  let best = 0
  for (const b of blocks) {
    if (!isSendKind(b.kind)) continue
    const bus = relayLinkOf(b)
    if (bus > best && returnsReading(blocks, b).length === 0) best = bus
  }
  return best
}

/** The params a newly placed relay of `kind` starts with. */
export function initialRelayParams(kind: BlockKind, blocks: readonly RelayBlock[]): EffectParams {
  if (isSendKind(kind)) return { [RELAY_LINK_KEY]: nextSendBus(blocks) }
  if (isReturnKind(kind)) {
    return { [RELAY_LINK_KEY]: autoLinkBus(blocks), [RELAY_INDEX_KEY]: nextReturnIndex(blocks) }
  }
  return {}
}

/** A relay's stable per-kind display number (a Send's bus, a Return's index), 0 if none. */
export function relayNumber(block: RelayBlock): number {
  if (isSendKind(block.kind)) return relayLinkOf(block)
  if (isReturnKind(block.kind)) return intParam(block.params, RELAY_INDEX_KEY)
  return 0
}

/**
 * `Send` / `Return` while it is the only one of its kind, `Send 2` /
 * `Return 1` once two or more are placed. Undefined for other kinds.
 */
export function relayLabel(block: RelayBlock, blocks: readonly RelayBlock[]): string | undefined {
  if (!isRelayKind(block.kind)) return undefined
  const base = isSendKind(block.kind) ? 'Send' : 'Return'
  const count = blocks.filter((b) => b.kind === block.kind).length
  const n = relayNumber(block)
  return count >= 2 && n > 0 ? `${base} ${n}` : base
}

/**
 * Bring a loaded rig's relays up to date: legacy pair kinds become `send` /
 * `return` with their pair number as the link, every Send gets a unique bus,
 * every Return a unique display index, and a Return whose bus no Send owns
 * starts unlinked. Blocks that need no change are returned as-is (same
 * object), so a modern rig round-trips untouched.
 */
export function normalizeRelays<T extends RelayBlock>(blocks: readonly T[]): T[] {
  const migrated = blocks.map((b) => {
    const legacy = LEGACY_RELAY_KINDS[b.kind as string]
    if (!legacy) return b
    const params: EffectParams = { ...b.params, [RELAY_LINK_KEY]: legacy.link }
    return { ...b, kind: legacy.kind, params }
  })

  const buses = new Set<number>()
  let highestBus = 0
  for (const b of migrated)
    if (isSendKind(b.kind)) highestBus = Math.max(highestBus, relayLinkOf(b))
  const indexes = new Set<number>()
  let highestIndex = 0
  for (const b of migrated) {
    if (isReturnKind(b.kind))
      highestIndex = Math.max(highestIndex, intParam(b.params, RELAY_INDEX_KEY))
  }

  const withSends = migrated.map((b) => {
    if (!isSendKind(b.kind)) return b
    const bus = relayLinkOf(b)
    if (bus > 0 && !buses.has(bus)) {
      buses.add(bus)
      return b
    }
    const fresh = ++highestBus
    buses.add(fresh)
    return { ...b, params: { ...b.params, [RELAY_LINK_KEY]: fresh } }
  })

  return withSends.map((b) => {
    if (!isReturnKind(b.kind)) return b
    const link = relayLinkOf(b)
    const index = intParam(b.params, RELAY_INDEX_KEY)
    const linkOk = b.params[RELAY_LINK_KEY] === (buses.has(link) ? link : 0)
    const indexOk = index > 0 && !indexes.has(index)
    const nextIndex = indexOk ? index : ++highestIndex
    indexes.add(nextIndex)
    if (linkOk && indexOk) return b
    return {
      ...b,
      params: {
        ...b.params,
        [RELAY_LINK_KEY]: buses.has(link) ? link : 0,
        [RELAY_INDEX_KEY]: nextIndex,
      },
    }
  }) as T[]
}

/** One entry of a relay's link select. */
export interface RelayLinkOption {
  value: string
  label: string
  disabled?: boolean
}

/** Value of the "unlinked" entry in a relay's link select. */
export const RELAY_NONE = ''
/** Value shown when several Returns read one Send (fan-out); not pickable. */
export const RELAY_MULTIPLE = '__multiple__'

/**
 * The link select for one relay (issue #566). A Send lists the Returns it can
 * feed; a Return lists the Sends it can read. Values are block ids, or
 * {@link RELAY_NONE} for unlinked. A Send several Returns read shows a
 * disabled summary entry, since one select can't hold a fan-out.
 */
export function relayLinkChoices(
  block: RelayBlock,
  blocks: readonly RelayBlock[],
): { value: string; options: RelayLinkOption[] } {
  const none: RelayLinkOption = { value: RELAY_NONE, label: 'None' }
  const byNumber = (a: RelayBlock, b: RelayBlock) => relayNumber(a) - relayNumber(b)
  if (isSendKind(block.kind)) {
    const returns = blocks.filter((b) => isReturnKind(b.kind)).sort(byNumber)
    const readers = returnsReading(blocks, block)
    const options: RelayLinkOption[] = [
      none,
      ...returns.map((r) => ({ value: r.id, label: relayLabel(r, blocks) ?? 'Return' })),
    ]
    if (readers.length > 1) {
      options.push({
        value: RELAY_MULTIPLE,
        label: readers.map((r) => relayLabel(r, blocks)).join(', '),
        disabled: true,
      })
      return { value: RELAY_MULTIPLE, options }
    }
    return { value: readers[0]?.id ?? RELAY_NONE, options }
  }
  if (isReturnKind(block.kind)) {
    const sends = blocks.filter((b) => isSendKind(b.kind)).sort(byNumber)
    const source = sendForBus(blocks, relayLinkOf(block))
    return {
      value: source?.id ?? RELAY_NONE,
      options: [
        none,
        ...sends.map((s) => ({ value: s.id, label: relayLabel(s, blocks) ?? 'Send' })),
      ],
    }
  }
  return { value: RELAY_NONE, options: [] }
}
