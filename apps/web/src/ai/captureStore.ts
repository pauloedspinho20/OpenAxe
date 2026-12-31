/** Finding and downloading the captures an AI rig still needs. */
import { toast } from '@openaxe/ui'
import { create } from 'zustand'
import type { BlockKind } from '../engine/blocks/Block'
import { listAccountTones } from '../tone3000/accountImport'
import { useTone3000Auth } from '../tone3000/authStore'
import { apiGetTone } from '../tone3000/client'
import { ensureToneModel, listToneModels, pickToneModel } from '../tone3000/importTone'
import type { Tone3000LibraryEntry, Tone3000ToneSnapshot } from '../tone3000/library'
import type { Tone, Tone3000Model, Tone3000Slot } from '../tone3000/types'
import { dropStashedRig, stashRig, useAiRigStore } from './aiStore'
import { accountToneMatches, searchTone3000ForQuery } from './assetResolver'
import { isMissing, type CompiledBlockResolution } from './blueprintToPreset'
import type { CaptureCandidate } from './captureCandidates'

export type CaptureProblem = 'signed-out' | 'offline' | 'rate-limited' | 'failed'

export type ToneSearch = { kind: BlockKind; query: string } & (
  | { status: 'searching' }
  | { status: 'done'; tones: Tone[] }
  | { status: 'failed'; problem: CaptureProblem; message: string }
)

interface CaptureDownload {
  /** The gear it was started for: a new rig can have another block under the same id. */
  query: string
  candidateId: string
  /** Set once it failed. */
  problem?: CaptureProblem
  message?: string
}

export interface Wanted {
  capture: CompiledBlockResolution
  candidate: CaptureCandidate
}

interface CaptureState {
  /** Kept while the app is open, so the same gear is searched once. */
  searches: Record<string, ToneSearch>
  downloads: Record<string, CaptureDownload>
  /** The files of the tones opened so far, by tone id. */
  files: Record<number, Tone3000Model[]>
  /** How far Get captures is. */
  getting: { done: number; total: number } | null

  /** The tones the user downloaded, favorited or uploaded on TONE3000. */
  account: Tone[]
  /** Those lists are being read. */
  readingAccount: boolean

  /** A search of the catalog. The user's own TONE3000 lists are read first. */
  search: (kind: BlockKind, query: string) => Promise<void>
  /**
   * Looks in the user's own TONE3000 lists, then searches the catalog for each block that still
   * has no match. Repeats searches that failed.
   */
  searchMissing: () => Promise<void>
  /** After connecting: repeats the searches that needed it. */
  retrySignedOut: () => Promise<void>
  /** Puts a capture on its block, downloading it first if needed. False if that failed. */
  choose: (capture: CompiledBlockResolution, candidate: CaptureCandidate) => Promise<boolean>
  loadFiles: (toneId: number) => Promise<void>
  /** Another file of the tone the block uses. */
  chooseFile: (
    capture: CompiledBlockResolution,
    tone: Tone3000ToneSnapshot,
    model: Tone3000Model,
  ) => Promise<boolean>
  getCaptures: (wanted: readonly Wanted[]) => Promise<void>
}

export const captureKey = ({ blockId, channel }: CompiledBlockResolution): string =>
  `${blockId}:${channel}`

/** An amp block takes amp and amp-cab captures alike, so both share a search. */
export const searchKey = (kind: BlockKind, query: string): string =>
  `${kind === 'amp-cab' ? 'amp' : kind}|${query.trim().toLowerCase()}`

/** The download running or failed on a block, unless it was for another rig's. */
export function downloadOf(
  downloads: CaptureState['downloads'],
  capture: CompiledBlockResolution,
): CaptureDownload | undefined {
  const download = downloads[captureKey(capture)]
  return download?.query === capture.match.query ? download : undefined
}

const slotOf = (kind: BlockKind): Tone3000Slot => (kind === 'cab' ? 'ir' : 'model')

export function captureProblem(err: unknown): { problem: CaptureProblem; message: string } {
  const message = err instanceof Error ? err.message : String(err)
  if (/not authenticated|token refresh failed/i.test(message)) {
    return { problem: 'signed-out', message: 'Connect your TONE3000 account first.' }
  }
  if (err instanceof TypeError || navigator.onLine === false) {
    return { problem: 'offline', message: 'TONE3000 can’t be reached. Check your connection.' }
  }
  if (/\b429\b/.test(message)) {
    return {
      problem: 'rate-limited',
      message: 'TONE3000 is getting too many requests. Wait a minute, then try again.',
    }
  }
  return { problem: 'failed', message: `TONE3000 answered with an error: ${message}` }
}

