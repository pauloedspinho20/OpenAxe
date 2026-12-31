# Changelog

All notable changes to OpenAxe are documented here. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is
[semver](https://semver.org/), driven by the root [`VERSION`](./VERSION) file (see
[CONTRIBUTING.md#releasing-desktop-builds](./CONTRIBUTING.md#releasing-desktop-builds)).

## [Unreleased]

## [0.28.0] - 2026-12-31
### Added
- feat(landing): show the Android download and drop the playable rig (2e9e9d0)
- feat(visuals): add Fluid Figure scene by Sabo Sugi (218ce6c)
- feat(ai): design rigs with Qwen3 1.7B (15f4ab4)
- feat(synth): add P-Synth, a polyphonic synth block (f4ae755)
- feat(tone3000): open related tones in the app and add a thumbnail fallback (62cdd4d)
- feat(ai): give each scene its own captures and make rigs repeatable (bca9fc8)
- feat(presets): start a new preset from an empty grid (dba1d91)
- feat(visuals): add Koch Bloom, an original snowflake fractal scene (49d5143)
- feat(ai): use the captures you have before searching TONE3000 (946d76a)
- feat(rig): move the loudness Match button to Model Details (6beb02c)
- feat(ui): show loading states across the app (61ce4f7)
- feat(ai): find and get TONE3000 captures from the AI rig builder (b01eced)
- feat(landing): make the promo videos with one command (ff4873c)
- feat(landing): add a 404 page and GitHub backup downloads (08f28f0)
- feat(visuals): replace Singularity with an original black hole scene (2d4ebd7)
- feat(ai): redesign the AI rig builder around the grid's blocks (f12925b)
- feat(presets): let the AI Rig Builder make parallel rigs (1b4f33e)
- feat(ui): add shared loading states and use them in the AI Rig Builder (f11239c)
- feat(visuals): play as click and drag, scene search and more options (d52fcc9)
- feat(presets): add factory block presets to every effect (0e183f3)

### Fixed
- fix(web): give every block panel one height and one row of controls (f58ecce)
- fix(landing): serve the 404 page for unknown addresses in dev (cc93b98)
- fix(web): remove the preset builder only the embedded rig used (a389966)
- fix(ai): keep rig builder settings and captures in five edge cases (c5ca133)
- fix(ai): keep other amps out of a rig's pedals (1ae796c)
- fix(ai): use the amp a request names, and leave out unwanted effects (e776fd2)
- fix(ai): make plain changes to a rig without the model (71f4702)
- fix(ai): put the gear of parallel rigs on the right paths (18f15b2)
- fix(ai): add the effects a request names and the model leaves out (c2d665f)
- fix(ai): stop the grammar compiler running out of memory (cc85faa)
- fix(ai): have the model write blocks inside their parallel path (0edceb0)
- fix(ai): turn effects on in the scenes the request names (330b621)
- fix(ai): merge amps the model repeats and follow the scenes asked for (feba87a)
- fix(effects): fit the Tape delay's controls on one row (8991a8b)
- fix(security): run the CI image as non-root and guard Android setenv (bf57885)
- fix(audio): order the monitor tap's seqlock on ARM64 (bb041b7)
- fix(effects): fit the multiband compressor on one row and rename it M-Comp (476027a)
- fix(presets): remove the non-commercial Qwen 2.5 3B model (#798) (acd5672)

### Changed
- test(ai): add a benchmark of the AI rig builder's real model (249bcab)
- test(presets): search only the used slots in the spinner test (a59a26a)
- docs: shorten the README and move its detail to a developer guide (ca13aa0)



## [0.27.0] - 2026-12-29
### Added
- feat(visuals): add Liquid Ink scene by Sabo Sugi (f902376)
- feat: record your own DI in the Input dialog (14d59cd)
- feat: Drip for the spring reverb (#621) (e36d27a)
- feat: Mic Spread for the Rotary (#620) (b70f549)
- feat: Spread and Thru-Zero for the Flanger (#624) (acf2ba1)
- feat: Bias and Crossover for the Tremolo (#625) (c0a4402)
- feat: a tape machine for the Delay's Tape model (#322) (329a714)
- feat: let the gate and compressor listen to a Send (#723) (d950412)
- feat(presets): add CAPTURE guard, T3K import, tests, and docs for AI rig builder (#798) (63998c3)
- feat(presets): add in-browser WebGPU AI rig preset generator (#798) (a91ca77)
- feat: high-pass on what the compressor hears (#723) (8e86eb6)
- feat(tone3000): add Looper/Capture Search by Audio entry points, DI track, and docs (0dbb1d2)
- feat(tone3000): integrate Tone2Vec Search by Audio and Related Tones (605694d)
- feat: add a multiband compressor block (ebc20ca)
- feat(core): run captures at 2x their rate to cut aliasing (2a6ee68)
- feat(web): add a setting to match the loudness of new blocks (#723) (5e78144)
- feat: match the loudness of captures (#723) (5159af2)

### Fixed
- fix: no click when the compressor's Character changes (#723) (48fa45a)
- fix(capture): say when the capture recorder can't load (9ed3d85)
- fix(security): repair the desktop build, header CSP and path check (#799) (44a6388)
- fix(presets): keep AI rigs from overwriting presets and dropping settings (#798) (bc0b64e)
- fix(capture): load the re-amp worklet from a file the CSP allows (ff9fe9a)
- fix: show Comp and Gate gain reduction on desktop and in the plugin (2a4f82c)

### Changed
- test(e2e): decode DI recording at its own sample rate (bc30f85)
- chore(deps): Bump actions/setup-java from 4.9.1 to 6.3.0 (247ecfc)
- security(ci,deps): pin actions/wrangler, harden Docker, and fix Dependabot alerts (#799) (88a7507)
- security: remediate dev branch security audit findings (#799) (ff82fae)



## [0.26.0] - 2026-12-27
### Added
- feat: optional true-peak limiter on the outputs (#723) (6d8b68a)
- feat(dsp): block DC on every output (#573) (a616046)
- feat(plugin): tell the DAW how late the rig plays (#723) (ae482c6)
- feat(dsp): line up OUT 1-4, with a lowest latency switch per output (#723) (b547a62)
- feat(web): make the phone RIG feel like an app (c907036)

### Fixed
- fix(dsp): count an amp's resampler delay without channels too (#723) (b628d7c)
- fix(dsp): glide master and port levels instead of jumping (#723) (0dfdb14)
- fix(dsp): make the Rotary stereo, in tune and free of its midrange notch (#620) (e5e6c1b)
- fix(dsp): clean up the Spring reverb's drive, DC and pre-delay (#621) (cf1c577)
- fix(dsp): give the Flanger an even sweep, safe feedback and a Polarity control (#624) (9b2f580)
- fix(dsp): keep harmonic tremolo in phase with the dry signal, add quality checks (#625) (da2b64b)
- fix(dsp): upgrade Tremolo harmonic LR4 crossover, fixed-time square edges, and rate smoothing (#625) (8fafd60)
- fix(dsp): upgrade Flanger with clamped bipolar feedback, exponential sweep, and feedback damping (#624) (0f537e0)
- fix(dsp): eliminate Spring Reverb DC runaway and upgrade to ADAA1 drive + 6-stage dispersion (#621) (7253503)
- fix(dsp): upgrade Rotary Leslie crossover, stereo Doppler, horn beaming, and 2x drive (#620) (fe0541f)

### Changed
- refactor(core): remove the unused rail peak metering (32e2172)
- ci: fail on unused files and dependencies (7566700)
- refactor(core): remove unused C functions and the tone fingerprint (4c806bd)
- chore(web): remove unused exports, CSS classes and textures (d128f85)
- refactor(web): remove the old Web Audio engine (9e27c2d)
- chore: remove unused libraries and the DaisySP submodule (c17eca5)
- chore(web): remove the unused grid artwork and p5 (49da3db)
- docs(landing): show the new phone RIG in the guide and mockups (f55660f)
- test(core): keep only the tremolo golden changes in #625 (b17e8a7)



## [0.25.0] - 2026-12-24
### Added
- feat(landing): sharing cards for every page and device mockups (#769) (cd09acc)
- feat(visuals): add seven scenes by Sabo Sugi (33bed52)
- feat(web): lay out the Get Started choices side by side (41a37c3)

### Fixed
- fix(ui): right-align the scene name and soften the knob cap shading (f26c5ec)
- fix(web): do not set the setup state after the app has closed (2e39a9d)
- fix(brand): draw the logo without masks, for Safari (b582152)
- fix(web): play the DI sample shown in the Input dialog (0fa15d0)
- fix(web, landing): preview tags for the app and one address per docs page (#770) (9b80ff3)
- fix(web): recover in Safari after a failed download (#767) (7688d40)
- perf(web): keep tours, dialogs and generators out of startup (#767) (020284b)
- perf(web): render only the playhead as PLAYER plays (#767) (78cee65)
- perf(ui): draw level meters without repainting the page (#767) (f40e590)
- perf(web): faster startup, idle meters and TABS playback (#767) (d5431d0)

### Changed
- test(web): load the media views before the App tests start (4f51487)
- chore(landing): retake the device mockups after merging dev (dd25311)



## [0.24.0] - 2026-12-23
### Added
- feat: one preset and scene bar, stereo mixer meters, faster knobs and a crash fix (04b066f)
- feat(web): app-wide keyboard shortcuts, steadier meters and knob scale lines (b12b0c3)
- feat(android): USB and BLE MIDI input via Android MidiManager (#564) (8247fd7)
- feat(android): Tone3000 OAuth loopback/scheme, SAF file import, keep-awake, back UX (#563) (75a3f03)
- feat(android): AAudio low-latency I/O, USB/BT routing, permissions, foreground service (#562) (fe1eadd)
- feat(web): unify PresetManager unsaved-changes dialog and polish PowerGate/FactorySetup buttons (3985844)
- feat: mark the loaded preset, and enlarge the details dialog controls (9e8f823)
- feat: put every Looper message in the readout's first row (f9978ef)
- feat: tidy the channel and Looper controls in the effect panel (e906f4e)
- feat: give existing presets channels (#732) (4ad3ed5)
- feat(android): add the app shell, a WebView over the C++ engine (#561) (cada74f)
- feat: pick, copy, swap and clear channels on screen (#731) (412c8fe)
- feat: release the Looper in the palette (#719) (c70404a)
- feat(core): build the full engine with the Android NDK (#559) (5f0824e)
- feat: save, load and switch presets with four channels (#730) (54bdb32)
- feat: load models and IRs without interrupting the sound (#730) (68cacfa)
- feat(looper): record loops in time with the bar (#718) (23f7fa5)
- feat(core): save channels in the rig document, version 3 (#729) (181dacc)
- feat(web): loop library, WAV export and a loop per preset (#717) (b71c9b0)
- feat(desktop,plugin): save, load and export loops in the shell (#717) (3413f37)
- feat(core): move a loop out of and into the Looper while it plays (#717) (92efb5b)
- feat(core): 4 channels for cab blocks (#728) (5074b45)
- feat(core): 4 channels for blocks that hold a NAM model (#727) (fc334b8)
- feat(web): Looper controls, footswitch actions and visible state (#716) (55e7d24)
- feat(desktop,plugin): route Looper pedals natively, and expose its state (#716) (1dd3742)
- feat(core): Looper footswitches in the MIDI mapping model (#716) (8c68061)
- feat(core): Looper engine, hidden from the palette (#715) (799920f)
- feat(web): make 8-scene presets the only model (84ff1b2)
- feat(web): move presets to eight scenes, and rebuild the starter presets (0094cee)
- feat(web): label shared settings, and search, tag and move presets (772f5d7)
- feat(web): link song sections to a preset and scene (ad9bff5)
- feat(core,vst3): change scenes from the DAW's MIDI (dbfb58a)
- feat(web): move through the preset list, and reach scenes from MIDI and camera (3683659)
- feat(web): copy a block to other scenes, and say what a change does to them (3534c14)
- feat(desktop,vst3): connect preset scenes to the native shells (122253b)
- feat(core): edit a silent scene from one thread, and keep scene names (8cd6da9)
- feat(web): edit, save and load eight scenes per preset, behind a switch (2b90314)
- feat(onboarding): add Global Mixer tour and multi-I/O steps (c3d4ab4)
- feat(core): keep the Synth's mode settings per scene (e3dd33f)
- feat(core): hold eight scenes per rig and save them with the preset (7579424)
- feat(mixer): remove STUDIO, fix multi-I/O and Global Mixer routing (79fd35a)
- feat(core): switch reverb and delay types without a gap (prototype) (6d50780)
- feat(ui): add chassis background texture (bb128fe)
- feat(mixer): use default segmented Meter in GlobalMixerDialog (e65aa8e)
- feat(theory): move instrument selects into 3 titled sidebar groups (94e49ef)
- feat(ui): full-width Theory/Tabs toolbars and gate Studio behind VITE_ENABLE_STUDIO (507ce2d)
- feat: add 4x10 multi-I/O (#697), Global Mixer + Core Metronome (#700), and STUDIO Mini-DAW (#701) (ca4c95b)

### Fixed
- fix: address the v0.24 release review and drop the old preset conversion (0cbb127)
- fix(android): fix mobile assetCache reads and AAudio low-latency/BIG-core scheduling (#562, #563) (1c39fd0)
- fix(e2e): skip WebKitGTK Linux 2 ms timing budget and stabilize Sync count-in test (48b8174)
- fix(web): cover full WebKit burst width in PressClock ahead delay (58a2f96)
- fix(core): strip Android NDK test binaries and push channel_convert_test data (#559) (3aa4832)
- fix(web): keep amp inspector single-row at 1024/960px and stabilize WebKit PressClock (e872662)
- fix: start a new cab at -6 dB output (cd9c604)
- fix: keep the knob size in the details dialogs (5d9e652)
- fix(web): keep the amp's knobs on one row on touch screens at 1024 px (44a54ab)
- fix: keep Firefox's press timing when WebKit needs longer readings (#719) (49b78c3)
- fix(ci): check out the NAM example models for the web tests (fc31fb5)
- fix(desktop): switch presets while no audio stream is running (56acc9d)
- fix(web): keep blocks added while a preset loads, and switch presets with audio stopped (10ef4c2)
- fix(web): time Looper presses on Firefox's stepped audio clock (#716) (1c4c2ec)
- fix(core): limit cab IR length and refuse false WAV rates (#737) (5a66623)
- fix(core): make long cab IRs cheap to convolve (#736) (4d806ea)
- perf(web): build the engine with WASM SIMD (a490423)
- fix(web): notice a single knob step as an unsaved change (e2fcb07)

### Changed
- test(web): make fresh WebKit PressClock unit test deterministic (b3dc673)
- ci(android): add Android CI workflow, release signing, R2 APK, and Play internal track (#565) (9b31f0f)
- chore(vscode): add Android and shared C++ tasks (#561) (50cbf0f)
- docs: explain channels, with a tour step and new media (#733) (57aa748)
- chore: keep prettier out of the third_party submodules (5115633)
- refactor(shared): move the desktop bridge and audio layer to packages/shared (#560) (a167e0a)
- docs: saved loops and where exports go (#717) (13eed30)
- docs: how Looper pedals are timed, and a hands-free test script (#716) (7a31df0)
- test(web): build the move test's amp model instead of reading a submodule (4d0b898)
- docs: explain presets with 8 scenes, and retake the media (97f6f97)
- test(web): run the preset list test on phones (c08732d)
- test(web): run the preset scene tests on phones (0afcbce)
- docs(landing): retake all screenshots (0dccf02)
- test(web): wait longer for the preset list on slow CI machines (ca22b91)
- docs: document the Global Mixer and multi-input/output (d47497d)
- style(ui): remove chassis background texture (1cc59a6)
- style(ui): update chassis background texture tile (024fe07)
- refactor(ui): standardize text inputs and selects on FormField (f24cbd0)



### Presets now hold 8 scenes, and amps and cabs have 4 channels

- **Preset:** your whole rig (blocks, cables and models), with 8 scenes inside. There is room for 512.
- **Scene:** one sound of that rig. The 8 scenes share the blocks and cables, and each has its own bypasses,
  effect settings, name and output level. Changing scene has no gap, and delays and reverbs ring on.
- **Channel:** amp, amp/cab, pedal, outboard and cab blocks have 4, A to D. Each has its own model or IR and
  its own knobs, and each scene picks one, so one block can be your clean and your lead amp.
- **What was a scene before** was a list of 8 preset slots. Those lists are gone.

**This is a fresh start.** Presets, scenes and MIDI mappings from older versions are not carried over, and
backups and preset files from them don't import. Your captures, IRs and media stay in your library.

**Knobs on amps and cabs belong to the channel.** Turning one changes every scene that uses that channel, also
from MIDI or the camera. To change one scene only, pick another channel for it first.

**Map your footswitches again before you play live.** Switches for slots 1 to 8 now choose scenes 1 to 8 of the
current preset.

Backups from this version don't open in older ones, so update the desktop app and the plugin together.

### Fixed

- Undo and redo keep the loop in the Looper.
- Importing a backup restores the input gain and the input and output channels.
- A delay's time and other knobs survive a change of its model, and loading a preset.
- Loading a WaveNet model at 88.2, 96 or 192 kHz could write past a buffer and crash.
- Moving a knob or DAW automation at the moment a model or IR finished loading could crash.
- Knobs no longer lag while you turn them.
- Desktop and plugin: "Use slim models" and the quality knob in Settings change the loaded models.
- Plugin: a loop saves and loads without a long pause while the DAW is not processing audio, closing the
  window during a load no longer blocks the Looper, and learning a pedal or playing notes into the tab editor
  no longer changes scenes.

## [0.23.0] - 2026-12-21

### Added

- feat: add factory theory/backing media, donations, nav status indicators, and dev tune panel (2ef9455)
- feat(ui): add HardwareSwitch and HardwareFader primitives (0fcf00c)

### Fixed

- fix(desktop): support HTTP HEAD in loopback server so camera vision models load (73d88cf)
- fix(storage): prevent pagehide flush from overwriting imported scenes and presets (3a4103c)
- fix(e2e): fix CameraIcon strokeWidth prop and Settings tour step order (3a480f8)

### Changed

- test(e2e): use exact text match for Theory scale label (397f38d)
- style(ui): smooth small/medium HardwareKnob caps, hover state, and recessed inspector params (4f5d135)
- style: landing polish, accent text selection, and knob focus outline fix (c1def98)
- chore(packaging): name desktop and standalone plugin apps OpenAxe (6656882)
- chore(visuals): update hero cymatics backdrop settings (ad85c60)
- chore(ui): remove Unicode ellipsis from components and add agent rule (88a527e)

## [0.22.0] - 2026-12-21

### Added

- feat(web,ui): add Dialog data-tour prop, new visual scenes, and dialog updates (2fbf0db)
- feat(landing): support homepage and landing sections in Media Studio (27dae78)
- feat(landing): capture remaining docs screenshots and 6 automated demo videos (#679) (d678155)
- feat(landing): section-aware multi-media docs and remove /for pages (#679) (e595da4)
- feat(landing): automated component screenshots and dev media capture studio (#679) (6ec96c1)
- feat(landing): playable rig, brand marks, motion and new pages (#679) (7ae7eb8)
- feat(landing): add the blog and the changelog page (#678) (ee86c9b)
- feat(landing): add the developer guide, split from the user guide (#677) (44cb0b7)
- feat(landing): write the user guide, one page per tour and effect (#676) (296b374)
- feat(landing): add the docs foundation with re-skinned Starlight (#675) (3800f7c)
- feat(landing): add feature pages with OG images and an effects reference (451ab55)
- feat(landing): redesign the home page with the design-system kit (0932683)
- feat(landing): move the site to Astro (static) with shared layout and SEO (188d759)
- feat(landing): match the 0.20 app and stop marketing the finishes (#681) (ab7341c)

### Fixed

- fix(web): hide dev Media Studio launcher pill under WebDriver automation (451a8cf)
- fix(web): satisfy strict TypeScript checks in mediaStudioPlugin (adb0b23)
- fix(visuals): stop inverting pointer Y in fluidSim and physarum (ab98766)
- fix(licenses): leave the landing site out of the shipped npm notices (029a62e)

### Changed

- docs: update READMEs with Astro landing, Media Studio, new VISUALS scenes, and UI components (aeb6899)
- chore(landing): polish hero/page title and refresh generated snapshots (#679) (bdd03c5)

## [0.21.0] - 2026-12-18

### Added

- feat(web): open the last or first song in TABS and PLAYER instead of the empty screen (62d7e44)
- feat(web): add missing help tour guides and expand tour coverage (76b3215)
- feat(ui): lit skirt and spun-brass cap on the vintage knob and icons (d9708f6)
- feat: logo knob hero on the landing and power gate, cropped icons (b3715ca)
- feat(ui): flat axe badge on the logo knob (2db4545)
- feat(web): floating camera window that moves, resizes and goes fullscreen (#663) (280cdec)
- feat(web): match the catalog's model details to the block's when it plays that tone (1605c9f)
- feat(web): mark the catalog LOAD button active on the loaded tone (0ca3f29)
- feat(web): open the Tone3000 catalog from the model details dialog (737a7f8)
- feat(web): one gesture per screen, gesture ring and camera position help (#663) (b7dcb5a)
- feat(camera): header toggle with options menu and a Camera settings tab (#663) (aa85e04)
- feat(web): show the model image and title in the block inspector (2988afe)
- feat(theory,release): wire Listen fingering verdict, gesture nav, and release model fetch (aed6f1f)
- feat(motion,theory,visuals): implement Phases 4-7 of camera control (#663) (d92e254)
- feat(motion,midi,visuals): camera control first release (Phases 1-3) (#663) (88dc1d9)
- feat(ui): new knob logo, Machined wordmark and LogoKnob component (54df00d)
- feat(dsp): replace DaisySP Chorus with native Lagrange3 quadrature stereo chorus (#622) (8e04f51)

### Fixed

- fix(web): skip the hero backdrop on software-rendered GPUs (2dbf9aa)
- fix(web): drop HeroKnob's unused readout leftovers (0a6b205)
- fix(core): meter the mixer's raw input sum on its IN meter (7dba49d)
- fix(desktop): include <initializer_list> for the loopback check (ad298de)
- fix(camera): make tracking work and address review findings (#663) (41c9d7d)
- fix(e2e): open mobile Tools sheet before Settings in camera-control spec (417b6be)
- fix(core): hold chorus stereo width and address review findings (#622) (e170e5a)
- fix(core): address delay review findings (#623) (68373fb)
- fix(dsp): fix Delay resonant feedback Q, add HPF/DC blocker, transparent Digital, and richer Tape (#623) (813a672)

### Changed

- style(ui): fainter lathe rings on the knob cap (89359e4)
- DCO Remediation Commit for Paulo Pinho <pauloedspinho20@gmail.com> (ef8655f)
- Minor layout changes (9c1af85)
- Add "uppercase" prop to ButtonGroup in SettingsDialog (0cedad8)
- style(web): bigger model thumbnail, deeper panel shadow, accent scene slots (f4e36a9)
- style(web): strengthen panel borders and recess the inner panels (2287a5b)
- chore: drop regenerated landing release data from this branch (9deca5c)
- DCO Remediation Commit for Paulo Pinho <pauloedspinho20@gmail.com> (40c68f8)

## [0.20.0] - 2026-12-16

### Added

- feat(web): output volume on the mixer's main panel (#644) (31d7450)
- feat(web,ui): give each mixer channel its own panel (#644) (dd5cb9a)
- feat(core,web): per-input mixer delay and an Align button (#644) (7f563ad)
- feat(core,web): EQ output level, band types and 24 dB/oct cuts (#644) (2232337)
- feat: draw the EQ curve from the engine and drag its bands (#644) (da78751)
- feat: add mixer channel strips with mute, solo and meters (#644) (303aa3c)
- feat: add a phase flip to each mixer input (#644) (aed613b)
- feat(dsp): finish the filter's controls: depth, envelope times, voices, slopes (#619) (be85d15)
- feat(dsp): voice the filter's wah and ladder, and switch types cleanly (#619) (1fc93b5)
- feat(ui): left-labelled toggles and consistent dialog buttons (83e235b)
- feat(dsp): denser, steadier reverbs with ducking and a wider low cut (#618) (16dc2a3)
- feat(dsp): upgrade hall/room/plate/ER reverbs to FDN and Dattorro plate (#618) (14444d3)

### Fixed

- fix(core): stop block meters missing short peaks (#644) (dc166c7)
- fix(core): keep both sides of a stereo signal in mixer pan and amps (#644) (66db8fa)
- fix(core): crossfade block bypass and stop it replaying old audio (#644) (9430786)
- fix(core): stop EQ and cab cuts clicking and replaying old audio (#644) (faec351)
- fix(dsp): align the filter's dry path and retune envelope and drive (#619) (612e5a9)
- fix(core): let a bypassed delay ring out too (#618) (a5f4ccf)
- fix(core): let a bypassed reverb ring out (#618) (6f7b18e)
- fix(web): show the reverb values that are actually playing (#618) (00838cf)
- fix(dsp): level-match the new reverbs, fix plate decay and add a Level knob (#618) (02c8dbf)
- fix(dsp): repair TPT SVF damping, upgrade Filter Wah/Env/Ladder with 2x oversampling (#619) (f0cef1d)

### Changed

- test(web): follow the preset bar's renamed Save as button (b68600a)
- style(web,ui): polish preset bar, dialogs, param labels and onboarding popover (9b34e3c)
- revert: per-input mixer delay and the Align button (#644) (ff3f0f0)
- test(web): stop judging synth CPU by Playwright's Firefox (#595) (3697c5e)
- test(web): skip the mixer mute check when Firefox has no audio device (#644) (1134901)
- docs: add the mixer and EQ plan (#644) (b270b32)
- test(web): measure the mobile details sheet in one frame (#618) (3a98576)
- refactor(core): drop the Dragonfly name from the reverbs (#618) (31ac0ad)

## [0.19.0] - 2026-12-15

### Added

- feat(ui): pill-rounded HardwareButton & ButtonGroup and header icon polish (5922254)

## [0.18.0] - 2026-12-15

### Added

- feat(web): always show confirmation popup before closing tab or browser (393b306)
- feat(ui): tuning fork icon for the pitch shifter block, block icon polish (0a0ae1b)
- feat(dsp): rebuild the pitch shifter on Signalsmith Stretch and enable it (#320) (1a747df)
- feat(dsp): rebuild the pitch shifter on Signalsmith Stretch and enable it (#320) (40871a1)
- feat: enable Filter and Outboard blocks, add tempo sync to Filter (beefcd2)
- feat: enable Filter and Outboard blocks, add tempo sync to Filter (47b84fc)
- feat: synth factory patches, per-block presets, docs and landing (#596) (67a5e1e)
- feat(web): Mono Synth panel and palette entry (#595) (cebd513)
- feat(desktop): native MIDI input with libremidi (#594) (69b47d5)
- feat(core,vst3,web): MIDI note input to synth blocks (#593) (4817244)
- feat(core): Mono Synth grid block - params, config ABI and WASM (#592) (a19dc8f)
- feat(core): real-time audio-to-MIDI pitch tracker for guitar and bass (#591) (7aa9c72)
- feat(core): Mono Synth voice engine (#590) (2515b08)

### Fixed

- fix(e2e): resume the synth-midi AudioContext before module imports on Firefox (5a86b0e)
- fix(ci): React strokeWidth in block icons, update stale e2e labels (3fec3d3)
- fix(ci): update stale UI tests, skip non-portable whammy-up impulse golden (64df5e0)
- fix(web): model details Load closes the catalog and reports failures (abf3a12)
- fix(web): model details Load closes the catalog and reports failures (af4cf33)
- fix(web): stop preset switches leaving a blank grid; UI polish across views (eeabda3)
- fix(desktop): pin libremidi past v5.4.3 to fix the MSVC 14.52 build (996b75c)
- fix(core): use std::numbers::pi in the pitch tracker for MSVC (776ad02)

### Changed

- chore(dco): remediate missing sign-off on 393b3060 (97b5ec9)
- chore(dco): rename config to lowercase dco.yml and allow remediation commits (811313b)
- test(e2e): skip the audible synth-midi test where Firefox has no running AudioContext (192ce36)
- test(e2e): name the stalled step in the Web MIDI synth test (d430f17)
- test(web): loosen the synth CPU budget on Firefox (47cc2ba)
- test(web,vst3): e2e Web MIDI note and plugin note-path checks (#593) (b73c4a4)
- docs(synth): plan, corpus recording guide and pitch_labeler tool (#589) (bdf01d9)
- chore(deps-dev): bump fake-indexeddb from 6.2.5 to 6.2.8 (0bf2467)

## [0.17.1] - 2026-12-15

### Changed

- chore(dco): rename config to lowercase dco.yml and allow remediation commits (46c1b6e)

## [0.17.0] - 2026-12-10

### Added

- feat(tone3000): one Library card per model, like the ALL tab (637c7a8)

### Fixed

- fix(tone3000): card skeletons instead of loading spinners (ef8077d)
- fix(tone3000): show successful downloads/imports in green (be1fbf8)
- fix(tone3000): per-card image spinner and streamed pinned shelf (99fd11b)

## [0.16.1] - 2026-12-10

### Fixed

- fix(web): allow files.tone3000.com in connect-src for model downloads (ef607e0)

### Changed

- ci: revert desktop/plugin gating, correct deploy comments (583ed10)
- ci: cut redundant runs, fix labeler concurrency, drop dead deploy block (89237a9)

## [0.16.0] - 2026-12-10

### Added

- feat(capture): train NAM A2 models, with MRSTFT loss, stop and resume (0102335)
- feat(capture): offer 200 and 400 training epochs (8f8b65f)

### Fixed

- fix(web): allow assets.tone3000.com in connect-src for model downloads (3804e83)
- fix(web): allow landing manifest and Tone3000 assets in CSP (9170057)
- fix(web): make inspector UPLOAD NAM/IR work and persist the file (4fa06c1)
- fix(capture): stop NaN training on Apple GPUs, keep latency on non-reference pairs, step-by-step UI (891bef9)
- fix(capture): stop diverged training, correct clock drift, match NAM presets and metadata (9864393)
- fix(capture): read .nam v0.7 files from current nam-full (052aa06)
- fix(capture): make the local NAM CLI backend run current nam-full (1368138)
- fix(capture): hold out real validation audio, without silence or calibration clicks (f7c0c9a)
- fix(capture): make the WebGPU trainer train; fix loss window, loss scaling and probe level (72445d2)

### Changed

- test(capture): give the NAM loudness check room on slow CI runners (d50e546)
- docs(agents): add CAPTURE, shared/landing packages, new guards and env vars (4b4bb9d)
- docs(architecture): bring the ABI, status table and diagrams up to date (0b2aef6)
- docs(readme): describe all six views and what changed since (459205c)
- docs(capture): document recording, alignment, training and export (22db279)
- test(desktop): update bridge_test's per-kind param round-trip to the current blocks (0e638f1)

## [0.15.0] - 2026-12-10

### Added

- feat(web): fit a hardware Return's controls into the inspector row (#566) (05dbb78)
- feat(web): relay select beside the knob; browser channel hint (#566) (ae4e98f)
- feat(web): Align dry toggle for hardware Returns (#566) (bfddb5a)
- feat(desktop,vst3): setRelayCompensation bridge method (#566) (599ae4d)
- feat(core): delay compensation for hardware Returns (#566) (3c71678)
- feat(vst3): relay mute; refuse the latency ping (#566) (daf7fb6)
- feat(web): outboard loop controls for hardware Returns (#566) (b91288f)
- feat(desktop): relay mute and latency ping bridge methods (#566) (5b21d22)
- feat(core): relay mute and hardware latency ping (#566) (5b8c1d6)
- feat(web): interface channels in the Send/Return select (#566) (cb9cb8e)
- feat(desktop,vst3): hardware Send/Return I/O; fix plugin relay dispatch (#566) (95a1122)
- feat(core): hardware Send/Return relays via openaxe_process_io (#566) (018e597)
- feat(web): one Send/Return in the palette, numbered, linked by a select (#566) (fe0a73f)
- feat(core): single Send/Return kinds linked by bus number (#566) (a0cd6ee)
- feat(settings): theme, power on muted, update checks, tour reset, fuller backups (ec9b62d)
- feat(settings): open Settings on a tab, tour the tab strip, guard Load and tab close (9ad5df1)
- feat(settings): let the user turn off the unsaved-preset warning (bc50284)
- feat(settings): split the Settings dialog into tabs (9847d8f)
- feat(audio): session-only unmute, and let the power buttons answer the mic guard (9a2e02e)
- feat(audio): mute the live input when the built-in mic meets the built-in speakers (5d37b12)
- feat(theory): rotate chord diagrams to match the fretboard orientation (4c37b7e)
- feat(learn): drop-2/drop-3, shell and string-set voicings; CAGED shapes (9af4ecb)
- feat(learn): Theory toolbar and controls sidebar on the right (fcacab2)
- feat(learn): more backing styles, count-in, speed-up and mix (4d8edda)
- feat(learn): interactive circle of fifths in Theory (5cc9eb6)
- feat(learn): left-handed neck and fret range in Theory (a6e0c8c)
- feat(learn): sharps or flats preference for note names (e216fce)
- feat(learn): clean up generated Theory exercises (0badebe)
- feat(learn): Listen button in Theory, and labels on every select (0b113ba)
- feat(learn): Listen mode in Theory (59fb73c)
- feat(learn): build progressions by clicking in Theory (f481c9c)
- feat(tabs): remove C++ Studio Synth from tab sound selector (46a429b)
- feat(tabs): fix live tab mix bugs and add selectable MIDI sound engines (08e4c5e)

### Fixed

- fix(web): SceneBar skips a preset lookup that ends after unmount (87c6bbc)
- fix(core): a Send taking a used bus swaps with its owner (#566) (5af3717)
- fix(presets): stop a freshly loaded factory scene counting as unsaved (8124b02)
- fix(ui): put dialog help buttons beside the close button (1a12ad5)
- fix(tabs): address PR #556 review (4f9c5b3)
- fix(tabs): mobile CSS cascade, lead sheet layout, dark-sheet heatmap and Sound popover (#545) (ba79691)
- fix(tabs): SoundFont lifecycle, MIDI import accuracy and video export robustness (#544) (08345fb)
- fix(tabs): practice routine/wait-mode, capo math, dim7 voicing, sidebar, lead sheet and popover a11y (#543) (0034fa7)
- fix(tabs): shortcut collisions, destructive Mod+key edits, cursor focus and inputs (#542) (a59c266)
- fix(tabs): score-editing crashes, stuck note effects, autosave flush and rhythm corruption (#541) (610236e)
- fix(tabs): playback sync, stuck playbackRange, channel races and transport races (#540) (02ab066)
- fix(learn): start scale Position 1 on the root on the lowest string (f5caf02)
- fix(learn): dependable Print and Download on the Theory sheet (7154549)

### Changed

- test(web): read the THEORY sheet iframe without frameLocator (a62b83c)
- test(settings): wait for Clear Cache to enable before clicking it (e9ad92d)
- test(learn): e2e for backing tracks, the sheet in 12 keys and the library (37f6977)
- style(learn): pilot the #520 colour plan in Theory (c06085f)
- refactor(learn): split TheoryView into one component per mode (556b1ce)
- test(core): build synthetic SF2 fixture in midi_synth_test (61c679e)

## [0.14.0] - 2026-12-09

### Added

- feat(web): remove the format filter from the TONE3000 catalog dialog (44cd89e)
- feat(web): single-row catalog filters and constant dialog height (287cadf)
- feat(web): TONE3000 logo footer and responsive polish for the catalog dialog (2bfdf1b)
- feat(web): guided first-run onboarding with starter rig and model disclosure (01fd559)
- feat(web): curated 'Picked by OpenAxe' shelves in the TONE3000 catalog dialog (be02787)
- feat(web): promote Theory/Tabs/Player views, add YouTube/Spotify embeds, and port rauchg/vinyl turntable (52ff6ba)
- feat(ui): separate accent, on/playing, danger, and neutral selected states (#520) (64b7fbd)
- feat(learn): ear training in Theory (7634922)
- feat(learn): scale finder from the clicked notes in Theory (6868e4e)
- feat(learn): arpeggio view for chords in Theory (1690cfb)
- feat(learn): shareable THEORY links (5db6aa3)
- feat(learn): "Jam over this" turns a scale into a backing chart (d7df892)
- feat(learn): name the chord from clicked frets or keys in Theory (ded250b)
- feat(learn): root toggles, grouped scale catalog and tunings, proportioned neck (9354482)
- feat(learn): Theory review fixes and study tools (420c7b6)
- feat(learn): keyboard instruments in THEORY: instrument picker drives piano or fretboard views (37aad6c)
- feat(learn): remove quiz, fold backing into progressions, piano/guitar diagrams in sheet (605dcb7)
- feat(learn): printable reference sheet of a chord or scale family in THEORY (280fe37)
- feat(learn): iReal-style backing track generator in THEORY; accent vs LED colour plan (0bbbea0)
- feat(learn): roomy desktop layout for THEORY (c7397ed)
- feat(learn): track generated exercises' learning status; settings-specific file names (fc1d1c0)
- feat(learn): chord-to-scale hints in THEORY (f3e2c40)
- feat(learn): THEORY quiz (find the note, spell the degree) (789e594)
- feat(learn): sub-view selector in the library sidebar, tour step and e2e (e121d0e)
- feat(learn): TABS / PLAYER / THEORY sub-views with chord and scale study (4cdd1a8)

### Fixed

- fix(web): fall back to raw bytes when WebKit refuses to store a Blob in IndexedDB (64418a1)
- fix(web): fix mobile library drawer, Tone3000 catalog layout, and model details sheet (5289286)
- fix(learn): Theory review bugs and a neck that always fits (ae9731f)

### Changed

- test(web): match the catalog ALL tab by exact name in the mobile e2e (f43b64e)
- style(web): align the TONE3000 footer logo with its text and right-align the footer (a4d12fd)
- style(ui): refine Panel, Wordmark, BlockCard, SceneBar, and TheoryView styling (df3fd56)
- style(ui): bold HardwareButton label text (28a8714)
- chore(deps-dev): bump @chromatic-com/storybook from 5.3.0 to 5.6.1 (43e894c)

## [0.13.0] - 2026-12-05

### Added

- feat(ui): add Panel sublabel and BottomSheet subtitle for block names (dd626c1)
- feat(audio): add multi-channel output and input channel selectors across web and desktop (777fb28)
- feat(capture): add hardware duplex re-amping and optional desktop CLI bridge (e3885cc)
- feat(capture): implement core alignment, WebGPU WaveNet trainer, and Capture view (7c6f197)

### Fixed

- fix(web): never read destination.maxChannelCount on WebKit (2445668)
- fix(web): route stereo first and read channel count only once running (a6ba9b9)
- fix(web): skip destination reads on first stereo power-on (WebKit push-CI hang) (77b989a)
- fix(web): avoid redundant destination.channelCount writes on power-on (WebKitGTK deadlock) (bf7e1f0)
- fix(e2e): run CI Playwright with one worker and two retries (32347c6)
- fix(e2e): raise cross-browser test timeouts and remove racy reload setup (8ca4b9e)
- fix(ui): prevent SceneBar mobileSlots horizontal overflow on touch viewports (6e3b69a)
- fix(audio): multi-channel capture routing, shared probe tone, and channel-selection fixes (90baadb)
- fix(capture): generate non-silent safety probe, clear stale banner, and fix desktop channel clamp (f140f81)
- fix(capture): make capture view scrollable and support 4-channel Web re-amp routing (4ebe73d)

### Changed

- test(capture): raise timeout on CPU WaveNet convergence test (5c6661f)
- ci(release): auto-populate dev -> main PR title and changelog (3780c23)

## [0.12.0] - 2026-12-02

### Added

- feat(web): interactive onboarding and contextual help with Driver.js (21ce96c)

### Fixed

- fix(ui): keep HardwareKnob skirt gradient fixed in screen space (e3ef677)

## [0.11.0] - 2026-12-02

### Added

- feat(mobile): update mobile breakpoint, vertical grid, compact meters, and details dialog controls (60f894f)
- feat(ui): add inspector block icons and metronome context menu (d9407a0)
- feat(mobile): animate sheets, move visuals selector to sheet, and refine header controls (a24efe8)
- feat(mobile): add full-bleed VISUALS stage, scene strip, and controls sheet (48919d5)
- feat(mobile): adapt LEARN view, transport, and tab workspace for mobile (7006498)
- feat(mobile): adapt modals and browsers for mobile viewports (3530d75)
- feat(mobile): redesign RIG view with horizontal pedalboard and bottom-sheet inspector (2cb7f78)
- feat(mobile): add responsive foundation, mobile shell, and touch primitives (6df0fdf)
- feat(visuals): add Singularity black hole scene (e62f947)
- feat(ui): add vector HardwareKnob and adopt across web and landing (ec3ace7)

### Fixed

- fix(ui,e2e): fix SVG strokeWidth prop and mobile e2e failures (94f23b0)
- fix(ui,web): eliminate HardwareKnob drag re-renders, reflows, and SVG filter repaints (4f8d842)

### Changed

- chore(licenses): sync npm-packages.txt after dependency updates (a259038)
- chore(deps): update npm and GitHub Actions dependencies from open Dependabot PRs (ccfd4e6)
- style(ui): refine HardwareKnob skirt shadow inset and spread (d1e5aaf)

## [0.10.0] - 2026-12-01

### Added

- feat(visuals): support >60 fps and display-rate video export (fe49aba)
- feat(visuals): add Physarum and Ferrofluid scenes (8765ed5)
- feat(web): label mixer knobs by connected block, disable unconnected inputs (474c954)

## [0.9.0] - 2026-11-30

### Added

- feat(visuals): undo/redo for the VISUALS view (844548a)
- feat(web): put effect selects after knobs/faders, tweak compact panel and fader layout (5948456)
- feat: graphic EQ mode, EQ/output spectrum analyser, global tempo + tempo sync (a0b4ea4)
- feat(vst3): plugin editor on Linux (WebKitGTK), with real Linux VST3/CLAP bundles (22fb885)
- feat(web): add Procedural Fire visual (ported from procedural-fire) (4e19754)

### Fixed

- fix(core): build NamAmp's resampler on MSVC (1ea75a4)
- fix(core): resample NAM captures to their training rate; bump NAM core to d3189ed (92f9766)

### Changed

- test(vst3): update param-surface test and comments for the 32-entry slot stride (db47319)
- chore(vst3): bump iPlug2 d54f690 -> 1527935 (2026-11-27 master) (f6d78d3)
- chore(core): bump DSPark to v1.9.0, keeping shipped effects bit-for-bit (36eeade)

## [0.8.0] - 2026-11-27

### Added

- feat(web): add Neon Kaleidoscope and Inside Quantum Core visuals (1923ef3)
- feat(web): add Fluid Simulation visual (ported from WebGL-Fluid-Simulation) (0a24c6d)
- feat(power-gate): add a "Power on muted" button (f4ee1a0)

### Fixed

- fix(web): rename muted power button so e2e 'Power on' locators stay unique (fbb80c5)

## [0.7.0] - 2026-11-27

### Added

- feat(web): add Fractal Studio visual (Julia, Mandelbrot, Mandelbulb) (2ea67df)
- feat(visuals): add Neural Brain scene (d6d8c9e)
- feat(visuals): add Reaction Diffusion and Plasma Globe scenes (353c805)
- feat(visuals): add Cymatics scene (Chladni plate sand) (118e9d6)

### Changed

- chore(visuals): drop the Reaction Diffusion scene (784a2b5)

## [0.6.0] - 2026-11-25

### Added

- feat(web): media center and icon updates (1cfd0e8)
- feat(web): per-kind knob size, drop author line in block inspector (a367faf)
- feat(web): preset save flow, shared block chips, drag fix, collapsible visuals list (378a651)

### Fixed

- fix(web): keep mobile add-menu working after placing a block (8a662fe)
- fix(web): address review of the knob-drag lag fix (6eba463)
- fix(web): stop knob drags re-rendering the app and snapshotting per tick (d167222)
- fix(landing): keep the desktop nav inline (1fb0227)

### Changed

- test(web): make mobile stability e2e reliable (22c3084)
- style(web): inspector and scene bar spacing, panel header tweaks (55bf4a3)
- wip: carry over in-progress UI changes (402cfb9)

## [0.5.1] - 2026-11-23

### Changed

- ci(landing): run the landing build on PRs that edit pages.yml (1153073)
- ci(landing): stop deploying to GitHub Pages (4f0c91f)

## [0.5.0] - 2026-11-23

### Added

- feat(web): VISUALS view with audio-reactive three.js WebGPU scenes (#463) (b57c272)
- feat(media): score sections on waveform, smarter rhythm entry, and offline WebCodecs video export (#461) (b7a6601)
- feat(media): Media Center — backing-track player + tab viewer/editor (#205, #206) (#457) (109c6d0)
- feat(landing): redesign landing site, releases archive, and vendors ledger (#460) (8eee7b8)

### Fixed

- fix(release): push the release commit and tag in one atomic push (3ea96ed)
- fix(landing): read the version from VERSION, not three hardcoded copies (#456) (dcf3dd4)
- fix(release): deploy the landing to production, not a preview (#455) (4beb305)
- fix(release): mirror files to the GitHub Release, not directories (#454) (3101f0a)

## [0.4.2] - 2026-11-23

### Changed

- Dev to main (#462) (3c8e545)

## [0.4.1] - 2026-11-09

### Fixed

- fix(ci): make the plugin assert work on macOS's bash 3.2 (edc172d)
- fix(ci): do not fetch iPlug2 SDKs on Linux — iPlug2 has no Linux support (1e706ad)
- fix(plugin): align the MSVC runtime, and make CI actually build the plugin (335365d)

### Changed

- chore(ci): wire up the PR labeler, which was dead config (dd9780e)

## [0.4.0] - 2026-11-08

### Added

- feat(landing): update copy — remove GitHub/open-source refs, keep features + block names (393bc41)
- feat(ui): unify landing on design system + remove dead CSS (#425) (#426) (62b1aac)
- feat(ci): self-hosted Woodpecker CI on local Mac (#427) (#430) (263f3e2)
- feat(desktop): replace JUCE audio_devices with miniaudio (issue #374) (#375) (d34b83e)
- feat(dsp): replace GPL Dragonfly reverb + upgrade spring with permissive premium stack (#372) (#376) (c4b2ec4)
- feat(meters): slim stereo L/R rail meters (#385) (#386) (58cfc78)
- feat(ci): local CI runner mirroring GitHub PR legs (mac + linux docker) (#384) (8c7a7f4)
- feat(ui,midi): abstract ContextMenu + BlockCard right-click + knob MIDI-map (#369) (95c137e)
- feat(dsp): voice the phaser as an MXR Phase 90 (EVH) on dspark::Phaser (#370) (fb4c3bc)
- feat(meters): per-block IN meter in inspector, dB trim labels (#382) (792a705)
- feat(dsp): add high-pass / low-pass filters to IR/Cab block and EQ block (#377) (adfdab0)
- feat(ui): per-kind block palette, grid card refresh and param ordering (#363) (c07426b)
- feat(dsp): swap the chorus to DaisySP's chorus (#359) (#360) (0fe6acb)
- feat(dsp): spring tank reverb as a fifth reverb algorithm (#356) (dfe393a)
- feat(compressor,gate): gain-reduction / gate-open medium meters — red-only variant (#354) (fa84348)
- feat(ui): polish grid layout, meters and block cards (#349) (4e24343)
- feat: DI audition player in Input dialog (#277) (d9f03f3)
- feat(grid): vertical mobile layout with no horizontal scroll + touch alternatives (#346) (65ea0b6)
- feat(dsp): ping-pong is a Delay mode; delete the ping-pong-delay block (#330) (dbdcc30)
- feat(build): effects.config.json — compile-time gating for block kinds (#329) (78c9bdb)
- feat(tone3000): download-all with pick-to-load + variant list, fingerprint probe (#295) (389ccdf)
- feat(scenes): 512-slot preset bank + first-run factory pack setup (#287) (#289) (4efd74b)
- feat(ui): refresh inspector/card/palette layout, dialog & token system (#286) (00e73f5)
- feat(ui): custom header icons, design-system icon library, simplified block icons, vertical palette/card layout & semantic block colors (#275) (#276) (28b4928)
- feat: migrate web app to cloudflare pages, powergate funnel & update notify (#283) (7918e5a)
- feat(grid): add NAM block type and Send/Return routing blocks (#274) (#282) (bed9707)
- feat: undo/redo icons + keyboard shortcuts for graph edits (#269) (#284) (581a625)
- feat(dsp): add pitch shifter (whammy+detune), granular delay, filters, ring mod, rotary, tremolo stereo+harmonic (#268) (#272) (b944f7e)
- feat(landing): GitHub Pages marketing landing (design-system + SEO + release downloads) (#267) (48f1822)
- feat(blocks): hybrid dry/wet, slim_size, reverb expert, audit fixes (#263) (#265) (a4cbaad)

### Fixed

- fix(plugin): drop GIT_SHALLOW from the pinned iPlug2 fetch (#449) (17346f6)
- fix(vst3): register host-automation params (#390) + ship VST3/AU/CLAP Woodpecker bundles (#438) (c63ad49)
- fix(desktop): port path-traversal + Host validation fixes from the plugin's http server (#435) (b957aee)
- perf(web): stream-compile the core WASM module instead of buffering fully first (#437) (b39dd6a)
- fix(web): read releases + landing/download links from VITE_LANDING_URL (#440) (9597d46)
- fix(vst3,core): guard Amp slim-size realloc against the audio thread (#416) (#434) (388c74c)
- fix(release): real AU bundle + clean zip layout; landing reads R2 manifest (8745290)
- fix(ci): R2 upload with bucket-scoped token + .env fallback + staging (b49f83c)
- fix(ci): stage artifacts to dist-release before linux leg clears shared build dirs (3322ee9)
- fix(ci): Linux leg ships deb only (headless plugin — no bundles yet) (ca12efd)
- fix(ci): pass tag to collect-plugin-bundles in manual release (ab7badb)
- fix(ci): skip vst3_monitor_tap on emulated Linux (Rosetta seqlock deadlock) (1637e1d)
- fix(ci): rebuild linux CI image when arch mismatches the runner platform (2ebeb65)
- fix(dsp): per-family engine mix laws - linear / equal-power / additive with kill-dry (#388) (e0ecd57)
- fix(web): show loaded IR and browse/swap controls on cab blocks (#381) (faa9905)
- fix(dsp): level cab IRs to unit energy at load so input->cab stops clipping (#368) (3d54d3a)
- fix(meters): gradient level meters, real GR/gate meters, peak-dB readouts (#361) (#362) (0f659a6)
- fix(reverb): correct REVERB_KIND 9->8; feat(ui): universal Effect Details dialog + param descriptions (#351) (5d5cbdc)
- perf(ci): reduce PR build time — path filters, concurrency, ccache, job split (#353) (e8fae02)
- fix(dsp): harmonic tremolo cancelled its own signal at the crossover (#345) (99b9fc2)
- fix(infra): back-merge the release commit from main into dev automatically (#307) (e5e6f06)
- fix(plugin/desktop): connect the VST3 bridge, make the editor resizable, ship the UI (#301) (c94b8b8)
- fix(plugin): rename fallback tar to build-tree, ship bundles zip, fail CPack loudly (#292) (#294) (4808e3a)
- fix(release): include landing package in auto-bump git add (#291) (#296) (e066a3c)
- fix(ci): sync landing version and gate Pages deploy to main (#271) (1962779)
- fix(docs): render ARCHITECTURE Mermaid flowcharts on GitHub (#264) (7e5ad28)

### Changed

- ci: move the macOS leg off the retired macos-14 runner (#450) (a4621bd)
- chore(legal): ship third-party license texts and correct the notices (#447) (32c2e6f)
- ci!: retire self-hosted Woodpecker, run everything on GitHub Actions (#446) (d9c23f6)
- docs(ci): document the hybrid versioning/release method (#442) (b1000ed)
- security(web): add a Content-Security-Policy (#439) (a445608)
- test(core): remove golden entries for compiled-out effects (#436) (b391fda)
- chore: re-run dev CI after merge (#427) (f05243e)
- test(web): harden unit tests against flakes (#421) (07a49a5)
- epic(core): gapless preset/model switching — staged model bank + dual-graph A/B crossfade (#367) (#371) (2a1c531)
- ci: cut private-repo Actions spend — Linux-only PR legs, shared web dist, setup-js action (#380) (04329ea)
- Fix/all effects and reverb dialog (#358) (8d794f6)
- epic: finish OpenAxe rebrand — retire nam_studio_* ABI prefix (#311) (#348) (bce5203)
- test(dsp): golden-audio regression harness for every effect (#343) (c1d068a)
- refactor(dsp): share the modulated delay line, fix its off-by-one tap (#328) (4503113)
- test(web/e2e): wait for the scene switch to land before emptying the grid (#309) (a3456bd)
- docs(plugin): correct the AUv2 gate comment to aumf (#308) (8064862)
- build(deps-dev): bump playwright from 1.61.1 to 1.62.1 (#261) (0c9ba27)
- build(deps-dev): bump @playwright/test from 1.61.1 to 1.62.1 (#258) (17b64d4)
- build(deps-dev): bump jsdom from 27.4.0 to 30.0.1 (#257) (ec462a5)
- build(deps-dev): bump storybook from 10.5.8 to 10.5.10 (#262) (d4996e5)
- build(deps-dev): bump @storybook/react from 10.5.8 to 10.5.10 (#254) (7734660)
- build(deps-dev): bump typescript from 6.0.3 to 7.0.2 (#252) (8c7429d)
- build(ci): migrate preview deploy from Vercel to Cloudflare Pages (openaxe.pages.dev) (5b1a87e)
- build(deps): consolidate dependabot bumps — turbo 2.10.11, typescript 7.0.2, jsdom 30.0.1, storybook 10.5.10, playwright 1.62.1, setup-node v7, pnpm v6 (0d88546)
- build(deps-dev): bump turbo from 2.10.10 to 2.10.11 (#255) (57df1c2)
- build(deps-dev): bump @types/node from 24.13.3 to 26.2.0 (#251) (8e16900)
- chore(deps): update pnpm-lock.yaml — fix duplicated mapping and oxlint 1.80.0 (2aa1cac)
- build(deps-dev): bump oxlint from 1.78.0 to 1.79.0 (#253) (be23115)
- build(deps-dev): bump vite from 8.2.1 to 8.2.2 (#256) (8c252d7)
- build(deps): bump actions/upload-artifact from 4 to 7 (#247) (c349f34)
- build(deps): bump actions/checkout from 4 to 7 (#245) (ce98fe0)
- build(deps): bump actions/stale from 9 to 11 (#246) (17fa2e6)
- build(deps): bump softprops/action-gh-release from 2 to 3 (#248) (e283cd5)
- build(deps): bump actions/cache from 4 to 6 (#249) (867f6a3)

## [0.3.0] - 2026-09-16

### Changed

- Dev to main (#443) (3d2ceea)

## [0.2.9] - 2026-09-16

- Manual patch bump via workflow_dispatch

## [0.2.8] - 2026-09-01

### Changed

- Dev to Main (#347) (bf10cc2)

## [0.2.7] - 2026-08-30

### Changed

- Dev to main (#305) (3a5e407)

## [0.2.6] - 2026-08-27

### Changed

- Dev to Main (#297) (a5d8a67)

## [0.2.5] - 2026-08-27

### Changed

- Dev to Main (#290) (b3b39c1)

## [0.2.4] - 2026-08-24

### Changed

- Dev to Main (#270) (1d856c3)

## [0.2.3] - 2026-08-24

### Changed

- chore: dependabot PRs target dev, docs clarify dev as only base (648955c)

## [0.2.2] - 2026-08-24

### Added

- OSS hygiene: `CODE_OF_CONDUCT.md`, `SECURITY.md`, `SUPPORT.md`, `THIRD_PARTY_NOTICES.md`, issue/PR templates, `FUNDING.yml` (GitHub Sponsors), `dependabot.yml`, `labeler.yml`, `stale.yml`, `DCO.yml`
- VS Code: `WASM: Build core`, 5 drift `--check` tasks, `Build Storybook`, `.vscode/{extensions,settings,launch}.json` (Chrome + lldb for desktop/plugin/core)
- Repo: `.gitattributes` (binary/generated, `pnpm-lock.yaml` merge), package metadata (`repository`/`bugs`/`homepage`/`license`)

### Changed

- **Branching:** `dev → main` now via **merge commit** (`--no-ff`), not squash — fixes recurring `added in both` conflicts on `plugin.yml`/`CMakeLists.txt` (PR #244)
- **CI enabled:** `ci.yml`/`desktop.yml`/`plugin.yml` (added `pull_request` path-filtered) + 5 drift checks must pass; removed `AGENTS.md` disabled banner
- **Docs:** `README.md` platform statuses (Desktop Live, VST3 Beta, DSP/design-system Partial), full 46-task catalog + drift guards + WASM + branching; `CONTRIBUTING.md` expanded setup, branching, DCO (`git commit -s`), fork/unsigned notes; `AGENTS.md` fixed `cmake -S` typo
- `VERSION` 0.2.0 → 0.2.2; `LICENSE` copyright 2024-2026 OpenAxe Contributors

### Fixed

- Merge PR #244 locally via merge commit (took `dev` superset for `.github/workflows/plugin.yml` signing/installers + `packages/vst3/CMakeLists.txt` CPack block)

## [0.2.1] - 2026-08-23

### Fixed

- Tag `v0.2.1` (hot-fix docs) — no functional change since `0.2.0`; reconciled `VERSION` drift noted in release flow audit

## [0.2.0] - 2026-08-23

### Added

- feat(desktop): replace RtAudio with JUCE's audio_devices module (ee9a1ce)
- feat(core+web): drive the C++ graph from the web path via one rig worklet (118629b)
- feat(core+desktop): decode IR files in the core, finishing the audio path (9d1ced8)
- feat(core+web): IR convolution in the core, replacing the web-only ConvolverNode (945cfa6)
- feat(core+web+desktop): move the amp tone stack into C++ (d011ddb)
- feat(core+web): run the web app's amp on the C++ core, dropping the second NAM engine (561367c)
- feat(core+web+desktop): move block trims and the reverb control map into C++ (7c8b863)
- feat(web+desktop): add no-sound mode + device selector, use it to survive audio-hardware contention (2370f92)
- feat(core+desktop+web): implement bypass and master bus on the native path (issue #42) (faa8fd8)
- feat(core+web): single source of truth for effect-param schema (issue #51) (a9c7261)
- feat(desktop): remove Web Audio entirely from the native path (d2f9ff0)
- feat(desktop): debug logging, crash backtrace, and webview devtools toggle (051e4c5)
- feat(desktop): native desktop app reusing the web UI (issue #15) (48e4286)
- feat(grid): protect cables, sonner toasts, smarter auto-wiring, cable follow (c3c8acb)
- feat(core+web): replace synthetic Mix/Level with native DSP controls (904f92e)
- feat(core+web): add DSPark Compressor, EQ, Noise Gate, Tremolo DSP + WASM + web UI (ac63b1a)
- feat(core+web): add Delay (3 models) and Ping-Pong Delay DSP + WASM + web UI (0b2df32)
- feat(core+web): add Chorus, Flanger, Phaser DSP wrappers, WASM worklets, and web UI (1a82d80)
- feat(web): add Dragonfly Reverb algorithm selector (Hall, Room, Plate, Early Reflections) (33c7db1)
- feat(web): wire Tube Screamer, Zen Drive, MXR Distortion+ drive models to WASM + web UI (eeda18e)
- feat(core): add Tube Screamer, Zen Drive, MXR Distortion+ drive models (dc4471c)
- feat: wire Diode Clipper into a new Drive BlockKind, end to end (#14, #22) (70d67db)
- feat(core): wrap BYOD's Diode Clipper (#14) (8056f3c)
- feat(web): disable not-yet-migrated effect blocks, show DSP vendor in inspector (c6031c9)
- feat(web): expose Dragonfly Reverb's Width/Predelay/Spin/Wander/Early Send (7a2d0c3)
- feat(web): compile packages/core to WASM, replace Freeverb with real Dragonfly Reverb (#22) (d37b29a)
- feat(core): add real-time extern "C" processing ABI (#14) (efa3fdf)
- feat(core): wrap remaining 3 Dragonfly Reverb algorithms, fix symbol collision (0111365)
- feat(core): wrap Dragonfly Hall Reverb with full 18-parameter surface (c900da6)
- feat(core): vendor DSP libraries, port audio graph engine, wrap NAM inference (#14) (d121118)
- feat(monorepo): scaffold pnpm + Turborepo workspace (#13) (1a7300a)
- feat(design-system): clean up Tone3000Browser CSS, replace buttons with shared component (b9ac7b2)
- feat(design-system): migrate 6 more dialogs to shared Dialog (cbeb188)
- feat(design-system): scaffold Storybook 8, write stories for all primitives and shared components (2eb725b)
- feat(design-system): migrate dialogs to shared components, deduplicate CSS (302d2fb)
- feat(design-system): extract tokens, add missing properties, fix naming, create shared components (5564786)

### Fixed

- fix(core+web): align grid dims TS<->C++ and rebuild WASM (#61) (#95) (0a108b6)
- fix(desktop): drop MessageManager::deleteInstance() to stop teardown crash (8d23f6a)
- fix(desktop): populate native device list so the FM3 and others are selectable (8069832)
- fix(desktop): only show the default audio device in the Input/Output pickers (269e49e)
- fix(desktop): delete JUCE MessageManager singleton on AudioIO teardown (3fed8dc)
- fix(desktop): harden StudioBridge::Call against stack-lifetime hazard (issue #59) (d596eaf)
- fix(web): serialize native audio engine start/stop to prevent races (b7410e7)
- fix(core+web): fix web rig message protocol so audio reaches blocks and output (89b253e)
- fix(desktop+web): account for Windows' multi-config nam_desktop.exe path, fix a flaky e2e locator (91e91eb)
- fix(desktop): stage into CPack's real staging dir, spawn pnpm through a shell on Windows (0f82bc0)
- fix(desktop): link ws2_32 on Windows for http_server.cpp's raw Winsock calls (0035e9d)
- fix(core): include <mutex> in engine.cpp for std::unique_lock (4b21b4a)
- fix(desktop): move POSIX socket headers behind the existing Windows guard (d139e22)
- fix(desktop): guard CrashHandler out on Windows, fixing the MSVC build (68e2cc9)
- fix(ci): exclude @nam/desktop from build-and-test's build step (30a91ca)
- fix(vercel): scope Vercel's build to @nam/web, stop it building the desktop app (f742182)
- fix(ci): fix format:check - prettier can't parse CMakeLists.txt, ignore generated WASM glue (41e4621)
- fix(desktop): refuse mismatched input/output devices instead of crashing or feeding back (issue #53) (e3a15d1)
- fix(web): harden audio lifecycle - suspend/resume, device loss, WASM errors (issue #49) (2f09ff3)
- fix(desktop): surface dropped effect params instead of silently ignoring them (issue #41) (d5296dd)
- fix(desktop): remove the audio-thread mutex, recover from suspend timeout (issue #43) (93932a1)
- fix(desktop): clamp I/O channels to device capabilities (issue #15) (bf46c8b)
- fix(web): ship wasm to prod and stop p5 parsing the bundle (c660e46)
- fix(core): update compressor param-count tests for the new Mix param (7 -> 8) (23e6f68)
- fix(e2e): pin Playwright 1.61.1 (WebKit PushAPIEnabled) and extend stability-test timeout (6747f0f)
- fix(core): Chorus/Flanger output wet-only signal; Phaser negative frequency clamp (6e03286)
- fix(e2e): update tests for disabled effect kinds and async WASM Reverb (9065693)
- fix(monorepo): declare Vite env vars in turbo.json, move .env files into apps/web (9dbf5cc)
- fix(e2e): update VS Code tasks and e2e tests for pnpm + current app UI (81fa7b3)
- fix: correct AudioArt import casing after folder rename (5d0554f)

### Changed

- Dev (#220) (0417d3e)
- Dev to main (#212) (03bc690)
- Dev (#105) (04117cf)
- Dev (#99) (82a4c73)
- Dev (#97) (6dfce48)
- chore(core+web): finish #55 cleanup - delete dead effect classes, fix desktop reverb routing (42dca5c)
- docs: define the C++-first boundary across web, desktop and plugin targets (0ea155c)
- docs(core): comment every function and document the DSP algorithms (187490e)
- chore(repo): run and build web + desktop independently or together (3a85c6d)
- chore(core+desktop+web): remove Drive effect and unused vendored DSP deps (f934a0e)
- test(desktop+core): stress-test concurrent mutation, fix a real block_states_ race (issue #52) (842f831)
- docs(root): cross-reference the desktop app commands and debugging guide (7cf9fe4)
- docs(desktop): add useful commands and debugging guide to README (2e53e65)
- Multiple layout changes and fixes (01da848)
- Documentation in chorus, flanger and phaser dsp headers (0b8a95a)
- Layout fixes (0f242ec)
- Bug fix (b4dcda3)
- chore(tasks): add composite setup task for web + C++ engine (a76d4c8)
- docs: add C++ build requirements to README, VS Code tasks for packages/core (bd7e076)
- docs(core): record LSP Suite/AnalogTapeModel scouting findings (bcdf90f)
- refactor(core): drop RTNeural, pedals will be NAM captures instead (a1e6fcb)
- Lint fix (6e95db6)
- Bug fix (f24406f)
- bug fixes (efb9d64)
- Bug fix (0845f91)
- chore(design-system): enable a11y error mode in Storybook, audit passes (d6ab085)
- refactor(components): move top-level dialogs into components/global/ (5de5fc6)
- refactor(components): organize all components into per-component folders (1ad2b04)
- refactor(design-system): organize shared components into per-component folders (d515e70)
- update readme (1e41dca)
- Fix tests (3309f6a)
- Multiple bug fixes (cdaf3c1)
- Multiple layout features and bug fixes (c5f95be)
- Multiple layout changes (f9014a9)
- Multiple developments (b9c7fb3)
- Use an outline instead of a border for the block card (5304185)
- Add preset scenes with MIDI control, a Splitter block, and NAM bypass (5669d56)
- Fix effect params (Mix/Level etc.) bleeding between different blocks (6fde398)
- Add Mix/Level knobs to every effect and in/out level to NAM model blocks (f2ae942)
- Move I/O into the header, add inspector bypass/meter, theme Tone3000 UI (a95e5b2)
- Fix every effect silently passing audio through unprocessed (1cee2f5)
- Gate the app behind a power-on overlay; fix silent Tone3000 import failure (f16f5c7)
- Fix Tone3000 import silently not reaching a just-added block (0e0c170)
- Add Playwright e2e suite, wire into CI, and add a Tone3000 My Models scope (08ba32a)
- Grid UX fixes, tone stack, Tone3000 catalog upgrades, and hardware polish (02900f7)
- Add tuner. Fix core blocks (7cdc75e)
- Add tuner. (0e5d909)
- Replace dual-chain rig with a routing-grid architecture (78a4b24)
- Show tone images in ChannelStrip amp/cab screens and Library tab (e00ef1b)
- Add amp tone controls (Bass, Mid, Treble, Presence) + slim size selector (c41da46)
- Live device switching — reconnect mic when input device or channel routing changes (d7f5160)
- Implement Tone3000 integration and Audio I/O management (ea717c4)
- Add effect parameter editing to FX slots (eecc3d9)
- Add light/dark theme, local model/IR loading, and functional FX slots (354abba)
- Add hardware-inspired UI: design system, primitives, dual-chain rack (c819c5d)
- Add local-first preset management with full state round-tripping (dc89dff)
- Add effects suite: 10 native-DSP effects plus ordering/bypass chain (f71a060)
- Add dual-chain rig, stereo mixer, and reactive channel-strip state (0eb2ce1)
- Add NAM WASM engine wrapper with IR convolution and asset cache (7b63595)
- Scaffold Vite + React + TS app with tooling and licensing (b9ffccc)

### Changed

- Rebrand: "NAM Web Studio" is now **OpenAxe** (#151). npm scope `@nam/*` →
  `@openaxe/*`; CMake projects/options/targets and env vars
  (`OPENAXE_UI_URL`, `OPENAXE_DESKTOP_DEBUG`) renamed; new OpenAxe logo,
  favicon set, PWA icons and desktop app icons. The `extern "C"` ABI prefix
  `openaxe_*` is deliberately unchanged — it is baked into the committed
  prebuilt WASM artifacts and can only move atomically with a rebuild (see
  `packages/core/include/openaxe/api.h`). Persisted storage names (IndexedDB
  `nam-web-studio`, localStorage keys, the desktop keychain service) are also
  unchanged so no user data is orphaned.

### Added

- Versioning system: a single `VERSION` file drives every `package.json`'s version and both
  CMake projects' `project()` version, checked in CI (`scripts/sync-version.mjs`). Pushing a
  `v*` tag now builds and publishes desktop installers to a GitHub Release
  (`.github/workflows/release.yml`) (#54).
