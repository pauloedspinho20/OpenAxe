# Third-Party Notices

OpenAxe is licensed [GPLv3](./LICENSE). It links, vendors or bundles the components
below, each under its own license. The combined work is distributed as GPLv3;
the permissive components remain under their original terms, and those terms
require their notices to be **distributed with the binaries** — see
[`licenses/`](./licenses/), which packaging copies into every artifact.

> Adding a vendored source? Add a row here, add it to `scripts/sync-licenses.mjs`,
> run that script, and note the project/license/version in a comment near the port
> and in your PR description — see [`CONTRIBUTING.md`](./CONTRIBUTING.md#licensing-rules-for-contributed-code).

## Compiled into the C++ engine

| Component                     | Path                                                         | License     | Upstream                                                 |
| ----------------------------- | ------------------------------------------------------------ | ----------- | -------------------------------------------------------- |
| NeuralAmpModelerCore          | `packages/core/third_party/nam-core` (submodule)             | MIT         | https://github.com/sdatkinson/NeuralAmpModelerCore       |
| AudioDSPTools                 | via NeuralAmpModelerCore `Dependencies/`                     | MIT⁵        | https://github.com/sdatkinson/AudioDSPTools              |
| Eigen                         | via NeuralAmpModelerCore `Dependencies/eigen`                | MPL-2.0¹    | https://eigen.tuxfamily.org                              |
| nlohmann/json                 | via NeuralAmpModelerCore, and CMake `FetchContent` `v3.11.3` | MIT         | https://github.com/nlohmann/json                         |
| DSPark                        | `packages/core/third_party/dspark` (submodule)               | MIT         | https://github.com/CristianMoresi/DSPark                 |
| Signalsmith Stretch           | `packages/core/third_party/signalsmith-stretch` (submodule)  | MIT         | https://github.com/Signalsmith-Audio/signalsmith-stretch |
| Signalsmith Linear            | `packages/core/third_party/signalsmith-linear` (submodule)   | MIT         | https://github.com/Signalsmith-Audio/linear              |
| TinySoundFont                 | `packages/core/third_party/tinysoundfont`                    | MIT         | https://github.com/schellingb/TinySoundFont              |
| music-synthesizer-for-android | tables and curves in `packages/core/src/dsp/fm_synth.cpp`    | Apache-2.0⁶ | https://github.com/google/music-synthesizer-for-android  |

¹ Eigen is _primarily_ MPL-2.0; some files are BSD, Apache or MINPACK-licensed.
Its own `COPYING.README` is reproduced at the top of `licenses/Eigen.txt`. All
are GPL-compatible, and Eigen ships unmodified.

⁵ The engine compiles AudioDSPTools' header-only `ResamplingContainer` /
`LanczosResampler` (NamAmp's sample-rate converter). Those two files are
modified from iPlug2 and WDL and carry iPlug2's zlib-style notice in their
headers, so every binary, not only the plugin, ships `licenses/iPlug2.txt`.
They ship unmodified.

⁶ The FM Synth's voices are our own code. The envelope, velocity, key-scaling,
pitch and LFO tables it uses to match a DX7 are Google's measurements, adapted
from that project, as the comment next to them says. Every binary ships
`licenses/music-synthesizer-for-android.txt`.

## Desktop shell

| Component                     | Source                                        | License                    | Upstream                                            |
| ----------------------------- | --------------------------------------------- | -------------------------- | --------------------------------------------------- |
| miniaudio `0.11.25`           | `packages/shared/audio/third_party/miniaudio` | Public domain **or** MIT-0 | https://github.com/mackron/miniaudio                |
| webview `0.12.0`              | CMake `FetchContent`                          | MIT                        | https://github.com/webview/webview                  |
| portable-file-dialogs `0.1.0` | CMake `FetchContent`                          | WTFPL                      | https://github.com/samhocevar/portable-file-dialogs |
| libremidi `v5.4.3`            | CMake `FetchContent`                          | BSD-2-Clause + MIT         | https://github.com/celtera/libremidi                |

## Android app

Not released yet. The first APK we ship must include these notices (issue #565).

| Component                                                       | Source                        | License    | Upstream                             |
| --------------------------------------------------------------- | ----------------------------- | ---------- | ------------------------------------ |
| AndroidX Core `1.17.0`, WebKit `1.15.0` and what they depend on | Gradle                        | Apache-2.0 | https://github.com/androidx/androidx |
| Kotlin standard library                                         | Gradle                        | Apache-2.0 | https://github.com/JetBrains/kotlin  |
| Gradle wrapper `9.9.4` (build only)                             | `apps/android/gradle/wrapper` | Apache-2.0 | https://github.com/gradle/gradle     |

## Plugin (VST3 / CLAP / AU)

| Component             | Source                         | License                                     | Upstream                           |
| --------------------- | ------------------------------ | ------------------------------------------- | ---------------------------------- |
| iPlug2                | CMake `FetchContent` `1527935` | **zlib-style** (_not_ MIT)³                 | https://github.com/iPlug2/iPlug2   |
| iPlug2 WebView extras | within iPlug2                  | MIT — notice must be kept on redistribution | https://github.com/iPlug2/iPlug2   |
| VST3 SDK              | fetched via iPlug2             | **GPLv3 or proprietary** (dual)⁴            | Steinberg                          |
| CLAP SDK              | fetched via iPlug2             | MIT                                         | https://github.com/free-audio/clap |
| AU SDK                | fetched via iPlug2 (macOS)     | Apple SDK terms                             | Apple                              |
| AAX SDK               | **not used** — see issue #137  | Proprietary, NDA, no GPL arm                | Avid                               |

³ iPlug2's `LICENSE.txt` is a zlib/libpng-style grant, not MIT. It is
GPL-compatible, but it requires that the origin not be misrepresented, that
altered sources be marked as such, and that the notice not be removed. Earlier
revisions of this file and of `README.md` said "MIT" — that was wrong.

⁴ The GPLv3 arm applies cleanly to OpenAxe and needs no agreement with
Steinberg (see issue #125). Distributing a VST3 product nonetheless engages
Steinberg's **VST trademark** terms and developer registration, which are
separate from the copyright license.

## Web bundle

The React app's npm production dependencies ship inside the desktop app and the
plugin editor as well as on the web. The full summary and texts are generated
into [`licenses/npm-packages.txt`](./licenses/npm-packages.txt); the headline
components are React, Vite, Zustand and the Tone3000 client (all MIT). The
VISUALS view renders with [three.js](https://threejs.org) (`three`, MIT). The
Player view's 3D vinyl turntable renderer is ported from
[rauchg/vinyl](https://github.com/rauchg/vinyl) by Guillermo Rauch (MIT,
[`licenses/vinyl.txt`](./licenses/vinyl.txt)).

The Media Center's tab viewer/editor uses [alphaTab](https://alphatab.net)
(`@coderline/alphatab`, **MPL-2.0**, file-level copyleft and GPLv3-compatible;
shipped unmodified). Its Vite plugin copies two assets into the build, each
under its own license: the **Bravura** music font (SIL OFL 1.1,
[`licenses/Bravura-OFL.txt`](./licenses/Bravura-OFL.txt)) and the **Sonivox**
General MIDI SoundFont used to synthesize tab playback (Apache-2.0,
[`licenses/Sonivox-SoundFont.txt`](./licenses/Sonivox-SoundFont.txt)).

The capture trainer ships NAM's standardized loudness input,
`apps/web/public/nam-trainer/loudness_input.wav`, taken unmodified from
[neural-amp-modeler](https://github.com/sdatkinson/neural-amp-modeler) v0.13.0
(MIT, [`licenses/NeuralAmpModeler-trainer.txt`](./licenses/NeuralAmpModeler-trainer.txt)),
so a trained capture's `loudness`/`gain` metadata is computed as NAM computes it.

Camera control (issue #663) uses [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe)
(`@mediapipe/tasks-vision`, **Apache-2.0**) and its self-hosted WASM runtime and
hand/face/pose models (Apache-2.0), loaded on demand only when the user starts the camera.

The AI Rig Builder (issue #798) uses [WebLLM](https://github.com/mlc-ai/web-llm)
(`@mlc-ai/web-llm`, **Apache-2.0**), loaded lazily in a Web Worker only when the
user opens the builder. Quantized Qwen3 1.7B model weights (**Apache-2.0**)
are never bundled in the app or installers; they are downloaded on demand from
Hugging Face only after the user starts a generation and cached locally in browser
storage.

## Platform notes

- **GPLv3 and the Apple App Store are incompatible.** Apple's terms impose
  installation and usage restrictions GPLv3 forbids, and the FSF has enforced
  this. `apps/ios` is on the roadmap (issue #17); shipping there would require
  relicensing, which the project's DCO-not-CLA choice makes materially harder
  once contributors accumulate. Worth settling early.
- OpenAxe does not currently add `SPDX-License-Identifier` headers to its own
  sources. If that changes, GPL-derived files should carry
  `SPDX-License-Identifier: GPL-3.0-only`, matching `CITATION.cff`.
