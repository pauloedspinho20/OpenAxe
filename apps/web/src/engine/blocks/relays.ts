import type { BlockKind, EffectParams } from './Block'
import { parseChannelSelection } from '../../state/channelRouting'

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
/**
 * A relay's audio-interface channel (issue #566), the core's code: 0 = none,
 * 1..16 = one mono channel, {@link RELAY_HW_PAIR_BASE} + N = the pair N, N+1
 * (all 1-based). A Send plays out of it; a Return reads it instead of a bus.
 */
export const RELAY_HARDWARE_KEY = 'relayHardware'
/**
 * 1 while a relay's output is muted. A Return put on an interface input
 * starts muted until the user has checked the outboard loop (issue #566).
 */
export const RELAY_MUTED_KEY = 'relayMuted'
/** UI-only: a hardware Return's last measured round trip, in ms. */
export const RELAY_LATENCY_KEY = 'relayLatencyMs'
/**
 * A hardware Return's delay compensation in ms (0 / absent = off): the core
 * delays every other path that meets it downstream by this much (issue #566).
 */
export const RELAY_COMPENSATION_KEY = 'relayCompensationMs'
export const RELAY_HW_PAIR_BASE = 100
export const RELAY_HW_MAX_CHANNELS = 16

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
/**
 * The kinds that can listen to a Send instead of their own input (issue #723), a
 * key: the core's `graph::HasKeyInput`. Their `relayLink` is the bus they listen
 * to, 0 or absent meaning their own input.
 */
export const hasKeyInput = (kind: BlockKind): boolean =>
  kind === 'noise-gate' || kind === 'compressor'

function intParam(params: EffectParams, key: string): number {
  const value = params[key]
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0
}

/** A Send's bus, the bus a Return or a key reads (0 = none), 0 for any other kind. */
export function relayLinkOf(block: RelayBlock): number {
  return isRelayKind(block.kind) || hasKeyInput(block.kind)
    ? intParam(block.params, RELAY_LINK_KEY)
    : 0
}

/** 0-based interface channels of a relay hardware code, or null for none/invalid. */
export function decodeRelayHardware(code: number): { left: number; right: number } | null {
  if (!Number.isInteger(code)) return null
  if (code >= 1 && code <= RELAY_HW_MAX_CHANNELS) return { left: code - 1, right: code - 1 }
  const first = code - RELAY_HW_PAIR_BASE
  if (first >= 1 && first < RELAY_HW_MAX_CHANNELS) return { left: first - 1, right: first }
  return null
}

/** A relay's valid hardware code, 0 for none (or any other kind). */
export function relayHardwareOf(block: RelayBlock): number {
  if (!isRelayKind(block.kind)) return 0
  const code = block.params[RELAY_HARDWARE_KEY]
  return typeof code === 'number' && decodeRelayHardware(code) ? code : 0
}

/** `Interface out 3`, `Interface in 3+4` - the select's label for a code. */
export function relayHardwareLabel(code: number, kind: BlockKind): string {
  const ch = decodeRelayHardware(code)
  const side = isSendKind(kind) ? 'out' : 'in'
  if (!ch) return `Interface ${side}`
  const span = ch.left === ch.right ? `${ch.left + 1}` : `${ch.left + 1}+${ch.right + 1}`
  return `Interface ${side} ${span}`
}

/** 0-based channels the main input or output routing mode occupies. */
export function channelsUsedBy(mode: string): Set<number> {
  const route = parseChannelSelection(mode)
  return route.kind === 'mono' ? new Set([route.ch]) : new Set([route.chL, route.chR])
}

/** Whether a relay's output is muted (issue #566). */
export function relayMutedOf(block: RelayBlock): boolean {
  const muted = block.params[RELAY_MUTED_KEY]
  return isRelayKind(block.kind) && (muted === 1 || muted === true)
}

