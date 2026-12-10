# Plan: Tabbed Settings dialog, missing settings, and the unsaved-preset warning

Status: everything in this plan is implemented: §3 (tabs, including
`openSettings(tab)`, the tab-strip tour step and the full-tour Playwright
test), §4.1–§4.6, and Q1 and Q2. Q3 and Q4 were settled by what shipped (a
toggle; the tab strip at the top of the body), and Q5 by keeping all of
§4.2–§4.6. Each §4 entry ends with what shipped where it differs from the
proposal. File references in §1 were read on branch
`feat/422-builtin-mic-feedback-guard`, before the change.

The Storage tab is labelled **Storage**, not "Storage & Backup": with five tabs,
the longer label did not fit a 375 px phone without truncating every tab.

## 1. What exists today

- **One long scroll.** `apps/web/src/components/global/SettingsDialog/SettingsDialog.tsx`
  (~1000 lines) renders 11 sections in a single column, in this order:
  Audio Input, Audio Output, Buffer Size / Latency, NAM Quality, Diagnostics,
  Tone3000 Account, Factory Pack, Tone3000 Library import, Model/IR Cache,
  Tab MIDI Sound Engine, User Data. Related things are far apart (Diagnostics
  sits between NAM quality and Tone3000; Cache is split from User Data by the
  MIDI synth panel).
- **Three shells, three layouts of the audio sections.** `isPluginShell`
  (input channel only), `ownsAudioDevice` (desktop: input + output devices,
  buffer, restart) and the web branch (output picker only when
  `outputSelectionSupported`). The Audio Input/Output JSX is duplicated almost
  verbatim between the desktop and web branches.
- **One shared status line.** `statusMessage` / `errorMessage` are rendered at
  the bottom of the User Data section, but they are set by Restart Engine,
  Export, Import, Clear Cache and the account import. With tabs, a message
  would show on a tab the user is not looking at.
- **Long-running work lives in component state**: factory download progress,
  account import progress, the import preview and the delete confirmation.
  If tab panels unmount, that state is lost mid-operation.
- **The tour targets three sections** (`apps/web/src/onboarding/tourCatalog.ts`,
  `buildSettingsSteps`): `settings-audio`, `settings-quality`,
  `settings-backup`, each with `waitForSelector` + `ensureDialog('settings')`.
  Once sections live in different tabs, a step whose target is on another tab
  will wait for an element that is not shown.
- **Design system already has a tab strip.** `@openaxe/ui` `ButtonGroup` with
  `mode="tablist"` gives `role="tablist"`, roving focus and arrow keys
  (`packages/ui/src/primitives/ButtonGroup/ButtonGroup.tsx`). No new primitive
  is needed.
- **Settings are spread across stores.** `settingsStore` (`openaxe-settings`:
  NAM quality, MIDI synth engine, SoundFonts, core synth reverb/chorus),
  `ioStore` (`openaxe-io`: devices, channels, gain, latency hint), `useTheme`
  (`openaxe:theme`, toggled only from the header / `MobileToolsSheet`),
  `tempoStore`, `visualsStore`, `diAuditionStore`. All are localStorage, so
  `storage/prefsMirror.ts` already carries them to the desktop/plugin shells.
- **The unsaved-preset prompt** is the "Unsaved changes" `Dialog` in
  `apps/web/src/components/scenes/SceneBar/SceneBar.tsx` (`guardUnsaved`,
  `confirmOpen`, CANCEL / DISCARD / SAVE & SWITCH). It is always shown when
  `isDirty`; there is no way to turn it off.
  - It only guards SceneBar clicks (slot buttons, mobile slot menu, picker).
    These paths switch **without** asking: MIDI (`midi/dispatch.ts`),
    number-key hotkeys (`hooks/useSceneHotkeys.ts`), `media/ToneLink.tsx`, and
    loading from the Preset Manager (`PresetManager.tsx` `handleLoad`).
  - There is no `beforeunload` guard anywhere, so closing the tab with an
    unsaved rig loses it silently.

## 2. Target layout: five tabs

