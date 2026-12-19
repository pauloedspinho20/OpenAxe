---
name: Home recording
title: Free amp sims for recording guitar at home
description: Put the OpenAxe rig in your DAW as a VST3, CLAP or AU plugin, or record from the desktop app. Capture your own amp, and practise between takes.
order: 2
sections:
  - title: In your DAW, as a plugin
    text: Load OpenAxe on your guitar track as a VST3, CLAP or AU plugin on macOS, or VST3 and CLAP on Windows. It's the same rig, effects and captures as the app, and your DAW can automate its master level and mute. The plugin is in beta.
    screenshot: ../../assets/screenshots/hero-rig.webp
    screenshotAlt: The RIG view with an amp capture feeding a cab IR, followed by effects
    frame: RIG
    link: { label: Install the plugin, href: /docs/getting-started/plugin }
  - title: Or straight from the desktop app
    text: The desktop app runs on macOS, Windows and Linux with native audio, at 128 frames by default. Route any of up to 16 interface channels, and use a Send and Return pair as a hardware effects loop. The plugin and the desktop app share one data folder, so presets and captures made in one show up in the other.
    screenshot: ../../assets/screenshots/workflow-grid.webp
    screenshotAlt: The RIG view with blocks cabled across the grid, including a parallel path into the mixer
    frame: RIG
    link: { label: Desktop app guide, href: /docs/getting-started/desktop }
  - title: Capture your own amp
    text: Re-amp your amp or pedal from the app, or record a dry and wet pair in your DAW and import it. Train a Neural Amp Modeler capture on your own computer, on the GPU or the CPU. Nothing is uploaded.
    screenshot: ../../assets/screenshots/feature-capture.webp
    screenshotAlt: The CAPTURE view after aligning a recording, with latency, correlation and drift diagnostics
    frame: CAPTURE
    link: { label: Capture guide, href: /docs/capture }
  - title: Practise between takes
    text: Slow a song down without changing its pitch, transpose it, and loop the hard part. Open Guitar Pro tabs and let wait mode hold the playback until you hit the right note. The player and tabs are in the web and desktop apps.
    screenshot: ../../assets/screenshots/feature-player.webp
    screenshotAlt: The PLAYER view with a backing track waveform and an A-B loop
    frame: PLAYER
    link: { label: Player guide, href: /docs/practice/player }
  - title: Visuals for your videos
    text: Scenes that react to your playing, recorded with your rig's sound as MP4 or WebM. They run in the plugin too.
    screenshot: ../../assets/screenshots/feature-visuals-cube.webp
    screenshotAlt: The VISUALS view showing the Distilled Cube scene reacting to the guitar
    frame: VISUALS
    link: { label: Visuals guide, href: /docs/visuals }
needs:
  - An audio interface, and headphones or monitors.
  - For the plugin, macOS or Windows and a DAW that loads VST3, CLAP or AU. There's no Linux plugin in the current releases.
  - On Linux, the desktop app.
  - Amp captures from Tone3000 inside the app, or your own.
docs:
  - { label: Install the plugin, href: /docs/getting-started/plugin }
  - { label: Audio setup, href: /docs/audio-setup }
  - { label: Your data, href: /docs/your-data }
  - { label: Troubleshooting, href: /docs/help/troubleshooting }
features: [amps-and-cabs, effects, capture, tabs]
---

Not sure your DAW loads it? See [which DAWs load the plugin](/compatibility#daws).
