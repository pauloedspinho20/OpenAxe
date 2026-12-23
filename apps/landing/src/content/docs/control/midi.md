---
title: MIDI control
description: Switch scenes and presets from a footswitch, and turn any knob from a MIDI controller, with MIDI Learn.
---

![MIDI CONTROL dialog with hardware controller and Learn mappings](../../../assets/screenshots/workflow-midi.webp)

OpenAxe listens to MIDI footswitches, pedals and controllers. Map a button to a scene or a preset, or a knob or expression pedal to any knob in the rig, by pressing **Learn** and moving the control.

| Where       | Where MIDI comes from                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Browser     | Chrome, Edge and Firefox, through the browser. Safari has no MIDI.                                                   |
| Desktop app | Your MIDI ports directly (CoreMIDI, ALSA, Windows MIDI). No permission prompt.                                       |
| Plugin      | Your DAW. Send MIDI to OpenAxe's track: see [Load it in your DAW](/docs/getting-started/plugin#load-it-in-your-daw). |

## Turn MIDI on

![Settings → MIDI tab showing hardware device cards and the live Activity Monitor](../../../assets/screenshots/doc-settings-midi.webp)

1. Click **MIDI** in the header. The **MIDI CONTROL** dialog opens.
2. In the browser, press **Enable MIDI** and allow MIDI access when the browser asks. The desktop app connects by itself.
3. Plug in your controller. **MIDI Device Settings…** opens **Settings → MIDI**, where each device has its own card.

Each device card has:

- **Enable**: turn a device off without unplugging it.
- **Label**: a name of your own, shown on its mappings.
- **Channel**: **All (1–16)**, or one channel to listen to.
- **Routing**: **Rig & Synth** (the default), **Rig only** (mappings only) or **Synth only** (notes only, for a keyboard that plays the [synth](/docs/synth)).

The **Activity Monitor** below them shows the last 100 messages received. Use it to check what your controller sends.

## Map a footswitch to a scene or preset

In **MIDI CONTROL**:

- **Scene Triggers**: **Scene 1** to **Scene 8** of the current preset.
- **Navigation**: **Next** and **Previous Preset**, **Next** and **Previous Scene**.
- **Preset Triggers**: type a preset's number in the list, 1 to 512, and press **Add & Learn** to jump straight to it.

There are no switches for the [channels](/docs/amps-and-cabs#channels-a-to-d) of an amp or cab. Map a scene that uses the channel instead.

Scene mappings work in every preset. If you send a preset change and a scene change together, the scene applies to the new preset.

Mappings made before version 0.24 were moved with your presets. [Check them](/docs/presets-and-scenes#coming-from-an-older-version) before you play live.

Press **Learn** on a row (it says **Listening…**), then press the switch. The binding saves straight away, for example **CC 20 (ch 1)**. Learn gives up after 15 seconds if nothing arrives.

Switches can send a **Note On**, a **Program Change** or a **Control Change**. For a CC, a value of 64 or more counts as a press.

While the dialog is open, your mappings don't change the rig, so you can test your switches safely.

## Map footswitches to the Looper

Under **Looper**, **Learn** a switch for each action: **Record**, **Play**, **Overdub**, **Stop**, **Undo / Redo**, **Clear**, **Half Speed**, **Reverse**, **Once** and **Cycle**, which runs the whole Looper from one switch. They work in every preset that has a Looper, and do nothing in the others. See [Looper: set up your footswitches](/docs/looper#set-up-your-footswitches).

## Map a knob or pedal to a parameter

<video src="/media/midi-learn-knob.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

1. Right-click a knob, switch or fader, in the block inspector or in the block's details.
2. Choose **MIDI Learn…**. The knob glows while it listens.
3. Turn the controller's knob or move the pedal.

The whole sweep of the controller (CC 0 to 127) covers the knob's whole range. A switch turns on at 64 and above. Knobs need a **Control Change**; notes and program changes can't drive them. Dropdown choices can't be mapped.

To change or remove a mapping, right-click the knob again: **Re-learn MIDI…** or **Clear MIDI mapping**. Mapped parameters are listed in **MIDI CONTROL** under **Parameter Mappings**.

## Rules worth knowing

- **One message, one job.** Learning a message that's already in use moves it, and a notice says so: **Reassigned … from … to …**.
- **Any controller, or one.** With one controller enabled, mappings answer to **Any hardware**, so they keep working if you swap pedals. With two or more, a new mapping remembers which device it came from. Change this with the device menu on each row.
- **Mappings belong to the app, not to a preset.** They stay the same whatever you load, and they're included in the [backup](/docs/your-data#back-up-and-restore).
- **On an amp or cab, a mapped knob moves the current channel.** You hear the change in every scene that uses the [channel](/docs/amps-and-cabs#channels-a-to-d).
- **What OpenAxe ignores:** note-offs, MIDI clock and other system messages. There's no MIDI clock sync; set the tempo with the metronome's **Tap** button.
- **Reset all mappings** at the bottom of **MIDI CONTROL** clears every mapping at once, without asking.

## Stuck notes

If a synth note hangs, press **All Notes Off** in **Settings → MIDI**.

## In the plugin

Your DAW sends MIDI to OpenAxe, and notes play the [synth](/docs/synth). Your DAW can also automate OpenAxe's master level and mute.

## Camera gestures as MIDI

With the camera on, hand and head gestures can act like footswitches: they arrive as a **Camera** device you can Learn like any other. See [Camera control](/docs/control/camera).
