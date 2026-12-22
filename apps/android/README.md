# apps/android

Placeholder — no code lives here yet.

Planned as a fifth shell around `packages/core`, built like the desktop app
(epic #17):

- **UI:** one Kotlin Activity with a WebView serving the bundled `apps/web/dist`
  through `WebViewAssetLoader`. A polyfill maps `window.openAxe.*` to a thin JNI
  bridge that passes strings only.
- **Audio:** miniaudio in C++ (AAudio, falling back to OpenSL ES). The audio
  thread never touches JNI or the JVM.
- **Shared code:** the bridge and audio layer are extracted from `apps/desktop`
  into `packages/shared`, not copied.

| Order | Issue | Work                                                   |
| ----- | ----- | ------------------------------------------------------ |
| 1     | #559  | NDK build of the full engine, tests on a device        |
| 2     | #560  | Extract the desktop bridge and audio layer             |
| 3     | #561  | Gradle project, WebView, polyfill, JNI                 |
| 4     | #562  | Low-latency audio, USB routing, permissions            |
| 5     | #563  | File import, persistence, Tone3000 redirect, mobile UX |
| 6     | #565  | CI, signing, Play internal track, sideload APK         |
| Any   | #564  | MIDI through `MidiManager` (any time after #561)       |

Link `openaxe_core` into the JNI library with `WHOLE_ARCHIVE`: NAM's
architecture parsers self-register through static initializers, and a plain
link drops them, so every model load fails.

`OpenAxe/res/` already carries the adaptive launcher icon
(`mipmap-anydpi-v26/ic_launcher.xml` + vector foreground) generated from the
brand mark in `packages/ui/assets/brand/` (issue #151), so branding is in
place before the shell is built out.
