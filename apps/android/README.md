# apps/android

The Android app (epic #17), in development and not released. It shows the same
React UI as the web and desktop apps in a WebView, and runs the C++ engine
natively.

- **UI:** `MainActivity.kt` serves the built `apps/web/dist` from the APK's
  assets through `WebViewAssetLoader`.
- **Bridge:** `res/raw/bridge_polyfill.js` defines `window.openAxe.*` for every
  method in `packages/shared/bridge/methods.cpp`. Calls go over a message channel
  that only our own page can use, not the video embeds in PLAYER, then through
  `jni_bridge.cpp` as strings, one at a time and off the main thread.
- **Audio:** miniaudio in `packages/shared/audio` (AAudio, falling back to
  OpenSL ES). The audio thread never touches JNI or the JVM.
- **In the web app:** `getShellKind()` is `'mobile'`.

## Build

You need:

- JDK 17 or newer, CMake 3.24+ and Ninja on the `PATH`
- the Android SDK, with `ANDROID_HOME` pointing at it, and these packages:

```bash
sdkmanager "platforms;android-36" "build-tools;36.0.0" "ndk;30.0.16248370" "platform-tools"
```

Then, from the repo root:

```bash
pnpm build
cd apps/android && ./gradlew :app:assembleDebug
```

The APK is `app/build/outputs/apk/debug/app-debug.apk`. With a phone connected
and USB debugging on, `./gradlew :app:installDebug` builds and installs it. Debug
builds can be inspected at `chrome://inspect`, and the engine logs under the
`OpenAxe` tag in `adb logcat`.

## Status

| Order | Issue | Work                                                   |
| ----- | ----- | ------------------------------------------------------ |
| 1     | #559  | NDK build of the full engine, tests on a device        |
| 2     | #560  | Extract the desktop bridge and audio layer             |
| 3     | #561  | Gradle project, WebView, polyfill, JNI                 |
| 4     | #562  | Low-latency audio, USB routing, permissions            |
| 5     | #563  | File import, persistence, Tone3000 redirect, mobile UX |
| 6     | #565  | CI, signing, Play internal track, sideload APK         |
| Any   | #564  | MIDI through `MidiManager` (any time after #561)       |

Not checked yet: the app on a real phone, and WebView performance on a low-end one.

## Good to know

- **Persistence:** App state and cached models/IRs use the shared native store
  (`packages/shared` under `filesDir`, plus WebView IndexedDB at the stable
  `https://appassets.androidplatform.net` origin). Tone3000 refresh tokens live
  in `filesDir/openaxe/secrets` (`0600`, `allowBackup="false"`).
- **Tone3000 OAuth:** Launches in the system browser with a short-lived RFC 8252
  loopback listener on `127.0.0.1:54010` (`OAuthLoopbackServer.kt`), delivers
  the callback straight to the WebView without reloading it, and bounces back
  to the app via `openaxe://oauth/callback`.
- **File import:** `WebChromeClient.onShowFileChooser` opens Android's Storage
  Access Framework (`ACTION_OPEN_DOCUMENT`) for `.nam`, IR `.wav`, tabs,
  backing tracks, and preset bundles.
- Link `openaxe_core` into the JNI library with `WHOLE_ARCHIVE`: NAM's
  architecture parsers self-register through static initializers, and a plain
  link drops them, so every model load fails.
- `OpenAxe/res/` holds the launcher icons. `scripts/gen-brand-icons.mjs` writes
  them; don't edit them by hand.
