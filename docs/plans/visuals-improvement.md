# Plan: Visuals that react more, with more to adjust

Status: section 2 and phases 1 to 3 are built. Written 2026-12-28 against `dev` at `d7642c93`.

**How this was measured.** By reading every scene's `definition.ts`, its pointer code and the audio features. The new
behaviour was then run in Chrome's WebGPU with a simulated guitar signal, not a real one. No outside sources were used.

## 1. What was missing

1. **The mouse did more than the guitar.** 21 of the 25 scenes react to the pointer, but only Fluid Simulation, Physarum,
   Ferrofluid and Plasma Globe did the same from audio. In the others, playing changed light and colour while only
   the mouse turned, moved or stirred things.
2. **Attacks are mostly thrown away.** An attack is 0.4 to 1.0, and 42 of the 44 attack routes use the `expo` curve,
   which cubes it. A soft pick (0.4) reaches 6% of the route, a medium one (0.6) 22%.
3. **Some attacks were never seen.** The fluid scenes waited for the signal to cross 0.5 from below. That missed soft
   picks, and fast picking that never let it fall back.
4. **Four scenes have no pointer input:** Digital Core, Fractal Studio, Neon Kaleidoscope and Inside Quantum Core.

## 2. Built now

- **Audio as click and drag** (`engine/AudioPointer.ts`), on by default from volume and attack. A setting picks
  volume, attack, both or off, and a strength.

  | Gesture | What playing does                                | Scenes                                                                                                                                        |
  | ------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
  | Turn    | Attacks flick the object, held notes pull it     | Distilled Cube, Holographic Cube Grid, Glass Cube Fractal, Folded Glass Fractal, Layered Matter, Liquid Blobs, Neural Brain, Phase Transition |
  | Sway    | Moves the camera or picture, then brings it back | Cymatics, Cloud Lab, Event Horizon, Cinematic DoF, Procedural Fire                                                                            |
  | Stir    | Roams the canvas, faster on attacks              | Holo Fish, Aura Smoke, Liquid Ink, Armillary                                                                                                  |

- **Attack detection** in Fluid Simulation, Physarum, Ferrofluid and Liquid Ink now counts any rise as an attack
  (`audio/attack.ts`). Liquid Ink still pours only on strong ones.
- **List:** a search, with type and creator filters. Player Outline is gone.

## 3. Phase 1: make attacks visible (built)

All 44 `expo` routes from attacks and note changes now use `ease`. A soft pick reaches 35% of the route instead of 6%, a
medium one 65% instead of 22%, and the hardest still 100%. `registry.test.ts` keeps new scenes from going back.

- **Kicks that add up** (Distilled Cube and Event Horizon spin, Digital Core camera, Holographic Cube Grid pulse) have
  40% of their old amount, so one hard hit pushes as far as before and a soft one about 4 times further.
- **Glow** is lower in Digital Core, Cinematic DoF, Event Horizon and Plasma Globe, where fast hard picking washed out.
- **Phase Transition** only shattered on attacks above 0.79. Now soft picks throw faint shards and hard ones full ones.

Compared before and after with simulated soft and fast hard picking. Still to do: judge each scene with a real guitar,
clean and distorted. Users who edited a scene's routes keep their own.

## 4. Phase 2: drag in the four scenes without it (built)

All four use the `sway` gesture, so playing moves them and brings them back. Each has a **Drag sensitivity** and a
**Reset view**. They share `engine/dragOffset.ts`.

| Scene               | Dragging and playing                                      |
| ------------------- | --------------------------------------------------------- |
| Digital Core        | Turns the camera around the core                          |
| Fractal Studio      | Moves the Julia and Mandelbrot sets, turns the Mandelbulb |
| Neon Kaleidoscope   | Moves the centre of the pattern                           |
| Inside Quantum Core | Turns the view inside the tunnel                          |

## 5. Phase 3: more options (built)

| Scene               | Added                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------- |
| Neon Kaleidoscope   | Mirrors, palette, glow, centre X and Y                                                |
| Phase Transition    | Crack density; number, size and spread of the shards                                  |
| Inside Quantum Core | Tunnel width, twist, palette                                                          |
| Plasma Globe        | Number of bolts, custom bolt colours, glass tint, second touch, three fingers at once |
| Cinematic DoF       | Focus pull (attacks bring the focus closer), palette                                  |

Already there when this phase started, so not added: Phase Transition's ice and water colours, Cinematic DoF's aperture
blades, flying backwards in Inside Quantum Core (Travel rate below 0), and the audio brush settings, which are the same
four in Fluid Simulation, Physarum and Ferrofluid.

Every scene also has:

- **Reaction**, next to the routes: scales all the audio routes at once, 0 to 200%.
- Built-in presets: Calm, Balanced and Intense. They set the reaction and the scene's speed (`builtinPresets.ts`).

Except for the focus pull, the defaults look the same as before.

## 6. Left to do

Try it with a real guitar, and retake the landing screenshots that show the old scene list.
