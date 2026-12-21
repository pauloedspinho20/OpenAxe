import { mediaCenterAvailable } from './media/useMediaTransport'
import { isStudioEnabled } from './studio/featureFlag'

export type AppViewId = 'rig' | 'studio' | 'theory' | 'tabs' | 'player' | 'visuals' | 'capture'

export interface AppViewDescriptor {
  readonly id: AppViewId
  readonly label: string
  readonly title: string
  readonly fullWidth: boolean
  readonly available: () => boolean
}

export const APP_VIEWS: readonly AppViewDescriptor[] = [
  {
    id: 'rig',
    label: 'RIG',
    title: 'Signal rig and scenes',
    fullWidth: false,
    available: () => true,
  },
  {
    id: 'studio',
    label: 'STUDIO',
    title: 'Studio — multi-rig recording, audio & MIDI editing, and export',
    fullWidth: true,
    available: () => isStudioEnabled() && mediaCenterAvailable(),
  },
  {
    id: 'theory',
    label: 'THEORY',
    title: 'Theory — scales, chords, progressions, and ear training',
    fullWidth: true,
    available: mediaCenterAvailable,
  },
  {
    id: 'tabs',
    label: 'TABS',
    title: 'Tabs — Guitar Pro, MusicXML, AlphaTex, and MIDI',
    fullWidth: true,
    available: mediaCenterAvailable,
  },
  {
    id: 'player',
    label: 'PLAYER',
    title: 'Player — backing tracks, speed, pitch, and A-B loops',
    fullWidth: true,
    available: mediaCenterAvailable,
  },
  {
    id: 'visuals',
    label: 'VISUALS',
    title: 'Audio-reactive visuals',
    fullWidth: true,
    available: () => true,
  },
  {
    id: 'capture',
    label: 'CAPTURE',
    title: 'Capture & train .nam models',
    fullWidth: true,
    available: () => true,
  },
]