| Tab                 | Sections                                                                                                 | Plugin shell                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **Audio**           | Input (device, channel, mic-feedback notice, mic error), Output, Buffer / Latency + Restart, Diagnostics | Input channel + Diagnostics only               |
| **Sound**           | NAM model quality, Tab MIDI sound engine                                                                 | NAM quality only (MIDI engine is hidden today) |
| **General** _(new)_ | Appearance (theme), Presets (unsaved-changes warning), Startup, Updates, Guided tours (see §4)           | Same, minus items marked "not in plugin"       |
| **Tone3000**        | Account, Factory Pack, Import account tones                                                              | Same                                           |
| **Storage**         | Model/IR cache, Export / Import / Delete user data                                                       | Same                                           |

Reasoning: Audio is what most people open Settings for, so it is the default
tab. Diagnostics moves next to the buffer setting it explains. Cache joins
Backup because both are "what this device stores". Tone3000 groups the three
sections that are all disabled without a connection, so the "connect above"
hints finally point at something on the same screen.

## 3. Implementation steps (tabs)

### Step 1 — Split the dialog into panel components (no visual change)

Create `SettingsDialog/panels/` with `AudioPanel.tsx`, `SoundPanel.tsx`,
`GeneralPanel.tsx`, `Tone3000Panel.tsx`, `StoragePanel.tsx`. Move JSX and its
handlers as-is. While moving Audio, fold the duplicated desktop/web Input and
Output blocks into one `DevicePicker` helper driven by `ownsAudioDevice` /
`outputSelectionSupported` — keep the plugin branch separate, as its comment
explains.

Keep `SettingsDialog.tsx` as the shell: `Dialog`, tab strip, Escape handling,
the native `getConfig()` poll (pass `nativeConfig` down to AudioPanel).

Done when: `SettingsDialog.test.tsx` passes unchanged.

### Step 2 — Per-panel status messages

Replace the shared `statusMessage` / `errorMessage` with one pair per panel
(each panel owns its own `useState`, rendered at the bottom of that panel).
Restart → Audio; account import → Tone3000; cache, export, import, delete →
Storage.

### Step 3 — Tab strip and tab state

