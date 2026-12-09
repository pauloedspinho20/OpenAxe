/**
 * Editor-curated "Picked by OpenAxe" starting points for the TONE3000 catalog
 * dialog (issue #535).
 *
 * TONE3000's API terms forbid caching/mirroring/bundling catalog content, so
 * this file holds ONLY creator usernames and tone IDs - never titles, images,
 * counts or any other catalog metadata. Everything shown is fetched live and
 * kept in memory for the session (see picksLoader.ts).
 *
 * Rules for editing:
 *  - Creator usernames are the lowercase `user.username` slug; the API's
 *    `creators` filter is case-sensitive (`AmalgamAudio` matches nothing).
 *  - Never list TONE3000's own `tone3000` account or imply endorsement - the
 *    shelf copy is "Picked by OpenAxe", not "recommended by TONE3000".
 *  - Makes are free text typed by uploaders and are NOT a usable curation unit
 *    (see docs/known-issues.md); brand chips run a plain text query instead.
 *  - Picks are popularity-based (top tones by all-time downloads), all
 *    licensed `t3k`. Re-verify before adding a CC-BY-* tone (attribution).
 */
import type { Gear } from './types'

export interface CreatorPick {
  kind: 'creator'
  /** Lowercase catalog username. */
  username: string
}

export interface GearPicks {
  /** Creator shelves, in display order. */
  creators: CreatorPick[]
  /** Hand-picked tone IDs shown on a single "pinned" shelf. */
  tones: number[]
  /** Brand/gear names that run a plain text query (not the `makes` filter). */
  brands: string[]
}

export const SHELF_PAGE_SIZE = 8

const creators = (...usernames: string[]): CreatorPick[] =>
  usernames.map((username) => ({ kind: 'creator', username }))

export const PICKS: Record<Gear, GearPicks> = {
  amp: {
    creators: creators('2dor', 'slamminmofo', 'deathblossomaudio', 'ampspedalspickups', 'arthm'),
    tones: [88689, 6298, 1071, 31267],
    brands: ['Marshall', 'Mesa Boogie', 'Fender', 'Vox', 'Peavey', 'Friedman', 'Dumble'],
  },
  'amp-cab': {
    creators: creators(
      'amalgamaudio',
      'jpisoutoftune',
      'flaviospanker',
      'olaenglund',
      'gindabestari',
      'madhatteramplab',
    ),
    tones: [88775, 87735, 32868, 51649],
    brands: ['Marshall', 'Fender', 'Mesa Boogie', 'Peavey', 'Vox', 'Orange'],
  },
  pedal: {
    creators: creators(
      'ampspedalspickups',
      'colossaldave',
      'madhatteramplab',
      'studioampcaptures',
      'voncaps',
    ),
    tones: [87914, 88644, 86314, 79454],
    brands: ['Tube Screamer', 'Boss', 'Klon', 'Big Muff', 'SansAmp'],
  },
  cab: {
    creators: creators(
      'vulturized',
      'jpisoutoftune',
      'tonefactor',
      'outmodedelectronics',
      'scottcorgan',
      'magister',
    ),
    tones: [27465, 84863, 90730, 2129],
    brands: ['Marshall 4x12', 'Mesa 4x12', 'Orange', 'Fender', 'V30'],
  },
  outboard: {
    creators: creators('rickwolf', 'rogerkl', 'tokyostudiocapture', 'hangingpuppetaudio'),
    tones: [79572, 85267, 69103],
    brands: ['Neve', 'LA-2A', 'Space Echo', 'API'],
  },
  space: {
    creators: creators('tonecharmaudio', 'jamesb0314', 'nickstomp', 'frugalguitarist'),
    tones: [88860, 99227, 87851],
    brands: ['Plate', 'Hall', 'Spring', 'Room'],
  },
}
