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

## Saved loops

1. Record a loop, open **Looper Details** and press **Save Loop** while it plays: it carries on
   without a hiccup.
2. **Export** it, put the WAV on a track in your DAW and repeat it: no gap or click at the seam.
   The desktop app and the plugin write to `Music/OpenAxe` and show the path; the browser
   downloads it.
3. Choose it under **Opens with this preset**, save the preset, open another preset, then come
   back. You can play at once, and the loop waits, stopped at its start.
4. Save a loop in the desktop app and open the plugin: it is in the plugin's list too.

## Tempo sync

Turn **Sync** on in the Looper's panel and leave **Count-in** at 1 bar.

1. Press Record. You hear one bar of clicks and the card counts down the beats; it records from the
   next bar.
2. Press Overdub or Play a little before the fourth bar ends: the card says **Ends in** and the loop
   closes on the bar. Do it again a little late: it joins in time, four bars long.
3. Turn the metronome on: it clicks with the loop, and still does after a few minutes.
4. Change the tempo: the loop plays on as it was, and the block says **Off tempo**.
5. Press Record on an empty Looper, then Stop during the count-in: nothing is recorded.
6. In a DAW, set 97 BPM and 7/8 and press play. Record and close a loop: it starts and ends on the
   DAW's bars, with no count-in. Stop the DAW and record another: this time there is a count-in, at
   the DAW's tempo.
7. Try a tempo change in the DAW while a loop plays, a DAW cycle range, and a jump to another bar.
