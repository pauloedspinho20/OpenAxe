# Audio engine

The web app's Web Audio layer around `packages/core`. Every block on the grid — amp, effect, cab,
mixer — is driven from here, and the DSP inside all of them is the **same C++ core the desktop
app and the plugin run**, compiled to WASM. The whole rig is one core graph inside one
`AudioWorklet`, so there is no Web Audio routing between blocks.

See [ARCHITECTURE.md](../../../../ARCHITECTURE.md) for the whole picture, including what still
lives on this side of the line and in what order it moves into the core.

## `RigWorkletNode`

The one worklet that runs the rig (`public/wasm-core/openAxeRigWorklet.js`). Every call on it becomes a
message that the worklet resolves against the core's C ABI. Calls that need an answer (connecting,
loading a model, meters) are request and reply; params, trims, bypass and master levels are sent
without waiting.

- **Loading a model or IR is async.** The model's JSON is encoded on the main thread and the buffer is
  transferred, because `AudioWorkletGlobalScope` has no `TextEncoder`.
- The core's `input_level`/`output_level` params are the **capture's own dBu calibration**, not
  user-facing levels. The Input/Output knobs are the core's block trims
  (`openaxe_set_block_input_trim` and `_output_trim`).

## `RigBlock`

What the UI holds for one block on the grid. It keeps the block's params, bypass and loaded model or IR,
and forwards changes to `RigWorkletNode`. The desktop app and plugin use `NativeBlock`, which does the
same over the native bridge. Both implement `PresetBlock` (`src/presets/types.ts`), and that is the type
`getBlock` returns: check that an optional method such as `loadIR` exists instead of casting.

## `GraphRig` + `blocks/`

`GraphRig` places blocks on the grid, wires cables between their jacks, and owns the master level and
mute. `blocks/` holds what the rest of the app needs to know about block kinds: `Block.ts` lists them,
`blockRegistry.ts` groups them, and `relays.ts` and `onePerRig.ts` hold the rules for those kinds.

`graphValidation.ts` holds the connection rules — left-to-right by column (which makes cycles
impossible by construction), at most one cable per input jack, and a mixer's several input ports
each counting separately. Every kind has exactly one output port; the splitter was the only one
with more than one, and it was removed. The core has the same rules in
`graph_validation.cpp`; that duplication is what step 2 of the migration in ARCHITECTURE.md
removes.

## `bindGraphRig`

`bindGraphRig(useGraphStore, rig)` subscribes the reactive graph store (`src/state/graphStore.ts`,
plain data — no Web Audio, fully unit tested without an `AudioContext`) to a live rig and
reconciles one into the other on every change, returning an unsubscribe function. A block's params are
sent again only when its params object or its live block has changed.

## `assetCache`

A tiny IndexedDB blob cache (`getCachedAsset` / `putCachedAsset` / `deleteCachedAsset` /
`fetchWithCache`) for downloaded `.nam` and IR files, so Tone3000 imports survive a page reload and
work offline. Not NAM-specific — it's just id -> `Blob`.

```ts
import { fetchWithCache } from '@/engine/assetCache'

const modelBlob = await fetchWithCache(tone3000ModelId, tone3000DownloadUrl)
const modelJson = await modelBlob.text()
```

Tests run this module under the Vitest `node` environment (see the `@vitest-environment node`
docblock in `assetCache.test.ts`) with `fake-indexeddb`, not jsdom — jsdom's `Blob` doesn't survive
`fake-indexeddb`'s structured clone with its prototype intact, while Node's native `Blob` does.
