---
name: Live
title: A guitar rig for the stage, switched from your feet
description: Switch presets and scenes from a MIDI footswitch, tune silently, and run a set list that changes your tone song by song.
order: 3
sections:
  - title: Presets and scenes
    text: A preset is your whole rig. A scene holds eight presets, for one song or one set. Switching crossfades between rigs, and the old rig's delay and reverb tails keep ringing for up to half a second under the new one.
    screenshot: ../../assets/screenshots/workflow-presets.webp
    screenshotAlt: The presets library with the factory starters Clean, Crunch, Lead, Chorus and more
    frame: PRESETS
    link: { label: Presets and scenes guide, href: /docs/presets-and-scenes }
  - title: Your footswitch, mapped in seconds
    text: Press Learn, then press the switch. Map preset slots, next and previous scene, or a jump to any scene, from a Note On, Program Change or Control Change. An expression pedal can move any knob. With the camera on, hand and head gestures can work as switches too.
    screenshot: ../../assets/screenshots/workflow-midi.webp
    screenshotAlt: The MIDI dialog with learned mappings from a controller to rig actions
    frame: MIDI
    link: { label: MIDI control guide, href: /docs/control/midi }
  - title: Tune without the crowd hearing
    text: Open the tuner full size and the output mutes until you close it. The needle turns green within 5 cents, and the A4 reference goes from 415 to 466 Hz.
    screenshot: ../../assets/screenshots/workflow-tuner.webp
    screenshotAlt: The tuner showing a note in tune
    frame: TUNER
    link: { label: Tuner guide, href: /docs/control/tuner }
  - title: A set list that changes your tone
    text: Build a set from your songs and tabs, each with its own speed and key. ToneLink ties a song to a scene, and can switch slots at each section marker, clean for the verse and drive for the chorus.
    screenshot: ../../assets/screenshots/feature-player.webp
    screenshotAlt: The PLAYER view with a backing track waveform and an A-B loop
    frame: PLAYER
    link: { label: Set lists, href: /docs/practice/player#set-lists }
needs:
  - A laptop with the desktop app, or Chrome, Edge or Firefox. The desktop app reads your MIDI ports directly; Safari has no MIDI.
  - An audio interface. Pick the lowest buffer that plays without crackles.
  - A MIDI footswitch that sends notes, program changes or CCs.
  - Your captures on the laptop you play. A preset remembers which capture it uses, not the file, so load them before the gig.
docs:
  - { label: Presets and scenes, href: /docs/presets-and-scenes }
  - { label: MIDI control, href: /docs/control/midi }
  - { label: Latency, href: /docs/audio-setup#latency }
  - { label: Camera control, href: /docs/control/camera }
  - { label: Back up your data, href: /docs/your-data }
features: [control, rig, player]
---

Mappings belong to the app, not to a preset, so your footswitch does the same job whatever you load. They're in the backup too.
