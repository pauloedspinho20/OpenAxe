# Plan: one Send, one Return, selectable links, and hardware inserts

Status: Phases 1-5 implemented on `feat/566-send-return-routing` (issue #566). File references were read on
branch `feat/settings-dialog-panels`.

## Goal

1. The palette offers **one** `Send` and **one** `Return` block instead of the
   fixed `Send 1`/`Return 1`/`Send 2`/`Return 2` pairs.
2. Each Send/Return gets a **select box** in its param panel: a Send picks
   where its signal goes, a Return picks where its signal comes from. The
   choices are the other relays placed in the rig.
3. Once more than one of a kind is placed, blocks show a number
   (`Send 1`, `Send 2`, `Return 1`, ...). A single one is just `Send`.
4. When the audio interface has more than two inputs/outputs, the same select
   also lists the **hardware channels**, so a Send can drive a physical output
   and a Return can read a physical input: an effects loop for outboard gear
   (pedals, rack units, a real amp's FX loop) inside the rig.

## 1. What exists today

- **Four fixed kinds** (issue #274): `send-1`, `return-1`, `send-2`, `return-2`.
  - Core: `graph::BlockKind::kSend1..kReturn2` (`packages/core/include/openaxe/block.h`),
    `IsSendKind`/`IsReturnKind`/`SendReturnPairOf` duplicated in
    `packages/core/src/engine.cpp` and `packages/core/src/graph_validation.cpp`.
  - Linking is **by kind**: `AudioEngine::RecomputeRouting` synthesizes an
    implicit edge from every Send N to every Return N; `TopologicalOrder` lets
    a Return sit left of its Send.
  - Validation: a Send has no output jack, a Return has no input jack.
  - Web: `SEND_RETURN_KINDS` + `sendReturnPairOf` (`apps/web/src/engine/blocks/blockRegistry.ts`),
    a second copy of the set in `BlockPalette.tsx`, the 1-per-kind guard in
    `graphStore.addBlock`, numeric kind ids in `RigWorkletNode.ts`
    (`'send-1': 21`, `'return-1': 22`, ...), Mixer labels via `getMixerParamSchema`.
  - Also referenced in `effects.config.json`, `rig_state.cpp`, `api.cpp`,
    `packages/vst3/src/grid_bridge.cpp`, `apps/desktop/src/main.cpp` (debug
    page), `apps/landing/src/components/signalBlocks.ts`, `BlockIcons.tsx`,
    `blockColors.ts`, `blockOptions.ts` and their tests.
- **No params** on the relays today.
- **The core processes at most 2 channels in and out** (`AudioEngine::Process`,
  `openaxe_process`). Multi-channel interfaces are handled by the shells only:
  - Desktop opens up to 16 channels per direction (`AudioIO::kMaxIoChannels`)
    and maps one input mode and one output pair to the rig (`apps/desktop/src/audio.h`).
  - Web routes one input mode with a splitter/merger graph
    (`buildChannelRouter` in `apps/web/src/hooks/useAudioEngine.ts`); the rig
    worklet has `outputChannelCount: [2]`.
  - The capture flow (`apps/web/src/capture/hardwareCapture.ts`, desktop
    `capture_send_mask`/`capture_return_channel`) already drives arbitrary
    output channels and reads an arbitrary input channel, including the
    browser's `destination.channelCount` + `discrete` trick. That is the
    precedent for hardware I/O on both shells.
  - `apps/web/src/state/channelRouting.ts` already has the channel vocabulary
    (`ch3`, `pair3-4`, `MAX_EXPOSED_CHANNELS = 16`) and option builders, with a
    drift guard (`scripts/check-channel-modes.mjs`).

## 2. Decisions

| #   | Decision                      | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Block kinds                   | Two kinds, `send` and `return`. Reuse the numeric ids of `send-1`/`return-1` (21/22) for them; retire `send-2`/`return-2` ids (kept only as legacy names in deserializers).                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| D2  | How a link is stored          | **As built:** a per-block _relay link_ in core (`openaxe_set_relay_link` / `openaxe_get_relay_link`, Tier 2), not a DSP param - it is routing, so it stays out of automation/MIDI learn and rebuilds the routing table. A Send's link is its bus (>= 1, unique; new Sends take max+1; taking a used bus swaps with its owner, because the web store adds every block before it applies params). A Return's link is the bus it reads (0 = unlinked). Saved as `relayLink` (core doc block field; web `params.relayLink`). A Return's display number is the UI-only `params.relayIndex`. Hardware codes (Phase 3+) will extend this. |
| D3  | Two selects, one relationship | The Return's `source` is the single source of truth for internal links. The Send's select is a view over it: picking `Return 2` on a Send sets Return 2's `source` to that Send. Several Returns may read one Send (fan-out, which the engine already supports). A Send's select lists Returns plus hardware outputs.                                                                                                                                                                                                                                                                                                              |
| D4  | Numbering                     | Per-kind, stable: `Send 1`, `Send 2`, `Return 1`. Shown only when 2+ of that kind exist. Numbers do not shift when one is deleted (so a saved preset and the labels a user learned keep meaning). Decided: separate counters per kind (not one shared counter).                                                                                                                                                                                                                                                                                                                                                                    |
| D5  | Hardware codes                | Reuse the `channelRouting.ts` vocabulary: `chN` (mono) and `pairA-B` (stereo), encoded as numbers for core (e.g. `1000 + ch`, `2000 + pairIndex`). Generated, with a drift guard alongside `check-channel-modes.mjs`.                                                                                                                                                                                                                                                                                                                                                                                                              |
| D6  | Where hardware I/O lives      | Core gets **auxiliary hardware buses**: `openaxe_process` gains a sibling that also takes the full device channel arrays (`aux_in`, `aux_in_channels`, `aux_out`, `aux_out_channels`). A hardware Send writes into `aux_out`; a hardware Return reads `aux_in`. Shells stay thin: they pass deinterleaved device channels and mix `aux_out` into the device output.                                                                                                                                                                                                                                                                |
| D7  | Hardware loop timing          | A hardware Send and Return are **not** linked in the graph: the Return reads whatever the interface delivered this buffer, which is the outboard's output of an earlier buffer. No topological dependency, no deadlock. Round-trip latency is reported (and optionally compensated) in Phase 5.                                                                                                                                                                                                                                                                                                                                    |
| D8  | Channel conflicts             | A hardware channel already used as the main rig input or output is listed but disabled with a reason ("used by main output"). Two Sends to the same output channel sum.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D9  | VST3 / plugin                 | Internal links only. The host owns I/O; hardware entries are hidden. (Exposing aux buses as extra plugin outputs/sidechain is a later, separate issue.)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D10 | Automation                    | `source`/`dest` are excluded from the plugin automation map and MIDI learn (routing, not tone).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## 3. Phases

Each phase is one PR to `dev`, mergeable and green on its own.

### Phase 1 - Core: generic Send/Return linked by param

- `block.h`: replace `kSend1..kReturn2` with `kSend`, `kReturn`.
- Add params to `param_schema.json`: Send `bus` (read-only identity, int) and
  `dest`; Return `source`. Regenerate (`gen-param-schema.mjs`), keep them out of
  `automation_param_map.h`.
- `engine.cpp`: `RecomputeRouting` links each Return to the Send whose `bus`
  equals the Return's `source` (internal codes only). Unify the duplicated
  `IsSendKind`/`IsReturnKind` helpers into one header.
- Routing must be recomputed when `source` changes (a param write today does
  not trigger `RecomputeRouting`). Treat `source`/`dest` writes as a topology
  change on the Tier-2 path, not a lock-free param.
- `rig_state.cpp` migration: `send-1` -> `send{bus:1}`, `return-1` ->
  `return{source:1}`, `send-2`/`return-2` -> bus 2. Saved rigs load unchanged in
  behavior.
- Tests: re-point the five `TestSendReturn*` cases in `engine_test.cpp`; add
  fan-out (two Returns on one Send), unlinked Return is silent, source change
  reroutes, legacy rig migration, Return left of its Send still runs after it.
- Rebuild WASM (`scripts/build-core-wasm.sh`) and run `check-wasm-exports.mjs`.

### Phase 2 - Web: single palette entries, numbering, selects

- `blockRegistry.ts`: `SEND_RETURN_KINDS = {'send','return'}`; delete the copy
  in `BlockPalette.tsx`; remove the 1-per-kind guard in `graphStore.addBlock`;
  assign the next free bus number on adding a Send; a new Return auto-links to
  the most recent unlinked Send (so the common one-pair case needs no clicks).
- A `relayLabel(block, blocks)` helper: `Send` / `Send N`, `Return` / `Return N`.
  Use it in `BlockCard`, the grid, the Mixer labels (`getMixerParamSchema`), the
  action sheet and the onboarding tour.
- Param panel: a `Select` from `@openaxe/ui` (design system, not a native
  select). Send options: `None`, each Return, then hardware outputs (Phase 4).
  Return options: `None`, each Send, then hardware inputs. A link indicator on
  the card (e.g. `-> Return 2`).
- On deleting a Send, Returns that pointed at it fall back to `None`.
- Preset migration in `apps/web/src/presets/` for old kind strings (mirror of
  the core migration), and `RigWorkletNode.ts`/`NativeBlock.ts` kind ids.
- Update the landing `signalBlocks.ts`, the desktop debug page in `main.cpp`,
  `grid_bridge.cpp`, icons and colors.
- Tests: store (numbering, no renumbering on delete, auto-link, delete
  unlinks), palette, `BlockCard`, Mixer labels, preset migration.

### Phase 3 - Core: auxiliary hardware buses

As built: a relay carries a hardware code (`relayHardware`): 0 = none, 1..16 a
mono channel, 100 + N the pair N/N+1 (`OPENAXE_RELAY_HW_PAIR_BASE`). A Send
may feed Returns and the interface at once; a Return reads one or the other
(setting one clears the other). `openaxe_process_io` overwrites `hw_out` (zero,
then sum the Sends). During a staged switch only the incoming rig sees the
interface. Only odd-first pairs (1+2, 3+4, ...) are offered in the UI.

- New ABI: `openaxe_process_io(graph, in, in_ch, out, out_ch, aux_in, aux_in_ch,
aux_out, aux_out_ch, frames)`; `openaxe_process` stays as the 2-channel case.
  Add to `EXPORTED_FUNCTIONS`, `check-wasm-exports.mjs`, `api.h` docs.
- Pre-allocate aux scratch for `kMaxIoChannels` at prepare time; Process stays
  allocation-free and lock-free.
- Hardware Send: stereo bus -> mono (`chN`, summed) or pair (`pairA-B`) into
  `aux_out` (summing if several Sends share a channel). Hardware Return: reads
  `aux_in` channel(s) into its stereo output.
- Tests: aux out receives the Send's signal on the right channel(s), Return
  reads the right input, out-of-range channel is silent, no allocation in
  Process (existing realtime-safety harness).

### Phase 4 - Shells: hardware channels in the selects

As built: desktop passes every raw device channel (before input routing and
TRIM) and adds the hardware outputs on top of the main output. The web rig
worklet has a second input (the raw `getUserMedia` source) and a second,
16-channel output, both connected only while a hardware relay is placed. The
plugin refuses `setRelayHardware` and the UI hides the entries.
`check-channel-modes.mjs` guards the code constants. Not done: the "browser
reports fewer channels than the device" hint, and a faked multichannel e2e.

- **Desktop** (`apps/desktop/src/audio.cpp`, `bridge.cpp`): pass every opened
  device channel as aux in/out (already deinterleaved up to 16); mix `aux_out`
  into the device buffer after the main pair. Expose device channel counts to
  the UI (already partly there for Settings > Audio). Extend `apps/desktop/tests`.
- **Web** (`useAudioEngine.ts`, `RigWorkletNode.ts`, the worklet): when any
  hardware relay is placed, open the input with the device's full channel count
  (`discrete`), feed the raw channels to the worklet as a second input, and give
  the worklet an N-channel output with `destination.channelCount = N`,
  `explicit` + `discrete` (as `hardwareCapture.ts` does). Without hardware
  relays the graph stays exactly as today.
- Select options come from `buildInputChannelOptions`/output equivalents,
  filtered to channels the device really exposes, with D8 conflicts disabled.
  Hidden entirely when the device has 2 or fewer channels, and in the plugin.
- Browser caveats (Safari/Firefox capping at 2 channels, `getUserMedia`
  downmix, processing flags) go in `docs/known-issues.md`; show a hint in the
  select when the browser reports fewer channels than the device has.
- `check-channel-modes.mjs` extended to the hardware codes.
- e2e (Playwright) for the option list with a faked multi-channel device where
  feasible; manual test notes otherwise.

### Phase 5 - Outboard ergonomics

As built:

- **Latency ping** lives in the core, not the capture UI:
  `openaxe_relay_ping_start(out, in)` plays `GenerateProbeTone` at -12 dBFS
  out of one interface output while recording an input through
  `openaxe_process_io`, and `openaxe_relay_ping_poll` measures the round trip
  with `AnalyzeCapturePair` (fails below 0.3 correlation). Hardware Sends and
  Returns are silent while it runs. A hardware Return's panel has "Measure
  latency" (with a "Ping from" select when several Sends are on the
  interface) and keeps the result as the UI-only `relayLatencyMs` param.
  Desktop and web; the plugin refuses it.
- **Safety:** a core relay mute (`relayMuted`, saved) silences the output
  while the IN meter keeps reading. Picking a new interface input mutes the
  Return until the user presses Unmute; reading a bus unmutes it.
- **Levels:** relays show the existing block I/O trims as one knob - a
  Send's "Level" (output trim, also what the interface gets) and a Return's
  "Trim" (input trim, also applied to the interface input). The IN/OUT meters
  were already there.
- **Delay compensation:** "Align dry" on a hardware Return sets
  `relayCompensationMs` to the measured round trip. The core gives each block
  an output latency (the slowest input's latency, plus a hardware Return's
  compensation), accumulated in topological order. Every cable into a block
  gets a delay line covering the gap to its slowest input, so a Mixer's dry
  input lines up with the outboard one. Limitation: a Return's latency doesn't
  include whatever latency its Send's own input path already has, since the
  graph doesn't link a hardware Send to its Return.

- **Latency ping** on a hardware Return: reuse the capture alignment code
  (`apps/web/src/capture/AlignmentPanel.tsx`) to measure round-trip and show it
  on the block.
- Optional **delay compensation** so a parallel dry path stays aligned with the
  outboard path (Mixer use case).
- **Safety**: a hardware Return starts muted until the user confirms, reusing
  the feedback-guard pattern from #422; level meters on both relays; a Send
  level and a Return trim knob.

## 4. Risks

- **Feedback loops** through outboard gear (Send out -> Return in -> same Send).
  Internal cycles are already broken by `TestSendReturnCycleIsBrokenNotDeadlocked`;
  a hardware loop is a physical feedback path the engine cannot see, hence the
  muted-by-default Return and meters.
- **Browser multi-channel support** is uneven; the web feature may be
  Chromium-only in practice. Desktop is the reliable target.
- **Routing on param write**: making `source`/`dest` Tier-2 must not stall the
  audio thread; follow the suspend/stage path the other topology changes use.

## 5. Verification per phase

- Core: `ctest --test-dir packages/core/build --output-on-failure`.
- Drift guards: `gen-param-schema.mjs --check`, `check-wasm-exports.mjs`,
  `check-channel-modes.mjs`.
- Web: `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test:run`,
  `pnpm test:e2e`.
- Desktop/plugin: their CTest suites (`apps/desktop/build`, `packages/vst3/build`).
- Manual: a 4-in/4-out interface, Send -> Out 3, Out 3 cabled to a pedal,
  pedal -> In 3, Return <- In 3, audible and metered.
