# PRD: AI Rig Builder v2

Status: phases 1 to 5 are built (without R2.8, R2.9, R3.9 and R3.10). The phase 0 benchmark came after them
(`apps/web/src/ai/README.md`). Since then, scenes can use
different captures on channels A to D, generation is repeatable (no random sampling), and each new rig is
checked against the gear, effects and scenes the request names. Written 2026-12-29 against `feat/effect-factory-presets`
(`0e183f35`). Tracked in
[#827](https://github.com/pauloedspinho20/OpenAxe/issues/827). Follows the [first version](./ai-rig-preset-generator.md)
([#798](https://github.com/pauloedspinho20/OpenAxe/issues/798)), which left parallel rigs out of scope.

Three pieces of work, in one document because the builder needs all three:

1. **Parallel rigs.** "Split into 3 flows" becomes three real paths into a Mixer.
2. **A redesigned builder.** The rig is drawn with the grid's own blocks and cables, and captures are
   chosen on the block, from one list.
3. **A shared loading state.** `Dialog` can replace its content with a spinner and live text saying what
   is happening. Other components get smaller versions of it.

**How to read this.** Choices marked **[decided]** came from the maintainer. Choices marked
**[proposed]** are this document's recommendation, listed in [Open questions](#11-open-questions) where
they matter.

## 1. Problem

The reference request for this work is:

> build a bass rig with a gate and split into 3 different flows, the first a clean signal with eq and
> compressor, the second a dark glass bass preamp pedal and a ampeg bass amp, and the third a metal zone
> pedal

The builder cannot make this rig, however good the model is. Players with parallel tones, which includes
most modern bass rigs, get one long chain instead. When the builder does produce the right blocks, choosing
captures is slow, the preview does not look like the app, and the wait shows a full progress bar with
nothing visibly happening.

### What happens today

Checked in the code. The rows marked † were also run against the current compiler and matcher.

| Area          | Today                                                                                                                         | Effect on the player                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Routing †     | `RigBlueprint` has no way to say "path". The compiler sorts all blocks by type and cables them in one row                     | The reference rig becomes gate, comp, Darkglass, Metal Zone, Ampeg, EQ, all in series          |
| Matching †    | "bass" and "preamp" count as model names; "dark glass" is not "Darkglass"; "Metal Zone" is not "MT-2"                         | "Darkglass bass preamp" and "Ampeg bass amp" find nothing, even with those captures downloaded |
| Starter rig   | The factory pack has no bass gear. A block that matches the pack gets a badge, with no button to download it                  | Bass rigs depend on TONE3000. A guitar match still needs a separate TONE3000 search            |
| TONE3000      | One search per block, 3 text-only results, and **Import** takes the first file of the tone without asking                     | Many clicks, and no control over which capture is loaded                                       |
| Not signed in | Search fails with a toast reading "Not authenticated"                                                                         | No way to connect from the builder                                                             |
| Effects       | The model writes raw numbers, guided by up to 5 knob ranges for 7 block kinds                                                 | Settings are guesses. The 99 factory block presets are unused                                  |
| Preview       | Hand-made boxes showing internal ids (`ts`, `amp-cab`)                                                                        | It does not look like the rig the player is about to get                                       |
| Progress      | The bar is set to 100% before generation starts, with one fixed line of text                                                  | It looks finished, or stuck                                                                    |
| License       | The Quality model (Qwen 2.5 3B) was labelled Apache-2.0. Its license is the **Qwen Research License**, for non-commercial use | Fixed 2026-12-29 by removing it. Only Compact is left. See [R1.9](#r1-parallel-rigs)           |

## 2. Goals

1. The reference request produces a playable three-path rig on the first try, with the model running
   locally.
2. From generated rig to every capture loaded takes **3 clicks or fewer** when signed in to TONE3000.
   The reference rig needs at least 6 today: a search and an import for each of 3 blocks.
3. The preview and the live grid show the same rig: same blocks, positions, cables and names.
4. While a dialog is busy, the player can always read what it is doing now, in words that match real work.
5. No dialog or button in the app has its own loading design.

## 3. Non-goals

- **Cloud models or API keys.** The builder stays free, local and private.
- **Nested splits, or two splits in one rig.** One split covers the requests we know about, and the grid
  has 4 rows. The format leaves room for more.
- **Send/Return, several outputs, Looper.** These depend on the player's hardware or live use.
- **Crossover splits** (lows to one path, highs to another) as a feature of its own. A path can already
  start with an EQ or filter.
- **Downloading captures without a click.** That rule from v1 stands.
- **Editing cables inside the builder.** The grid does that after Apply.
- **Changes to `packages/core`.** The Mixer and its routing already do everything needed here.

## 4. User stories

**Bass player with a parallel tone**

- I want to describe separate paths in one sentence, so that I do not have to place and cable each block.
- I want a clean path kept alongside the dirty ones, so that my low end survives the distortion.
- I want one scene to use only some paths, so that I can switch between clean and full.

**Guitarist who wants a sound quickly**

- I want good captures already suggested on each amp and pedal, so that I only step in when I disagree.
- I want to see picture, creator and variants before choosing, so that I know what I am loading.
- I want effects to start from a named preset, so that I can swap "Concert Hall" for "Studio Plate".

**Anyone waiting**

- I want to see what the app is doing, so that I know it has not frozen.
- I want to cancel and keep my prompt, so that a slow download costs me nothing.

**When things go wrong**

- Not signed in, I want to connect from where I am and carry on with the same rig.
- When a request does not fit the grid, I want to be told what was left out.

## 5. Parallel rigs

### How a rig is described **[proposed]**

The model still writes a small blueprint and the compiler still does all layout. Blocks gain an optional
`path` number, and the rig gains a list of paths:

```ts
interface BlueprintPath {
  name: string // "Clean", "Darkglass + Ampeg", "Metal Zone"
  levelDb?: number
  pan?: number // -1 to 1
}

interface BlueprintBlock {
  // existing: id, kind, assetQuery, channelQueries, params
  path?: number // 1 to 4. Left out: the block is shared by every path
  preset?: string // factory block preset slug, e.g. "bass-leveler"
}

interface BlueprintScene {
  // existing: name, on, levelDb, channels, params
  paths?: number[] // the paths heard in this scene. Left out: those with a block in `on`
  presets?: Record<string, string> // block id to preset slug, for this scene only
}

interface RigBlueprint {
  // existing: name, tags, notes, blocks, scenes
  paths?: BlueprintPath[] // 2 to 4 entries, or left out for a plain chain
}
```

A flat number is easier for a 1.5B model than nested lists, and a blueprint without `paths` means what it
means today. Shared blocks listed before the first path block come before the split; those listed after it
come after the Mixer. A path with no blocks is a plain dry path.

### The reference rig

```text
        col 0    col 1            col 2           col 3

row 0   Gate --+-- EQ ----------- Compressor ---- Mixer --- OUT
               |                                  | | |
row 1          +-- Darkglass ---- Ampeg ----------+ | |
               |                                    | |
row 2          +-- Metal Zone ----------------------+ |
                                          (4th input free)
```

One output can feed many cables, so the split needs no block of its own. The Mixer has 4 inputs and the
grid 4 rows, so **4 paths is the limit**. Shared blocks, the longest path and the Mixer must fit in 10
columns.

### Two traps for whoever builds this

- **Bypassing every block in a path does not silence it.** The dry signal passes through to the Mixer. A
  scene that drops a path must mute that Mixer input (`in0_mute` to `in3_mute`), which is why scenes list
  `paths`.
- **Paths can partly cancel each other out.** Core lines up paths only for hardware Returns, not for
  captures with their own delay. The Mixer already has a phase button (Ø) per input, so the preview points to
  it rather than guessing.

### R1. Parallel rigs

**Must have**

- **R1.1** The compiler builds the split, the Mixer and all cables from `paths`. The model never places a
  Mixer or a cable.
  - [ ] The reference blueprint gives 7 blocks and 10 cables: 1 into the Gate, 3 out of it, 2 inside the
        paths, 3 into the Mixer's inputs 0 to 2, and 1 to OUT. `canConnect` accepts all of them.
  - [ ] A blueprint without `paths` compiles exactly as it does today.
  - [ ] Paths of unequal length, an empty path, and 4 paths all pass `graphValidation.ts`.
- **R1.2** Block order is kept within a path. "EQ and compressor" stays EQ then compressor. Only clear
  mistakes are corrected, such as a cab before its amp.
- **R1.3** Scenes choose paths, compiled to Mixer input mutes.
  - [ ] Given a scene with `paths: [1]`, when it is active, then only the clean path is heard.
- **R1.4** Path level and pan compile to the Mixer's own controls. Starting levels are lowered as paths are
  added, so that the sum does not clip.
- **R1.5** Effects start from a factory block preset. The compiler takes `preset`, then applies `params`
  over it, then clamps.
  - [ ] An unknown slug, or one from another effect, falls back to defaults and is listed as a change.
  - [ ] An untouched preset shows its name in the block's details after Apply. `BlockPresetBar` already
        recognises matching values, so this needs no new stored field.
- **R1.6** The matcher understands how people name gear: "dark glass", "Metal Zone" and "MT-2", and words
  such as "bass" and "preamp" that describe rather than name. A brand on its own ("Ampeg bass amp") matches
  that brand's gear.
  - [ ] The two failing cases in the table above become tests.
- **R1.7** A rig that does not fit is sent back to the model once, with the exact reason. If it still does
  not fit, effects are dropped before any amp, cab or pedal, and the preview names what was left out.
- **R1.8** The reply limit rises from 768 tokens, and the prompt is measured against the model's 4,096-token
  window so that a large library or a long refine cannot overflow it. Local captures are listed by relevance
  to the request, not the first 24.
- **R1.9** _Done 2026-12-29._ The Quality model is gone, and Settings, Storage can delete a copy an earlier
  version downloaded. Any model added back must have a license that allows it. Qwen3 1.7B and Qwen3 4B are
  both Apache-2.0 and offered by the installed WebLLM.

**Nice to have**

- **R1.10** Suggestions on the preview, one click each, never applied silently. For the reference rig: "The
  Metal Zone path has no cab. Add one?"
- **R1.11** Refine understands paths: "make the metal path quieter", "add chorus to the clean path".
- **R1.12** The player's own block presets can be picked as well as factory ones.

**Later:** nested splits, stereo and wet/dry/wet layouts, crossover splits.

### Choosing the model

Whether a 1.5B model can do this reliably is not known, and it decides the default. The first plan called
for a 15-prompt benchmark; there is no script or result for one in the repo. Phase 0 builds it, with 30
prompts: 10 single chains, 12 parallel rigs (at least 5 for bass), 5 refinements and 3 that cannot fit.
Compact, Qwen3 1.7B and Qwen3 4B are compared on it.

**[decided 2026-12-30]** Compact is now Qwen3 1.7B. One run each, on an Apple M3: 306 of 349 checks against
290 for Qwen 2.5 1.5B, and a median of 10.3 s against 14.7 s. Parallel rigs are still far from the target, at
3 of 12 fully right against 2. Qwen3 4B has not been run. A Qwen 2.5 download can be deleted in Settings, Storage.

## 6. The builder

**[decided]** Use the grid's effect blocks, and make TONE3000 choices easier. The layout below is
**[proposed]**.

The dialog has three states, one at a time, instead of one long scrolling page:

1. **Describe.** Prompt, example prompts (one parallel, one bass), and Generate. The model choice shrinks to
   one line with a Change button. It opens fully on first use, when the download size and license matter.
2. **Building.** The loading state from [section 8](#8-loading-states) fills the dialog.
3. **Review.** The rig, the selected block, and the actions.

```text
+--------------------------------------------------------------------------+
| AI RIG BUILDER                                                       [x] |
+--------------------------------------------------------------------------+
| Three-Way Bass          [1 Full] [2 Clean]             2 captures needed |
|                                                                          |
|  IN --[Gate]--+--[EQ]--------[Comp]----[Mixer]-- OUT    | METAL ZONE     |
|               +--[Darkglass]-[Ampeg]---/  /             | Best match     |
|               +--[Metal Zone]------------/              | [img] Boss MT-2|
|                                                         |   creator, T3K |
|                                                         |   [Use]        |
|                                                         | Other matches  |
|                                                         | [img] [img]    |
|                                                         | Browse TONE3000|
+--------------------------------------------------------------------------+
| Change something: [ make the metal path quieter            ] [Refine]    |
| [Start over]            [Get 2 captures]  [Apply to rig]  [Save preset]  |
+--------------------------------------------------------------------------+
```

### R2. Design

**Must have**

- **R2.1** The rig is drawn with the real block design: icon, colour, name, channel letter, on/off light,
  jacks and cables.
  - [ ] Changing the look of a grid block changes the preview with no other edit.
  - [ ] Names are the ones the grid uses ("Noise Gate"), never internal ids.
- **R2.2** Selecting a block opens it at the side: captures for an amp, pedal or cab, the block preset list
  for an effect, path levels for the Mixer.
- **R2.3** Scene buttons update the blocks' lights and dim muted paths and their cables.
- **R2.4** A block that still needs a capture is marked on the block, and the total is shown at the top.
- **R2.5** On a phone, the rig uses the compact block, the selected block opens in a `BottomSheet`, and the
  actions stay on screen.
- **R2.6** Every control comes from `@openaxe/ui`. The local styles for boxes, chips, tabs, the progress
  bar and the refine field go away.
- **R2.7** Everything works from the keyboard. A block's label includes its state: "Boss MT-2, path 3, on,
  needs a capture".

**Nice to have**

- **R2.8** Undo after Apply, returning to the previous rig.
- **R2.9** Compare two results after a refine.

**Building it.** `BlockCard` reads the live stores and handles dragging, so it cannot be dropped into a
dialog as it is. Split its appearance into a component that takes only props, used by both the grid and the
preview. `CableLayer` and `findGridElement` look for jacks and the grid across the whole page. The live grid
is behind the dialog and, after one Apply, holds the same block ids, so both must search inside their own
container first. Otherwise the preview's cables will attach to the live grid.

## 7. Choosing captures

### R3. TONE3000

**Must have**

- **R3.1** One ranked list per block, whatever the source: your library, the starter rig, TONE3000. Each
  entry shows its picture, name, creator, license and where it comes from.
- **R3.2** One button, **Use**, downloads if needed and assigns the capture. Progress shows on that entry and
  on the block, and other blocks stay usable.
  - [ ] Given a starter rig match that is not downloaded, when I press Use, then it downloads and loads.
        Today it only gets a badge.
- **R3.3** TONE3000 is searched for every block without a local match as soon as the rig is ready, with no
  click per block.
  - What the user has comes first: captures whose file is on the device, the starter rig, then their own
    TONE3000 lists (downloaded, favorited, created). The catalog is searched only for what is still missing.
  - Only the gear name is sent ("Boss Metal Zone"), never the prompt.
  - The first time, the builder asks once whether to do this, and remembers the answer. Off means a search
    button per block, as today. `your-data.md` currently promises that nothing leaves the computer without a
    click, so it is updated in the same change.
- **R3.4** **Get captures** downloads the best match for every block that needs one, after a single
  confirmation listing names, creators and licenses.
  - [ ] One failure does not stop the others, and it can be retried on its own.
- **R3.5** When a tone holds several files, the builder picks one by a stated rule and offers the rest as
  variants. Architecture 2 files come first, as in the main browser. It never silently takes the first file.
- **R3.6** **Browse TONE3000** opens the existing browser with the search filled in. Choosing a tone there
  assigns it to the block and returns to the builder with nothing lost.
- **R3.7** Not signed in, the list still shows local matches and offers **Connect TONE3000** in place. After
  connecting, the searches run by themselves.
- **R3.8** Offline, rate-limited and no-result cases each have their own message. A block with no capture
  can still be applied, and stays marked.

**Nice to have**

- **R3.9** Listen to a capture in the live rig before keeping it.
- **R3.10** Favourites and past choices rank higher.

**Building it.** The browser can only target a block in the live rig today (`BrowserTarget.blockId`, then
`BlockLoadTarget`). It needs a second kind of target that hands the chosen capture back to whoever opened it,
and a starting search. The code that turns a TONE3000 tone into a library entry is written out in at least
three places (`assetResolver.ts`, `factoryDownload.ts`, `NamModelDetails.tsx`). Move it into one function
first.

## 8. Loading states

**[decided]** `Dialog` gets a property that shows a loading state over the whole dialog, hides the content,
and shows a spinner with text that updates as work proceeds, like an AI agent.

### What it looks like

```text
+--------------------------------------------------+
| AI RIG BUILDER                               [x] |
|                                                  |
|                     ( spinner )                  |
|                                                  |
|           Adding Darkglass preamp to path 2      |
|                                                  |
|           [ok] Loaded the AI model               |
|           [ok] Read your request                 |
|           [..] Designing the rig                 |
|           [  ] Finding captures                  |
|                                                  |
|                     [ Cancel ]                   |
+--------------------------------------------------+
```

### Components in `packages/ui` **[proposed]**

```ts
interface LoadingStep {
  id: string
  label: string
  status: 'pending' | 'active' | 'done' | 'failed'
}

interface LoadingStateProps {
  /** What is happening right now. Changes as the work does. */
  message: string
  steps?: LoadingStep[]
  /** 0 to 1 when it can be measured. Left out: spinner only, no bar. */
  progress?: number
  onCancel?: () => void
}

interface DialogProps {
  // existing props
  loading?: LoadingStateProps | undefined
}
```

| Component        | Use                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `Spinner`        | The one spinner, in 3 sizes. Replaces the private one in `Tone3000Browser`                 |
| `LoadingState`   | Spinner, message, steps, bar and Cancel. Used by `Dialog`, or alone inside a panel or view |
| `Dialog`         | `loading`                                                                                  |
| `HardwareButton` | `loading`: spinner in the button, width unchanged, clicks ignored                          |
| `Stepper`        | `loading`: spinner in place of the value, both buttons off, width unchanged                |

`Stepper` here is the existing minus/plus control. The list of steps above is part of `LoadingState`, so
both meanings of the word are covered.

### R4. Loading

**Must have**

- **R4.1** With `loading` set, the header and close button stay and everything else is replaced. The dialog
  keeps its size.
  - [ ] The content stays mounted, so a typed prompt and scroll position survive.
  - [ ] Hidden content cannot be clicked, focused or read by a screen reader. Focus moves to the loading
        area and returns afterwards.
- **R4.2** **Every message comes from a real event.** No timers cycling through phrases.
- **R4.3** The bar appears only when there is something to measure. It never shows 100% while work remains.
- **R4.4** No flash: nothing shows for work under 200 ms, and once shown it stays at least 400 ms.
- **R4.5** Screen readers hear step changes, not every percentage. With reduced motion, the spinner does not
  rotate.
- **R4.6** An error replaces the loading state with the content, the message and a way to retry.
- **R4.7** Closing the builder while it works leaves the work running. Reopening shows where it is, and a
  toast says when the rig is ready. Cancel stops it and keeps the prompt.

### What the builder says

| Real event                            | Message                                        | Bar |
| ------------------------------------- | ---------------------------------------------- | --- |
| Model download reports progress       | Downloading the AI model, 412 MB of 1.0 GB     | Yes |
| Model loads into the GPU              | Loading the model onto your GPU                | Yes |
| Generation starts                     | Reading your request                           | No  |
| A path or block appears in the output | Adding Darkglass preamp to path 2              | No  |
| A scene appears in the output         | Setting up scene 2, Clean                      | No  |
| Repair attempt                        | The rig did not fit the grid, trying again     | No  |
| Local matching                        | Found Ampeg SVT in your library                | No  |
| TONE3000 search                       | Searching TONE3000 for Boss Metal Zone, 1 of 2 | Yes |

The middle rows need the model's reply to be streamed and read while it is still incomplete. Today it
arrives in one piece. WebLLM's own progress text is technical, so it is rewritten, not shown.

### Where it is used

The full-dialog state is for work that blocks the whole dialog. Loading one list or one row keeps the rest
usable, with a skeleton or a button spinner.

| Place                              | Full dialog                   | Button or part of the page        |
| ---------------------------------- | ----------------------------- | --------------------------------- |
| AI Rig Builder                     | Generate, refine              | Use, Get captures                 |
| Get Started (starter rig)          | Pack download, session import |                                   |
| Presets                            | Import, export                | Load, save, delete                |
| Video export                       | Rendering                     |                                   |
| TONE3000 browser                   | Import from account           | Results, quick download           |
| Capture details                    |                               | File list, Download, Download all |
| Settings, Storage                  |                               | Clear cache, delete               |
| Media import, CAPTURE, MIDI sounds |                               | Buttons that now swap their label |

No `Stepper` in the app waits on anything today, so its `loading` property ships with a story and tests, and
no screen changes.

**Nice to have:** the same `loading` property on `Drawer` and `BottomSheet`; `LoadingState` as the
fallback when a view is loading.

## 9. How we will know it worked

The app collects no usage data, so everything here is measured by tests, the benchmark or by hand.

| Measure                                               | Today                  | Target              | How                           |
| ----------------------------------------------------- | ---------------------- | ------------------- | ----------------------------- |
| Parallel prompts with the right paths, first try      | 0, not possible        | 80%, aiming for 90% | Benchmark, 12 prompts         |
| All prompts giving a valid rig, after one repair      | Not measured           | 95%                 | Benchmark, 30 prompts         |
| Correct gear matched when it is in the library        | Not measured           | 90%                 | Matcher tests, 40 names       |
| Clicks from rig to all captures loaded, reference rig | 6 or more              | 3 or fewer          | E2e test, mocked TONE3000     |
| Longest time without a new message while generating   | Whole generation       | 3 seconds           | Benchmark, on the test laptop |
| Dropouts while generating with audio running          | Not measured           | 0                   | By hand, 10-minute session    |
| Private spinners and "busy" labels outside `ui`       | 1 spinner, many labels | 0                   | Code search                   |

**[proposed]** If no model that fits a 4 GB GPU reaches 80% on parallel prompts, the larger model becomes
the recommended one for parallel rigs, and Compact says so before generating.

## 10. Phases

Sizes are relative: S, M, L.

| Phase                  | Contents                                                                                                                                         | Size | Needs |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ----- |
| **0. Benchmark**       | Benchmark built and run on v1 for a baseline                                                                                                     | S    |       |
| **1. Loading states**  | `Spinner`, `LoadingState`, `loading` on `Dialog`, `HardwareButton` and `Stepper`, stories, tests. The builder uses it with the events it has now | M    |       |
| **2. Parallel rigs**   | Blueprint, compiler, matcher, block presets, prompt, streaming. Shown in the current preview, grouped by path                                    | L    | 0     |
| **3. New builder**     | Shared block appearance, scoped cables, the three states, phone layout                                                                           | L    | 1, 2  |
| **4. TONE3000**        | One import function, ranked list, automatic search, Get captures, browser hand-back                                                              | M    | 3     |
| **5. Everywhere else** | The rest of the table in section 8                                                                                                               | M    | 1     |

Phases 1 and 2 can run at the same time, and phase 5 at any point after 1. Each phase can be released alone.

Every phase also passes the repo's usual checks. Phases 3 and 4 update the builder's docs page and
screenshots (`mediaManifest.json`), and phase 4 updates `your-data.md`. E2e tests use the existing mocked
backend (`__openAxeAiTestBackend`), with the reference rig added next to the 5150 one.

### Risks

| Risk                                                    | Response                                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Small models cannot follow parallel requests            | Benchmark first. If needed, ask in two steps: paths and blocks, then scenes                       |
| Three captures at once are too heavy for some computers | Test the reference rig on the slowest supported laptop. Show a note above 3 amp or pedal captures |
| Splitting `BlockCard` breaks dragging or cabling        | A change of its own, no visual difference, with existing grid tests passing first                 |
| TONE3000's limit of 100 requests a minute               | Search only unmatched blocks, one at a time, and remember results                                 |
| A 4B model needs about 3.4 GB of GPU memory             | Optional, never the default. Existing unload after 2 minutes stays                                |

## 11. Open questions

**Needed before the phase starts**

1. **Automatic TONE3000 search (phase 4).** Decided 2026-12-29: the builder asks each user once and remembers
   the answer. Only gear names are sent.
2. **A larger model (phase 0).** Offer one again if it clearly beats Compact in the benchmark? Recommended:
   yes, whichever Apache-2.0 model wins.

**Can be settled along the way**

3. **A path with a distortion pedal and no cab.** Build exactly what was asked and suggest a cab, or add one?
   Recommended: build what was asked.
4. **Closing while it works.** Keep going in the background, or cancel? Recommended: keep going.
5. **Starting path levels.** Equal, or clean slightly louder for bass? Settle by ear on the reference rig.
6. **Bass captures in the starter rig.** Adding a bass amp and preamp would make bass rigs work without a
   search. Which ones?
