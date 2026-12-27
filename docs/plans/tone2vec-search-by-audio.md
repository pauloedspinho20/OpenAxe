# Plan: Tone2Vec — Search by Audio and Related Tones

Status: proposal. Nothing here is implemented. Written 2026-12-27 against v0.25.0, from the code on
`feat/mobile-rig-app` and TONE3000's [Search by Audio announcement](https://www.tone3000.com/blog/search-by-audio-tone2vec)
and API documentation. Tracked in [#797](https://github.com/pauloedspinho20/OpenAxe/issues/797).

Goal: let users drop an audio clip (or pick a model already in their rig) to find the closest matching
NAM A2 captures on TONE3000 via Tone2Vec embeddings, and load them straight into an OpenAxe block.

## 1. Summary & Recommendation

TONE3000's **Tone2Vec** model maps a 2–60 second isolated guitar/bass clip into a 128-dimensional
L2-normalized vector (`tone2vec-128-v1`) that separates gear tone from performance, then runs
cosine nearest-neighbor search across their NAM A2 catalog. The entire pipeline is exposed over the
TONE3000 REST API using the OAuth2 + PKCE session OpenAxe already maintains.

Because TONE3000 is a network catalog with no audio-path meaning (`ARCHITECTURE.md`), this lives
entirely in `apps/web` — zero `packages/core` DSP changes, and all four shells (web, desktop,
VST3/CLAP/AU plugin, and Android) get it automatically through the shared React UI.

Phased rollout:

1. **Phase 0 — API & CSP verification spike.** Confirm exact request/response schemas, CORS on
   pre-signed `PUT` uploads, OAuth scopes, rate limits, and `connect-src` origins against the live
   TONE3000 API.
2. **Phase 1 — API client & 24-bit/48 kHz mono WAV prep.** Add typed Tone2Vec endpoints to
   `apps/web/src/tone3000/client.ts` and a client-side audio prep pipeline reusing
   `apps/web/src/capture/wavCodec.ts`.
3. **Phase 2 — Search by Audio in `Tone3000Browser`.** File picker / drag-and-drop + trim window
   (2–60 s) + audio preview + similarity-ranked results in the existing catalog dialog.
4. **Phase 3 — Related Tones in `NamModelDetails`.** Show Tone2Vec nearest neighbors for any
   TONE3000 A2 capture (in the catalog or loaded in a rig block).
5. **Phase 4 — OpenAxe-native sources & docs.** Follow-up integrations with saved Looper clips,
   CAPTURE wet/DI pairs (using the optional `di` embedding input), optional live mic/interface
   snippet capture, plus landing docs and screenshots.

## 2. What exists today

- **OAuth2 + PKCE client (`apps/web/src/tone3000/client.ts`, `authStore.ts`, `config.ts`).**
  Already handles Bearer token refresh, 401 retry, popup OAuth on web, fixed-port bounce listener on
  desktop, and OS keychain refresh-token persistence. All `apiFetch()` calls target `T3K_API`
  (`https://www.tone3000.com`).
- **Catalog UI (`apps/web/src/components/Tone3000Browser/Tone3000Browser.tsx`).**
  Opened per block (`target: { blockId, slot, gear }`) or in preview mode (`previewGear`). Already
  filters to `architecture: 2` and `gears: [activeGear]`, handles lazy connect prompts
  (`needsConnect`), quick download/load, and mobile fullscreen presentation.
- **Model details (`apps/web/src/components/grid/NamModelDetails/NamModelDetails.tsx`).**
  Displays metadata, model variants, and download/load actions for both catalog tones and cached
  library entries (`Tone3000LibraryEntry` stores `tone.id` and `model.id` + `architecture_version`).
- **Audio decoding & resampling (`apps/web/src/capture/wavCodec.ts`).**
  Already has `decodeWavFile()` (mono downmix, 8/16/24/32-bit PCM + float) and `resampleMono()`
  (Lanczos-8 matching `packages/core/src/dsp/wav.cpp`). Currently only encodes 32-bit float WAV
  (`encodeWavF32`); 24-bit PCM encoding needs to be added.
- **CSP (`apps/web/index.html`).**
  `connect-src` currently allows `https://www.tone3000.com`, `https://api.tone3000.com`,
  `https://assets.tone3000.com`, and `https://files.tone3000.com`.

## 3. TONE3000 Tone2Vec API surface

Four endpoints power the integration (all Bearer-authenticated via `apiFetch`, except the
pre-signed storage `PUT`):

| Step | Endpoint | Purpose |
| ---- | -------- | ------- |
| 1 | `POST /api/v1/uploads` | Request a pre-signed upload URL (`{ kind: 'audio', filename, size_bytes }`) → `{ upload_id, url, headers }`. URL valid 1 h; `upload_id` single-use, valid 24 h. |
| 2 | `PUT <upload.url>` | Upload raw mono, 48 kHz, 24-bit PCM WAV bytes (2–60 s) with `upload.headers` (no Bearer header). |
| 3 | `POST /api/v1/embeddings` | Convert `upload_id` (plus optional `di` upload) into a 128-float L2-normalized vector (`tone2vec-128-v1`). |
| 4 | `POST /api/v1/models/similar` | Nearest-neighbor cosine search from a 128-float vector (with optional gear/tag/make/creator filters). |
| 5 | `GET /api/v1/models/{id}/embedding` | Fetch the precomputed 128-float vector for an existing NAM A2 model (returns 404 if non-A2, pending hourly sweep, or high-ESR skipped). |

## 4. Key decisions & constraints

### D1. NAM A2 only (exclude Cab IRs)
Tone2Vec embeddings only exist for **NAM A2** models (`amp`, `amp-cab`, `pedal`, `outboard`,
`space`). When `Tone3000Browser` is opened for a `cab` IR slot (`slot === 'ir'`), hide the Search
by Audio trigger (or show it disabled with a short explanation) so users never upload audio into an
empty search.

### D2. Client-side transcoding to mono 48 kHz 24-bit PCM WAV
Users will drop MP3, M4A, OGG, FLAC, or stereo 44.1 kHz WAV files, not pre-formatted 48 kHz 24-bit
mono WAVs. Preparing the file in the browser keeps the UX frictionless:

1. Decode with `AudioContext.decodeAudioData` (broad codec support) with `decodeWavFile` fallback
   when no `AudioContext` is running (e.g. browse-only before PowerGate).
2. Downmix to mono (average channels).
3. Enforce duration bounds: reject clips `< 2 s` with a clear message; for clips `> 60 s` (or any
   clip the user wants to focus on), offer a compact waveform range selector (defaulting to a
   15–30 s slice or the first 30 s, capped at 60 s).
4. Resample to 48,000 Hz using `resampleMono` (Lanczos-8).
5. Encode as 24-bit little-endian PCM WAV (`encodeWavPcm24`). Max payload at 60 s is ~8.64 MB
   (`60 * 48000 * 3 + 44` bytes).

Run resampling/encoding off the main thread (or in chunked microtasks if a worker is overkill for
≤ 60 s) and show stage progress: **Preparing audio → Uploading → Analyzing tone → Searching**.

### D3. CSP and CORS for pre-signed uploads
The pre-signed `PUT` in Step 2 targets an object-storage URL returned by `/api/v1/uploads`. If its
origin is not already in `apps/web/index.html`'s `connect-src` (currently `www/api/assets/files.tone3000.com`),
the browser and webviews will silently block the `PUT`. Phase 0 must inspect a real upload URL and
update `connect-src` (and its explanatory comment) before Phase 1 merges.

### D4. Similarity score presentation
Per TONE3000's documentation, cosine similarity ranges from `-1` to `1` (random pairs ~`0.15`,
nearest neighbor ~`0.85`, `> 0.90` matches the same gear ~95% of the time). Display a clear,
honest match readout (e.g., `92% match` or qualitative tier badge alongside raw score tooltip)
rather than an opaque decimal.