/** Whether any relay on the grid reads (`'in'`) or drives (`'out'`) the interface. */
export function usesRelayHardware(blocks: readonly RelayBlock[], side: 'in' | 'out'): boolean {
  return blocks.some(
    (b) => (side === 'out' ? isSendKind(b.kind) : isReturnKind(b.kind)) && relayHardwareOf(b) !== 0,
  )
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

/** Every block that listens to the given Send as its key. */
export function keyedBy<T extends RelayBlock>(blocks: readonly T[], send: RelayBlock): T[] {
  const bus = relayLinkOf(send)
  if (!isSendKind(send.kind) || bus <= 0) return []
  return blocks.filter((b) => hasKeyInput(b.kind) && relayLinkOf(b) === bus)
}

/**
 * The bus a newly placed Return links to: the most recently created Send
 * (highest bus) that nothing reads yet, or 0 when every Send is taken. This
 * makes the common one-pair case need no clicks at all.
 */
export function autoLinkBus(blocks: readonly RelayBlock[]): number {
  let best = 0
  for (const b of blocks) {
    // A Send already playing out of the interface is spoken for too.
    if (!isSendKind(b.kind) || relayHardwareOf(b) !== 0) continue
    const bus = relayLinkOf(b)
    if (bus <= best || returnsReading(blocks, b).length > 0 || keyedBy(blocks, b).length > 0)
      continue
    best = bus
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
 * every Return a unique display index, and a Return or key whose bus no Send
 * owns starts unlinked. Blocks that need no change are returned as-is (same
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
    if (hasKeyInput(b.kind) && relayLinkOf(b) > 0 && !buses.has(relayLinkOf(b))) {
      return { ...b, params: { ...b.params, [RELAY_LINK_KEY]: 0 } }
    }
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

/** The audio interface a relay select can offer (issue #566). */
export interface RelayHardwareContext {
  /** Channels the device has on this relay's side (outputs for a Send, inputs for a Return). */
  channels: number
  /** 0-based channels the main input/output routing already uses; shown disabled. */
  used: ReadonlySet<number>
}

const HW_VALUE_PREFIX = 'hw:'
/** Select value of a hardware code. */
export const relayHardwareValue = (code: number): string => `${HW_VALUE_PREFIX}${code}`
/** The hardware code a select value names, or null for a block id / none. */
export function parseRelayHardwareValue(value: string): number | null {
  if (!value.startsWith(HW_VALUE_PREFIX)) return null
  const code = Number(value.slice(HW_VALUE_PREFIX.length))
  return decodeRelayHardware(code) ? code : null
}

/**
 * Interface channels a relay can use: every mono channel, then the odd-first
 * pairs (1+2, 3+4, ...). Listed only for an interface with more than two
 * channels on that side. Channels the main routing uses show disabled. A
 * current code the device can't provide is kept, disabled, so the select
 * still shows what the rig asks for.
 */
function hardwareOptions(
  block: RelayBlock,
  hardware: RelayHardwareContext | undefined,
): RelayLinkOption[] {
  const current = relayHardwareOf(block)
  const options: RelayLinkOption[] = []
  const channels = Math.min(hardware?.channels ?? 0, RELAY_HW_MAX_CHANNELS)
  if (hardware && channels > 2) {
    const option = (code: number): RelayLinkOption => {
      const ch = decodeRelayHardware(code)!
      const busy = hardware.used.has(ch.left) || hardware.used.has(ch.right)
      const label = relayHardwareLabel(code, block.kind)
      return busy
        ? { value: relayHardwareValue(code), label: `${label} (main)`, disabled: true }
        : { value: relayHardwareValue(code), label }
    }
    for (let ch = 1; ch <= channels; ch++) options.push(option(ch))
    for (let ch = 1; ch + 1 <= channels; ch += 2) options.push(option(RELAY_HW_PAIR_BASE + ch))
  }
  if (current !== 0 && !options.some((o) => o.value === relayHardwareValue(current))) {
    options.push({
      value: relayHardwareValue(current),
      label: `${relayHardwareLabel(current, block.kind)} (unavailable)`,
      disabled: true,
    })
  }
  return options
}

/**
 * The link select for one relay (issue #566). A Send lists the Returns it can
 * feed; a Return lists the Sends it can read. Values are block ids,
 * {@link RELAY_NONE} for unlinked, or an interface channel
 * ({@link relayHardwareValue}) when `hardware` describes a multichannel
 * interface. A Send feeding several destinations shows a disabled summary
 * entry, since one select can't hold a fan-out.
 */
export function relayLinkChoices(
  block: RelayBlock,
  blocks: readonly RelayBlock[],
  hardware?: RelayHardwareContext,
): { value: string; options: RelayLinkOption[] } {
  const none: RelayLinkOption = { value: RELAY_NONE, label: 'None' }
  const byNumber = (a: RelayBlock, b: RelayBlock) => relayNumber(a) - relayNumber(b)
  const hw = relayHardwareOf(block)
  const hwOptions = hardwareOptions(block, hardware)
  if (isSendKind(block.kind)) {
    const returns = blocks.filter((b) => isReturnKind(b.kind)).sort(byNumber)
    const readers = returnsReading(blocks, block)
    const options: RelayLinkOption[] = [
      none,
      ...returns.map((r) => ({ value: r.id, label: relayLabel(r, blocks) ?? 'Return' })),
      ...hwOptions,
    ]
    const destinations = readers.map((r) => relayLabel(r, blocks) ?? 'Return')
    if (hw !== 0) destinations.push(relayHardwareLabel(hw, block.kind))
    if (destinations.length > 1) {
      options.push({ value: RELAY_MULTIPLE, label: destinations.join(', '), disabled: true })
      return { value: RELAY_MULTIPLE, options }
    }
    const value = hw !== 0 ? relayHardwareValue(hw) : (readers[0]?.id ?? RELAY_NONE)
    return { value, options }
  }
  if (isReturnKind(block.kind)) {
    const sends = blocks.filter((b) => isSendKind(b.kind)).sort(byNumber)
    const source = sendForBus(blocks, relayLinkOf(block))
    return {
      value: hw !== 0 ? relayHardwareValue(hw) : (source?.id ?? RELAY_NONE),
      options: [
        none,
        ...sends.map((s) => ({ value: s.id, label: relayLabel(s, blocks) ?? 'Send' })),
        ...hwOptions,
      ],
    }
  }
  return { value: RELAY_NONE, options: [] }
}

interface RelayEdge {
  from: { blockId: string }
  to: { blockId: string }
}

/** Every block the given one reaches, through cables and from Sends to their Returns. */
function blocksAfter(
  id: string,
  blocks: readonly RelayBlock[],
  edges: readonly RelayEdge[],
): Set<string> {
  const after = new Set([id])
  for (const reached of after) {
    for (const e of edges) if (e.from.blockId === reached) after.add(e.to.blockId)
    const block = blocks.find((b) => b.id === reached)
    if (block) for (const r of returnsReading(blocks, block)) after.add(r.id)
  }
  return after
}

/**
 * The Key select of a gate or compressor (issue #723): its own input, or one of
 * the Sends by block id. A Send the block itself feeds is shown but can't be
 * picked, since the core would fall back to the block's own input.
 */
export function keyChoices(
  block: RelayBlock,
  blocks: readonly RelayBlock[],
  edges: readonly RelayEdge[],
): { value: string; options: RelayLinkOption[] } {
  const sends = blocks
    .filter((b) => isSendKind(b.kind))
    .sort((a, b) => relayNumber(a) - relayNumber(b))
  const after = blocksAfter(block.id, blocks, edges)
  const options: RelayLinkOption[] = [{ value: RELAY_NONE, label: 'Own input' }]
  for (const s of sends) {
    const label = relayLabel(s, blocks) ?? 'Send'
    options.push(
      after.has(s.id)
        ? { value: s.id, label: `${label} (after this block)`, disabled: true }
        : { value: s.id, label },
    )
  }
  if (sends.length === 0) {
    options.push({ value: RELAY_MULTIPLE, label: 'Add a Send to use it here', disabled: true })
  }
  return { value: sendForBus(blocks, relayLinkOf(block))?.id ?? RELAY_NONE, options }
}