- Add to `settingsStore`: `settingsTab: SettingsTab` (`'audio' | 'sound' |
'general' | 'tone3000' | 'storage'`), `setSettingsTab`, and change
  `openSettings(tab?: SettingsTab)` so other UI can deep-link (e.g. a "Connect
  Tone3000" link elsewhere could open the Tone3000 tab). Persist the last tab
  in `partialize` so reopening returns to where the user was.
- Render `ButtonGroup mode="tablist" label="Settings sections" stretch` at the
  top of the dialog body (or in `headerContent`, next to the tour button, if it
  fits on desktop). Give each panel `role="tabpanel"`, `id`, and
  `aria-labelledby` matching its tab.
- **Keep every panel mounted; hide inactive ones with the `hidden` attribute.**
  This preserves in-flight factory/account import progress and open confirm
  boxes when the user switches tabs. Mount cost is low (the only effect is the
  native poll, which already lives in the shell). The dialog itself still
  unmounts on close, exactly as today.
- Mobile (`mobilePresentation="fullscreen"`): use `scrollable` on the
  ButtonGroup so five labels fit at 375 px; check icon+label vs. label only.
- Hide the tab bar entry for a tab that would be empty in a shell (none are
  today, but Sound would be near-empty in a plugin if NAM quality moved).

### Step 4 — Keep the tour working

- Add a `tab` field to the settings tour steps, or have each step's
  `beforeEnter` call `useSettingsStore.getState().setSettingsTab(...)` after
  `ensureDialog('settings')`: `settings-audio` → audio, `settings-quality` →
  sound, `settings-backup` → storage.
- Add a step for the tab strip itself (`data-tour="settings-tabs"`) and one for
  the new General tab.
- Update the tour description in `TOUR_CATALOG` ("Devices, buffer latency,
  NAM quality, cache, and full-app backup") to mention General.

### Step 5 — Tests

- `SettingsDialog.test.tsx`: existing tests switch to the right tab first; add
  tests for tab switching, `aria-selected`, deep-link via `openSettings('storage')`,
  last tab restored, and that an in-progress account import survives a tab switch.
- `settingsStore.test.ts`: `settingsTab` default and persistence; an unknown
  stored tab falls back to `'audio'` in `merge`.
- `tourRunner.test.ts`: the settings tour selects the right tab per step.
- `apps/web/e2e/onboarding-help.spec.ts` (or a new spec): run the Settings tour
  end to end in a real browser.

## 4. Missing settings found in the audit

Ordered by value. Only §4.1 is in scope for this plan; the rest are candidates
for the user to accept or drop (see §6).

### 4.1 Warn about unsaved preset changes — **requested, in scope**

The user chooses whether switching presets with unsaved edits asks first.

- **Store** (`state/settingsStore.ts`): `warnUnsavedPreset: boolean`, default
  `true`, setter `setWarnUnsavedPreset`. Add to `partialize`; in `merge`, an
  older stored object without the key must resolve to `true` (`p?.warnUnsavedPreset ?? true`).
- **Behaviour** (`SceneBar.tsx` `guardUnsaved`): `if (!isDirty ||
!warnUnsavedPreset) { action(); return }`. Off means "switch and discard",
  which is what DISCARD does today.
- **Settings UI** (General → Presets): `Toggle` from `@openaxe/ui`, label
  "Warn about unsaved preset changes", hint "When off, switching presets
  discards unsaved edits without asking. The Save button still lights up when
  a preset has changes."
- **In the prompt itself**: add a `Toggle` "Don't ask again" to the "Unsaved
  changes" dialog. It is applied only when the user presses DISCARD (the one
  choice that matches what "off" does); CANCEL and SAVE & SWITCH ignore it.
  Show the hint "You can turn this back on in Settings → General."
- **Backup**: add `warnUnsavedPreset?: boolean` to the data bundle beside
  `namQuality` (`settings/dataBundle.ts` build, validate, import). Optional
  field, so no `BUNDLE_VERSION` bump; missing means `true`.
- **Native shells**: nothing to do. The store is localStorage-persisted, so
  `prefsMirror` already shares it between desktop and plugin.
- **Tests**: `SceneBar.test.tsx` — dirty + warning off switches without the
  dialog; dirty + on still shows it; "Don't ask again" + DISCARD turns the
  setting off; "Don't ask again" + CANCEL does not. `settingsStore.test.ts` —
  default, persistence, old stored state. `dataBundle.test.ts` — round trip
  and a bundle without the field.

Related gaps (§6 Q1–Q2; both now implemented):

- Preset Manager **Load** replaces a dirty rig without asking. It should go
  through the same guard and honour the same setting.
- No `beforeunload` guard. When the warning is on and the rig is dirty, the
  browser's native "Leave site?" prompt would cover tab close/reload (web
  only; the desktop shell would need its own close hook).
- MIDI and footswitch switches must **never** block on a dialog mid-gig, so
  they stay unguarded regardless of the setting. Number-key hotkeys are a
  judgement call.

### 4.2 Theme in Settings (General → Appearance)

The Carbon/Aluminum theme is only reachable from the header toggle and the
mobile tools sheet. Mirror it as a `Select` in General, wired to the same
`useTheme` state. Lift `useTheme` state into a tiny store (or pass
`theme`/`setTheme` from `App.tsx` as props, as `MobileToolsSheet` does) so the
header and the dialog do not hold two copies.

**Shipped:** a "Finish" select (Carbon / Aluminum); `useTheme` is now backed
by one small store, so the header switch, the mobile sheet and Settings share
it.

### 4.3 Always power on muted (General → Startup)

PowerGate has a one-shot "power on muted" button (`state/startMuted.ts`).
A persisted preference "Power on muted" would arm it on every start — useful
on laptops, and complements the built-in-mic feedback guard from #422.
Not in plugin (the host controls processing).

