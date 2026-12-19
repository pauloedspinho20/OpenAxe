---
name: Bass
title: A free bass rig with amp captures, a synth and a tuner
description: Play bass through Neural Amp Modeler captures of real amps, blend clean and driven paths, track your strings with a synth, and tune down low.
order: 1
sections:
  - title: Real bass amps, from captures
    text: Load any .nam capture of a bass amp, preamp or pedal, from Tone3000 inside the app or from your own files. Every capture gets Bass, Mid, Treble and Presence at ±12 dB, and a cab IR block with low and high cuts.
    screenshot: ../../assets/screenshots/hero-rig.webp
    screenshotAlt: The RIG view with an amp capture feeding a cab IR, followed by effects
    frame: RIG
    link: { label: Amps and cabs guide, href: /docs/amps-and-cabs }
  - title: Keep the low end clean
    text: One output can feed several cables, so you can split your bass into a clean path and a driven one. The Mixer blends them, with level, pan, phase invert, mute and solo on each input. Add the compressor and EQ wherever you need them on the {stats.grid} grid.
    screenshot: ../../assets/screenshots/workflow-grid.webp
    screenshotAlt: The RIG view with blocks cabled across the grid, including a parallel path into the mixer
    frame: RIG
    link: { label: Grid and cabling, href: /docs/rig/grid-and-cabling }
  - title: Synth bass from your strings
    text: Set the Synth block's Instrument to Bass and it follows what you play. Start from the Synth Bass, Sub Octave Blend or Taurus Pedal Bass patches. Low notes take a moment to recognise, so blend in some dry bass to keep your attack.
    screenshot: ../../assets/screenshots/feature-synth.webp
    screenshotAlt: The Synth details tracking a note, with pitch tracking, play, oscillator, mixer and filter sections
    frame: SYNTH
    link: { label: Synth guide, href: /docs/synth }
  - title: Tune down low
    text: The tuner is chromatic and hears from about 25 Hz up, so it covers four- and five-string bass and drop tunings. Open it full size and your output mutes while you tune.
    screenshot: ../../assets/screenshots/workflow-tuner.webp
    screenshotAlt: The tuner showing a note in tune
    frame: TUNER
    link: { label: Tuner guide, href: /docs/control/tuner }
  - title: Learn the neck
    text: THEORY lays scales and chords out on a four- or five-string bass fretboard, and plays progressions with a backing band, so you can practise lines over the changes.
    screenshot: ../../assets/screenshots/feature-theory.webp
    screenshotAlt: The THEORY view with a scale laid out on the fretboard
    frame: THEORY
    link: { label: Theory guide, href: /docs/practice/theory }
needs:
  - Your bass and an audio interface with an instrument (Hi-Z) input.
  - A capture of a bass amp. Find one on Tone3000 inside the app, or train one of your own amp with Capture.
  - A browser, the desktop app, or the plugin in your DAW. They all run the same engine.
  - Headphones or monitors that reproduce low notes.
docs:
  - { label: Your first sound, href: /docs/getting-started/first-sound }
  - { label: Audio setup, href: /docs/audio-setup }
  - { label: Tone3000 catalog, href: /docs/amps-and-cabs/tone3000 }
  - { label: Capture your own amp, href: /docs/capture }
features: [amps-and-cabs, synth, effects, capture]
---

The built-in DI loops are guitar recordings for now, so plug in your bass to hear a bass tone.
