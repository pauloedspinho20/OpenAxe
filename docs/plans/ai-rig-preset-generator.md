# Plan: In-Browser WebGPU AI Rig Preset Generator

Status: proposal. Nothing here is implemented. Written 2026-12-27 against v0.25.0, from the code on
`feat/mobile-rig-app`. Tracked in [#798](https://github.com/pauloedspinho20/OpenAxe/issues/798).

Goal: let users describe a guitar/bass rig and its scenes in plain text — e.g.
_"Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2"_ — and generate a
complete, playable OpenAxe preset (signal chain, effect parameters, matched NAM/IR captures, and
scenes) using a **free, 100% client-side WebGPU LLM** with no API keys, accounts, or cloud inference.

## 1. Summary & Recommendation

Generating a rig preset from natural language is an offline authoring workflow with no real-time DSP
meaning (`ARCHITECTURE.md`). It lives entirely in `apps/web` — zero `packages/core` changes — and
produces a standard OpenAxe `Preset` (`apps/web/src/presets/types.ts`) applied through the existing
`applyPreset()` and `savePreset()` pipeline.

The core architectural choice is a **two-stage pipeline** rather than asking a small local LLM to
emit raw 400-line `Preset` JSON:

1. **Constrained LLM → compact `RigBlueprint` JSON.** A small quantized WebGPU model (1.5B–3B,
   Apache-2.0) running in a Web Worker outputs a small, schema-constrained blueprint (similar to
   `FactoryRig` in `apps/web/src/factory/factoryRigs.ts`): named blocks, natural-language asset
   queries (`"Peavey 5150"`, `"Ibanez TS9 Tube Screamer"`), key effect params, and up to 8 scenes.
2. **Deterministic TypeScript compiler → valid `Preset`.** Pure, unit-tested code resolves asset
   queries against the user's local library, `FACTORY_PACK`, and (optionally) TONE3000; orders the
   signal chain; lays out grid coordinates (`4 × 10`) and cables (`IN → … → OUT`); clamps and
   validates every parameter against `generatedParamRanges.ts` and `paramSchema.ts`; and expands
   the 8-scene structure.

Phased rollout:

1. **Phase 0 — WebGPU runtime, model & CSP spike.** Benchmark `@mlc-ai/web-llm` (and optionally
   Chrome's built-in `LanguageModel` API) in a throwaway worker against 15 representative rig
   prompts; measure download size, VRAM, tok/s, JSON schema reliability, audio-playback coexistence,
   and CSP origins.
2. **Phase 1 — `RigBlueprint` schema, compiler & asset resolver (no AI dependency).** Build and
   thoroughly unit-test `blueprintToPreset.ts` and `assetResolver.ts` so every rig invariant
   (layout, cables, param clamping, 8 scenes, channels, missing-asset placeholders) is guaranteed
   deterministically.
3. **Phase 2 — WebGPU AI engine & worker (`RigAiBackend`).** Lazy-loaded WebLLM worker with
   XGrammar JSON-schema enforcement, download progress/cancel, idle VRAM unload, storage cleanup,
   and optional zero-download Chrome Built-in AI adapter.
4. **Phase 3 — AI Rig Builder UI & iterative refinement.** Modal accessible from `PresetManager` /
   `PresetBar` with prompt input, example chips, interactive signal-chain + scene preview,
   matched/missing capture picker (local library + optional one-click TONE3000 search), follow-up
   refinement prompt, and **Apply / Save as New Preset** actions.
5. **Phase 4 — Docs, settings & polish.** Model cache management in Settings, landing docs +
   screenshots, `THIRD_PARTY_NOTICES.md` updates, and E2E tests with a mocked backend.

## 2. What exists today

- **Preset & scene model (`apps/web/src/presets/types.ts`, `scenes.ts`, `channels.ts`, `presetIO.ts`).**
  A `Preset` holds `blocks: PresetBlockData[]`, `edges: PresetEdgeData[]`, `scenes` (8 `PresetScene`
  entries with per-block `bypass`, `params`, and `channel` A–D), and `hasChannels: true`.
  `applyPreset()` (`apps/web/src/presets/apply.ts`) already supports gapless staged switching and
  returns `missingAssets: MissingAsset[]` gracefully when a referenced model/IR isn't cached locally.
- **Declarative rig builder precedent (`apps/web/src/factory/factoryRigs.ts`).**
  `FactoryRig` already models multi-scene rigs declaratively (`blocks` + `scenes: { name, on,
channels, params, level }`) and compiles them into full `Preset` objects.
- **Parameter source of truth (`apps/web/src/effects/generatedParamRanges.ts`, `paramSchema.ts`).**
  Every built-in effect (`noise-gate`, `compressor`, `eq`, `chorus`, `flanger`, `phaser`, `tremolo`,
  `delay`, `reverb`, `ring-mod`, `filter`, `pitch-shifter`, `granular-delay`, `rotary`, `synth`,
  `looper`) has machine-readable min/max ranges, defaults, and valid enum values generated from
  `packages/core/param_schema.json`.
- **Grid & routing rules (`apps/web/src/engine/gridConfig.ts`, `graphValidation.ts`).**
  `4 × 10` grid with `IN` / `OUT` rails and validation kept in lock-step with
  `packages/core`'s `graph_validation.cpp`.
- **Local NAM/IR library & TONE3000 (`apps/web/src/tone3000/library.ts`, `client.ts`, `factory/factoryPack.ts`).**
  `Tone3000Library.list()` returns every cached model/IR with `name`, `toneTitle`, `kind`, and full
  `tone` metadata (`gear`, `makes`, `tags`, `description`). `FACTORY_PACK` already curates iconic
  models including _Full Rig Peavey 5150 + Mesa 4x12_, _EVH 5150iii_, _Ibanez TS9 Tube Screamer_,
  _Boss SD-1_, _Marshall JCM800_, _Fender Super Reverb_, _Deluxe Reverb_, _VOX AC30_, and _V30 4x12_
  IRs.
- **Existing WebGPU usage (`apps/web/src/capture/trainer/webgpuTrainer.ts`, `apps/web/src/visuals/`).**
  The app already uses WebGPU in CAPTURE and VISUALS, so VRAM coexistence must be designed in from
  day one.
- **CSP (`apps/web/index.html`).**
  `connect-src` already permits `https://huggingface.co`, `https://*.hf.co`, and
  `https://raw.githubusercontent.com`; `script-src` permits `'wasm-unsafe-eval'`; `worker-src` is
  `'self'`.

## 3. Key decisions & constraints

### D1. Two-stage architecture: LLM emits `RigBlueprint`, TypeScript compiles `Preset`

Small local LLMs (1.5B–3B) hallucinate grid coordinates, cable IDs, and internal parameter keys when
asked to emit raw `Preset` JSON directly. Keeping the LLM surface tiny and strict eliminates almost
all structural failures:

```ts
export interface BlueprintBlock {
  /** Short unique slug referenced by scenes, e.g. "gate", "ts", "amp", "delay". */
  id: string
  /** Built-in EffectKind or NAM/IR Gear ('amp' | 'amp-cab' | 'pedal' | 'cab' | 'outboard' | 'space'). */
  kind: BlockKind
  /** For NAM/IR blocks only: natural-language gear description, e.g. "Peavey 5150" or "Ibanez TS9". */
  assetQuery?: string
  /** Optional named channels (A–D) when scenes switch between different amp/pedal/cab models. */
  channelQueries?: Partial<Record<'A' | 'B' | 'C' | 'D', string>>
  /** Optional effect parameter overrides (clamped & validated by compiler). */
  params?: Record<string, number | string | boolean>
}

export interface BlueprintScene {
  name: string
  /** Block IDs active (un-bypassed) in this scene. */
  on: string[]
  /** Optional scene output boost/cut in dB (-12 to +12). */
  levelDb?: number
  /** Optional per-block channel switches ('A' | 'B' | 'C' | 'D'). */
  channels?: Record<string, 'A' | 'B' | 'C' | 'D'>
  /** Optional per-block param overrides for this scene. */
  params?: Record<string, Record<string, number | string | boolean>>
}

export interface RigBlueprint {
  name: string
  tags?: string[]
  /** Optional short explanation shown in the preview UI. */
  notes?: string
  blocks: BlueprintBlock[]
  /** 1 to 8 scenes. */
  scenes: BlueprintScene[]
}
```

For the example prompt _"Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for
scene 2"_, the model produces ~200 tokens of valid JSON, and `blueprintToPreset.ts` deterministically
places `pedal` → `amp-cab` → `delay` → `reverb`, wires `IN → … → OUT`, resolves the Peavey 5150 and
Tube Screamer captures, sets Scene 1 (`on: ['ts', 'amp']`) and Scene 2 (`on: ['ts', 'amp', 'delay',
'reverb']`), and fills scenes 3–8 cleanly.

### D2. Runtime & model selection (free, local, permissive licenses only)

- **Primary backend: `@mlc-ai/web-llm`** (Apache-2.0) running in a dedicated Web Worker, imported
  dynamically (`import()`) so zero bytes are added to the main bundle when unused. Chosen over
  Transformers.js for first-class WebGPU shader compilation and XGrammar JSON-schema constrained
  decoding (`response_format: { type: 'json_object', schema }`).
- **Zero-download fast path (optional):** Detect Chrome's Built-in AI (`LanguageModel` / Prompt API)
  and expose it as a `0 MB` backend option when present, behind the same `RigAiBackend` interface.
- **Model tiers (all Apache-2.0 / MIT weights, downloaded on-demand and cached in browser Cache/IDB):**
  - _Compact (~1.0 GB, default):_ `Qwen2.5-1.5B-Instruct-q4f16_1-MLC` (or best 1.5B–2B MLC model
    validated in Phase 0).
  - _Quality (removed 2026-12-29: its license is non-commercial, not Apache-2.0):_ `Qwen2.5-3B-Instruct-q4f16_1-MLC` for users with ≥ 6 GB VRAM who
    want richer genre/gear knowledge and multi-scene reasoning.
- **Never bundle weights** in the web build or native installers. Show exact download size, license,
  and cache status before the first download, and provide a one-click **Delete cached model** button.

### D3. Asset resolution (NAM captures & Cab IRs)

OpenAxe does not ship built-in Peavey 5150 or Tube Screamer DSP models — amps, cabs, and overdrive
pedals are `.nam` captures and `.wav` IRs. `assetResolver.ts` resolves each `assetQuery` in three
tiers:

1. **Local library (`Tone3000Library.list()`):** Token/fuzzy match against `name`, `toneTitle`,
   `tone.makes`, and `tone.tags`, filtered by compatible `gear` (`amp` / `amp-cab` interchangeable
   when no separate `cab` is requested; if an `amp` without cab is matched, automatically pair a
   matching local `cab` IR or flag a cab slot).
2. **Factory Pack (`FACTORY_PACK.models`):** If a curated starter model matches and isn't downloaded
   yet, mark it as resolvable via Factory Pack download.
3. **Optional TONE3000 catalog search (opt-in, when connected & online):** Offer a **"Search
   TONE3000 for missing captures"** action in the preview modal calling `apiSearchTones()` so the
   user can preview creator/license attribution and download matching captures with one click. Never
   auto-download captures without explicit user confirmation.
4. **Offline fallback:** Unresolved blocks are still placed in the rig with an empty slot and clear
   _"Select capture"_ indicator so the preset is immediately editable.

### D4. Audio-thread safety & WebGPU VRAM coexistence

- Inference runs strictly in a Web Worker — never on the main UI thread or AudioWorklet.
- Terminate/unload the WebLLM engine after an idle timeout (e.g. 2 minutes after dialog close) and
  provide an explicit unload action so GPU memory is immediately reclaimed for `VISUALS` (three.js
  WebGPU) and `CAPTURE` (WebGPU WaveNet trainer).
- If `CAPTURE` training is actively running on WebGPU, warn and block concurrent LLM inference to
  prevent `GPUDevice` OOM / device-lost errors.

### D5. Cross-shell & hardware capability gating

- Gate on `typeof navigator !== 'undefined' && 'gpu' in navigator` plus a lightweight
  `navigator.gpu.requestAdapter()` check (and optional `LanguageModel` check).
- Web (Chrome, Edge, Safari with WebGPU, Firefox with WebGPU) gets full support.
- Desktop / VST3 / Android webviews get it automatically wherever the host webview exposes WebGPU,
  and degrade cleanly with an explanatory empty state (no crash, no broken button) where WebGPU is
  unavailable.

### D6. CSP & privacy

- Verify all URLs fetched by `@mlc-ai/web-llm` in Phase 0 (model weights from `huggingface.co` /
  `*.hf.co`, precompiled `.wasm` model libs from `raw.githubusercontent.com` — both already allowed
  in `apps/web/index.html`). If any additional origin is needed, either self-host the small WASM
  shim or document and add it to `connect-src` with justification.
- Prompts never leave the user's device unless the user explicitly clicks **Search TONE3000** for
  unresolved gear queries. Document this in `apps/landing/src/content/docs/your-data.md`.

## 4. Phased Implementation Plan

### Phase 0 — Runtime, model & CSP spike (throwaway branch, S)

- Stand up a minimal Web Worker running `@mlc-ai/web-llm` with XGrammar JSON schema enforcement.
- Test 15 diverse prompts (single-scene clean, multi-scene high-gain like the 5150 + TS + delay/reverb
  example, bass rig, ambient stereo/parallel rig, amp-channel switching, follow-up refinement edits).
- Measure: first-download size, warm-cache load time, tokens/sec, peak VRAM, JSON parse + schema
  pass rate across 1.5B vs 3B models, and live audio playback stability during generation.
- Audit network requests against `apps/web/index.html` CSP and check WebGPU behavior in macOS
  desktop `WKWebView` / Windows `WebView2`.
- **Exit criterion:** ≥ 90% valid `RigBlueprint` pass rate on the 15-prompt benchmark, ≤ 10 s
  generation time on integrated GPU, zero audio glitches, and confirmed CSP compatibility.

### Phase 1 — `RigBlueprint` schema, compiler & asset resolver (M)

New module directory: `apps/web/src/ai/`

- `blueprint.ts`: `RigBlueprint` TypeScript types + JSON Schema definition (shared between LLM
  constrained decoding and runtime validation).
- `catalogPrompt.ts`: Builds a compact, grounded system prompt dynamically from OpenAxe's actual
  `BlockKind` list, key enum values (`delay.model`, `reverb.reverbAlgorithm`, `filter.mode`), and a
  concise summary of the user's local library titles (capped to top N / matched tags so context stays
  small and fast).
- `assetResolver.ts`: Fuzzy/token matching against `Tone3000Library`, `FACTORY_PACK`, and optional
  TONE3000 search; handles `amp` vs `amp-cab` + automatic `cab` pairing when needed.
- `blueprintToPreset.ts`:
  - Canonical signal-chain ordering + `4 × 10` grid placement (row wrapping if >10 blocks).
  - Cable generation (`IN_RAIL` → blocks → `OUT_RAIL`) validated with `graphValidation.ts`.
  - Parameter clamping/validation via `generatedParamRanges.ts` and `paramSchema.ts`.
  - 8-scene & A–D channel expansion (`createScenes`, `hasChannels: true`).
  - Final round-trip validation via `presetFromJson` invariants.
- **Unit tests:** `blueprintToPreset.test.ts`, `assetResolver.test.ts`, `catalogPrompt.test.ts`
  covering the 5150/TS/delay/reverb prompt, out-of-range params, hallucinated block kinds/params,
  > 10-block rigs, missing assets, and multi-channel amps.

### Phase 2 — WebGPU AI backend & worker (M)

- `apps/web/src/ai/backend.ts`: `RigAiBackend` interface (`checkAvailability`, `loadModel`,
  `generateBlueprint`, `refineBlueprint`, `unload`, `clearCache`).
- `apps/web/src/ai/webllmWorker.ts` & `webllmBackend.ts`: Lazy-loaded `@mlc-ai/web-llm` worker with
  streaming progress callbacks, `AbortController` cancel, XGrammar JSON schema constraint, retry
  with repair prompt on rare schema mismatch, and idle VRAM unload timer.
- `apps/web/src/ai/builtinAiBackend.ts` (optional): Adapter for Chrome's `LanguageModel` API when
  available.
- `apps/web/src/ai/aiStore.ts`: Zustand store tracking capability, selected model tier, download
  progress, cached status, and active generation state.
- **Tests:** Mocked worker tests for lifecycle, cancellation, retry/fallback, and idle unload.

### Phase 3 — AI Rig Builder UI & preset workflow (M)

- `apps/web/src/components/presets/AiRigDialog/AiRigDialog.tsx` (using `@openaxe/ui` primitives and
  design tokens):
  - Entry point button in `PresetManager` / `PresetBar` (e.g. **"AI Builder"**).
  - First-run model setup card (capability badge, model tier selector, exact size, license, download
    progress bar + cancel).
  - Prompt textarea + curated example prompt chips.
  - **Interactive Preview:**
    - Generated preset name, notes, and horizontal signal-chain preview.
    - Scene tabs (Scene 1..N) highlighting active/bypassed blocks and level boosts per scene.
    - Capture resolution badges per `amp`/`amp-cab`/`pedal`/`cab` block: green **Matched (Local)**,
      amber **Factory Pack**, or **Unmatched** with inline local picker / optional **Search TONE3000**
      button.
  - **Iterative Refine:** Follow-up text input (_"add a noise gate before the amp and make scene 2
    +3 dB louder"_) that passes the current `RigBlueprint` + user instruction back to the model.
  - **Actions:** **Apply to Rig** (non-destructive, warns if current preset has unsaved edits) and
    **Save as New Preset**.
- Responsive layout for desktop and mobile fullscreen dialog.

### Phase 4 — Settings, docs, media & verification (S)

- Add **Local AI Model** management row in Settings (cached size, model tier switch, **Delete
  cached model**).
- Update `THIRD_PARTY_NOTICES.md` and run `node scripts/sync-licenses.mjs --check`.
- Document the feature and its privacy/offline properties in `apps/landing/src/content/docs/` and
  `apps/landing/src/content/docs/your-data.md`, and capture screenshots per
  `apps/landing/src/data/mediaManifest.json`.
- Add Playwright E2E test with a stubbed `RigAiBackend` verifying prompt → preview → scene toggle →
  apply to live rig.

## 5. Verification Checklist

- `pnpm lint`
- `pnpm format:check`
- `pnpm build` (confirm `@mlc-ai/web-llm` is code-split into a separate async chunk, not in the
  initial entry chunk)
- `pnpm test:run`
- `pnpm test:e2e` (mocked AI backend E2E flow)
- Manual real-browser WebGPU verification: generate _"Peavey 5150 with a tubescreamer for scene 1,
  and a delay and reverb for scene 2"_, confirm Scene 1 & Scene 2 switch cleanly with zero audio
  dropouts, confirm offline reload works from cache, and confirm VRAM is released after idle unload.

## 6. Out of Scope (for initial release)

- Cloud/paid LLM APIs or user-supplied API keys (keeps OpenAxe 100% free, account-free, and
  private; could be a separate opt-in follow-up if ever requested).
- Automatic downloading of TONE3000 captures without user confirmation.
- Generating custom `.nam` weights or `.wav` IRs (AI selects/matches existing captures; training
  stays in CAPTURE).
- Complex parallel split/mixer topologies in v1 (start with clean serial chains + multi-scene
  bypass/channel/param switching; parallel wet/dry routing can be added in a follow-up once serial
  generation is rock-solid).
