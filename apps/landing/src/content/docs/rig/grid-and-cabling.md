---
title: Grid & cabling
description: Place, move, wire and remove blocks, build parallel paths, and send to outboard gear and back.
---

The grid is four rows by ten columns, between the **IN** and **OUT** rails. Signal always flows left to right. On phones and tablets it is turned on its side, so signal flows from top to bottom.

<video src="/media/workflow-grid.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

## Place a block

<video src="/media/grid-place-block.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

- Drag a block from the shelf onto an empty cell.
- Or click an empty **+** cell and pick one from **Add a block**.
- On a phone, tap an empty **+** cell. To put a block between two others, hold the first, let go, and choose **Add after**: the rest move along.

OpenAxe wires new blocks for you:

- The first block goes between IN and OUT.
- A block dropped on a cable's path is spliced into it.
- Otherwise its input connects to the nearest free output to its left, and its output to OUT if OUT is free.

After you add an amp, pedal, outboard or cab block, the [TONE3000 catalog](/docs/amps-and-cabs/tone3000) opens so you can load a model straight away.

## Connect and disconnect

- **Connect**: drag from an output jack (right side of a block) to an input jack (left side). On a tablet, tap an output, tap an input, then press **Connect**; or turn on **Wire** to cable by tapping.
- **On a phone**: hold a block, let go, and choose **Edit cables**. Tap a block or an output to connect or disconnect it, then press **Done**. To cable from the input, press **In** first.
- **Rewire**: drag from a connected input to lift its cable.
- **Disconnect**: click a cable, or the small badge on a connected jack.

The rules:

- Cables run left to right, so a block can only feed blocks in later columns.
- Each input takes one cable. OUT takes one cable.
- An output can feed as many inputs as you like.

## Parallel paths

To split, drag more than one cable from the same output. To merge, use a **Mixer**: it has four inputs, each with level, pan, phase invert, mute and solo, and an output level. The Mixer names each channel after the block feeding it.

Paths can differ in delay: a pitch shifter, for example, takes about 40 ms. OpenAxe delays the faster paths to match, so they stay in time when they meet.

:::tip[Keeping bass low end clean]
For bass, split the signal after **IN** into a clean compressed path and a driven amp/pedal path, then blend them in a **Mixer**. Use the Mixer's **Phase** switch if the two paths cancel out in the low end.
:::

## Move and remove

- **Move**: drag a block to an empty cell. Its cables must still run left to right. With the keyboard, the arrow keys move the focused block.
- **Swap**: drop a block on another one and the two trade places. Hold it there a moment and it snaps to the cell and the other block shows faded where it would go. Each takes over the other's cables and keeps its own settings. Blocks with different jacks, such as a **Mixer** and an effect, may not be able to swap; the target turns red.
- **On a touch screen**: hold a block until it lifts, then drag it. Drop it on a free cell, or on another block to swap the two. If its cables are in the way, it leaves its place in the chain and joins at the new one. On a phone, drop it on **Drop here to remove** at the bottom to remove it.
- **Remove**: right-click the block (or press its **⋯** button; on a phone, hold it and let go) and choose **Remove block**. The blocks around it are joined back together.
- **Change block type** in the same menu swaps a block for another kind and keeps its cables where it can.

The right-click menu also has **Bypass block** and **Disconnect all cables**.

## Bypass

Click the light on a block, or its power button in the inspector, to bypass it. Delay and reverb tails keep ringing after you bypass them; other blocks fade out quickly.

## Send and Return

![A Send block selected in the inspector showing bus and hardware FX loop routing](../../../assets/screenshots/rig-send-return.webp)

A **Send** has only an input and a **Return** only an output. A Return plays whatever its Send receives, without a cable between them, so you can jump across the grid or loop back. A new Return links to the latest Send; change it with **Receives from** (on a Return) or **Sends to** (on a Send).

### Outboard gear (an FX loop)

On an interface with more than two inputs or outputs, a Send can go out of an interface output, and a Return can come back from an interface input: plug in a real pedal or rack unit.

1. Place a **Send**, set **Sends to** an interface output, and cable it to the pedal.
2. Place a **Return**, set **Receives from** the interface input the pedal comes back on.
3. A hardware Return starts muted to avoid feedback. Check the input level, then **Unmute**.
4. Press **Measure** to time the round trip, then **Align dry** to delay the other paths to match.

The desktop app reaches up to 16 channels. Browsers may show fewer: Safari only offers stereo. The plugin uses your DAW's routing instead.
