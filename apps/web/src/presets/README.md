# Preset management

Local-first (IndexedDB, no backend/accounts - see the scaffolding epic's decision), capturing the
full dual-chain state: both chains' model/IR identity, level/pan/mute/solo, pre/post FX chains
(each effect's kind, bypass, and parameters), plus master level and the link toggle.

This module builds the data layer end to end. The preset **browser UI** (grid/list, thumbnails,
search/filter, favoriting) is the UI/UX epic's job, same as the drag-and-drop reordering UI in the
Effects Suite epic - the mechanism is ready for it to call into.

## What made this possible: effect parameter round-tripping

Presets need to capture and restore _every_ tunable value on _every_ effect without a giant
per-effect-type switch statement. Two additions make that generic:

- **`Effect.kind`** (`src/effects/Effect.ts`) - a stable machine-readable id per effect class
  (`'drive'`, `'reverb'`, etc.), distinct from `name` (a display label that can vary - e.g. `Delay`
  renders as "Tape Delay" depending on its character). Presets store `kind`, never `name`.
- **`Effect.getParams()`/`setParams()`** - every effect now reads its current values directly off
  the AudioParams/fields it already holds (e.g. `Compressor.getParams()` just reads
  `node.threshold.value`, `node.ratio.value`, etc.) and can restore them from a plain
  `Record<string, number | string | boolean>`. `src/effects/effectRegistry.ts`'s `createEffect(context,
kind, params)` reconstructs the right class from a saved `kind` and hands it its saved params.

## Architecture change this required: FX finally wired into the rig

The dual-chain epic's diagram always showed `[FX] -> [NAM amp] -> [IR cab] -> [FX]` per side, but
left the FX slots as placeholders since effects didn't exist yet. Now that they do,
`DualChainRig.preFx(chain)` / `postFx(chain)` expose a real `EffectsChain` on each side of the amp
block - see `src/engine/DualChainRig.ts` and its README section. This is also why `AmpCabChain`
(`src/engine/AmpCabChain.ts`) now tracks _which_ model/IR is currently loaded
(`getLoadedModel()`/`getLoadedIr()`, set via an optional `{id, name}` passed to
`loadModel`/`loadIR`), since presets need to record that identity, not just that _some_ model is
loaded.

## Schema (`types.ts`)

```
Preset
├── id, name, tags, favorite, createdAt, updatedAt
├── masterLevel, linked
├── chainA / chainB: ChainPresetData
│   ├── modelId/modelName, irId/irName, irMix   - references into assetCache, not raw bytes
│   ├── level, pan, mute, solo
│   └── preFx / postFx: EffectPresetData[]
│       └── kind, bypass, params
```

`PresetRig`/`PresetAmpChain`/`PresetEffectsChain` (also in `types.ts`) are narrow interfaces
covering only what capture/apply actually touch on `DualChainRig`/`AmpCabChain`/`EffectsChain` -
same reasoning as `bindDualChainRig`'s `DualChainRigControls`: tests mock these directly instead of
standing up a real `AudioContext`+wasm engine. The real classes already satisfy them structurally,
so nothing about the engine layer's public API needed to change to support this.

## Capture / apply (`capture.ts`, `apply.ts`)

```ts
import { capturePreset } from '@/presets/capture'
import { applyPreset } from '@/presets/apply'
import { savePreset, getPreset } from '@/presets/presetStore'

const preset = capturePreset('my-id', 'My Tone', rig, useDualChainStore)
await savePreset(preset)

// later, possibly after a reload:
const saved = await getPreset('my-id')
if (saved) {
  const { missingAssets } = await applyPreset(audioContext, saved, rig, useDualChainStore)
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
whether it is bypassed. Presets without the flag keep their knobs per scene.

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
`downloadPresetAsFile`/`readPresetsFromFile` helpers the UI/UX epic wires to buttons.

## Starter presets

The app's starters are in `src/factory/factoryRigs.ts`: two effects-only presets that work offline, and three
that use the curated Tone3000 pack. `factoryPresets.ts` only builds the rig embedded in the landing page.

## Presets with eight scenes, and moving the old ones (`move/`)

Presets, their 512 places and the MIDI mappings live in the
`rigs`, `rig-list` and `rig-midi` stores (issue #713). `movePresetsOnce()` fills them on the first
start from the old `presets`, `presetBank`, `scenes` and `midi` stores:

- `planMove.ts` holds the rules and is pure. The same input gives the same output, ids included.
- `movePresets.ts` writes the result, the list last. A list in `rig-list` means the move is done, so an
  interrupted one runs again.
- The old stores are never written. They are the copy that Settings exports, restores or deletes, and
  an older desktop app or plugin on the same disk keeps using them without touching the new ones.
- Old backup files go through the same rules. Song links are added next to the old ones, in
  `SongTone.rig`.

## Giving old presets channels (`toChannels.ts`, `move/planChannels.ts`)

A preset without `hasChannels` is converted once (issue #732): on start by `addChannelsOnce()`, and when a
backup or a preset file is imported.

- `toChannels.ts` holds the rules for one preset. Up to 4 different settings of a block become its channels.
  More need a copy of the block in series, and without room for that the preset splits in two. A bypassed
  block still applies its input and output level, so those count and its other knobs do not.
- `packages/core/src/serialization/channel_convert.cpp` has the same rules for DAW projects. Both run the
  examples in `packages/core/tests/data/channel_conversion.json`: change the three together.
- `planChannels.ts` moves the list, MIDI mappings and song links along. It is pure.
- The presets, list and mappings from before are kept as `before-channels` in `rig-list`. That copy is written
  first and stays `pending` until the last write, so an interrupted conversion starts again from it.

## Undo/redo and autosave (`src/state/undoStack.ts`, `autosave.ts`)

Both are generic, unwired utilities - infrastructure for the UI/UX epic rather than features with
their own UI here:

- **`UndoStack<T>`** - push/undo/redo over any snapshot type (a captured `Preset`, most likely),
  bounded history (default 50), the standard "pushing after an undo discards redo history" rule.
- **`createAutosaveScheduler(save, delayMs)`** - debounces rapid changes (e.g. dragging a knob)
  into one save once things settle; `schedule()`/`cancel()`/`flush()`.

## Verified manually

Built a real rig, loaded a model+IR (cached via `assetCache`), added FX, tweaked levels/pan/master,
captured and saved a preset, round-tripped it through JSON (byte-for-byte equal after
parse), then deliberately mutated every piece of state the preset should restore (levels, pan,
master, FX chain, model/IR) and applied the saved preset back - every value matched, zero missing
assets, zero errors. Also installed the factory pack and confirmed it doesn't clobber an existing
preset with the same id.
