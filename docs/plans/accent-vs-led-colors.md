# Plan: accent (orange) vs `--led-on` (green) vs `--led-hot` (red)

Status: implemented in issue #520 (PR targeting `dev`).

## Problem

`--accent` (#ff5a1f) is the colour for _selected_, _active_, _focused_,
_primary_, _playing_, _hover_ and _progress_ at the same time. The token file
says "used sparingly for active state only", but in practice every
`[aria-pressed]`, `.current`, `.selected`, slider fill, playhead, badge and
focus ring is orange, so nothing stands out. Green (`--led-on` #5fdc7a) is
already used for meters, tuner, toasts and status LEDs, and red
(`--led-hot` #ff3b30) is used as the hover colour of accent buttons.

## Rule: one colour, one meaning

| Colour                       | Meaning                                       | Question it answers                     |
| ---------------------------- | --------------------------------------------- | --------------------------------------- |
| Orange `--accent`            | **Do / go here**: primary action and focus    | "What can I press? Where is my focus?"  |
| Green `--led-on`             | **On / live / playing / good**: current state | "What is running or enabled right now?" |
| Red `--led-hot`              | **Danger / recording / clipping / destroy**   | "What needs care?"                      |
| Neutral (text/border tokens) | Selected but inert, idle, chrome              | everything else                         |

Corollary: a control that is merely _selected_ (a tab, a segment, a chosen
option) should not shout. It gets a neutral raised style (stronger border and
text), reserving colour for things that are _on_.

## Component mapping

### Shared primitives (`packages/ui`) — highest leverage

| Component                         | Today                        | Proposed                                                                                                                                                         |
| --------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HardwareButton` default pressed  | accent bg/border/text        | **Toggle-style buttons** (power, bypass, mute, loop, metronome): green. **Segment/tab selection** (ButtonGroup): neutral raised + 2px green underline or LED dot |
| `HardwareButton` `accent` variant | accent                       | unchanged (the one primary action per view)                                                                                                                      |
| `HardwareButton` hover            | turns `--led-hot`            | hover = lighter neutral; keep red only for `danger` variant                                                                                                      |
| `Toggle` (on)                     | accent track/thumb           | green (it is literally an on/off)                                                                                                                                |
| `Select` open/selected option     | accent                       | open border = neutral-strong; selected option = check mark, no colour; focus ring stays orange                                                                   |
| `Chip` active filter              | accent                       | neutral raised; green only if it means "enabled filter with effect"                                                                                              |
| `Led`                             | has accent + status variants | keep; use `statusGreen` for "on"                                                                                                                                 |
| Focus-visible outlines            | accent                       | unchanged: orange stays the keyboard focus colour everywhere                                                                                                     |
| `Toaster`                         | already green/amber/red      | unchanged                                                                                                                                                        |

### App surfaces (`apps/web`)

| Area                            | Green (`--led-on`)                                                                                  | Red (`--led-hot`)         | Stays orange                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------- |
| Header / power                  | engine running LED, power button on                                                                 | clipping, dropout         | update banner link                                   |
| Rig grid (`BlockCard`)          | block **enabled** LED, active-signal wires                                                          | bypass-error, clip        | selected-card outline, jacks while wiring            |
| Scenes (`SceneBar`)             | active scene index                                                                                  | delete scene hover        | navigation arrows hover, rename input                |
| Capture                         | armed/monitoring                                                                                    | **recording**, level clip | "Start capture" primary                              |
| Tuner                           | in-tune (already)                                                                                   | far off                   | —                                                    |
| LEARN transport (`MediaCenter`) | **playing** state: play button, playhead, progress fill, played waveform, active library row marker | loop-record, delete item  | primary "Open/Import", seek thumb focus              |
| LEARN tabs (`TabWorkspace`)     | sounding notes (`fretDotPlay`), enabled tracks (`eyeOn`), active drum cell (`drumOn`), metronome on | wrong answer in quiz      | cursor/selected note (`fretDotCursor`), speed badges |
| THEORY                          | scale/chord tones **currently playing**, quiz correct, "Study in tabs" success toast                | quiz wrong                | root note dot, Generate / Study primary              |
| VISUALS                         | scene live indicator                                                                                | —                         | scene picker selection                               |

Heuristic for each element: _is it a state that changes by itself over time
(playing, live, armed)?_ → green. _Is it the thing I will press next or my
focus?_ → orange. _Is it a choice I already made?_ → neutral.

## Behaviours

1. **Playing is green.** Playhead, progress, active row, played waveform, play
   button while running. Paused returns to neutral. This alone removes the
   largest block of orange in LEARN.
2. **Enabled is green, selected is neutral.** Block bypass, track visibility,
   metronome, loop, count-in.
3. **One orange primary per view.** Anything that is a button the user is
   expected to press next (Generate, Study in tabs, Import) uses the accent
   variant; at most one on screen.
4. **Red only for risk.** Record, clip, destructive confirm. Never for plain
   hover.
5. **Focus ring stays orange** so keyboard users keep one consistent cue, and
   it never collides with the green "on" state.

## Accessibility

- Never rely on hue alone: "on" states also change fill/glyph (LED dot, check,
  filled vs outline); red states carry an icon or text.
- Contrast: `--led-on` #5fdc7a on the dark surface is ~9:1; on `--accent-ink`
  text use `--bg`. Verify green fills with dark text, not white.
- Colour-blind check (deuteranopia): green vs orange are close in hue, so the
  separation must come from luminance and shape (LED dot vs outline), not hue
  alone. This is the main risk of the plan; validate with a simulator before
  rollout.

## Implementation approach (simple)

1. **Tokens first.** Add semantic aliases in `colors.css` so components stop
   reaching for raw LEDs: `--state-on` (= `--led-on`), `--state-danger`
   (= `--led-hot`), `--state-selected` (neutral), keep `--accent`. Update the
   token comment to the table above and regenerate (`generate-tokens.mjs`).
2. **Primitives.** `HardwareButton` gets `tone="on" | "selected"` for pressed
   state (default `selected`, i.e. neutral), `Toggle` becomes green, `Select`
   and `Chip` go neutral. Storybook stories updated; this one change shifts
   most of the app.
3. **LEARN.** Playing = green (MediaCenter, TabWorkspace, THEORY).
4. **RIG and header.** Enabled blocks, power, engine LED.
5. **Audit pass.** Grep for remaining `var(--accent` usages (about 20 per big
   file today) and move each to one of the four meanings; drop decorative
   uses.
6. **Guard.** A lint script (like the drift guards) flagging `var(--accent`
   inside `[aria-pressed]`/`.selected`/`.current` selectors in new CSS.

Rollout in two PRs: (a) tokens + primitives (visible everywhere, easy to
revert), (b) per-surface adjustments.

## Resolved design decisions (issue #520)

1. **Selected segments/tabs:** Neutral raised only (`--state-selected` + `--state-selected-border` + `--ink-1`), no green underline.
2. **Active toggle `HardwareButton`s (`tone="on"`) & `Toggle` switches:** Keep orange (`--accent`) rather than green, while selected choices/tabs/segments (`tone="selected"`, default) use neutral raised.
3. **Grid wires (`CableLayer`):** Keep cables neutral (`--ink-1`).
4. **LEARN transport while playing:** All playing indicators switch to green (`--state-on`): play button, playhead, progress fill, played waveform, minimap playhead, active library row, and active setlist row; paused returns to neutral.
5. **`HardwareButton` hover:** Neutral lighten (`--state-hover`) for default/selected buttons and orange hover for `accent`/`on`; red (`--state-danger` / `--led-hot`) is reserved strictly for `danger` variant and destructive actions.
