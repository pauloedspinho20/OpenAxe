---
title: VISUALS
description: Twenty-six 3D scenes that react to your playing and your movement, with modulation routes, MIDI Learn, presets and video recording.
---

VISUALS turns your playing into 3D scenes: glass cubes, plasma, fluid, fire, a black hole. They follow your pitch, attack, dynamics and tone, and can follow your movement through the camera. VISUALS is in the browser, the desktop app and the plugin.

![The Distilled Cube scene in VISUALS](../../assets/screenshots/feature-visuals-cube.webp)

## Scenes

<video src="/media/visuals-live.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

![The Cymatics scene in VISUALS reacting to the live rig audio](../../assets/screenshots/visuals-scene-cymatics.webp)

Pick a scene from the list on the left:

| Scene                 | What you see                                                           |
| --------------------- | ---------------------------------------------------------------------- |
| Distilled Cube        | Laminated optical glass with mirror and dichroic coatings              |
| Holographic Cube Grid | A grid of pulsing iridescent glass cubes                               |
| Digital Core          | Glass voxels and amber blocks inside a room of LED panels              |
| Cymatics              | Sand on a vibrating plate, gathering on the lines of the note you play |
| Plasma Globe          | Lightning that gathers to where your note touches the glass            |
| Neural Brain          | Glowing fibres whose neurons fire on every attack                      |
| Fractal Studio        | Julia, Mandelbrot and a ray-marched Mandelbulb                         |
| Fluid Simulation      | Coloured ink stirred by your playing and your mouse                    |
| Neon Kaleidoscope     | Recursive neon geometry                                                |
| Inside Quantum Core   | A flight through a mirrored tunnel of spectral light                   |
| Procedural Fire       | A campfire with coals, flames and sparks                               |
| Physarum              | A slime-mould network carried by a swirling fluid                      |
| Ferrofluid            | Spikes that rise and fall with your pitch                              |
| Singularity           | A black hole with a lensed accretion disk and starfield                |
| Cloud Lab             | Volumetric clouds with light shafts                                    |
| Cinematic DoF         | Streams of light through a cinema lens with soft bokeh                 |
| Phase Transition      | A sphere of water that freezes, cracks and shatters                    |
| Aura Smoke            | Coloured smoke that pours in from the edges of the screen              |
| Layered Matter        | A lacquered solid carved open to silk layers and gold leaf             |
| Holo Fish             | A pearlescent betta that swims to your playing and follows you         |
| Liquid Blobs          | Iridescent glass around liquid chrome                                  |
| Liquid Ink            | Marbled liquid paint with swelling pools, lace cells and glitter       |
| Armillary             | Heat-tinted titanium rings around a burning core                       |
| Glass Cube Fractal    | A holographic glass cube crossed within itself                         |
| Folded Glass Fractal  | Holographic glass that folds and twists into itself                    |
| Player Outline        | A neon wireframe of you, from camera tracking (never the picture)      |

Some scenes also respond to the mouse or touch.

VISUALS needs WebGPU or WebGL2. The **Performance** panel shows which one it's using.

## Make it react

![Audio-reactive modulation matrix in VISUALS mapping energy and bands to scene parameters](../../assets/screenshots/visuals-modulation.webp)

- **Audio → Listen to**: **Hybrid** (pitch from your dry input, tone from the output), **Input** or **Output**. Set **Responsiveness**, **Sensitivity** and a **Noise gate** so it rests when you stop.
- **Audio & Motion routes**: connect a source to any setting of the scene. Sources include volume, sustain, attack, note, register, vibrato, bend, brightness, grit and four frequency bands, plus every camera movement (head, mouth, hands, body, guitar neck). Each route has an amount, a curve, and attack and release times.
- **Gesture triggers** (with the camera on): an open palm goes to the next scene.

**Reset to scene defaults** puts the routes back; **Reset scene params** resets the settings.

## MIDI Learn

Every setting except colours has a **MIDI** button. Click it, then move a knob or fader on your controller. Right-click to remove the binding. Bindings belong to the scene, and only work while it's showing.

## Presets

Save a scene's settings and routes as a preset with **Save as**, then switch between them from the preset menu. Presets are kept per scene.

## Record a video

![The Record panel in VISUALS for choosing resolution, frame rate and recording live video](../../assets/screenshots/visuals-record.webp)

Under **Record**, choose a size (1080p, 720p, 4K, vertical or square) and a frame rate, then press **Start recording** (or **● Rec** on the stage). Press **Stop and save** to download the video, as MP4 where the browser supports it and otherwise WebM. Recording happens in real time.

In the browser, recordings include what you hear: your rig and the backing track.

## Fullscreen and performance

**Fullscreen** fills the screen; the controls hide after a moment. If it's slow, lower **Resolution** or the **Frame rate cap** under **Performance**.