### D5. Caching & rate limits
TONE3000 enforces a 100 req/min rate limit, and embedding generation is compute-heavy on their end:
- Cache the computed 128-float vector in memory (keyed by file hash + trim `[startSec, endSec]`) so
  changing gear/catalog filters re-runs only `POST /api/v1/models/similar` without re-uploading or
  re-embedding.
- Cache `GET /api/v1/models/{id}/embedding` results per session in a small LRU map; cache 404s too
  so reopening `NamModelDetails` on an A1/pending model doesn't re-hit the endpoint.
- Respect `AbortController` on dialog close or new search so stale responses never overwrite state.

### D6. Privacy & offline behavior
- Make it explicit in the UI before upload that the selected audio snippet is sent to TONE3000 for
  tone analysis (consistent with OpenAxe's privacy-first, no-hidden-uploads posture in `docs/your-data.md`).
- When offline (`!navigator.onLine`) or not connected, reuse the existing `needsConnect` / offline
  state in `Tone3000Browser` and silently omit Related Tones in `NamModelDetails`.

## 5. Phased implementation plan

### Phase 0 — API & CSP spike (0.5 day)
- Verify against live TONE3000 API / `tone-3000/api` reference:
  - Exact request body for `POST /api/v1/embeddings` (`{ audio: { upload_id }, di?: { upload_id } }` vs `{ upload_id }`).
  - Exact request filters and response shape for `POST /api/v1/models/similar` (whether results return `Tone3000Model` + nested `Tone` or `tone_id` requiring a follow-up lookup, pagination/limit params, `gears`/`makes`/`tags`/`creators` filter names).
  - Exact origin + CORS headers on the pre-signed `PUT` URL from `POST /api/v1/uploads`.
  - Whether existing OAuth scopes cover `uploads`, `embeddings`, and `models/similar`, or if new scopes are required.
- Update `apps/web/index.html` CSP `connect-src` if a new storage origin is needed.

### Phase 1 — Client & audio preparation (1–2 days)
- `apps/web/src/tone3000/types.ts`:
  - Add `UploadRequest`, `UploadResponse`, `EmbeddingResponse`, `SimilarModelsRequest`, `SimilarModelResult`, `SimilarModelsResponse`.
- `apps/web/src/tone3000/client.ts`:
  - `apiCreateUpload(params)` (`POST /api/v1/uploads`)
  - `uploadAudioBlob(url, headers, blob, signal?)` (direct `PUT`, no Bearer header)
  - `apiCreateEmbedding(uploadId, options?)` (`POST /api/v1/embeddings`)
  - `apiGetModelEmbedding(modelId)` (`GET /api/v1/models/{id}/embedding`, returning `number[] | null` on 404)
  - `apiFindSimilarModels(params)` (`POST /api/v1/models/similar`)
  - Helper `embedAudioBlob(blob, filename, options?)` composing upload + embed with progress callbacks.
- `apps/web/src/capture/wavCodec.ts` (or shared `apps/web/src/audio/wavCodec.ts`):
  - Add `encodeWavPcm24(samples: Float32Array, sampleRate: number): Blob` with proper clamping (`[-1, 1]`) and 24-bit signed little-endian packing.
- `apps/web/src/tone3000/audioPrep.ts`:
  - `decodeAudioToMono(file: File, context?: AudioContext | null): Promise<{ samples: Float32Array; sampleRate: number }>`
  - `prepareTone2VecWav(samples: Float32Array, sampleRate: number, trim?: { startSec: number; endSec: number }): { blob: Blob; durationSec: number }`
  - Enforce 2–60 s limits and 48 kHz resampling.
- Unit tests:
  - `apps/web/src/tone3000/client.test.ts`: cover all new endpoints, 404 handling on model embedding, 401 retry, and pre-signed PUT error handling.
  - `apps/web/src/tone3000/audioPrep.test.ts` & `wavCodec.test.ts`: round-trip `encodeWavPcm24` → `decodeWavFile`, mono downmix, 44.1 kHz → 48 kHz resampling, duration bounds (< 2 s error, > 60 s clamp/trim).

### Phase 2 — Search by Audio UI in `Tone3000Browser` (2–3 days)
- Add a **"Search by Audio"** button next to the search input in `Tone3000Browser.tsx` (visible when `scope === 'browse'` and `slot === 'model'`).
- Create `apps/web/src/components/Tone3000Browser/AudioSearchPanel.tsx` (+ CSS module):
  - Drag-and-drop / file picker (`accept="audio/*,.wav,.mp3,.flac,.m4a,.ogg"`).
  - Compact waveform preview with draggable start/end handles (constrained to 2–60 s, highlighting the selected window) and play/pause audition button.
  - Clear tips ("Isolated guitar or bass, 2–30 s works best") and privacy note ("Uploaded to TONE3000 to compute tone match").
  - Progress state (`Preparing → Uploading → Analyzing → Searching`) with Cancel button (`AbortController`).
  - Active audio-search banner above results (file name + trim range + "Change clip" / "Clear") so users can tweak gear/filter state without re-uploading.
- Render similarity results using the existing card/list views in `Tone3000Browser`, adding a similarity match badge (e.g. `91% MATCH`) on each card.
- Ensure keyboard accessibility and mobile fullscreen layout (`useIsMobile()`).
- Tests: `Tone3000Browser.test.tsx` + `AudioSearchPanel.test.tsx` (mocked API, auth-required flow, invalid/too-short file error, cancel mid-upload, result load into block).

### Phase 3 — Related Tones in `NamModelDetails` (1–2 days)
- In `apps/web/src/components/grid/NamModelDetails/NamModelDetails.tsx`:
  - When `tone` is present, online, connected, and has an A2 model (`architecture_version === '2'`), add a **"Related Tones"** section below the model files list.
  - Fetch `apiGetModelEmbedding(modelId)` → `apiFindSimilarModels({ embedding, gears: [tone.gear], limit: 8 })`, filtering out `tone.id`.
  - Render compact tone cards with thumbnail, title, creator, match %, and click-to-open-details (or quick-load when cached).
  - Gracefully hide the section when offline, disconnected, non-A2, or when `/embedding` returns 404 (freshly uploaded / unsupported model).
- Tests: `NamModelDetails.test.tsx` covering related tones render, 404 graceful hide, and offline no-op.

### Phase 4 — OpenAxe-native audio sources, docs & media (2–3 days, optional follow-up)
- **From Looper:** Add a **"Find similar tone"** action on saved loops (`apps/web/src/looper/loopLibrary.ts`) that opens `Tone3000Browser` pre-seeded with the loop's audio in Search by Audio mode.
- **From CAPTURE:** In `apps/web/src/capture/AuditionSavePanel.tsx`, add **"Find similar on TONE3000"** using the recorded wet file (and optionally passing the dry DI track to `POST /api/v1/embeddings`'s `di` field for higher accuracy).
- **Live snippet recorder (optional):** Allow recording a 5–15 s clip directly inside `AudioSearchPanel` from the active input/mic to match a physical amp in the room.
- **Docs & onboarding:**
  - Update `apps/landing/src/content/docs/amps-and-cabs/tone3000.md` and `apps/landing/src/content/docs/your-data.md` (mentioning explicit audio-clip upload to TONE3000 when using Search by Audio).
  - Update `apps/web/src/onboarding/tourSteps.ts` (`tone3000` tour) and `apps/landing/src/data/mediaManifest.json` + screenshots.

## 6. Verification & acceptance criteria

- `pnpm lint`, `pnpm format:check`, `pnpm build`, and `pnpm test:run` pass.
- `encodeWavPcm24` output decodes cleanly with `decodeWavFile` at 48,000 Hz mono 24-bit PCM within 1 LSB.
- Dropping a 44.1 kHz stereo MP3/WAV into Search by Audio transcodes to 48 kHz mono 24-bit WAV, uploads via pre-signed `PUT`, computes the 128-d embedding, and renders ranked NAM A2 results that download and load into the active Amp/Pedal/Outboard block.
- Changing filters after an audio search reuses the cached embedding without re-uploading.
- Opening `NamModelDetails` on an A2 Tone3000 capture shows Related Tones; non-A2 / 404 / offline states degrade silently with no error banner.
- Works in Web, Desktop webview, and VST3/CLAP/AU editor webview without CSP violations.

## 7. Out of scope

- Running Tone2Vec inference locally / offline (the model weights are proprietary to TONE3000 and hosted behind their API).
- Cab IR similarity search (TONE3000 Tone2Vec only indexes NAM A2 models).
- Uploading/publishing new captures to TONE3000 from OpenAxe (separate workflow).
