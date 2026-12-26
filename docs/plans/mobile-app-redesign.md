# PRD: Mobile app redesign

Status: proposal, no issue yet. Nothing here is implemented. Written 2026-12-24 against `dev` at `f3c59a5f`.
Related: the mobile epic [#17](https://github.com/pauloedspinho20/OpenAxe/issues/17) and the current vertical
layout, [#344](https://github.com/pauloedspinho20/OpenAxe/issues/344).

Make OpenAxe on a phone work like an app made for a phone. RIG is the main problem and comes first: keep
the grid, but make all of it fit on one screen, with blocks you can read, switch and edit with one thumb.

**How to read this.** **[asked]** came from the maintainer. **[measured]** was checked in the running app on
2026-12-24. **[proposed]** is this document's recommendation; the ones that need an answer are in
[Open questions](#11-open-questions).

## 1. Problem

- **[asked]** The mobile design needs a refactor to look more like an app, with good UX and UI.
- **[asked]** Focus on the app, not the landing site. RIG is the main problem.
- **[asked]** The grid must be represented. An earlier draft replaced it with a list of blocks; that is dropped.

The mobile version is the desktop interface made to fit. It never scrolls sideways and it uses bottom sheets,
but every screen still opens with rows of desktop buttons, and the thing you came for starts halfway down.

There is no user research or usage data behind this. The evidence is the audit below.

### How it was checked

All six views, plus the main dialogs, sheets and menus, in Chromium's touch emulation at 390×844. RIG was also
opened at 360×640 and 820×1180, and every view in landscape at 844×390.

Not checked: a real phone, Safari, the Android app, the TONE3000 catalog when signed in, hardware re-amping,
video export, and the detail dialogs of the Synth, Looper, Mixer and loaded amp models.

## 2. What is wrong in RIG [measured]

| #   | Finding                                                                                                                                                                                  | Effect                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| R1  | The first block starts 405 px down an 844 px screen, under the header, three preset and scene rows, a toolbar and the input panel. At 360×640 there are 183 px of grid above the tab bar | Almost half the screen is controls before the rig begins        |
| R2  | The grid always draws 40 cells. The 5-block factory preset shows 35 empty "+" cells, and the page is 1,427 px tall                                                                       | Output level and mute are a long scroll away, past nothing      |
| R3  | Blocks have no names below 640 px. A bypassed block shows a flat line instead of its icon                                                                                                | Chorus, Delay and Reverb look identical when off                |
| R4  | The editing sheet opens at 349 px and the first block is at 390 px, so it covers every block                                                                                             | You cannot see which block you are editing, or tap the next one |
| R5  | **Tap a block, close its sheet, tap an empty "+": the block moves there.** The add menu does not open. The block stays selected after the sheet closes, and a selected block arms a move | "Add" silently rearranges the rig                               |
| R6  | The bypass dot is 13 px and ignores touch below 640 px                                                                                                                                   | Turning a pedal on or off takes three taps: block, power, close |
| R7  | Touch cannot drag a block. The only way to move one is R5                                                                                                                                | Moving a block works by accident                                |
| R8  | A long press opens "Change block type" with 18 tiles. Cables come below them, and the other actions are further down                                                                     | The rarest action comes first                                   |
| R9  | Scenes are numbers 1 to 8, each 34 px wide. Only the current one shows its name, and the row scrolls away                                                                                | You must remember what scene 5 is, and scroll up to change it   |
| R10 | The accent "Edit Comp" button repeats what tapping the block does                                                                                                                        | The strongest color on the screen marks a duplicate             |
| R11 | Five knobs fit in a row, leaving about 66 px for each. Values are 8 px text                                                                                                              | Hard to read at arm's length, easy to grab the neighbor         |
| R12 | The preset list shows all 512 positions, mostly "Empty". Buttons are taller than their rows and spill over the borders                                                                   | Looks broken, and finding a preset means scrolling past blanks  |

R5 is a bug and can be fixed now, without the redesign. See [phase 0](#9-phases).

## 3. What is wrong everywhere [measured]

| #   | Finding                                                                                                                                               | Effect                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| G1  | The header has six round buttons in every view. Undo and Redo sit there disabled in most of them, and no header says where you are                    | A toolbar instead of an app bar                        |
| G2  | Six bottom tabs with 9 px labels                                                                                                                      | Crowded, and hard to read                              |
| G3  | Nearly every action is the same round, uppercase button. Primary, secondary and navigation look alike                                                 | Nothing tells you what to tap first                    |
| G4  | Most text is 8 to 10 px. Hint text (`--ink-3`) has 2.4:1 contrast on panels; WCAG AA asks for 4.5:1                                                   | Unreadable on a stand or a stage                       |
| G5  | The update banner takes about 115 px at the top of every view. The first visit to a view also shows a "Welcome" toast over the player controls        | Content is squeezed from both ends                     |
| G6  | Sheets, side drawers, full screens and floating menus are all in use, sometimes in one view                                                           | No learned way to open, close or go back               |
| G7  | The web app adds no browser history, so Back leaves it. On Android, Back closes a dialog, and otherwise sends the app to the background from any view | Breaks the most-used gesture on Android                |
| G8  | In landscape the header and tab bar stay full size. RIG shows no blocks, and THEORY shows no neck                                                     | Landscape is unusable                                  |
| G9  | No vibration feedback anywhere, and the web app does not keep the screen on                                                                           | Switches feel dead; the screen can sleep during a song |
| G10 | Metronome tempo is behind a long press, and its tooltip says "right-click"                                                                            | Hard to discover                                       |

### View by view

| View     | Finding                                                                                                                                                           |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| THEORY   | 22 frets squeezed into 390 px give 16×20 px targets. The neck starts about 513 px down. Modes are cut off, and the selected one can be out of view (Progressions) |
| TABS     | Three rows sit above the score, which starts at 212 px. In Edit, the keypad leaves about 160 px of score. The toolbar is six icons without labels                 |
| PLAYER   | The song title is squeezed to its first letter. The video floats in a mostly empty frame                                                                          |
| VISUALS  | Four buttons wrap onto two rows over the picture, next to a frame rate readout. Scenes are a list of names with no pictures                                       |
| CAPTURE  | The step bar cuts off "4. SAVE". The text says "Drop WAV or click to browse"                                                                                      |
| Settings | The "SETTINGS" title and the "THEME" label print over each other. Tabs are cut off                                                                                |
| Mixer    | Two full-height faders per row, so you never see all the levels together                                                                                          |
| MIDI     | Each scene uses a card about 95 px tall for one LEARN button                                                                                                      |
| Library  | Titles are cut to about 15 characters. Delete is a permanent button on every row                                                                                  |
| Start    | Device and latency menus come before the power button. The update banner is cut off at the bottom                                                                 |

### What already works, and stays

- No view scrolled sideways at 390 px.
- Most main buttons already meet the 44 px touch size, through `--target-min`.
- `BottomSheet` has drag, heights (`peek`, `half`, `full`) and safe areas.
- Adding a block reconnects the cables around it, and removing one closes the gap (`graphStore.ts`).
- The look: brass knobs, dark chassis, green for "on". The redesign keeps the brand.

## 4. Goals

1. In RIG, the whole 4×10 grid, from input to output, fits on one 390×844 screen.
2. Changing scene and turning a block on or off each take one tap from the main RIG screen.
3. You can always see which block you are editing, and reach its neighbor without closing anything.
4. Every view starts its content within 120 px of the top (RIG: first block within 170 px).
5. One navigation model, with a Back that always does what you expect.
6. The same engine, presets and features as desktop. Nothing is lost on a phone.

## 5. Non-goals

- The desktop layout, the plugin and the landing site.
- New effects, or any change to the sound, the preset format or `packages/core`.
- A native Swift or Kotlin interface. It stays one React UI in a webview, as in
  [ARCHITECTURE.md](../../ARCHITECTURE.md).
- A new visual identity, accounts, or usage tracking.
- Finishing the iOS app ([#208](https://github.com/pauloedspinho20/OpenAxe/issues/208)). This design should suit it.

## 6. RIG redesign [proposed]

### 6.1 Main screen: the grid

The same grid as desktop, turned so the signal runs down: 4 cells across, 10 down. All 40 cells and every cable are
on screen at once.

```
┌──────────────────────────────────────┐
│ Two Amps Wide  ▾       ↶   +   •••   │  app bar: preset name opens the list
├──────────────────────────────────────┤
│ [1 Wide]  2 Edge  3 Solo  4 Scene    │  scenes with names, swipe sideways
├──────────────────────────────────────┤
│ IN   E2 +3   ▮▮▮▮▮▮▯▯         Input  │  tuner and level, tap for input
│ [Gate  ●] [   +   ] [   +   ] [  +  ]│  block: name opens it, dot is on/off
│ [Drive ○] [   +   ] [   +   ] [  +  ]│  off: dashed and dimmed, same icon
│     ├───────────────────┐            │
│ [Amp 1 ●] [   +   ] [Amp 2 ●] [  +  ]│  parallel paths, drawn as they are
│ [Cab 1 ●] [   +   ] [Cab 2 ●] [  +  ]│
│     └─────────┬─────────┘            │
│ [   +   ] [Mixer ●] [   +   ] [  +  ]│
│                 (to row 10)          │
│ OUT  ▮▮▮▮▮▯▯▯   0.0 dB        Mute   │
├──────────────────────────────────────┤
│  RIG    TABS   PLAYER  THEORY  MORE  │
└──────────────────────────────────────┘
```

| Gesture                        | Result                                                            |
| ------------------------------ | ----------------------------------------------------------------- |
| Tap a block's name             | Open the block editor                                             |
| Tap its on/off dot             | Bypass or enable. Never opens the editor                          |
| Tap an empty cell              | Add a block there. Always, even if a block was just edited        |
| Tap + in the app bar           | Add a block at its usual place in the chain; later rows move down |
| Hold, then drag to a free cell | Move it. The cables follow                                        |
| Hold, then drop on a block     | Swap the two                                                      |
| Hold, then drop on the output  | Remove, with Undo in a toast. The gap in the cable closes         |
| Tap the preset name            | Open presets                                                      |
| Tap the current scene          | Scene menu: rename, level, copy, paste, revert                    |

Every gesture also has a visible route in the block editor's menu, for screen readers and for people who never
find a drag.

**Space budget at 390×844**, as measured in the prototype: the first block starts at 153 px and each row is about
59 px, so ten rows end above the output with nothing to scroll. On shorter phones rows stop shrinking at 56 px and
the grid scrolls between a pinned input and output. At 360 px wide, the name half of a block is about 38 px
wide, under the 44 px target, and its on/off half stays 44 px.

**Unsaved changes:** a dot by the preset name. Save and Revert move to its menu, and Save also appears in the
app bar while there is something to save.

### 6.2 Cables

- Cables are always drawn between the blocks they join, with splits and joins as they are. RIG never hides or rewires
  a cable to look tidier.
- **Edit cables**, in the block menu, starts from one block: it stays lit, the blocks it can reach are outlined,
  and a tap connects or disconnects. The output bar works as a target too. This replaces the 12 px cable dots.
- A cable can only run down the grid. Tapping a block above says so.
- A block that joins several cables cannot be dragged past the blocks it is wired to. It says why and stays put.
- Send, Return and extra inputs and outputs keep their cells. How their pairs are labeled is still to be designed;
  the prototype does not show them.

### 6.3 Block editor

Tapping a block opens the editor over the lower part of the screen. The grid stays above it, scrolled to the block you
are editing, which has an accent outline.

```
┌──────────────────────────────────────┐
│ Blues Lead •  ▾    Save  ↶  +  •••   │
│  1 Clean  2 Crunch  [3 Lead]         │
│ [Drive ●] [   +   ] [   +   ] [  +  ]│  tap another block to edit it
│ [AMP   ●] [   +   ] [   +   ] [  +  ]│
│ [Cab   ●] [   +   ] [   +   ] [  +  ]│
├──────────────────────────────────────┤
│ Amp                    (●)  •••   ×  │  name, on/off, menu, close
│  Tweed Combo, edge                   │  model first, for amps and cabs
│  [ A ]    B      C      D            │
│    (◔)         (◑)         (◕)       │  three knobs per row
│    Gain        Bass        Mid       │  name 12 px, value 14 px
│    70%        0.0 dB     +1.0 dB     │
└──────────────────────────────────────┘
```

- Three knobs per row, each with at least 96 px of width. While you turn one, its value shows large beside it.
  Double tap resets it. Tap the value to type a number.
- The controls you use most come first. The rest are under "More controls".
- Amp and cab blocks start with the model: name, picture and "Change model", then channels A to D, then knobs.
- The menu holds: Add a block after this, Move earlier, Move later, Edit cables, Replace, Copy settings to all
  scenes, Remove. It replaces the long-press sheet.
- The Details dialog goes away on phones: its content is part of this screen.
- Drag its title bar down, or tap ×, to close it.

### 6.4 Presets and saving

- Lists used positions only, with search and favorites at the top. Empty positions appear only when choosing
  where to save.
- Tap a row to load. The row menu has the rest: rename, tags, move, export, delete.
- Previous and next preset: swipe the preset name, plus MIDI as today.

### 6.5 Play mode (second release)

A stage screen: large scene pads with names, tuner, tempo tap and mute. Nothing that can change the tone by
accident. Opened from the RIG app bar. It comes after the grid because it reuses its scene and preset state.

## 7. App-wide redesign [proposed]

### 7.1 Navigation

- **Five tabs:** RIG, TABS, PLAYER, THEORY, MORE. Labels at least 11 px.
- **MORE** is a full list screen: Visuals, Capture, Mixer, Metronome, Camera control, MIDI, Settings, Help, About,
  and Power off. It replaces the Tools sheet. View names do not change.
- **App bar, 48 px:** the title of where you are, at most two actions for that view, and a menu. Undo appears only
  in views that can undo. A small chip shows when the metronome, camera or a recording is running.
- **Back** closes the top sheet or screen, then returns to RIG, then leaves the app. The same order in the
  browser, on Android and with the iOS edge swipe. TONE3000 sign-in and shared THEORY links must still work.

### 7.2 One kind of surface for each job

| Job                                    | Surface                            |
| -------------------------------------- | ---------------------------------- |
| Pick something or change a few options | Bottom sheet                       |
| Edit a block                           | Panel under the grid               |
| Browse (presets, tones)                | Full screen with Back              |
| Confirm something destructive          | Small dialog, or a toast with Undo |

Side drawers and floating menus are not used on phones.

### 7.3 Visual rules

- **Type:** 16 px body, 14 px secondary, 12 px minimum for control labels, 11 px for tab labels. Sentence case for
  actions and lists. Monospace uppercase stays for short hardware labels, such as knob names.
- **Contrast:** all text at least 4.5:1. `--ink-3` stops being used for text on phones.
- **Hierarchy:** one filled primary action per screen. Lists are rows, not stacks of round buttons. The accent
  color marks selection and the primary action; green means on or playing, as in
  [accent-vs-led-colors.md](./accent-vs-led-colors.md).
- **Touch:** 44×44 px minimum, with 8 px between destructive and safe targets.
- **Motion:** screens push, sheets rise, 200 to 250 ms, and off with `prefers-reduced-motion`.
- **Vibration:** a short tick for switches, scene changes and knob center points, where the browser supports it.
  It can be turned off in Settings.
- **Messages:** an update shows as a dot on MORE, not a banner. Tours are offered in Help and in empty states, not
  in toasts over the controls.

All of it is built in `packages/ui`: an app bar, list row, chip strip, switch row and full-screen page, each with
a Storybook story. No local copies in `apps/web`.

### 7.4 The other views

| View     | Change                                                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TABS     | One app bar row, then the score. Play controls pinned at the bottom. Sound, practice, view and file move to one labeled sheet. In Edit, the keypad is compact and the score keeps at least 40% of the screen |
| PLAYER   | Large picture or turntable, then title, waveform and big transport buttons, like a music app. Tone link and markers go in the menu                                                                           |
| THEORY   | The neck comes first, directly under the key and scale. Frets are at least 44 px wide and the neck scrolls sideways, starting at the chosen position. Modes become a picker in the app bar                   |
| VISUALS  | Full screen. Controls fade after a few seconds and return on tap. Scenes are a picture grid. The frame rate shows only in developer builds                                                                   |
| CAPTURE  | One step per screen with a progress bar and a pinned Next button. "Choose a WAV file" replaces drag and drop wording                                                                                         |
| Library  | Full-screen list with two-line titles. Delete moves to the row menu                                                                                                                                          |
| Settings | A list of sections that open their own pages, instead of sideways tabs                                                                                                                                       |
| Mixer    | One row per channel with a horizontal fader, mute and solo, so all four fit                                                                                                                                  |
| MIDI     | One row per action: name, binding, tap to learn                                                                                                                                                              |
| Tuner    | Large note, readable from two meters. Says clearly that the output is muted                                                                                                                                  |
| Start    | Logo, one Start button, and "Audio settings" for devices and latency. Remembers the last choice                                                                                                              |

### 7.5 Landscape and tablets

- **Phone landscape** (500 px tall or less): the tab bar becomes a rail on the left and the app bar merges into the
  view. RIG shows the grid on the left and the editor on the right.
- **Tablets** keep today's grid direction, with block names, and use the new navigation. The editor docks at the side in landscape.

## 8. Requirements

**P0: the redesign does not ship without these**

| #   | Requirement                     | Done when                                                                                                                                                                                   |
| --- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Tapping "+" never moves a block | Given a block was edited and its sheet closed, when an empty cell is tapped, then the add menu opens and no block moves                                                                     |
| 2   | The grid on one screen          | At 390×844 all 40 cells, the input and the output are visible without scrolling, and the first block starts at or above 170 px                                                              |
| 3   | Names and states                | Every block shows its icon and name, on or off. The editor shows the loaded model of an amp or cab                                                                                          |
| 4   | One-tap bypass and scene        | Each changes with one tap and takes effect in the engine, with targets of at least 44×44 px                                                                                                 |
| 5   | Move, swap, add, remove         | Each keeps the rest of the rig connected and is one undo step                                                                                                                               |
| 6   | Any rig opens correctly         | Given a preset with parallel paths, Send/Return or several inputs, when it opens on a phone, then every block and cable is shown in the grid, and saving it unchanged leaves the same graph |
| 7   | Block editor                    | The current block and its neighbors are visible while editing, and the next block is one tap away                                                                                           |
| 8   | Five tabs, MORE and the app bar | Every feature reachable today is still reachable                                                                                                                                            |
| 9   | Back                            | Closes the top surface, then goes to RIG, then leaves. Checked in a browser and in the Android app                                                                                          |
| 10  | Text and contrast               | No text below 11 px and no contrast below 4.5:1 on phone screens, in dark and light                                                                                                         |
| 11  | Desktop unchanged               | Existing desktop tests pass without edits                                                                                                                                                   |

**P1: soon after**

- The view changes in [7.4](#74-the-other-views), landscape, vibration, and keeping the screen on while the audio
  runs in the browser. The Android app already does the last one.
- Play mode ([6.5](#65-play-mode-second-release)).

**P2: later, but do not block them**

- Tablet editor beside the grid, home screen shortcuts to a preset, and the iOS app.

## 9. Phases

Each phase ships by itself.

| Phase | Work                                                                                                                                        | Depends on |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 0     | Quick fixes in today's layout: "+" moving a block (R5), bypassed blocks keeping their icon, preset rows, the Settings title, `--ink-3` text | -          |
| 1     | Shared parts in `packages/ui`, type and contrast rules, app bar, five tabs, MORE, and Back                                                  | -          |
| 2     | RIG: grid, cables, scenes, block editor, presets                                                                                            | 1          |
| 3     | TABS and PLAYER                                                                                                                             | 1          |
| 4     | THEORY, VISUALS, CAPTURE, Settings, Mixer, MIDI and Start                                                                                   | 1          |
| 5     | Landscape, vibration, Play mode                                                                                                             | 2          |

Phase 2 is the point of this work. If time runs short, stop after it.

A clickable [prototype](https://claude.ai/artifact/HBLrg7s1o9tno6fmbLuz4q) (private) covers the grid and the editor.
Try it on a real phone, with a guitar in your hands, before any production code.

## 10. How it fits the code, and the risks

- **The grid is the one already in `graphStore`.** Cells, blocks and cables do not change, and nothing new is saved.
  Dragging a block past its neighbors needs one new store action: close the gap, move, reconnect, as a single undo
  step. Routing rules stay in `packages/core`.
- **Cables only run forward through the grid's 10 columns.** Inserting may have to shift other blocks to
  make room. This is the hardest part of phase 2, and needs tests with a full grid.
- **`useIsMobile` means "920 px wide or less".** It covers tablets, and any narrow desktop or plugin window. The new layout
  needs its own rule: at most 640 px wide, or a touch screen at most 500 px tall.
- **Mount one layout, not both.** RIG meters and knobs are tuned to avoid re-renders. Hiding a second layout with CSS
  would double that work on the slowest devices.
- **Tours point at `data-tour` elements** such as `mobile-header-tools`. Moving them breaks tours, so each phase
  updates its own.
- **`mobile-layout.spec.ts` checks today's design**, including the page that scrolls through the grid and the eight-button scene row. Its
  tests are replaced along with the design, not deleted.
- **Docs describe the mobile layout.** Update them with each phase.

## 11. Open questions

| #   | Question                                             | Recommendation                                                                                   | Blocks  |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------- |
| 1   | Does the phone keep the grid as its main RIG screen? | **Answered:** yes, the grid must be represented                                                  | -       |
| 2   | Which views get a tab?                               | RIG, TABS, PLAYER, THEORY and MORE. Visuals and Capture are used less often, but this is a guess | Phase 1 |
| 3   | How far should the look move from hardware to app?   | Keep knobs, LEDs and brass. Drop round uppercase buttons for lists, menus and navigation         | Phase 1 |
| 4   | Do tablets keep today's grid direction?              | Yes. There is room for it                                                                        | Phase 2 |
| 5   | Is Play mode worth building?                         | Yes, after the new grid has been used for a while                                                | Phase 5 |

## 12. How we know it worked

OpenAxe has no usage tracking, and this does not add any. So success is measured in tests and by watching people.

| Measure, at 390×844              | Today         | Target         |
| -------------------------------- | ------------- | -------------- |
| Where the first block starts     | 405 px        | 170 px or less |
| Grid from input to output        | 1,427 px page | One screen     |
| Taps to turn a block on or off   | 3             | 1              |
| Blocks visible while editing one | 0             | At least 3     |
| Smallest text                    | 6 px          | 11 px          |
| Smallest touch target in RIG     | 12 px         | 44 px          |

The rows above become Playwright checks in `chromium-mobile`, so they cannot slip back.

Then five guitarists who have not seen the app, on their own phones: turn on the reverb, switch to the lead scene,
add a delay before the reverb, and make the amp louder. Target: four of five finish all of it without help.
