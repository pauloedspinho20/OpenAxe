# Looper: hands-free test

The part of issue #716 that no automated test covers: a real footswitch, a real audio
interface and your ears. Run it on the **web app** (Chrome or Edge), the **desktop app**
and the **plugin** in a DAW. It takes about five minutes on each.

Until the Looper is in the palette (issue #719), add it to the rig first. In a local web
build (`pnpm dev`), run this in the browser console:

```js
const { useGraphStore } = await import('/src/state/graphStore.ts')
useGraphStore.getState().addBlock('looper', 1, 6)
```

Then save the preset. For the desktop app, point it at that dev server
(`pnpm dev:desktop:attach`). For the plugin, load the same preset from the shared library.

## Set up

1. Open **MIDI CONTROL** and learn, under **Looper**: Record, Overdub, Undo / Redo, Stop,
   Clear and Cycle. Learn a scene on another switch.
2. Close it and stand where you would on stage. Don't touch the screen from here on.

## Play

| Step | Press                              | Expect                                                              |
| ---- | ---------------------------------- | ------------------------------------------------------------------- |
| 1    | Record, on the beat                | Card says **Rec** and counts down the time left                     |
| 2    | Overdub, on the beat, 4 bars later | **Dub**. The loop repeats in time, with no gap or click             |
| 3    | Overdub after one pass             | **Play**, with both layers                                          |
| 4    | Overdub, play, Overdub             | A third layer                                                       |
| 5    | Undo / Redo, twice                 | The third layer goes, then comes back                               |
| 6    | The scene switch                   | Your live sound changes; the loop carries on without a hiccup       |
| 7    | Stop                               | **Stop**, and silence from the loop                                 |
| 8    | Clear                              | **Empty**                                                           |
| 9    | Cycle four times, a few bars apart | Rec, Play, Dub, Play                                                |
| 10   | Cycle twice, quickly               | **Stop**                                                            |
| 11   | Cycle, held for a second           | **Empty** (needs a switch that sends a release; see the note there) |

You should be able to read the state from the card at every step.

## Then

- Record a loop and change to another preset: the loop fades out, and nothing asks you anything.
- Record a loop and change the audio device or sample rate in Settings: the loop is still
  there. On desktop it is stopped, and plays at the right pitch.
- Press the switches in a preset without a Looper: nothing happens, and no error shows.
