import type { AppViewId } from '../appViews'
import { useSettingsStore, type SettingsTab } from '../state/settingsStore'
import type { TourDefinition, TourHelpers, TourId, TourRuntimeContext, TourStepSpec } from './types'

const T = (id: string) => `[data-tour="${id}"]`

function buildWelcomeSteps(ctx: TourRuntimeContext): TourStepSpec[] {
  const steps: TourStepSpec[] = [
    {
      title: 'Welcome to OpenAxe',
      description:
        'Your amp, cabinet, effects, practice center, and audio-reactive visuals workspace — all running on one real-time DSP engine.',
    },
  ]

  if (ctx.isMobile) {
    steps.push({
      element: T('mobile-tabbar'),
      title: 'Switch Views',
      description: ctx.showMedia
        ? 'Jump between RIG (signal chain), THEORY, TABS, PLAYER, VISUALS (3D audio-reactive scenes), and CAPTURE (local .nam training).'
        : 'Jump between RIG (signal chain), VISUALS (3D audio-reactive scenes), and CAPTURE (local .nam training).',
      side: 'top',
    })
  } else {
    steps.push({
      element: T('nav-views'),
      title: 'Switch Views',
      description: ctx.showMedia
        ? 'Switch between RIG (your tone & pedalboard), THEORY, TABS, PLAYER, VISUALS (audio-reactive 3D scenes), and CAPTURE (local .nam training).'
        : 'Switch between RIG (your tone & pedalboard), VISUALS (audio-reactive 3D scenes), and CAPTURE (local .nam training).',
      side: 'bottom',
    })
  }

  steps.push(
    {
      element: T('scene-bar'),
      title: 'Presets & Scenes',
      description:
        'A preset is one rig with 8 scenes: 8 sounds you can switch from the bar below, with keys 1–8, or via MIDI. Hit SAVE to keep your changes in all 8.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('rail-input'),
      title: 'Input Rail & Tuner',
      description: ctx.isPluginShell
        ? 'Monitor incoming DAW track levels, adjust input trim, and open the silent precision tuner anytime.'
        : 'Pick your audio input or play built-in DI guitar samples, dial input trim, and open the full-screen silent tuner.',
      side: 'right',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('signal-grid'),
      title: 'Signal Grid & Semi-Auto Wiring',
      description:
        'Drop blocks onto any cell. The first block wires IN → OUT automatically, and dropping between connected blocks splices cleanly into the cable.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
  )

  if (!ctx.isMobile) {
    steps.push({
      element: T('block-palette'),
      title: 'Block Shelf',
      description:
        'Drag amps, cabs, pedals, dynamics, modulation, delays, and reverbs from the shelf onto the grid — or click any empty + cell.',
      side: 'top',
      beforeEnter: (h) => h.ensureView('rig'),
    })
  }

  steps.push({
    element: T('rail-output'),
    title: 'Output Rail & Preset Level',
    description: ctx.isPluginShell
      ? 'Check stereo output metering, set the Preset level, or hit MUTE before your signal returns to the DAW.'
      : 'Check stereo output metering, set the Preset level or MUTE the rig, and choose your output device.',
    side: 'left',
    beforeEnter: (h) => h.ensureView('rig'),
  })

  if (!ctx.isMobile) {
    steps.push(
      {
        element: T('header-tempo'),
        title: 'Tempo & Utilities',
        description:
          'Right-click the metronome for BPM, tap tempo, and time signature. Undo/Redo, MIDI Learn, and Audio Settings live right beside it.',
        side: 'bottom',
      },
      ...(ctx.isPluginShell ? [] : [cameraStep(), mixerStep()]),
      {
        element: T('header-help'),
        title: 'Contextual Help Anytime',
        description:
          'Click ? whenever you want a tour of the active view, a topic deep-dive, or keyboard shortcuts. You can also click ? inside any dialog.',
        side: 'bottom',
        align: 'end',
      },
    )
  } else {
    if (!ctx.isPluginShell) steps.push(cameraStep())
    steps.push({
      element: T('header-help'),
      fallbackElement: T('mobile-header-tools'),
      title: 'Help & Tools Anytime',
      description:
        'Open the Tools menu (⋯) anytime for Help & Tours, Settings, MIDI mappings, and theme switching.',
      side: 'bottom',
      align: 'end',
    })
  }

  return steps
}

function mixerStep(): TourStepSpec {
  return {
    element: T('header-mixer'),
    title: 'Global Mixer',
    description:
      'Balance your rig against the metronome, backing tracks, and tabs, or mute everything at once. Click here or press M.',
    side: 'bottom',
    skipIfMissing: true,
  }
}

/** Skipped where there is no camera button. */
function cameraStep(): TourStepSpec {
  return {
    element: T('header-camera'),
    title: 'Camera Control',
    description:
      'Move to play: your head, mouth and hands can turn knobs, drive VISUALS and move through THEORY hands-free. Click to switch the camera on and open a camera window you can move, resize or make fullscreen; right-click or long-press for options. The picture never leaves your device.',
    side: 'bottom',
    skipIfMissing: true,
  }
}

function buildRigSteps(ctx: TourRuntimeContext): TourStepSpec[] {
  const steps: TourStepSpec[] = [
    {
      element: T('scene-bar'),
      title: 'Presets & 8 Scenes',
      description:
        'Click PRESETS for the full list or step with the arrows, tap scenes 1–8 (or press keys 1–8) to change sound, and use SAVE to store changes.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('rail-input'),
      title: 'Input, Trim & Built-in Tuner',
      description: ctx.isPluginShell
        ? 'Check your dry input meter, adjust Trim, or tap the live Tuner display to mute output while tuning.'
        : 'Click INPUT to pick an interface or audition DI guitar samples, adjust Trim, or tap the live Tuner for full-screen silent tuning.',
      side: 'right',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('signal-grid'),
      title: 'Signal Grid',
      description:
        'Arrange blocks across rows and columns for serial or parallel chains. Drag jacks to rewire, or click a cable badge to disconnect.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
  ]

  if (!ctx.isMobile) {
    steps.push({
      element: T('block-palette'),
      title: 'Block Shelf',
      description:
        'Drag any amp, cab, or effect onto an empty cell. Dropping between two wired blocks automatically splices the cable.',
      side: 'top',
      beforeEnter: (h) => h.ensureView('rig'),
    })
    steps.push({
      element: T('block-card'),
      fallbackElement: T('block-inspector'),
      title: 'Block Controls & Inspector',
      description:
        'Select any block on the grid to edit its knobs, meters, and Tone3000 models in the Inspector panel.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    })
  } else {
    steps.push({
      element: T('block-card'),
      fallbackElement: T('signal-grid'),
      title: 'Tap Blocks & Cables',
      description:
        'Tap + Add or an empty cell to place a block, tap any block to inspect its knobs, or toggle Wire mode to connect jacks.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    })
  }

  steps.push({
    element: T('rail-output'),
    title: 'Output & Preset Level',
    description:
      'Watch stereo output clipping on the meter, adjust the Preset level, or hit MUTE instantly.',
    side: 'left',
    beforeEnter: (h) => h.ensureView('rig'),
  })

  return steps
}

function buildGridRoutingSteps(ctx: TourRuntimeContext): TourStepSpec[] {
  const steps: TourStepSpec[] = [
    {
      element: T('rail-input'),
      title: '1. Input & DI Audition',
      description: ctx.isPluginShell
        ? 'Your DAW feeds the left input rail. Set Trim so peaks sit cleanly in the green.'
        : 'Open INPUT to select your audio device/channel or play dry guitar DI loops while dialing in tones hands-free.',
      side: 'right',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('tuner-trigger'),
      fallbackElement: T('rail-input'),
      title: '2. Silent Precision Tuner',
      description:
        'Tap the live tuner readout anytime for a full-size strobe/needle tuner that mutes output while you tune.',
      side: 'right',
      beforeEnter: (h) => h.ensureView('rig'),
    },
  ]

  if (!ctx.isMobile) {
    steps.push({
      element: T('block-palette'),
      title: '3. Placing Blocks',
      description:
        'Drag a block from the shelf or click any + cell on the grid. Core blocks (Amp, Amp+Cab, Pedal, Cab) load neural NAM models or IRs.',
      side: 'top',
      beforeEnter: (h) => h.ensureView('rig'),
    })
  }

  steps.push(
    {
      element: T('signal-grid'),
      title: '4. Semi-Automatic Cabling',
      description:
        'Drop a block between two connected blocks to splice it inline, or drag from an output jack to an input jack for parallel Split/Mix paths.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('block-card'),
      fallbackElement: T('signal-grid'),
      title: '5. Block Cards & Tone Screens',
      description:
        'Click a block to select it, click its screen to browse Tone3000 models/IRs, or toggle its bypass dot.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
  )

  if (!ctx.isMobile) {
    steps.push({
      element: T('block-inspector'),
      title: '6. Block Inspector & Meters',
      description:
        'Fine-tune parameters, inspect per-block IN/OUT meters, upload local .nam/.wav files, or open full Model/Effect details.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    })
  }

  steps.push({
    element: T('rail-output'),
    title: '7. Output & Mute',
    description:
      'Set the Preset level and monitor stereo output meters before audio reaches your speakers or DAW.',
    side: 'left',
    beforeEnter: (h) => h.ensureView('rig'),
  })

  return steps
}

function buildScenesPresetsSteps(): TourStepSpec[] {
  // The tour can start from the PRESETS dialog, which covers the rig.
  const showRig: TourStepSpec['beforeEnter'] = async (h) => {
    await h.closeDialog('presets')
    await h.ensureView('rig')
  }
  return [
    {
      element: T('scene-slots'),
      title: '8 Scenes per Preset',
      description:
        'Scenes share the preset’s blocks and cables. Each has its own bypasses and effect settings, and picks a channel on every amp and cab. Click one or press keys 1–8 to switch without a gap. EDIT names, colours, copies and levels it.',
      side: 'bottom',
      beforeEnter: showRig,
    },
    {
      element: T('channel-selector'),
      fallbackElement: T('signal-grid'),
      title: 'Channels A to D',
      description:
        'Select an amp, pedal or cab: it holds 4 models or IRs, each with its own knobs. The letter you pick is for this scene. Knobs belong to the channel, so a change is heard in every scene that uses it.',
      side: 'bottom',
      beforeEnter: showRig,
    },
    {
      element: T('scene-save'),
      title: 'Save & Browse Presets',
      description:
        'SAVE turns active whenever something differs from the saved preset, and stores all 8 scenes. REVERT goes back to the last save. Click PRESETS for the full list.',
      side: 'bottom',
      beforeEnter: showRig,
    },
    {
      element: T('presets-io'),
      fallbackElement: T('presets-list'),
      title: 'Preset Library & JSON Export',
      description:
        'Save snapshots of your entire rig (blocks, cables, and all 8 scenes), or import and export individual presets as JSON.',
      side: 'bottom',
      waitForSelector: T('presets-list'),
      beforeEnter: async (h) => {
        await h.ensureView('rig')
        await h.ensureDialog('presets')
      },
    },
    {
      element: T('presets-search'),
      fallbackElement: T('presets-list'),
      title: 'Search & Filter Presets',
      description:
        'Filter your saved presets by name or tags to jump straight to the tone you need.',
      side: 'bottom',
      waitForSelector: T('presets-list'),
      beforeEnter: async (h) => {
        await h.ensureView('rig')
        await h.ensureDialog('presets')
      },
    },
    {
      element: T('presets-list'),
      title: '512 Preset Places',
      description:
        'Every preset has a number that MIDI can call. Tag presets, or MOVE one to swap places with another.',
      side: 'top',
      waitForSelector: T('presets-list'),
      beforeEnter: async (h) => {
        await h.ensureView('rig')
        await h.ensureDialog('presets')
      },
    },
  ]
}

function buildTone3000Steps(): TourStepSpec[] {
  return [
    {
      element: T('t3k-scope'),
      title: 'Tone3000 Catalog',
      description:
        'Switch between All community captures, your cached local Library, Favorites, and My Models.',
      side: 'bottom',
      waitForSelector: T('t3k-scope'),
      beforeEnter: (h) => h.ensureDialog('tone3000'),
    },
    {
      element: T('t3k-picks'),
      fallbackElement: T('t3k-filters'),
      title: 'Picked by OpenAxe',
      description:
        'Popular creators and pinned captures for this block type to start from. Search or filter anytime, or use Browse full catalog.',
      side: 'top',
      waitForSelector: T('t3k-filters'),
      beforeEnter: (h) => h.ensureDialog('tone3000'),
    },
    {
      element: T('t3k-search'),
      title: 'Search & Filter Gear',
      description:
        'Search the gear for this block by keyword, or sort by trending, newest or most downloaded.',
      side: 'bottom',
      waitForSelector: T('t3k-search'),
      beforeEnter: (h) => h.ensureDialog('tone3000'),
    },
    {
      element: T('t3k-results'),
      fallbackElement: T('t3k-filters'),
      title: 'Inspect & Load Captures',
      description:
        'Open any capture to view its Tone Fingerprint and files, download it to your local cache, or load it into an Amp/Cab block.',
      side: 'top',
      waitForSelector: T('t3k-filters'),
      beforeEnter: (h) => h.ensureDialog('tone3000'),
    },
  ]
}

function buildMidiSteps(): TourStepSpec[] {
  return [
    {
      element: T('midi-status'),
      title: 'MIDI Hardware Status',
      description:
        'Enable Web MIDI (or native MIDI in desktop/plugin) and choose a specific controller or listen to all connected inputs.',
      side: 'bottom',
      waitForSelector: T('midi-status'),
      beforeEnter: (h) => h.ensureDialog('midi'),
    },
    {
      element: T('midi-mappings'),
      fallbackElement: T('midi-status'),
      title: 'Footswitch & Parameter Bindings',
      description:
        'Map Note On, CC, or Program Change messages to scenes 1–8, presets, or any effect knob.',
      side: 'top',
      waitForSelector: T('midi-status'),
      beforeEnter: (h) => h.ensureDialog('midi'),
    },
    {
      element: T('midi-learn'),
      fallbackElement: T('midi-status'),
      title: 'MIDI Learn',
      description:
        'Click Learn on any action and press a footswitch or turn a pedal — OpenAxe binds it automatically and saves it with your rig.',
      side: 'top',
      waitForSelector: T('midi-status'),
      beforeEnter: (h) => h.ensureDialog('midi'),
    },
  ]
}

function buildTheorySteps(): TourStepSpec[] {
  return [
    {
      element: T('theory-modes'),
      fallbackElement: T('theory-view'),
      title: 'Theory Modes',
      description:
        'Switch between Scales, Chords, Progressions, Circle of Fifths, Sheet/Chart Builder, and Ear Trainer — all sharing your root and instrument.',
      side: 'bottom',
      waitForSelector: T('theory-view'),
      beforeEnter: (h) => h.ensureView('theory'),
    },
    {
      element: T('theory-instrument'),
      fallbackElement: T('theory-view'),
      title: 'Instrument, Tuning & Spelling',
      description:
        'Pick 6/7/8-string guitar, bass, or keyboard, switch tunings, and choose sharps, flats, or key-aware note spelling.',
      side: 'bottom',
      waitForSelector: T('theory-view'),
      beforeEnter: (h) => h.ensureView('theory'),
    },
    {
      element: T('theory-stage'),
      fallbackElement: T('media-stage'),
      title: 'Interactive Neck, Keyboard & Live Listening',
      description:
        'Click any fret or key to hear notes, inspect voicings and intervals, or turn on live guitar pitch listening in Ear Trainer and scales.',
      side: 'left',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('theory'),
    },
    {
      element: T('theory-controls'),
      fallbackElement: T('theory-stage'),
      title: 'Root, Capo, Neck Range & Study in Tabs',
      description:
        'Pick your root/key, set capo or left-handed orientation, audition backing progressions, and click Study in tabs to generate a playable exercise.',
      side: 'left',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('theory'),
    },
    {
      element: T('media-library'),
      fallbackElement: T('media-stage'),
      title: 'Generated Exercises Library',
      description:
        'Every exercise you send from Theory is saved here with tags and learning status so you can reopen it in Tabs anytime.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('theory'),
    },
  ]
}

function buildTabsSteps(): TourStepSpec[] {
  return [
    {
      element: T('tab-new-song'),
      title: 'Create a New Tab Song',
      description:
        'Pick a title, artist, tempo, time signature, length, and starting instrument to generate a fresh AlphaTex tab directly in your library.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('tab-video-export'),
      title: 'Export Tab Video',
      description:
        'Render synced tab notation video (MP4/WebM) with custom resolution, frame rate, theme, track selection, and synth or recorded audio.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('tab-print-options'),
      title: 'Print & PDF Export',
      description:
        'Choose which tracks, stave layout (tab, standard notation, or both), page size, scale, and bars per row to print or save as PDF.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('media-library'),
      fallbackElement: T('media-stage'),
      title: 'Tab Library',
      description:
        'Organize Guitar Pro, MusicXML, AlphaTex, and MIDI tabs in one local library with tags, favorites, and setlists.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('tabs'),
    },
    {
      element: T('media-import'),
      fallbackElement: T('media-stage'),
      title: 'Import Tabs — or Write New',
      description:
        'Import individual tab files, scan an entire folder, or create a brand-new tab song from scratch.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('tabs'),
    },
    {
      element: T('media-filters'),
      fallbackElement: T('media-stage'),
      title: 'Filter by Status, Tags & Setlists',
      description:
        'Filter by learning status or tag, switch to Setlists, and search by title, BPM, or musical key.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('tabs'),
    },
    {
      element: T('media-stage'),
      title: 'Interactive Tab Workspace & Tools',
      description:
        'Open a score for synced notation, fretboard & chord library, track/soundfont mixer, drum lane, built-in AlphaTex editor, recording, print, and video export.',
      side: 'left',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('tabs'),
    },
    {
      element: T('media-practice'),
      title: 'Practice Panel & Wait Mode',
      description:
        'Open Practice for Wait Mode (pauses until you play the right note), progressive speed trainer, routines, and A-B loop presets.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('tab-toolbox'),
      title: 'Tab Edit Tools & AlphaTex',
      description:
        'Insert notes, durations, articulations, chords, repeats, and tempo/tuning changes — or edit raw AlphaTex directly.',
      side: 'right',
      skipIfMissing: true,
    },
    {
      element: T('tab-fretboard'),
      title: 'Interactive Fretboard & Piano Input',
      description:
        'Follow synced fingering live, click frets or keys to enter notes, or switch on step-entry to play notes directly from your guitar.',
      side: 'top',
      skipIfMissing: true,
    },
    {
      element: T('tab-drum-lane'),
      title: 'Drum Step Grid',
      description:
        'Program drum grooves beat by beat at 1/4, 1/8, or 1/16 resolution right inside the tab editor.',
      side: 'top',
      skipIfMissing: true,
    },
    {
      element: T('tab-inspector'),
      title: 'Tracks, Soundfonts, Sync & Tone Inspector',
      description:
        'Mute/solo individual tracks, swap MIDI soundfonts, configure Practice routines, sync a backing recording, or link ToneLink scenes.',
      side: 'left',
      skipIfMissing: true,
    },
    {
      element: T('tab-recording'),
      title: 'Recording Sync',
      description:
        'Pair an audio recording with your tab and place sync points so the score scrolls in lockstep with the real track.',
      side: 'left',
      skipIfMissing: true,
    },
    {
      element: T('media-setlists'),
      title: 'Setlists',
      description:
        'Group tabs into ordered setlists for gigs or practice routines, each remembering its own speed and transpose.',
      side: 'right',
      skipIfMissing: true,
    },
    {
      element: T('media-transport'),
      fallbackElement: T('media-stage'),
      title: 'Practice Transport',
      description:
        'Slow down difficult bars, set tight A-B loops, and add count-ins — all rendered cleanly with your guitar rig.',
      side: 'top',
      beforeEnter: (h) => h.ensureView('tabs'),
    },
    {
      element: T('media-tonelink'),
      fallbackElement: T('media-stage'),
      title: 'ToneLink Auto-Switching',
      description:
        'Give each section of a tab a preset and scene, so OpenAxe switches from clean to lead automatically as it plays.',
      side: 'bottom',
      skipIfMissing: true,
      beforeEnter: (h) => h.ensureView('tabs'),
    },
  ]
}

function buildPlayerSteps(): TourStepSpec[] {
  return [
    {
      element: T('media-library'),
      fallbackElement: T('media-stage'),
      title: 'Backing Track Library',
      description:
        'Organize audio backing tracks (mp3, wav, flac, ogg, m4a) and YouTube/Spotify embeds in one local library with tags, favorites, and setlists.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('media-import'),
      fallbackElement: T('media-stage'),
      title: 'Import Audio or Add Embeds',
      description:
        'Import individual audio files, scan an entire folder, or paste a YouTube/Spotify link to jam along directly inside Player.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('media-filters'),
      fallbackElement: T('media-stage'),
      title: 'Filter by Status, Tags & Setlists',
      description:
        'Filter by status or tag, switch to Setlists to queue songs for a gig or practice session, and search by title, BPM, or key.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('player-embed-form'),
      title: 'Add YouTube or Spotify Link',
      description:
        'Paste a YouTube or Spotify URL with an optional custom title and artist to jam along inside Player.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('media-setlists'),
      title: 'Setlists',
      description:
        'Build ordered setlists for gigs or practice routines — each song keeps its own speed and transpose and advances automatically.',
      side: 'right',
      skipIfMissing: true,
    },
    {
      element: T('media-stage'),
      title: 'Waveform, Markers & 3D Turntable',
      description:
        'Zoom into the waveform, drop section markers at the playhead, loop sections with a click, or enjoy the 3D vinyl turntable stage.',
      side: 'left',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('player-turntable'),
      title: '3D Vinyl Turntable Stage',
      description:
        'Switch between full Deck and macro Stylus camera angles, or toggle lightweight 2D mode anytime.',
      side: 'left',
      skipIfMissing: true,
    },
    {
      element: T('media-practice'),
      title: 'Practice Controls & Speed Trainer',
      description:
        'Dial in speed presets, progressive tempo ramp, semitone transpose, A-B loops, and track volume from the Practice popover.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('media-transport'),
      fallbackElement: T('media-stage'),
      title: 'Pitch-Preserving Practice Transport',
      description:
        'Slow down difficult passages, transpose semitones, set tight A-B loops, and add count-ins — all rendered cleanly after your guitar rig.',
      side: 'top',
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('media-tonelink'),
      fallbackElement: T('media-stage'),
      title: 'ToneLink Auto-Switching',
      description:
        'Give each marker of a track a preset and scene, so OpenAxe switches from clean to lead automatically as it plays.',
      side: 'bottom',
      skipIfMissing: true,
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('media-dock'),
      title: 'Mini-Player Dock',
      description:
        'Keep playing while you tweak your rig — the compact dock stays visible across views so you can play, pause, or jump back anytime.',
      side: 'top',
      skipIfMissing: true,
    },
  ]
}

function buildCaptureSteps(): TourStepSpec[] {
  return [
    {
      element: T('capture-steps'),
      fallbackElement: T('capture-view'),
      title: '4-Step .nam Capture Pipeline',
      description:
        'Capture and train neural amp or pedal models locally in four stages: Capture (load or record), Alignment, Train, and Audition & Save.',
      side: 'bottom',
      waitForSelector: T('capture-view'),
      beforeEnter: (h) => h.ensureView('capture'),
    },
    {
      element: T('capture-gpu'),
      fallbackElement: T('capture-view'),
      title: 'Training Backend (WebGPU / CPU)',
      description:
        'WebGPU trains WaveNet models directly on your GPU; browsers without WebGPU fall back to a CPU worker (and desktop can also use local nam-full CLI).',
      side: 'bottom',
      waitForSelector: T('capture-view'),
      beforeEnter: (h) => h.ensureView('capture'),
    },
    {
      element: T('capture-source'),
      fallbackElement: T('capture-view'),
      title: 'WAV Pair or Hardware Re-Amp',
      description:
        'Drop an existing dry/wet WAV capture pair, or switch to Hardware Re-Amp to play the calibration sweep through a real amp/pedal and record it live.',
      side: 'bottom',
      waitForSelector: T('capture-view'),
      beforeEnter: (h) => h.ensureView('capture'),
    },
    {
      element: T('capture-pair'),
      fallbackElement: T('capture-view'),
      title: 'Align, Train & A/B Audition',
      description:
        'Once your pair is loaded, OpenAxe checks latency & phase alignment, trains a WaveNet .nam model with live ESR loss plots, and lets you A/B audition before saving straight to your rig.',
      side: 'top',
      waitForSelector: T('capture-view'),
      beforeEnter: (h) => h.ensureView('capture'),
    },
  ]
}

function buildAudioIoSteps(ctx: TourRuntimeContext): TourStepSpec[] {
  return [
    {
      element: T('tuner-dialog'),
      title: 'Silent Precision Tuner',
      description:
        'Output is muted automatically while the full-size tuner is open so you can tune silently between songs.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('input-dialog'),
      title: 'Input Device, Channel & DI Audition',
      description: ctx.isPluginShell
        ? 'Pick which incoming channel mode feeds your rig, or loop built-in dry DI guitar/bass samples to dial in tones hands-free.'
        : 'Choose your audio interface and input channel (Ch 1, Ch 2, Stereo, or Ch 1+2), or play built-in dry DI guitar/bass loops while dialing in tones.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('input-ports'),
      title: 'Up to 4 Inputs',
      description:
        'Press + Add Input to run a second instrument, then cable its numbered jack on the grid. Each input has its own channel, trim, and mute. With two or more, Tuner / DI Target picks which one the tuner and DI samples use.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('output-dialog'),
      title: 'Output Device, Mute & Live Spectrum',
      description:
        'Select your output device, mute the rig while keeping its real-time spectrum visible, and verify tonal balance.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('output-ports'),
      title: 'Up to 4 Outputs',
      description:
        'Press + Add Output to feed a second amp, or to keep the click in your headphones. Cable blocks to its numbered jack, or pick it for the metronome, PLAYER, or TABS in the Global Mixer.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('rail-input'),
      title: 'Input Rail & Trim',
      description: ctx.isPluginShell
        ? 'Click INPUT to adjust channel routing or play DI loops, dial Input Trim, and tap the Tuner display anytime.'
        : 'Click INPUT to pick your audio device, add up to 4 inputs, or play DI audition loops. Adjust Trim, and tap the Tuner display anytime.',
      side: 'right',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('rail-output'),
      title: 'Output Rail & Preset Level',
      description: ctx.isPluginShell
        ? 'Click OUTPUT for the live spectrum, adjust the Preset level, or hit MUTE instantly.'
        : 'Click OUTPUT to pick your device, add up to 4 outputs, and see the live spectrum. Adjust the Preset level, or hit MUTE to silence the rig.',
      side: 'left',
      beforeEnter: (h) => h.ensureView('rig'),
    },
  ]
}

function buildGlobalMixerSteps(): TourStepSpec[] {
  const inMixer = {
    waitForSelector: T('global-mixer-dialog'),
    beforeEnter: (h: TourHelpers) => h.ensureDialog('global-mixer'),
  }
  return [
    {
      element: T('mixer-strips'),
      fallbackElement: T('global-mixer-dialog'),
      title: 'One Strip per Source',
      description:
        'Balance your rig, the metronome, PLAYER, and TABS. These settings stay put when you change preset, while the Preset knob on the output rail is saved with each preset.',
      side: 'top',
      ...inMixer,
    },
    {
      element: T('mixer-rig'),
      fallbackElement: T('global-mixer-dialog'),
      title: 'Pan, Mute, Solo & Level',
      description:
        'Every source has the same controls: pan, M to mute, S to solo, and a fader with a live meter. Solo as many strips as you like.',
      side: 'right',
      ...inMixer,
    },
    {
      element: T('mixer-metronome'),
      fallbackElement: T('global-mixer-dialog'),
      title: 'Metronome & Separate Outputs',
      description:
        'Start and stop the click here. Once you add a second output in the OUTPUT dialog, the metronome, PLAYER, and TABS strips get a menu to choose where they play, so you can keep the click in your headphones.',
      side: 'right',
      ...inMixer,
    },
    {
      element: T('mixer-player'),
      fallbackElement: T('global-mixer-dialog'),
      title: 'PLAYER, YouTube & Spotify',
      description:
        'Backing tracks play through this strip. YouTube follows its level, mute, and solo, but has no meter, pan, or output choice. Spotify keeps its own volume.',
      side: 'left',
      ...inMixer,
    },
    {
      element: T('mixer-master'),
      fallbackElement: T('global-mixer-dialog'),
      title: 'Master Level & Mute',
      description:
        'Sets the level of everything on every output. MUTE silences it all at once, while MUTE on the output rail only silences the rig.',
      side: 'left',
      ...inMixer,
    },
  ]
}

function buildBlockDetailsSteps(): TourStepSpec[] {
  return [
    {
      element: T('block-preset-bar'),
      fallbackElement: T('block-inspector'),
      title: 'Per-Block Presets',
      description:
        'Load curated factory presets or save, rename, revert, and reset your own per-block presets without changing the rest of your rig.',
      side: 'bottom',
    },
    {
      element: T('effect-details-controls'),
      title: 'Full Effect Console, EQ & Mixer',
      description:
        'Open Details on any block for the full parameter layout, interactive parametric/graphic EQ spectrum, parallel Split/Mix balance, or expert algorithm controls.',
      side: 'top',
      skipIfMissing: true,
    },
    {
      element: T('nam-model-details'),
      title: 'NAM Model Details & Variants',
      description:
        'See channels A to D with their models and the scenes that use them, inspect Tone3000 capture metadata, or switch between tone variants.',
      side: 'top',
      skipIfMissing: true,
    },
    {
      element: T('eq-graphic-panel'),
      title: 'Graphic EQ Faders',
      description:
        'Shape ten octave bands directly over the live spectrum, right-click any fader for MIDI Learn, or hit Flatten to reset.',
      side: 'top',
      skipIfMissing: true,
    },
    {
      element: T('mixer-panel'),
      title: 'Parallel Split/Mix Console',
      description:
        'Balance parallel paths with per-channel level faders, pan, phase invert, mute, solo, and live input/output meters.',
      side: 'top',
      skipIfMissing: true,
    },
    {
      element: T('relay-controls'),
      title: 'Hardware FX Loop & Latency Alignment',
      description:
        'Measure round-trip latency through your outboard pedals and click Align dry to keep parallel paths phase-locked.',
      side: 'top',
      skipIfMissing: true,
    },
    {
      element: T('block-monitor'),
      fallbackElement: T('block-inspector'),
      title: 'Per-Block Monitor Tap & Meters',
      description:
        'Solo-listen to the signal directly at this block’s output and check live IN/OUT level meters to dial in gain staging cleanly.',
      side: 'left',
    },
    {
      element: T('signal-grid'),
      title: 'Parallel Chains & Hardware FX Loops',
      description:
        'Use Split/Mix blocks for parallel wet/dry paths, or place Send and Return Relay blocks to route audio out to external hardware pedals and back into the grid.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
  ]
}

function buildSynthSteps(): TourStepSpec[] {
  return [
    {
      element: T('synth-tracking'),
      title: '1. Pitch Tracking & Play Mode',
      description:
        'Choose audio pitch tracking, MIDI input, or both; tune tracking profile and sensitivity, and configure octave, glide, and key priority.',
      side: 'bottom',
    },
    {
      element: T('synth-sound-engine'),
      title: '2. Oscillators → Mixer → 24 dB Ladder Filter',
      description:
        'Shape three band-limited VCOs, blend them with external guitar and noise in the Mixer, and sculpt tone through the resonant 24 dB Ladder Filter.',
      side: 'top',
    },
    {
      element: T('synth-shaping'),
      title: '3. Contours, Modulation & Output',
      description:
        'Dial Filter and Loudness envelopes, route Osc 3/Noise modulation to pitch or cutoff, and balance dry/synth blend with live block metering.',
      side: 'top',
    },
  ]
}

function buildLooperSteps(ctx: TourRuntimeContext): TourStepSpec[] {
  return [
    {
      element: T('looper-controls'),
      fallbackElement: ctx.isMobile ? T('signal-grid') : T('block-palette'),
      title: '1. Record a Loop',
      description:
        'Add a Looper from Effects and select it. Press Record, play, then press Play to repeat it or Overdub to add a layer straight away. Undo takes the last layer off.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('signal-grid'),
      title: '2. Place It in the Chain',
      description:
        'The Looper records what reaches it. After the amp and cab, the loop keeps its sound while you change scenes. Before the amp, it changes with your tone. One fits in a rig.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('looper-controls'),
      fallbackElement: ctx.isMobile ? T('signal-grid') : T('header-tempo'),
      title: '3. Play in Time',
      description: ctx.isPluginShell
        ? 'Turn on Sync to start and end loops on your DAW’s bars. When the DAW is stopped, Count-in clicks before recording.'
        : 'Turn on Sync to start and end loops on the bar, at the metronome’s tempo, with a Count-in before recording.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('looper-library'),
      fallbackElement: ctx.isMobile ? T('signal-grid') : T('block-inspector'),
      title: '4. Keep a Loop',
      description:
        'A loop is lost when you change the preset. Open Looper Details to save it, export it as a WAV, or have it open with a preset.',
      side: 'top',
    },
    {
      element: T('midi-looper'),
      fallbackElement: T('midi-status'),
      title: '5. Play It with Your Feet',
      description:
        'Learn a footswitch for each action, or use Cycle to run the whole Looper from one switch: press to record, play and overdub, press twice to stop, hold to clear.',
      side: 'top',
      waitForSelector: T('midi-status'),
      beforeEnter: (h) => h.ensureDialog('midi'),
    },
  ]
}

function buildCameraControlSteps(ctx: TourRuntimeContext): TourStepSpec[] {
  return [
    {
      element: T('camera-param-modal'),
      title: 'Map Movement to Any Knob',
      description:
        'Pick a movement source (head tilt, mouth open, hand position), set Min/Max range, response curve, and optional invert. Right-click any knob in the rig to open this modal.',
      side: 'bottom',
      skipIfMissing: true,
    },
    {
      element: T('camera-window'),
      title: 'Floating Camera Window',
      description:
        'Drag the header to reposition, drag edges to resize, or double-click for fullscreen while monitoring live tracking FPS.',
      side: 'left',
      skipIfMissing: true,
    },
    {
      element: T('header-camera'),
      fallbackElement: ctx.isMobile ? T('mobile-header-tools') : T('header-help'),
      title: 'Toggle Camera & Floating Window',
      description:
        'Click the Camera button to enable on-device tracking and open a movable, resizable preview window. Everything runs locally — video never leaves your device.',
      side: 'bottom',
    },
    {
      element: T('settings-camera'),
      title: 'Camera Calibration & Gestures',
      description:
        'Check lighting and distance guidance, preview tracked landmarks, and choose which movements and gestures control RIG knobs, VISUALS, and THEORY.',
      side: 'bottom',
      waitForSelector: T('settings-camera'),
      beforeEnter: (h) => showSettingsTab(h, 'camera'),
    },
  ]
}

function buildVisualsSteps(ctx: TourRuntimeContext): TourStepSpec[] {
  const steps: TourStepSpec[] = [
    {
      element: T('visuals-stage'),
      title: '3D Audio-Reactive Stage',
      description:
        'Real-time WebGPU/WebGL2 scenes driven by your live playing. Drag to orbit the camera or toggle Fullscreen for performances.',
      side: 'left',
      waitForSelector: T('visuals-stage'),
      beforeEnter: (h) => h.ensureView('visuals'),
    },
  ]

  if (!ctx.isMobile) {
    steps.push(
      {
        element: T('visuals-scenes'),
        fallbackElement: T('visuals-stage'),
        title: 'Choose a Scene',
        description:
          'Pick from built-in shader and particle scenes on the left — each comes with curated visual presets.',
        side: 'right',
        waitForSelector: T('visuals-stage'),
        beforeEnter: (h) => h.ensureView('visuals'),
      },
      {
        element: T('visuals-audio-source'),
        fallbackElement: T('visuals-stage'),
        title: 'Audio Source & Sensitivity',
        description:
          'Choose Hybrid (dry pitch + wet tone), dry Input, or post-rig Output, and tune noise gate, responsiveness, and feature meters.',
        side: 'left',
        waitForSelector: T('visuals-stage'),
        beforeEnter: (h) => h.ensureView('visuals'),
      },
      {
        element: T('visuals-modulation'),
        fallbackElement: T('visuals-stage'),
        title: 'Audio & Motion Routes',
        description:
          'Map extracted audio features (bass, energy, brightness, pitch, onset) or on-device camera motion (head tilt, mouth, hands) directly onto scene parameters.',
        side: 'left',
        waitForSelector: T('visuals-stage'),
        beforeEnter: (h) => h.ensureView('visuals'),
      },
      {
        element: T('visuals-params'),
        fallbackElement: T('visuals-stage'),
        title: 'Scene Parameters',
        description:
          'Tweak colors, geometry, and shaders live — or bind knobs to MIDI controllers just like your guitar rig.',
        side: 'left',
        waitForSelector: T('visuals-stage'),
        beforeEnter: (h) => h.ensureView('visuals'),
      },
      {
        element: T('visuals-record'),
        fallbackElement: T('visuals-stage'),
        title: 'Capture Video',
        description:
          'Record crisp video synced with your rig and backing track output straight from the Record section or stage bar.',
        side: 'left',
        waitForSelector: T('visuals-stage'),
        beforeEnter: (h) => h.ensureView('visuals'),
      },
    )
  } else {
    steps.push({
      element: T('visuals-stage'),
      title: 'Scenes, Controls & Recording',
      description:
        'Use the Visuals and Controls buttons at the top-right of the stage to switch scenes, tweak audio routes, or record video.',
      side: 'bottom',
      waitForSelector: T('visuals-stage'),
      beforeEnter: (h) => h.ensureView('visuals'),
    })
  }

  return steps
}

/** Settings sections live on tabs: open the dialog on the tab a step points at. */
function showSettingsTab(h: TourHelpers, tab: SettingsTab): Promise<void> {
  // Switch first, so a dialog the tour opens mounts with the right tab showing
  // (ensureDialog only opens Settings when it is closed).
  useSettingsStore.getState().setSettingsTab(tab)
  return h.ensureDialog('settings')
}

function buildSettingsSteps(ctx: TourRuntimeContext): TourStepSpec[] {
  return [
    {
      element: T('settings-tabs'),
      title: 'Settings Tabs',
      description:
        'Settings are grouped into tabs: Audio, Sound, MIDI, Camera, General, Tone3000, and Storage. Settings reopens on the last tab you used.',
      side: 'bottom',
      waitForSelector: T('settings-tabs'),
      beforeEnter: (h) => showSettingsTab(h, 'audio'),
    },
    {
      element: T('header-perf'),
      title: 'Performance & Latency Readout',
      description:
        'Keep an eye on live main-thread load (CPU), JS heap (MEM), and reported audio round-trip latency (LAT) right in the Settings header.',
      side: 'bottom',
      waitForSelector: T('header-perf'),
      beforeEnter: (h) => showSettingsTab(h, 'audio'),
    },
    {
      element: T('settings-audio'),
      title: 'Audio I/O & Latency',
      description:
        'Choose input/output devices and buffer latency on the Audio tab. Smaller buffers feel tighter; larger buffers prevent dropouts.',
      side: 'bottom',
      waitForSelector: T('settings-audio'),
      beforeEnter: (h) => showSettingsTab(h, 'audio'),
    },
    {
      element: T('settings-quality'),
      title: 'NAM Model Quality',
      description:
        'Scale neural network slim-size on slimmable captures to trade subtle detail for lower CPU usage across all loaded models.',
      side: 'top',
      waitForSelector: T('settings-quality'),
      beforeEnter: (h) => showSettingsTab(h, 'sound'),
    },
    {
      element: T('settings-midi'),
      title: 'MIDI Hardware & Inputs',
      description:
        'Enable MIDI access, pick an active controller input, and manage global MIDI settings right from Settings.',
      side: 'bottom',
      waitForSelector: T('settings-midi'),
      beforeEnter: (h) => showSettingsTab(h, 'midi'),
    },
    ...(ctx.isPluginShell
      ? []
      : [
          {
            element: T('settings-camera'),
            title: 'Camera Setup',
            description:
              'See what the camera sees, get help with light and distance, and choose which movements and gestures control the rig and THEORY.',
            side: 'bottom' as const,
            waitForSelector: T('settings-camera'),
            beforeEnter: (h: TourHelpers) => showSettingsTab(h, 'camera'),
          },
        ]),
    {
      element: T('settings-general'),
      title: 'General Options',
      description:
        'Choose whether switching presets asks first when there are unsaved edits, and set the finish, power-on muting, update checks, and tour reset.',
      side: 'bottom',
      waitForSelector: T('settings-general'),
      beforeEnter: (h) => showSettingsTab(h, 'general'),
    },
    {
      element: T('settings-tone3000'),
      title: 'Tone3000 Account & Factory Pack',
      description:
        'Connect your Tone3000 account, download or re-download the curated Factory Pack, and bulk-import captures from your account library.',
      side: 'bottom',
      waitForSelector: T('settings-tone3000'),
      beforeEnter: (h) => showSettingsTab(h, 'tone3000'),
    },
    {
      element: T('settings-backup'),
      title: 'Backup, Restore & Cache',
      description:
        'Export a single JSON backup of presets, scenes, MIDI bindings, library metadata, and cached models — or clear local cache anytime.',
      side: 'top',
      waitForSelector: T('settings-backup'),
      beforeEnter: (h) => showSettingsTab(h, 'storage'),
    },
  ]
}

export const TOUR_CATALOG: readonly TourDefinition[] = [
  {
    id: 'welcome',
    title: 'Full Walkthrough',
    description: 'Guided overview of the signal grid, scenes, views, and header tools',
    category: 'topic',
    buildSteps: buildWelcomeSteps,
  },
  {
    id: 'rig',
    title: 'RIG View',
    description: 'Scenes, input/tuner, grid blocks, inspector, and output rail',
    category: 'view',
    viewId: 'rig',
    buildSteps: buildRigSteps,
  },
  {
    id: 'theory',
    title: 'THEORY View',
    description: 'Scales, chords, progressions, ear training, and study exercises',
    category: 'view',
    viewId: 'theory',
    available: (ctx) => ctx.showMedia,
    buildSteps: buildTheorySteps,
  },
  {
    id: 'tabs',
    title: 'TABS View',
    description: 'Guitar Pro tabs, synced notation, Wait Mode, and ToneLink',
    category: 'view',
    viewId: 'tabs',
    available: (ctx) => ctx.showMedia,
    buildSteps: buildTabsSteps,
  },
  {
    id: 'player',
    title: 'PLAYER View',
    description: 'Backing tracks, waveform markers, A-B loops, and ToneLink',
    category: 'view',
    viewId: 'player',
    available: (ctx) => ctx.showMedia,
    buildSteps: buildPlayerSteps,
  },
  {
    id: 'visuals',
    title: 'VISUALS View',
    description: '3D audio-reactive scenes, modulation routes, and video recording',
    category: 'view',
    viewId: 'visuals',
    buildSteps: buildVisualsSteps,
  },
  {
    id: 'capture',
    title: 'CAPTURE View',
    description: 'WAV pair or hardware re-amp, alignment, local .nam training, and A/B audition',
    category: 'view',
    viewId: 'capture',
    buildSteps: buildCaptureSteps,
  },
  {
    id: 'grid-routing',
    title: 'Signal Grid & Routing',
    description: 'Placing blocks, semi-auto splicing, parallel routing, and meters',
    category: 'topic',
    buildSteps: buildGridRoutingSteps,
  },
  {
    id: 'audio-io',
    title: 'Audio I/O & Tuner',
    description:
      'Input/output devices, up to 4 inputs and outputs, DI guitar audition, spectrum, and silent tuner',
    category: 'topic',
    buildSteps: buildAudioIoSteps,
  },
  {
    id: 'global-mixer',
    title: 'Global Mixer',
    description: 'Rig, metronome, PLAYER, and TABS levels, separate outputs, and master mute',
    category: 'dialog',
    available: (ctx) => !ctx.isPluginShell,
    buildSteps: buildGlobalMixerSteps,
  },
  {
    id: 'block-details',
    title: 'Block Details, Presets & FX Loops',
    description: 'Per-block presets, monitor tap, EQ/NAM details, and Send/Return hardware loops',
    category: 'topic',
    buildSteps: buildBlockDetailsSteps,
  },
  {
    id: 'synth',
    title: 'Synth Console',
    description: 'Guitar pitch tracking, 3 VCOs, 24 dB Ladder Filter, envelopes, and modulation',
    category: 'topic',
    buildSteps: buildSynthSteps,
  },
  {
    id: 'looper',
    title: 'Looper',
    description: 'Record, overdub, tempo sync, saved loops, and footswitch control',
    category: 'topic',
    buildSteps: buildLooperSteps,
  },
  {
    id: 'camera-control',
    title: 'Camera & Motion Control',
    description: 'On-device head, mouth & hand tracking for knobs, VISUALS, and THEORY',
    category: 'topic',
    available: (ctx) => !ctx.isPluginShell,
    buildSteps: buildCameraControlSteps,
  },
  {
    id: 'scenes-presets',
    title: 'Presets & Scenes',
    description:
      '8 scenes per preset, channels A to D, live switching, the preset list, and JSON export',
    category: 'dialog',
    buildSteps: buildScenesPresetsSteps,
  },
  {
    id: 'tone3000',
    title: 'Tone3000 Catalog',
    description: 'Searching, filtering, inspecting, and loading NAM models & IRs',
    category: 'dialog',
    buildSteps: buildTone3000Steps,
  },
  {
    id: 'midi',
    title: 'MIDI Control',
    description: 'Footswitch scenes, preset changes, and MIDI Learn knob bindings',
    category: 'dialog',
    buildSteps: buildMidiSteps,
  },
  {
    id: 'settings',
    title: 'Settings & Audio I/O',
    description: 'Audio devices and latency, NAM quality, Tone3000, cache, and full-app backup',
    category: 'dialog',
    buildSteps: buildSettingsSteps,
  },
]

export function getTourDefinition(id: TourId): TourDefinition | undefined {
  return TOUR_CATALOG.find((t) => t.id === id)
}

export function getAvailableTours(ctx: TourRuntimeContext): TourDefinition[] {
  return TOUR_CATALOG.filter((t) => !t.available || t.available(ctx))
}

export function getContextualTourForView(viewId: AppViewId): TourId {
  return viewId
}
