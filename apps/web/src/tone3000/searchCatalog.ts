import { apiSearchTones } from './client'
import type { Gear, PaginatedResponse, SearchTonesParams, Tone } from './types'

/** The most the API returns at once. */
const API_PAGE_SIZE = 25
const API_PAGES = 2
/** How many tones a page of the catalog shows of each list it asks for. */
export const CATALOG_PAGE_SIZE = API_PAGE_SIZE * API_PAGES

export interface CatalogPage {
  data: Tone[]
  totalPages: number
}

/** One page of the catalog, from as many of the API's as it takes. */
export async function catalogPage(
  page: number,
  list: (params: { page: number; pageSize: number }) => Promise<PaginatedResponse<Tone>>,
): Promise<CatalogPage> {
  const data = new Map<number, Tone>()
  let total = 0
  for (let n = (page - 1) * API_PAGES + 1; n <= page * API_PAGES; n++) {
    const part = await list({ page: n, pageSize: API_PAGE_SIZE })
    total = part.total
    for (const tone of part.data) data.set(tone.id, tone)
    if (total <= n * API_PAGE_SIZE) break
  }
  return { data: [...data.values()], totalPages: Math.ceil(total / CATALOG_PAGE_SIZE) }
}

const byDate = (t: Tone) => Date.parse(t.created_at ?? '') || 0

const ORDERS: Partial<
  Record<NonNullable<SearchTonesParams['sort']>, (a: Tone, b: Tone) => number>
> = {
  newest: (a, b) => byDate(b) - byDate(a),
  oldest: (a, b) => byDate(a) - byDate(b),
  'downloads-all-time': (a, b) => b.downloads_count - a.downloads_count,
}

/**
 * Search one type of gear, or every type (null). The API returns Architecture 2 captures only
 * when asked for them, and then leaves out cab IRs, which have no architecture. So every type
 * takes two searches, and a page of it holds a page of each.
 */
export async function searchCatalog(
  gear: Gear | null,
  page: number,
  params: Omit<SearchTonesParams, 'gears' | 'architecture' | 'page' | 'pageSize'>,
): Promise<CatalogPage> {
  const models = () =>
    catalogPage(page, (at) =>
      apiSearchTones({ ...params, ...at, architecture: 2, ...(gear ? { gears: [gear] } : {}) }),
    )
  const irs = () => catalogPage(page, (at) => apiSearchTones({ ...params, ...at, gears: ['cab'] }))

  if (gear) return gear === 'cab' ? irs() : models()

  const [m, i] = await Promise.all([models(), irs()])
  // Each list is already in order. Where the order can't be told from the tones, take turns.
  const mixed = new Map<number, Tone>()
  for (let n = 0; n < Math.max(m.data.length, i.data.length); n++) {
    for (const tone of [m.data[n], i.data[n]]) if (tone) mixed.set(tone.id, tone)
  }
  const order = params.sort && ORDERS[params.sort]
  return {
    data: order ? [...mixed.values()].sort(order) : [...mixed.values()],
    totalPages: Math.max(m.totalPages, i.totalPages),
  }
}
