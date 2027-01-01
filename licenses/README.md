# Third-party license texts

OpenAxe ships under [GPLv3](../LICENSE). That does **not** dissolve the terms of
the permissive code it links: MIT, BSD, zlib, WTFPL and MPL-2.0 all require
their copyright notice and permission text to travel **with the distribution** —
inside the `.dmg`/`.deb`/`.zip` and the plugin bundles, not merely as a link in
a repository file.

This directory is that payload. Packaging copies it into every artifact, and
`THIRD_PARTY_NOTICES.md` is the human-readable index of what is here and why.

## Contents

| File                                | Component                                         | License                                                                                       |
| ----------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `NeuralAmpModelerCore.txt`          | NAM inference engine                              | MIT                                                                                           |
| `AudioDSPTools.txt`                 | via NeuralAmpModelerCore                          | MIT                                                                                           |
| `Eigen.txt`                         | via NeuralAmpModelerCore                          | MPL-2.0 (plus BSD/Apache/MINPACK files — see its own `COPYING.README`, reproduced at the top) |
| `DSPark.txt`                        | effects DSP                                       | MIT                                                                                           |
| `music-synthesizer-for-android.txt` | measured tables in the FM Synth                   | Apache-2.0                                                                                    |
| `miniaudio.txt`                     | desktop audio I/O                                 | Public domain _or_ MIT-0 (your choice)                                                        |
| `webview.txt`                       | desktop + plugin webview                          | MIT                                                                                           |
| `nlohmann-json.txt`                 | JSON                                              | MIT                                                                                           |
| `portable-file-dialogs.txt`         | native file picker                                | WTFPL                                                                                         |
| `libremidi.txt`                     | desktop MIDI input                                | BSD-2-Clause, plus MIT (its RtMidi-derived parts) and BSD-2-Clause (ModernMidi)               |
| `iPlug2.txt`                        | plugin framework                                  | **zlib-style**, not MIT                                                                       |
| `iPlug2-WebView.txt`                | `IWebViewControl` extras                          | MIT — upstream requires the notice be kept in any redistribution                              |
| `npm-packages.txt`                  | every npm production dependency of the web bundle | mixed — summary + full texts                                                                  |
| `NeuralAmpModeler-trainer.txt`      | NAM trainer's loudness input (web capture)        | MIT                                                                                           |

The web bundle ships **inside** the desktop app and the plugin editor, so
`npm-packages.txt` is redistributed in those binaries too, not only on the web.

## Fetched at build time, not vendored here

These are pulled by CMake `FetchContent` when the plugin is built, so their
texts are not in this repository. They land in the build tree and must be
included when a plugin artifact is distributed:

- **VST3 SDK** (Steinberg) — dual-licensed **GPLv3 or proprietary**. The GPLv3
  arm is what applies to OpenAxe and needs no agreement with Steinberg, but
  distributing a VST3 product still engages Steinberg's **VST trademark**
  terms and developer registration. See issue #125.
- **CLAP SDK** — MIT.
- **AU SDK** (Apple) — Apple's own SDK terms, macOS only.
- **AAX SDK** (Avid) — proprietary and NDA-covered, with no GPL arm.
  **Not used**; deferred in issue #137.

## Regenerating

```bash
node scripts/sync-licenses.mjs          # refresh from submodules + build trees
node scripts/sync-licenses.mjs --check  # CI drift guard
```

Texts are read verbatim from the dependency's own license file — never from an
SPDX string. Sources that have not been checked out or built are **skipped**,
not failed, so a CI leg that never configures the plugin still passes
`--check`. A full refresh therefore needs initialized submodules plus a
configured desktop **and** plugin build.
