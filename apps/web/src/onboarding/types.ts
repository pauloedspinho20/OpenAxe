import type { AppViewId } from '../appViews'

export type TourId =
  | 'welcome'
  | 'rig'
  | 'grid-routing'
  | 'audio-io'
  | 'global-mixer'
  | 'block-details'
  | 'synth'
  | 'looper'
  | 'camera-control'
  | 'scenes-presets'
  | 'tone3000'
  | 'midi'
  | 'theory'
  | 'tabs'
  | 'player'
  | 'visuals'
  | 'capture'
  | 'settings'

export type TourDialogKind = 'tone3000' | 'presets' | 'midi' | 'settings' | 'global-mixer'

export type TourCategory = 'view' | 'topic' | 'dialog'

export interface OnboardingProgress {
  version: 1
  welcomeCompleted: boolean
  completedTours: Partial<Record<TourId, number>>
  seenViewHints: Partial<Record<AppViewId, boolean>>
}

export interface TourRuntimeContext {
  activeView: AppViewId
  selectView: (id: AppViewId) => void
  isMobile: boolean
  isPluginShell: boolean
  showMedia: boolean
}

export interface TourHelpers {
  ensureView: (view: AppViewId) => Promise<void>
  ensureDialog: (dialog: TourDialogKind) => Promise<void>
  /** Close a dialog that would cover the step, also one the user opened. */
  closeDialog: (dialog: TourDialogKind) => Promise<void>
  waitForElement: (selector: string, timeoutMs?: number) => Promise<Element | null>
}

export interface TourStepSpec {
  element?: string | (() => Element | null)
  fallbackElement?: string | (() => Element | null)
  /** Omit this step when neither `element` nor `fallbackElement` resolves at build time. */
  skipIfMissing?: boolean
  title: string
  description: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  waitForSelector?: string
  beforeEnter?: (helpers: TourHelpers, ctx: TourRuntimeContext) => Promise<void> | void
}

export interface TourDefinition {
  id: TourId
  title: string
  description: string
  category: TourCategory
  viewId?: AppViewId
  available?: (ctx: TourRuntimeContext) => boolean
  buildSteps: (ctx: TourRuntimeContext) => TourStepSpec[]
}
