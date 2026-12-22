/**
 * First-run factory setup: the boot decision that decides whether the
 * preset store hydrates normally, seed the offline FX-only starter
 * pack, or leave it empty so the first-run dialog can present
 * its options (download the curated Tone3000 pack / import a backup / skip).
 *
 * "Fresh browser" is defined as "no preset list exists yet" - once one
 * is written the app treats itself as having an established session.
 */
import { toast } from '@openaxe/ui'
import { addChannelsOnce, movePresetsOnce } from '../presets/move/movePresets'
import { loadPresetBank } from '../presets/presetBankStore'
import { hydratePresetBankStore } from '../state/presetBankStore'
import { buildRig, placeRigs, STARTER_RIGS } from './factoryRigs'

export const FACTORY_SETUP_KEY = 'openaxe:factory-setup-dismissed'

export function getFactorySetupDone(): boolean {
  if (typeof localStorage === 'undefined') return true
  return localStorage.getItem(FACTORY_SETUP_KEY) === '1'
}

export function setFactorySetupDone(): void {
  localStorage.setItem(FACTORY_SETUP_KEY, '1')
}

/** A fresh browser has no preset list yet - the first-run factory dialog is for those only. */
export async function hasExistingSession(): Promise<boolean> {
  return (await loadPresetBank()) !== null
}

/**
 * Re-read the preset list from IndexedDB into the store. Used to complete the
 * first-run setup IN PLACE (no page reload, so the engine stays powered on) -
 * each setup path writes the chosen presets to IndexedDB, then calls this to
 * make the UI reflect them.
 */
export async function refreshBanks(): Promise<void> {
  await hydratePresetBankStore()
}

/** Seeds the offline starters, which use built-in effects only (see placeRigs). */
export async function installOfflineFactorySetup(): Promise<void> {
  await placeRigs(STARTER_RIGS.map((rig) => buildRig(rig)!))
}

/**
 * Boot decision for the preset store (call once on app boot):
 * - existing session -> hydrate the saved list;
 * - no session but setup already handled -> seed the offline FX starters, hydrate;
 * - brand-new browser, nothing chosen yet -> hydrate an EMPTY list so presets
 *   are immediately usable (fully offline - the user can place blocks,
 *   save presets, import local .nam files) while 'pending' tells the shell to
 *   offer the first-run dialog on top. No Tone3000 login or pack download is
 *   ever required.
 */
export async function bootstrapFactorySetup(): Promise<'pending' | 'done'> {
  try {
    await movePresetsOnce()
    await addChannelsOnce()
  } catch (err) {
    // The store stays unhydrated: an empty list saved now would count as moved.
    console.error('[presets] move failed:', err)
    toast.error('Your presets could not be moved to the new format', {
      description: 'Nothing was deleted. Reload to try again.',
      duration: 24 * 60 * 60 * 1000,
    })
    return 'done'
  }
  if (await hasExistingSession()) {
    await hydratePresetBankStore()
    return 'done'
  }
  if (getFactorySetupDone()) {
    await installOfflineFactorySetup()
    await hydratePresetBankStore()
    return 'done'
  }
  await hydratePresetBankStore()
  return 'pending'
}
