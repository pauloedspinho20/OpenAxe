---
title: PLAYER
description: Play along with backing tracks and songs, slowed down or transposed without changing pitch or speed, with A–B loops, markers, set lists and practice packs.
---

PLAYER plays audio files alongside your rig, so you can play along with a song or a backing track. It's in the browser and the desktop app, not in the plugin.

![PLAYER with a backing track's waveform, a loop and markers](../../../assets/screenshots/feature-player.webp)

## Add songs

Press **Import**, or drop files on the view: MP3, WAV, FLAC, OGG, M4A, AAC, Opus and WebM, up to 200 MB each.

**Add URL** adds a YouTube or Spotify link. They play inside OpenAxe with fewer tools: YouTube speed only snaps to YouTube's own steps with no pitch change, and Spotify has neither. The [Global Mixer](/docs/rig/global-mixer#youtube-and-spotify) sets YouTube's volume, but not Spotify's.

## Slow it down, change the key

- **Speed** from 25% to 200%, in 5% steps, without changing the pitch.
- **Transpose** up to 12 semitones up or down, without changing the speed.
- **Count**: one or two bars of count-in.
- **Track volume** up to 200%. Double-click to reset it. To balance the track with your rig, use the **PLAYER** strip in the [Global Mixer](/docs/rig/global-mixer).

**Practice** has speed presets, the speed trainer, pitch and volume: the same as in [TABS](/docs/practice/tabs#play-and-practise).

## Loops and markers

<video src="/media/player-loop.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

- **On the waveform**: click to jump, drag to paint an A–B loop, and drag its edges to adjust it. Zoom with <kbd>Ctrl</kbd> and the scroll wheel, or pinch; **Zoom to the loop** fits the loop to the view.
- **From the keyboard**: press <kbd>[</kbd> and <kbd>]</kbd> to set the loop start and end as it plays, and <kbd>L</kbd> to loop. See [Keyboard shortcuts](/docs/practice/shortcuts#tabs-and-player).
- **+ Marker** drops a marker at the playhead, lettered A, B, C. Each marker can be jumped to or looped as a section.

## ToneLink

![ToneLink popover in PLAYER linking the sections of a song to presets and scenes](../../../assets/screenshots/player-tonelink.webp)

**Tone** links the song to your rig. Choose a preset and one of its scenes for **Start**, and opening the song switches to it. With **Follow sections** on, each marker can switch to another scene or preset as the song reaches it: clean for the verse, drive for the chorus. Scenes of one preset change without a gap. **Apply now** switches straight away.

## Set lists

![Set lists panel in PLAYER for organizing songs and their tones](../../../assets/screenshots/player-setlists.webp)

In the library, **Sets** holds your set lists:

1. Name a set and press **New set**.
2. **Add a song**: any audio file or tab in your library. Give each its own speed (50% to 125%) and transpose (up to 6 semitones).
3. Press **▶ Play set**. A bar shows where you are, with **◀ Prev** and **Next ▶**; move to the next song when you're ready. **End set** stops.

Deleting a set keeps its songs in the library.

## Share a practice pack

From a song's **⋯** menu in the library, **Share as practice pack** saves one `.oapack` file with the song, its paired recording, loops, markers, notes and practice settings. Import the file to open it on another computer, or send it to a friend. Your play history and favourites stay with you, and the receiver links their own presets under **Tone**. YouTube and Spotify links can't be packed.

## The mini player

![The mini player dock pinned to the bottom of the RIG view while a backing track plays](../../../assets/screenshots/player-media-dock.webp)

While a song plays, a small player stays at the bottom of the other views, with seek, loop and a button back to PLAYER or TABS. You can keep practising along while you change your rig.
