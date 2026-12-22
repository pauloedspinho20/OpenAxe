# packages/shared

C++ that more than one native shell uses. It is compiled into each shell by that
shell's own CMake project.

| Folder            | What it is                                                                                                                                                      | Used by                 |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `include/`, `src` | The on-disk library, the OS keychain, loop files, the monitor tap, live model loading, the UI URL rules                                                         | desktop, plugin         |
| `audio/`          | `AudioIO`: miniaudio duplex I/O that runs the core graph in the device callback. CoreAudio, WASAPI, ALSA / PulseAudio / JACK, and AAudio / OpenSL ES on Android | desktop, planned mobile |
| `bridge/`         | `StudioBridge`: everything behind `window.openAxe.*`, on its own control thread. `methods.cpp` is the table of method names                                     | desktop, planned mobile |

The plugin doesn't use `audio/` or `bridge/`: its host owns the audio device, and
it has its own bridge in `packages/vst3`.

## Adding a shell

1. `include(packages/shared/shell.cmake)` and call
   `openaxe_add_shell_sources(<your library>)`. Link `openaxe_core` with
   `WHOLE_ARCHIVE`, and `nlohmann_json`.
2. Define what `bridge/platform.h` declares (`WriteLog`, `PickModelFile`) and the
   `MidiInput` class from `bridge/midi_input.h`. `tests/platform_stub.cpp` is the
   smallest working version.
3. Create one `StudioBridge`. Either bind every entry of `BridgeMethods()`, as
   desktop does, or pass each call's name and JSON to `Dispatch()`.

A new method is a handler in `bridge/bridge.*` plus a line in
`bridge/methods.cpp`; `scripts/check-bridge-methods.mjs` compares that table with
what the UI calls.

## Tests

```bash
cmake -S packages/shared -B packages/shared/build
cmake --build packages/shared/build
ctest --test-dir packages/shared/build --output-on-failure
```

They build the bridge without a webview or any desktop header. The handlers
themselves are covered by `apps/desktop/tests`.
