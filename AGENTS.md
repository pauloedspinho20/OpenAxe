# AGENTS.md

Orientation for an agent (or a new contributor) working in this repo. Read
this first; it points at the deeper docs rather than duplicating them.

## What this is

A guitar/bass amp + cab + effects suite built on [Neural Amp
Modeler](https://github.com/sdatkinson/NeuralAmpModelerCore), shipping as a
web app today, with a native desktop app also live and VST3/mobile planned.
One C++ engine (`packages/core`), four front ends. See
[ARCHITECTURE.md](./ARCHITECTURE.md) for the actual layering rule (what must
live in `packages/core` vs. what a front end is allowed to own) and the
per-target status table — read that before adding logic to a front end that
a second front end would have to reimplement.

## Package map

pnpm + Turborepo workspace (`apps/*`, `packages/*`):

| Package           | What it owns                                                                                                                                                                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`   | The C++20 DSP/graph engine — the single source of truth for signal routing, params, model/IR loading. Its own CMake/CTest build, separate from the JS toolchain (see below).                                                                                                                                                      |
| `apps/web`        | The live product: Vite + React SPA, AudioWorklet + WASM (built from `packages/core`, committed under `apps/web/public/wasm-core/`).                                                                                                                                                                                               |
| `apps/desktop`    | Native shell (C++ + `webview.h` + miniaudio) reusing `apps/web`'s built UI, calling `packages/core` directly (no WASM, no FFI).                                                                                                                                                                                                   |
| `packages/ui`     | Shared React component/design-system library, consumed by `apps/web` and the desktop webview. Has its own Vitest config (`packages/ui/vite.config.ts`).                                                                                                                                                                           |
| `apps/landing`    | Marketing site & docs (Astro + Starlight, static), deployed to Cloudflare Pages by the release; `apps/landing/scripts/capture-screenshots.mjs` and the dev Media Studio manage its screenshots and videos.                                                                                                                        |
| `packages/vst3`   | VST3 / CLAP / AU + standalone plugin (iPlug2 + `packages/core`, `WHOLE_ARCHIVE`), beta (issue #16). Same React UI in a webview, bridged over loopback HTTP + `window.openAxe`.                                                                                                                                                    |
| `packages/shared` | C++ shared by the desktop app and the plugin: the on-disk store (`app_storage`) and its bridge, the OS keychain (`secure_storage`), the monitor tap and the UI URL rules. Also the audio layer and `window.openAxe` bridge for shells that own a device (desktop, planned mobile; see its README). Built by their CMake projects. |
| `apps/android`    | Android app, in development: Kotlin `Activity` + WebView over `packages/core` and `packages/shared` through JNI (Gradle, see its README). Epic [#17](https://github.com/pauloedspinho20/OpenAxe/issues/17), phases #559–#565.                                                                                                     |
| `apps/ios`        | Placeholder (README and icons) for a WKWebView shell, after Android. Issue [#208](https://github.com/pauloedspinho20/OpenAxe/issues/208).                                                                                                                                                                                         |

## Verification commands

Run at the repo root; Turborepo fans a script out to every workspace package
that defines it — adding a `"test"`/`"test:run"` script to a new package is
all the wiring needed for it to be picked up automatically.

- `pnpm lint` — oxlint
- `pnpm format:check` — Prettier (`pnpm format` to fix)
- `pnpm build` — typecheck + production build for the **web app + `packages/ui`
  only**. `@openaxe/desktop` is deliberately excluded (its build shells out to a
  full native CMake/webview compile) — use `pnpm build:desktop` /
  `pnpm build:all` for that.
- `pnpm test:run` — Vitest, one-shot, across every package that defines it
  (currently `apps/web`, `packages/ui` and `apps/landing`)
- `pnpm test:e2e` — Playwright, against a real browser + the actual Vite dev
  server; use for anything needing a real `AudioContext` (jsdom can't provide
  one), not as a substitute for unit tests
- `pnpm --filter @openaxe/web bench:rigs` — 50 prompts through the AI Rig Builder's
  real model, scored (`apps/web/src/ai/README.md`). By hand, before and after a change to its
  prompt, repairs or model; needs Google Chrome and a GPU, so CI doesn't run it
- `pnpm build-storybook` — static Storybook build, scans `packages/ui`'s stories

`packages/core`, `apps/desktop` and `packages/vst3` are **not** part of the pnpm/Turborepo
graph for building/testing — they're plain CMake/CTest:

```bash
cmake -S packages/core -B packages/core/build -DOPENAXE_BUILD_TESTS=ON -DCMAKE_BUILD_TYPE=Debug
cmake --build packages/core/build
ctest --test-dir packages/core/build --output-on-failure
(cd apps/android && ./gradlew :app:assembleDebug)   # debug APK; needs `pnpm build` first and the tools in apps/android/README.md
bash scripts/android-core-test.sh   # same suite on an Android device over adb (issue #559); --build-only, --bench

cmake -S apps/desktop -B apps/desktop/build -DOPENAXE_DESKTOP_BUILD_TESTS=ON
cmake --build apps/desktop/build
ctest --test-dir apps/desktop/build --output-on-failure   # audio_io, bridge, bridge_stage, latency, teardown_race, http_server, midi_input

cmake -S packages/shared -B packages/shared/build   # the shared bridge without a webview (issue #560)
cmake --build packages/shared/build
ctest --test-dir packages/shared/build --output-on-failure

cmake -S packages/vst3 -B packages/vst3/build -DCMAKE_BUILD_TYPE=Release
cmake --build packages/vst3/build
ctest --test-dir packages/vst3/build --output-on-failure   # smoke, latency, suspend, realtime_safety, editor + validators (pluginval, auval, VST3 validator, clap-validator — skip if tool/bundle absent)
# ThreadSanitizer over the concurrent suspend stress (issue #130):
cmake -S packages/vst3 -B packages/vst3/build -DOPENAXE_VST3_ENABLE_TSAN=ON -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build packages/vst3/build && ctest --test-dir packages/vst3/build --output-on-failure
# RealtimeSanitizer (Clang 18+, optional):
cmake -S packages/vst3 -B packages/vst3/build -DOPENAXE_VST3_ENABLE_RTSAN=ON
```

`VSCode tasks` (`.vscode/tasks.json`) mirror all of the above — use **Run Task** (`⇧⌘B` / `Ctrl+Shift+B`) for one-click **VST: Configure / Build / Test / Full check**, **VST: Standalone**, **VST: Install bundle**, **VST: Generate design tokens** and **VST: TSan/RTSan/Validators**. The same tasks also appear for **C++**, **Desktop**, **Landing** (**Landing: Dev server / Build / Preview / Fetch releases / Media audit / Capture screenshots**), **Web: Dev server (Media Studio)** and **Full check** flows.

`packages/core`'s WASM build is a separate, manual step
(`bash scripts/build-core-wasm.sh`, needs the Emscripten SDK on `PATH`) that
overwrites the checked-in `apps/web/public/wasm-core/{js,wasm}` artifacts —
run it and confirm the diff (or lack of one) whenever you change
`packages/core`'s public ABI (`include/openaxe/api.h`) or add a symbol the
web app calls (see `scripts/check-wasm-exports.mjs`, which catches the latter
in CI without needing a rebuild).

**CI/CD runs entirely on GitHub Actions** (`.github/workflows/`; see `docs/ci-github-actions.md`). `ci.yml` is the merge gate — drift guards, lint, format, typecheck, build, unit, e2e and the `packages/core` C++ suite. `desktop.yml` and `plugin.yml` build the native shell and the plugin on macOS, Windows and Linux. A push to `main` runs `auto-release.yml` (bump `VERSION` + `CHANGELOG`, commit + tag `vX.Y.Z`, back-merge `main → dev`), and the tag drives `release.yml` → Cloudflare R2 + `manifest.json` + landing, mirrored onto the GitHub Release.

This replaces the self-hosted Woodpecker split from issues #427/#441: that existed because Actions minutes were billed on a private repo at macOS ×10, and standard runners are free and unmetered on public repos. Every workflow now runs the full 3-OS matrix on every event — the `full-ci` label and the Linux-only PR legs are gone.

## Drift-guard scripts

Several values are duplicated across languages by design (WASM/native ABI,
web/core param schemas) and are checked, not hand-verified — run these
directly if you touch anything they might affect, don't just trust that CI
will catch it:

- `node scripts/gen-param-schema.mjs --check` — the files generated from
  `packages/core/param_schema.json` (C++ param tables, the web's
  `generatedParamRanges.ts`; issue #51) are current, plus
  the plugin automation-slot layout `packages/vst3/generated/automation_param_map.h`
  (`--target=automation-map`; issue #121)
- `node scripts/check-grid-dims.mjs` — grid row/col constants, TS vs. C++ (issue #61)
- `node scripts/check-channel-modes.mjs` — channel-routing mode strings + 16-channel cap + capture send-mask table, TS vs. desktop C++
- `node scripts/check-wasm-exports.mjs` — every `_openaxe_*` symbol the web
  app calls is actually in `packages/core/CMakeLists.txt`'s
  `EXPORTED_FUNCTIONS` (issue #70)
- `node scripts/check-bridge-methods.mjs` — every `window.openAxe.*` method
  the app calls is in the shared table desktop binds
  (`packages/shared/bridge/methods.cpp`) and named in the plugin's
  `bridge_polyfill.cpp`; a missing name there silently falls back to
  browser storage
- `node scripts/sync-landing-docs.mjs --check` — `apps/landing/src/generated/tours.json`
  from `apps/web/src/onboarding/tourCatalog.ts` (the landing test `tourDocs.test.ts`
  then fails if a tour has no docs page, #676), and the developer guide's copies
  of this file, `ARCHITECTURE.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`,
  `docs/{ci-github-actions,known-issues,capture-training,synth-guide}.md` and the
  core, desktop, plugin and VISUALS READMEs in `apps/landing/src/content/docs/dev/`
  (#677). Editing any of those means re-running it and committing the copy
- `node scripts/check-page-meta.mjs [landing|web]` — run after `pnpm build`:
  every built page has one title, description, canonical and sharing image, and
  the canonical, `og:url` and sitemap agree on its address (issue #770). It has
  no fix mode. The web app's tags are written by hand in `apps/web/index.html`
- `node scripts/sync-version.mjs --check` — every `package.json`'s
  `"version"` matches the root `VERSION` file (issue #54)
- `node packages/ui/scripts/generate-tokens.mjs --check` — `packages/ui/tokens/design-tokens.json` → `packages/ui/tokens/{colors,spacing,typography,shadows}.css` and optionally `packages/vst3/generated/tokens.h` (`--target=cpp`; issue #131)
- `node scripts/check-accent-usage.mjs` — prevents `--accent` inside pressed/selected CSS selectors and `--led-hot`/`--state-danger` on non-danger `:hover` rules in `packages/ui` (issue #520)
- `node scripts/sync-licenses.mjs --check` — `licenses/` matches the dependencies' own license files. That directory is redistributed inside every binary (GPLv3 §4 plus the permissive deps' own notice requirements), so a dependency bump must not change a license silently. See `THIRD_PARTY_NOTICES.md`.

- `pnpm check:unused` — files and dependencies nothing uses, found by
  [knip](https://knip.dev). It has no fix mode: delete the leftover, or if it is reached some
  way knip can't see, add it to `knip.jsonc` with the reason. `pnpm check:unused:exports` also
  lists unused exports; that is a report to read, and never fails

Each has a `--fix`/write mode (`sync-version.mjs`'s is the no-flag default,
not `--fix`); a fix still requires re-running the relevant build (wasm
rebuild, CMake reconfigure, etc.) to take effect.

## Logo and icons

`node scripts/gen-brand-icons.mjs` owns the logo and wordmark geometry: it writes the SVGs in
`brand/`, every favicon/PWA/desktop/iOS/Android icon, and
the `logoGeometry.ts` / `wordmarkGeometry.ts` modules in `packages/ui`. `LogoKnob` takes the
axe's shape, angle, size and badge styling (`BADGE_SHADING`, `BADGE_GRADIENT`) from
`logoGeometry.ts`, so it has no logo design of its own. Favicons (`favicon.svg`/`.ico`, 16/32 px PNGs) are the cap alone; pages that show the logo use `logo.svg`. Every output is cropped to its drawn artwork, except the full-bleed tiles, macOS (Apple's grid) and the Android adaptive layers (sized to the 66 dp safe circle). Change the script and re-run it; never
edit the outputs.

## Screenshots, videos & landing media

Landing and docs screenshots are tracked in `apps/landing/src/data/mediaManifest.json` (validated by `apps/landing/src/lib/mediaManifest.test.ts`). **Update them whenever you make a visible UI change in `apps/web` or `packages/ui`, add a new effect/dialog/view, or add a user-facing docs/landing page.**

- **Check coverage**: `pnpm --filter @openaxe/landing media:audit` (runs `apps/landing/scripts/scan-media-spots.mjs`) reports missing manifest shots, existing videos, and unillustrated docs pages.
- **Automated capture (Playwright + `sharp`)**: `pnpm --filter @openaxe/landing capture:screenshots` captures both full pages and cropped components/modals (`[data-tour]` / dialog locators) into `apps/landing/src/assets/screenshots/*.webp`, and the app at Mac, iPad and iPhone sizes into `src/assets/devices/`, framed as `device-*.webp` (`--group=devices`; `build:mockups` reframes them without a new capture). Use `--only=<id1,id2>`, `--group=rig|effects|docs|media|visuals|capture|devices`, `--missing`, or `--dry-run` to avoid recapturing everything. Add new shots to `mediaManifest.json` and `capture-screenshots.mjs` when adding a new effect or doc page.
- **Sharing cards**: the landing build draws one per page (`apps/landing/src/lib/og.ts`). A new page outside the docs, blog and features needs an entry in `src/lib/ogCards.ts`. See them all at `/og-preview` on the landing dev server.
- **Local dev-only In-App Media Studio (`pnpm dev`)**: press `Alt+Shift+M`, click the bottom-right **MEDIA** pill, or open `apps/web` with `?media-studio=1` (tree-shaken out of all production/desktop/plugin builds). Use it to:
  - Target the full viewport, an active dialog, a `[data-tour]` component, or click-pick any DOM element (with adjustable padding).
  - Capture a **screenshot** or record a **video** (WebM/MP4, muted or with live audio) directly from live GPU-composited pixels.
  - Replace an existing manifest spot (with Before/After preview) or save & insert into an unillustrated docs page via Vite dev middleware (`apps/web/src/dev/mediaStudioPlugin.ts`).
- **Embedding videos**: recorded videos are written to `apps/landing/public/media/` and rendered in Astro/MDX pages with `apps/landing/src/components/DemoVideo.astro` (wrapped in `ScreenshotFrame`, respecting `prefers-reduced-motion`).

## Env vars

| Var                          | Where                                                        | Purpose                                                                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_PUBLISHABLE_KEY`       | `apps/web/src/tone3000/config.ts`                            | Tone3000 API client key, build-time (Vite `import.meta.env`).                                                                                                                                                                      |
| `VITE_LANDING_URL`           | `apps/web/src/config/landing.ts`                             | Landing/site URL for in-app download links + the update-check manifest. Optional; defaults to `https://openaxe-site.pages.dev`.                                                                                                    |
| `OPENAXE_SKIP_VISION_MODELS` | `scripts/fetch-mediapipe-models.mjs`                         | `=1` builds the web app without downloading the camera-tracking models (~17 MB, cached after the first build). That build's camera control tracks nothing.                                                                         |
| `OPENAXE_UI_URL`             | `apps/desktop/src/main.cpp`                                  | Points the desktop webview at a dev server (`pnpm dev:desktop:attach`) instead of the bundled UI. Only loopback `http(s)` origins are accepted (issue #71) — anything else is refused and logged.                                  |
| `OPENAXE_DESKTOP_DEBUG`      | `apps/desktop/src/debug_log.cpp`                             | `=1` enables the webview inspector and verbose logging on desktop.                                                                                                                                                                 |
| `OPENAXE_UI_DIR`             | `apps/desktop/src/main.cpp`, `packages/vst3/src/ui_root.cpp` | Serve the UI from this folder (e.g. a fresh `apps/web/dist`) instead of the bundled one.                                                                                                                                           |
| `OPENAXE_DATA_DIR`           | `packages/shared/src/app_storage.cpp`                        | Overrides where the desktop app and plugin keep the shared on-disk store (tests, a clean profile).                                                                                                                                 |
| `OPENAXE_EXPORT_DIR`         | `packages/shared/src/loop_files.cpp`                         | Where the desktop app and plugin put exported loops, instead of `Music/OpenAxe` in the user's folder.                                                                                                                              |
| `OPENAXE_DESKTOP_LOG`        | `apps/desktop/src/debug_log.cpp`                             | Path of the desktop log file, instead of the default next to the executable.                                                                                                                                                       |
| `OPENAXE_NAM_CLI`            | `packages/shared/bridge/bridge.cpp`                          | Path to `nam-full` for CAPTURE's local Python trainer; otherwise it's looked up on `PATH` and in the usual pip/conda/pyenv/Homebrew dirs.                                                                                          |
| `CLOUDFLARE_API_TOKEN`       | `scripts/release-local.sh`                                   | Cloudflare Pages deploy token (`Account → Cloudflare Pages → Edit`) for the landing step of a hand-run release. Read from the env or a gitignored `.env` at the repo root; in CI it is the GitHub Actions secret of the same name. |

## Key decisions worth knowing before you edit

- **The app has six top-level views (RIG, THEORY, TABS, PLAYER, VISUALS, CAPTURE)** registered in
  `apps/web/src/appViews.ts`. THEORY, TABS, and PLAYER share the media workspace
  in `apps/web/src/media/` (`mediaViews.ts`, `MediaCenter.tsx`); THEORY
  (`media/theory/`, see its README) generates AlphaTex that the tabs engine plays. VISUALS
  lives in `apps/web/src/visuals/`, where a new scene is one folder under
  `scenes/` plus a line in `registry.ts` (see `visuals/README.md`). Scenes
  are three.js TSL, so check the "three.js TSL / WebGPU" section of
  `docs/known-issues.md` before writing shader code, and verify a scene in a
  real browser: shader errors only show up at compile time there.
  CAPTURE lives in `apps/web/src/capture/` (WAV pair or hardware re-amp,
  alignment, a WebGPU/CPU WaveNet trainer in `trainer/`, export); its
  analysis is core's `openaxe_capture_*`. Read
  [docs/capture-training.md](./docs/capture-training.md) first: the CPU
  trainer is the reference the WGSL kernels mirror, and WebGPU changes need
  a training run in a real browser (jsdom has no WebGPU).
- **Third-party bugs and workarounds are documented** in
  [docs/known-issues.md](./docs/known-issues.md) (alphaTab, browsers, WASM in
  AudioWorklets, tooling). Read it before removing anything that looks like
  an unnecessary workaround, and add an entry when you work around a new one.
- **Product vs. Neural Amp Modeler naming (`openaxe_*` vs. `NamAmp`)** — only product-prefix compounds were renamed in #311 (`openaxe_*`/`OpenAxe*`/`OPENAXE_*`, plus `OPENAXE_SECURE_STORAGE_USE_PLAIN_FILE`/`OPENAXE_DESKTOP_ENABLE_TSAN`). Genuine Neural Amp Modeler names keep their spelling: `NamAmp`, `NamLoadError`, `NamAmpNode`, `NamModelInfo`, `NAM_MODEL_KINDS`, `NAM_CORE_DIR`/`NAM_CORE_SOURCES_*`, `NAM_SAMPLE_FLOAT`, `nam_amp.{h,cpp}`, `nam_amp_test`, `NamModelBlockKind`, `.nam`, `third_party/nam-core`, etc. — use anchored patterns (`openaxe_`, `OPENAXE_`, `OpenAxe`, `openAxe`), never bare `nam`. The WASM artifacts are still baked and require an atomic `api.h` + `EXPORTED_FUNCTIONS` + `check-wasm-exports` + rebuild for any future ABI rename.
- **Persisted names are now `openaxe` (with migration)** — IndexedDB `openaxe`, localStorage `openaxe:*`, desktop keychain service `OpenAxe`, and on-disk `openaxe` dir. First launch after #311 copies any existing `nam-web-studio` data into the new names (IndexedDB store-by-store copy with verified counts then delete old DB; localStorage copy-on-read; keychain/disk copy-then-delete). Migration is idempotent, copy-then-delete, and falls back to the old name on failure so no user data is orphaned if interrupted.
- **One C++ engine, four shells** (see ARCHITECTURE.md) — if you're adding
  behavior a second front end would need too (routing rules, param
  semantics, model/IR handling), it belongs in `packages/core`, not a front
  end. The desktop bridge (`packages/shared/bridge/bridge.cpp`) and the web
  worklet are both thin translation layers over the same `extern "C"` ABI
  (`packages/core/include/openaxe/api.h`) — they should stay thin.
- **No backend, no accounts** — the web app runs entirely client-side
  (IndexedDB persistence, WASM DSP); Tone3000 is the one exception (a
  network service with no audio meaning — a model-library client, not
  infrastructure this app depends on to function).
- **Desktop is C++ + `webview.h` + miniaudio, not Electron** — the
  React UI runs in a native system webview in the same process as the audio
  engine; miniaudio replaced JUCE (itself adopted after RtAudio's CoreAudio
  backend had a reproducible crash bridging independently-clocked duplex
  devices - issue #374; see `apps/desktop/CMakeLists.txt`'s comment on the
  migration).
- **`strict-peer-dependencies=true`** (`.npmrc`) — a real unmet peer fails
  `pnpm install` outright rather than warning. If a routine dependency bump
  suddenly fails install with an unrelated-looking peer error, it's likely a
  pre-existing unmet peer elsewhere in the tree that a fresh resolution just
  surfaced, not something wrong with your change — check `pnpm-lock.yaml`'s
  current pin for the named peer before assuming your change broke it, and
  consider a `pnpm.overrides` pin (see the current `@astrojs/mdx` override in root
  `package.json` for precedent) rather than loosening the strict setting.
- **Root `VERSION` file is the one version source of truth** — every
  `package.json` and both `apps/desktop`'s and `packages/core`'s CMake
  `project()` version read it; see
  [CONTRIBUTING.md#releasing-desktop--plugin](./CONTRIBUTING.md#releasing-desktop--plugin)
  for the tag-and-release flow.
- **Never use the Unicode ellipsis character (`…`, U+2026)** in UI copy, component labels, buttons, menu items, statuses, tooltips, or code. Write direct labels without trailing ellipses (for example `Downloading`, `MIDI Learn`, `Listening`, `Open MIDI Mappings`, `Export Video`).
- **Releases run end to end on GitHub Actions.** A push to `main` runs
  `auto-release.yml` (bump + `CHANGELOG` + commit `chore(release): X.Y.Z` +
  tag `vX.Y.Z`, then back-merge into `dev`); the tag drives `release.yml` →
  3-OS build → Cloudflare R2 → `sha256sums.txt` + `manifest.json` → landing
  deploy, with the artifacts mirrored onto the GitHub Release. `dev → main` is
  merged with a **merge commit** (keeps ancestry); `feat → dev` stays squash.
  To cut a release by hand — Actions degraded, or reproducing a failing leg —
  run `bash scripts/release-local.sh release`. See
  [CONTRIBUTING.md#branching](./CONTRIBUTING.md#branching) and
  [docs/ci-github-actions.md](./docs/ci-github-actions.md).
