<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./brand/openaxe-lockup-on-dark.svg" />
    <img src="./brand/openaxe-lockup-on-light.svg" width="360" alt="OpenAxe" />
  </picture>
</h1>

A free, open-source guitar and bass rig built on [Neural Amp Modeler](https://github.com/sdatkinson/NeuralAmpModelerCore). Play through neural amp captures, cabs and effects in your browser, on your desktop or in your DAW.

[![CI](https://github.com/pauloedspinho20/OpenAxe/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/pauloedspinho20/OpenAxe/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/pauloedspinho20/OpenAxe)](https://github.com/pauloedspinho20/OpenAxe/releases/latest)
[![License: GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](./LICENSE)

**[Play in the browser](https://openaxe.pages.dev)** · [Download](https://openaxe-site.pages.dev/download) · [User guide](https://openaxe-site.pages.dev/docs/getting-started) · [Discussions](https://github.com/pauloedspinho20/OpenAxe/discussions)

![The OpenAxe rig: amp, cab and effect blocks cabled together on a grid](./apps/landing/src/assets/screenshots/hero-rig.webp)

## What it does

- **Rig:** cable amps, cabs, pedals and 15 effects on a grid, plus mono, poly and FM synths you can play from a guitar and a looper. Load any `.nam` capture or cab IR, or browse [TONE3000](https://www.tone3000.com) in the app.
- **Theory, Tabs and Player:** scales, chords and ear training, a Guitar Pro tab editor, and backing tracks you can slow down and loop.
- **Visuals:** 25 scenes that react to your playing.
- **Capture:** train a `.nam` model of your own gear, on your own computer.

No account and no paid tier. Your rigs and recordings stay on your device.

## Platforms

| Platform                            | Status                                     |
| ----------------------------------- | ------------------------------------------ |
| Web (Chrome, Edge, Firefox, Safari) | Live                                       |
| Desktop (macOS, Windows, Linux)     | Live                                       |
| VST3 / CLAP / AU plugin             | Beta: macOS and Windows; Linux from source |
| Android                             | Early version                              |
| iOS                                 | Planned                                    |

Theory, Tabs and Player are not in the plugin. The macOS app isn't notarized yet, so [allow it on first launch](https://openaxe-site.pages.dev/docs/getting-started/desktop#macos).

## Development

You need Node.js 22+ and pnpm 10 for the web app. The native apps also need CMake and a C++20 compiler.

```bash
git clone https://github.com/pauloedspinho20/OpenAxe.git
cd OpenAxe
node scripts/setup.mjs --web-only
pnpm dev
```

Drop `--web-only` to set up the C++ engine and desktop app too. One C++ engine, [`packages/core`](./packages/core), drives every platform, and they share one React UI.

- [Developer guide](./docs/developer-guide.md): setup, project structure and commands
- [Architecture](./ARCHITECTURE.md): what belongs in the engine and what belongs in an app

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) first: PRs go to `dev`, and commits need a sign-off (`git commit -s`). Report security problems [privately](./SECURITY.md).

## License

[GPLv3](./LICENSE). Third-party code and licenses are listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
