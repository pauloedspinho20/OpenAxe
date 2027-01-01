---
title: TABS
description: Open Guitar Pro, MusicXML and MIDI files, write and edit tabs, practise with Wait mode and loops, and export to Guitar Pro, MIDI, PDF or video.
---

TABS plays and edits guitar tablature and notation, with your rig as the sound of your own part. It's in the browser and the desktop app, not in the plugin.

![TABS playing a score with the fretboard below](../../../assets/screenshots/feature-tabs.webp)

On a tablet, TABS runs in the browser with the library, score and inspector side by side.

![TABS in the browser on a tablet, with a score open](../../../assets/screenshots/device-ipad-tabs.webp)

## Open a tab

Press **Import**, or drop files anywhere on the view. TABS opens:

- Guitar Pro: `.gp`, `.gp3` to `.gp5`, `.gpx`
- MusicXML: `.musicxml`, `.xml`, `.mxl`
- AlphaTex: `.atex`, `.tex`
- Capella: `.cap`
- MIDI: `.mid`, `.midi`

**Import folder** brings in every tab and audio file in a folder; duplicates are skipped. **New song** starts an empty score with a title, tempo, time signature, length and instrument.

MIDI files are quantized to a grid you choose (1/4 to 1/32, or triplets). **Save as tab** converts the result into a Guitar Pro tab.

Files up to 200 MB are accepted. File names like `Artist - Title.gp` fill in the artist and title.

### The library

Star favourites, set a status (**Want to learn**, **Learning**, **Learned**), add tags, and search by name, tempo (`120 bpm`) or key (`key:Am`). Double-click a name to rename it. **Sets** holds your [set lists](/docs/practice/player#set-lists).

## Play and practise

![The synchronized fretboard panel in TABS lighting up notes during playback](../../../assets/screenshots/tabs-fretboard.webp)

<video src="/media/tabs-playback.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

The footer has the transport, and:

- **Loop**: **1 bar**, **4 bars**, or **Sel** for the selected beats.
- **Speed** in 5% steps, and **Transpose**.
- **Click**: the metronome.
- **Count**: a count-in of one or two bars.

To balance the tab with your rig, use the **TABS** strip in the [Global Mixer](/docs/rig/global-mixer).

**Practice** in the top bar has more: speed presets from 50% to 125%, an A–B loop, pitch, volume, and the **Speed trainer**, which raises the speed a little every few loops up to a target. With **Only clean passes**, it only speeds up when you played the loop at least 90% right.

![The Practice panel in TABS with count-in, speed presets, pitch, the A-B loop and the speed trainer](../../../assets/screenshots/tabs-practice.webp)

**View** sets tab, notation or both, zoom, page or single-line layout, a dark sheet, a chord strip, and **Focus view**.

### Wait mode

Press **Wait** and the score stops at each note until you play it on your guitar. Play the right note and it moves on; a wrong note counts as a miss. Wait mode listens to the guitar input, so power on with an input device first. It doesn't listen to MIDI.

### Listen and your report

**Listen** scores your playing against the tab as it plays. **Report** shows how you did, bar by bar: the **Heat map** colours bars by accuracy, and you can loop the bars you miss most.

### Play along with the record

Pair a recording with the tab in the inspector's **Sync** tab, tap the bar lines as it plays, and the score follows the recording.

### Switch your tone with the song

Link the sections of a song to presets and scenes in the inspector's **Tone** tab, and the rig switches as the song reaches each one. See [ToneLink](/docs/practice/player#tonelink).

## Write and edit

![The TABS edit dock for writing notes, durations, bends, slides and techniques](../../../assets/screenshots/tabs-toolbox.webp)

Switch to **Edit**. The cursor sits on a beat and a string: type a fret number, and use the toolbox for durations, rests, ties and techniques (palm mute, let ring, hammer-ons, slides, vibrato, bends, harmonics, tapping and more), bars, repeats, tempo changes, chords, markers and lyrics.

You can also enter notes by playing them: under **Play to enter notes**, choose **MIDI** to write notes or chords from a MIDI keyboard or guitar, or **Guitar** to write single notes from your guitar.

Each track has its own instrument, tuning and capo, set in the inspector's **Tracks** tab, where you can also mute, solo, reorder and add tracks.

The editor's keys are on [Keyboard shortcuts](/docs/practice/shortcuts#tab-editor). **File → Edit as AlphaTex…** edits the whole score as text.

Edits save automatically, about a second after each change. An edited score is saved as a Guitar Pro (`.gp`) file, whatever format it came in.

## Export

![TABS Export Video dialog for rendering scrolling score videos with fretboard and audio](../../../assets/screenshots/tabs-export-video.webp)

From **File**:

- **Export Guitar Pro (.gp)**, **Export AlphaTex (.atex)**, **Export MIDI (.mid)**.
- **Print / PDF…**: choose tracks, page size and orientation, margins, tab or notation, scale and bars per row. Printing opens a new window, so allow pop-ups for the site. Pages always print black on white.
- **Export Video…**: a scrolling score video in landscape, vertical (Shorts and Reels), square or 4K, at 30 or 60 fps, with the synth audio or your synced recording. Choose the whole song, the A–B loop or some bars, your colours and background, and an optional fretboard showing the notes. Most browsers render faster than real time; otherwise keep the window open while it records.

![The Print / PDF dialog in TABS with tracks, page size, margins and scale](../../../assets/screenshots/tabs-print.webp)

## Change the sound

**Sound** picks how the score sounds: the built-in synth, or an HD SoundFont. See [Settings → Sound](/docs/settings#sound).
