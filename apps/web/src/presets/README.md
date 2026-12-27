# Preset management

Local-first (IndexedDB, no backend or accounts). A preset holds the whole rig: every block with its
place, params, bypass and model or IR, the cables between them, the master level, the scenes and the
channels.

## Schema (`types.ts`)

- **`Preset`**: name, tags, `blocks`, `edges`, master level and mute, `scenes`, `hasChannels`.
- **`PresetBlockData`**: one block. `modelId` and `irId` are references into `assetCache`, not raw bytes.
- **`PresetEdgeData`**: one cable, from jack to jack.

`PresetRig` and `PresetBlock` (also in `types.ts`) are the parts of a live rig and its blocks that
capture and apply use. `GraphRig` and `RigBlock` implement them on the web, `NativeGraphRig` and
`NativeBlock` in the desktop app and plugin, and tests use plain mocks.

## Capture / apply (`capture.ts`, `apply.ts`)

```ts
import { capturePreset } from '@/presets/capture'
import { applyPreset } from '@/presets/apply'
import { savePreset, getPreset } from '@/presets/presetStore'

const preset = capturePreset('my-id', 'My Tone', rig, useGraphStore)
await savePreset(preset)

// later, possibly after a reload:
const saved = await getPreset('my-id')
if (saved) {
  const { missingAssets } = await applyPreset(audioContext, saved, rig, useGraphStore)
  // missingAssets: model/IR references not in the local cache (e.g. a preset shared by someone
  // else, referencing a Tone3000 asset never downloaded here) - everything else still applies.
}
```

`applyPreset` resolves `modelId`/`irId` against `assetCache` (from the Audio Engine Core epic)
only; it doesn't fetch from Tone3000 when an asset is missing locally. Wiring that fallback in is
the Tone3000 Integration epic's job.

## Channels (`channels.ts`)

A preset with `hasChannels` gives each amp, cab and other model block four channels, A to D. Each has
its own knobs and its own model or IR, in the block's `channels` list; `null` is a channel nobody has
used, which starts as a copy of the current one. A scene stores only which channel a block is on and
whether it is bypassed. A rig without the flag keeps its knobs per scene; preset files without it are refused.

The channel a block is on also shows in its own `params`, `modelId` and `irId`, so code that knows
nothing about channels reads the right values. `applyPreset` returns once the current scene's channels
are loaded; `loadWaitingChannels` loads the rest while the preset plays. A model that is not on this
device keeps its reference, so saving again does not lose it.

## Storage (`presetStore.ts`) and sharing (`presetIO.ts`)

`presetStore.ts` is plain CRUD (`savePreset`/`getPreset`/`deletePreset`/`listPresets`) against a
`presets` object store, added to the same IndexedDB database `assetCache.ts` already used - both
now go through a shared `src/storage/db.ts` (`openDb`/`withStore`), since two modules independently
opening the same database name with different version numbers is a real way to hit IndexedDB
version-conflict errors.

`presetIO.ts` covers sharing, since there's no cloud sync: `presetToJson`/`presetFromJson` (with
real validation - malformed/hand-edited preset files fail with a specific message about which field
is wrong, not a generic parse error) for the portable format, plus thin browser-only
`downloadPresetAsFile`/`readPresetFromFile` helpers the UI/UX epic wires to buttons.

## Starter presets

The app's starters are in `src/factory/factoryRigs.ts`: two effects-only presets that work offline, and three
that use the curated Tone3000 pack. `factoryPresets.ts` only builds the rig embedded in the landing page.

## Presets with eight scenes

Presets, their 512 places and the MIDI mappings live in the `rigs`, `rig-list` and `rig-midi` stores
(issue #713). The `presets`, `presetBank`, `scenes` and `midi` stores from before are not read: this
format started fresh. Only deleting all data clears them. Backups and preset files from before channels
are refused with a message.

## Undo/redo and autosave (`src/state/undoStack.ts`, `autosave.ts`)

Both are generic, unwired utilities - infrastructure for the UI/UX epic rather than features with
their own UI here:

- **`UndoStack<T>`** - push/undo/redo over any snapshot type (a captured `Preset`, most likely),
  bounded history (default 50), the standard "pushing after an undo discards redo history" rule.
- **`createAutosaveScheduler(save, delayMs)`** - debounces rapid changes (e.g. dragging a knob)
  into one save once things settle; `schedule()`/`cancel()`/`flush()`.
