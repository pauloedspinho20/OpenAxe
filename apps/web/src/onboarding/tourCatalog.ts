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
        ? 'Jump between RIG (signal chain), THEORY, TABS, PLAYER, and VISUALS (3D audio-reactive scenes).'
        : 'Jump between RIG (signal chain) and VISUALS (3D audio-reactive scenes).',
      side: 'top',
    })
  } else {
    steps.push({
      element: T('nav-views'),
      title: 'Switch Views',
      description: ctx.showMedia
        ? 'Switch between RIG (your tone & pedalboard), THEORY, TABS, PLAYER, and VISUALS (audio-reactive 3D scenes).'
        : 'Switch between RIG (your tone & pedalboard) and VISUALS (audio-reactive 3D scenes).',
      side: 'bottom',
    })
  }

  steps.push(
    {
      element: T('scene-bar'),
      title: 'Scenes & Preset Slots',
      description:
        'Each scene holds 8 live preset slots you can switch from the bar, with keys 1–8, or via MIDI. Hit SAVE whenever you tweak your rig.',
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
    title: 'Output Rail & Master',
    description: ctx.isPluginShell
      ? 'Check stereo output metering, control Master level, or hit MUTE before your signal returns to the DAW.'
      : 'Check stereo output metering, set Master volume or MUTE, and choose your output device.',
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
      ...(ctx.isPluginShell ? [] : [cameraStep()]),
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
      title: 'Scenes & 8 Preset Slots',
      description:
        'Click SCENES to jump across scenes, tap slots 1–8 (or press keys 1–8) to switch presets, and use SAVE to store changes.',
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
    title: 'Output & Master Bus',
    description:
      'Watch stereo output clipping on the meter, adjust Master level, or hit MUTE instantly.',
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
    title: '7. Output & Master Mute',
    description:
      'Set your final Master gain and monitor stereo output meters before audio reaches your speakers or DAW.',
    side: 'left',
    beforeEnter: (h) => h.ensureView('rig'),
  })

  return steps
}

function buildScenesPresetsSteps(): TourStepSpec[] {
  return [
    {
      element: T('scene-slots'),
      title: '8 Live Preset Slots',
      description:
        'Each scene holds 8 preset slots. Click a slot or press keys 1–8 to switch tones instantaneously.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('scene-save'),
      title: 'Save & Browse Presets',
      description:
        'SAVE turns active whenever your grid differs from the loaded preset. Click PRESETS to manage your full bank.',
      side: 'bottom',
      beforeEnter: (h) => h.ensureView('rig'),
    },
    {
      element: T('presets-io'),
      fallbackElement: T('presets-list'),
      title: 'Preset Library & JSON Export',
      description:
        'Save snapshots of your entire rig (blocks, cables, and parameters), or import and export individual presets as JSON.',
      side: 'bottom',
      waitForSelector: T('presets-list'),
      beforeEnter: async (h) => {
        await h.ensureView('rig')
        await h.ensureDialog('presets')
      },
    },
    {
      element: T('presets-list'),
      title: 'Bank Slots & Unplaced Presets',
      description:
        'Assign presets into bank slots or load unplaced presets directly onto the grid.',
      side: 'top',
      waitForSelector: T('presets-list'),
      beforeEnter: async (h) => {
        await h.ensureView('rig')
        await h.ensureDialog('presets')
      },
    },
    {
      element: T('scenes-list'),
      title: 'Scene Manager',
      description:
        'Name your scenes (e.g., setlist songs or amp families) and jump between them in one click.',
      side: 'top',
      waitForSelector: T('scenes-list'),
      beforeEnter: async (h) => {
        await h.ensureView('rig')
        await h.ensureDialog('scenes')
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
        'Map Note On, CC, or Program Change messages to preset slots 1–8, scene navigation, or any effect knob.',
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
      element: T('media-stage'),
      title: 'Scales, Chords, Progressions & Ear Training',
      description:
        'Pick any scale, chord, or progression, inspect voicings on the neck or keyboard, hear them live, and send exercises to Tabs with Study in tabs.',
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
      title: 'Filter by Status & Tags',
      description:
        'Filter by status or tag, switch to Setlists, and search by title, BPM, or musical key.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('tabs'),
    },
    {
      element: T('media-stage'),
      title: 'Interactive Tab Workspace',
      description:
        'Open a score for synced notation, fretboard and chord diagrams, Wait Mode, and built-in AlphaTex editing.',
      side: 'left',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('tabs'),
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
        'Link a scene and per-section preset slots to a tab so OpenAxe switches from clean to lead automatically as it plays.',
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
        'Organize audio backing tracks (mp3, wav, flac, ogg, m4a) in one local library with tags, favorites, and setlists.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('media-import'),
      fallbackElement: T('media-stage'),
      title: 'Import Backing Tracks',
      description: 'Import individual audio files or scan an entire folder into your library.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('media-filters'),
      fallbackElement: T('media-stage'),
      title: 'Filter by Status & Tags',
      description:
        'Filter by status or tag, switch to Setlists, and search by title, BPM, or musical key.',
      side: 'right',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('player'),
    },
    {
      element: T('media-stage'),
      title: 'Interactive Waveform Stage',
      description:
        'Zoom into the waveform, drop section markers at the playhead, and loop sections with a single click.',
      side: 'left',
      waitForSelector: T('media-stage'),
      beforeEnter: (h) => h.ensureView('player'),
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
        'Link a scene and per-marker preset slots to a track so OpenAxe switches from clean to lead automatically as it plays.',
      side: 'bottom',
      skipIfMissing: true,
      beforeEnter: (h) => h.ensureView('player'),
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
    id: 'grid-routing',
    title: 'Signal Grid & Routing',
    description: 'Placing blocks, semi-auto splicing, parallel routing, and meters',
    category: 'topic',
    buildSteps: buildGridRoutingSteps,
  },
  {
    id: 'scenes-presets',
    title: 'Scenes & Presets',
    description: '8-slot scenes, live switching, bank management, and JSON export',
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
    description: 'Footswitch slots, scene jumps, and MIDI Learn knob bindings',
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
  return viewId === 'capture' ? 'rig' : viewId
}