/** The blocks with no match on this device or in the starter rig. */
const unmatched = (): CompiledBlockResolution[] =>
  (useAiRigStore.getState().compiled?.resolutions ?? []).filter(
    (r) => isMissing(r) && r.match.source === 'unmatched' && r.match.query.trim(),
  )

/** How long the user's TONE3000 lists are kept: they can favorite more on the site. */
const ACCOUNT_MAX_AGE_MS = 10 * 60_000

type Problem = ReturnType<typeof captureProblem>
let accountRead: { at: number; result: Promise<Problem | null> } | null = null

/** Forgets the user's TONE3000 lists. */
export function clearAccountTones(): void {
  accountRead = null
  useCaptureStore.setState({ account: [], readingAccount: false })
}

let searchingMissing = false

export const useCaptureStore = create<CaptureState>((set, get) => {
  /** Reads the user's own TONE3000 lists, unless that was done lately. */
  const readAccount = (): Promise<Problem | null> => {
    if (accountRead && Date.now() - accountRead.at < ACCOUNT_MAX_AGE_MS) return accountRead.result
    const read = { at: Date.now(), result: Promise.resolve<Problem | null>(null) }
    accountRead = read
    set({ readingAccount: true })
    read.result = listAccountTones('all').then(
      (account) => {
        // Disconnecting meanwhile made these somebody else's.
        if (accountRead === read) set({ account, readingAccount: false })
        return null
      },
      (err: unknown) => {
        const problem = captureProblem(err)
        if (accountRead === read) {
          set({ readingAccount: false })
          // An error of the lists alone would only come back on every search.
          if (problem.problem !== 'failed') accountRead = null
        }
        return problem
      },
    )
    return read.result
  }

  const inAccount = (kind: BlockKind, query: string) =>
    get().account.some((tone) => accountToneMatches(tone, kind, query))

  const setSearch = (search: ToneSearch) =>
    set((s) => ({ searches: { ...s.searches, [searchKey(search.kind, search.query)]: search } }))
  const setDownload = (key: string, download: CaptureDownload | null) =>
    set((s) => {
      const { [key]: _, ...downloads } = s.downloads
      return { downloads: download ? { ...downloads, [key]: download } : downloads }
    })

  /** How each running download will end. */
  const results = new WeakMap<CaptureDownload, Promise<boolean>>()

  /**
   * Downloads for a block, then puts it there if the rig still wants it. While one is running for
   * the block, waits for that one instead.
   */
  const download = (
    capture: CompiledBlockResolution,
    candidateId: string,
    fetchEntry: () => Promise<Tone3000LibraryEntry>,
  ): Promise<boolean> => {
    const running = downloadOf(get().downloads, capture)
    if (running && !running.problem) return results.get(running) ?? Promise.resolve(false)
    const started: CaptureDownload = { query: capture.match.query, candidateId }
    setDownload(captureKey(capture), started)
    const result = finish(capture, candidateId, fetchEntry)
    results.set(started, result)
    return result
  }

  const finish = async (
    capture: CompiledBlockResolution,
    candidateId: string,
    fetchEntry: () => Promise<Tone3000LibraryEntry>,
  ): Promise<boolean> => {
    const key = captureKey(capture)
    const { query } = capture.match
    try {
      const entry = await fetchEntry()
      const now = useAiRigStore
        .getState()
        .compiled?.resolutions.find((r) => captureKey(r) === key && r.match.query === query)
      if (now) await assign(now, entry)
      setDownload(key, null)
      return true
    } catch (err) {
      setDownload(key, { query, candidateId, ...captureProblem(err) })
      return false
    }
  }

  const assign = (capture: CompiledBlockResolution, entry: Tone3000LibraryEntry) =>
    useAiRigStore
      .getState()
      .setAssetOverride(captureKey(capture), { id: entry.id, name: entry.toneTitle ?? entry.name })

  return {
    searches: {},
    downloads: {},
    files: {},
    getting: null,
    account: [],
    readingAccount: false,

    async search(kind, query) {
      const known = get().searches[searchKey(kind, query)]
      if (!query.trim() || known?.status === 'searching' || known?.status === 'done') return
      setSearch({ kind, query, status: 'searching' })
      const problem = await readAccount()
      // The catalog can still answer when only the lists could not.
      if (problem && problem.problem !== 'failed') {
        setSearch({ kind, query, status: 'failed', ...problem })
        return
      }
      try {
        setSearch({
          kind,
          query,
          status: 'done',
          tones: await searchTone3000ForQuery(kind, query.trim()),
        })
      } catch (err) {
        setSearch({ kind, query, status: 'failed', ...captureProblem(err) })
      }
    },

    async searchMissing() {
      if (searchingMissing) return
      searchingMissing = true
      const tried = new Set<string>()
      try {
        if (unmatched().length > 0) await readAccount()
        for (;;) {
          // Read again each time: a new rig may have replaced this one.
          const next = unmatched().find(({ kind, match }) => {
            const key = searchKey(kind, match.query)
            return (
              !tried.has(key) &&
              get().searches[key]?.status !== 'done' &&
              !inAccount(kind, match.query)
            )
          })
          if (!next) return
          const key = searchKey(next.kind, next.match.query)
          tried.add(key)
          await get().search(next.kind, next.match.query)
          const result = get().searches[key]
          if (result?.status !== 'failed' || result.problem === 'failed') continue
          // The others would fail in the same way, so say so without asking.
          for (const { kind, match } of unmatched()) {
            const { query } = match
            if (get().searches[searchKey(kind, query)]?.status === 'done') continue
            const { problem, message } = result
            setSearch({ kind, query, status: 'failed', problem, message })
          }
          return
        }
      } finally {
        searchingMissing = false
      }
    },

    async retrySignedOut() {
      const failed = Object.entries(get().searches).filter(
        ([, search]) => search.status === 'failed' && search.problem === 'signed-out',
      )
      if (failed.length === 0) return
      await readAccount()
      for (const [key, { kind, query }] of failed) {
        if (!inAccount(kind, query)) {
          await get().search(kind, query)
          continue
        }
        set((s) => {
          const { [key]: _, ...searches } = s.searches
          return { searches }
        })
      }
    },

    async choose(capture, candidate) {
      if (candidate.entry) {
        await assign(capture, candidate.entry)
        setDownload(captureKey(capture), null)
        return true
      }
      return download(capture, candidate.id, async () => {
        const tone = candidate.tone ?? (await apiGetTone(candidate.toneId!))
        const models = await listToneModels(tone.id)
        const model = pickToneModel(models)
        if (!model) throw new Error('this tone has no files')
        set((s) => ({ files: { ...s.files, [tone.id]: models } }))
        return ensureToneModel(tone, model, slotOf(capture.kind))
      })
    },

    async loadFiles(toneId) {
      const models = await listToneModels(toneId)
      set((s) => ({ files: { ...s.files, [toneId]: models } }))
    },

    chooseFile(capture, tone, model) {
      return download(capture, `tone:${tone.id}`, () =>
        ensureToneModel(tone, model, slotOf(capture.kind)),
      )
    },

    async getCaptures(wanted) {
      if (get().getting) return
      let failed = 0
      try {
        for (const [done, { capture, candidate }] of wanted.entries()) {
          set({ getting: { done, total: wanted.length } })
          if (!(await get().choose(capture, candidate))) failed += 1
        }
      } finally {
        set({ getting: null })
      }
      if (failed > 0) {
        toast.error(
          `${failed} of ${wanted.length} ${wanted.length === 1 ? 'capture' : 'captures'} could not be downloaded`,
          { description: 'Click a block marked ! to see why and try again.' },
        )
      }
    },
  }
})

// The lists belong to one account.
useTone3000Auth.subscribe(({ status }, before) => {
  if (before.status === 'connected' && status !== 'connected') clearAccountTones()
})

/** Connects TONE3000 without losing the rig, even where that leaves the page. */
export async function connectTone3000(): Promise<void> {
  stashRig()
  await useTone3000Auth.getState().connect()
  const { pendingFlow, status } = useTone3000Auth.getState()
  // Waiting for the popup, or failed: this page stays.
  if (pendingFlow || status === 'error') dropStashedRig()
}
