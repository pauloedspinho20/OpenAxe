---
title: Camera control
description: Turn knobs, switch presets and play the synth with your head, mouth and hands, tracked on your own computer. The picture never leaves it.
---

![Settings → Camera panel with tracking preview, framing hints, RIG control and gesture mappings](../../../assets/screenshots/doc-settings-camera.webp)

With a webcam, OpenAxe can follow your head, face, hands and posture, and turn that movement into control: open your mouth for a wah, tilt your head for a volume swell, raise the guitar neck for a boost, or show an open palm to change preset.

Camera control works in the browser and the desktop app, not in the plugin.

:::note[Private by design]
Video is processed on your computer and thrown away straight after. Nothing is uploaded. OpenAxe saves only your camera settings, never pictures or tracking data.
:::

## Turn it on

1. Click **Camera** in the header and allow camera access when asked.
2. A camera window opens. Drag its header to move it, drag its edges to resize, and double-click for fullscreen. Closing the window leaves the camera on.
3. Right-click (or long-press) **Camera** for options: which camera, **Quality**, and switches for **Control the rig**, **Switch presets by gesture**, **Hands-free THEORY** and **Left-handed player**.

Then open **Settings → Camera** to set it up properly:

- Watch the framing hint under the preview, for example **The picture is too dark. Add a light in front of you.** Aim for **The camera can see you well.**
- Press **Learn my range**: sit still, then for ten seconds move as far as is comfortable. OpenAxe scales each movement to your range.
- **When tracking is lost**: **Ease to rest** or **Hold last value**.

## Map a movement to a knob

![Camera Control mapping dialog for binding head, mouth or hand movement to any knob](../../../assets/screenshots/doc-camera-mapping.webp)

1. Right-click a knob and choose **Control with camera…**.
2. Pick a **Movement source**: head yaw, pitch, roll or nod, mouth open, brow raise, leaning, strum speed, fret position, hand height or openness, guitar neck angle, and more.
3. Set **Min range** and **Max range**, a **Curve** (**Linear**, **Ease** or **Exponential**) and, if needed, **Invert direction**.
4. Press **Save mapping**.

Each knob can have one camera mapping. On an amp or cab it moves the current [channel](/docs/amps-and-cabs#channels-a-to-d), and you hear the change in every scene that uses it.

### Arm it

Nothing changes your sound until you arm camera control for the session: turn on **Control the rig** in the camera menu, or **Arm RIG sound control (per session)** in **Settings → Camera**. A **RIG armed** chip shows in the header while it's on.

To stop it at once, click the chip, press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>, or press **Panic Disarm**. Arming always starts off when you open the app.

### Ready-made mappings

**Settings → Camera → RIG control** has three one-click setups:

- **Mouth wah**: open your mouth to sweep a Filter block.
- **Head-tilt volume**: tilt your head to swell the output level.
- **Neck-up boost**: raise the guitar neck to hit a drive or amp model harder.

Each needs the right block on the grid first.

## Gestures

Five gestures are recognised: **Open Palm**, **Fist**, **Point**, **Head Nod** and **Raised Hand**. Hold one briefly to trigger it.

- **Switch scenes and presets**: turn on **Gesture scene & preset switching** and choose what each gesture does: **Next scene**, **Previous scene**, **Next preset**, **Previous preset** or **Nothing**. By default an open palm goes to the next scene and a fist to the previous one.
- **As MIDI**: with **Send gestures as MIDI** on, gestures arrive in [MIDI CONTROL](/docs/control/midi) as a **Camera** device. Press **Learn** and make the gesture to map it like a footswitch.
- **Synth expression**: **Synth expression CC** sends a movement to the synth as expression (CC 11) or mod wheel (CC 1).

## THEORY and posture

- **Hands-free THEORY gestures**: with your picking hand, an open palm or a nod goes next, a fist goes back, a raised hand plays or stops, and pointing speeds up the tempo.
- **Mark 4 neck corners**: click the nut and 12th-fret edges of your guitar neck in the preview, so THEORY can track where you're playing. Mark it again if you or the guitar move.
- **Posture observations (non-medical)**: capture a baseline, and OpenAxe points out when you drift from it.

## If it doesn't start

- **Camera permission was denied**: allow the camera in your browser's site settings or your system's privacy settings, then try again.
- **No camera was found on this device**: connect one and press **Refresh Cameras** in **Settings → Camera**.
- **The camera is on, but nothing can be tracked**: check the framing hint in **Settings → Camera**.
- It's slow: lower **Quality** to **Low (15 fps)** or **Medium (24 fps)**.