**Shipped:** `settingsStore.powerOnMuted`. When on, POWER ON takes the
"Start muted" path and the small button becomes "Start live". The master MUTE
no longer counts as an unsaved change (`presets/unsavedChanges.ts`):
otherwise every muted start lit SAVE and made every preset switch ask.

### 4.4 Check for updates (General → Updates)

`hooks/useUpdateCheck.ts` fetches the landing `manifest.json` with no way to
opt out. Add "Check for updates" (default on) plus "Check now". Matters for a
"no backend, no accounts" app's privacy story. Not shown in plugin if the
host-side update flow differs.

**Shipped:** `settingsStore.checkForUpdates`; off means `useUpdateCheck`
sends no request and shows nothing. "Check now" (`checkForUpdatesNow`) runs
even when off and reports a newer release even if its banner was dismissed.
Shown in every shell, plugin included.

### 4.5 Guided tours (General → Help)

`onboarding/progress.ts` stores which tours were completed, but resetting
that requires Delete All Data. Add "Reset guided tours" (re-shows the welcome
walkthrough). Check `HelpMenu` first in case a replay already covers it.

**Shipped:** `HelpMenu` already had "Reset tour progress", so General → Help
adds a "Reset guided tours" button calling the same `resetProgress`.

### 4.6 Backup completeness (not a new setting, a gap)

The data bundle restores theme, `namQuality`, input gain/channel and latency,
but not the MIDI synth engine / SoundFont choice, output channel, tempo /
metronome volume, VISUALS state, or any General-tab item added by this plan.
Decide which belong in "settings backup" and add them as optional bundle
fields.

**Shipped:** all of them, as optional fields with no `BUNDLE_VERSION` bump:
`powerOnMuted`, `checkForUpdates`, `sound` (MIDI engine, SoundFont list,
active SoundFont, synth reverb/chorus), `io.outputChannel`, `tempo` (BPM,
metronome volume, time signature) and `visuals` (the store's persisted entry,
version included, so it migrates itself on load). The SoundFont list matters
most: the SoundFont files were already in the backup, but without the list a
restore left them unusable. A section an older backup lacks leaves the
current value alone. Device IDs stay out (they belong to one machine), and
"Delete All Data" still leaves tempo and VISUALS state behind, as before.

## 5. Suggested order and PR split

1. PR A — Steps 1–2 (refactor into panels, per-panel messages). Pure refactor.
2. PR B — §4.1 unsaved-preset warning (store, SceneBar, prompt toggle,
   backup). Lands on the current single-column dialog if PR C is not ready;
   moving one section into General later is trivial.
3. PR C — Steps 3–5 (tabs, tour, tests) plus the General tab with §4.1 and §4.2.
4. Follow-ups, one small PR each: §4.3, §4.4, §4.5, §4.6, and the Preset
   Manager / `beforeunload` guards if accepted.

Verification for each PR: `pnpm lint`, `pnpm format:check`, `pnpm test:run`,
`pnpm build`, `node scripts/check-accent-usage.mjs` (tab strip styling), and
for PR C the Playwright tour spec plus a manual pass at 375 px.

## 6. Open questions

- **Q1.** Should Preset Manager → Load use the unsaved-changes guard (and the
  new setting)? **Done:** it asks with the same "Don't ask again" option;
  the check lives in `apps/web/src/presets/unsavedChanges.ts`, shared with the
  preset bar.
- **Q2.** Add a `beforeunload` warning when the setting is on and the rig is
  dirty? **Done on web** (`useUnsavedChangesUnloadGuard`); the desktop shell
  and the plugin still need their own close hook.
- **Q3.** Should the setting be a three-way choice — Ask / Discard / Save
  automatically — instead of a toggle? Recommended: ship the toggle now;
  auto-save needs a decision about empty slots (which need a name), so it is a
  separate feature.
- **Q4.** Tab strip in the dialog header vs. the top of the body?
  Recommended: body on mobile, header on desktop if five labels fit.
- **Q5.** Which of §4.2–§4.6 to keep. **Settled:** all of them.
