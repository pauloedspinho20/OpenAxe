# cloudseed

An adapted copy of the DSP in
[GhostNoteAudio/CloudSeedCore](https://github.com/GhostNoteAudio/CloudSeedCore)
(MIT, `LICENSE` in this directory), the engine of the Cloud Seed 2 reverb. It
backs the **Cloud** reverb algorithm (`src/dsp/cloud_reverb.cpp`,
`ReverbAlgorithm::kCloud`).

Upstream snapshot: commit `deb21ded9eb7dad9b3ff94ce1ba96a963716594e`
(2024-09-22).

## Why a copy and not a submodule

Upstream cannot be compiled into this engine as it is:

- Every delay object holds a fixed array sized for 2 s at 192 kHz
  (`ModulatedDelay`, `MultitapDelay`: 384 000 floats; `ModulatedAllpass`:
  19 200). A stereo `ReverbController` reserves about **67 MB**, inside a WASM
  heap that every rig block shares.
- `RandomBuffer::Generate` returns a `std::vector`, and it runs from parameter
  setters (`UpdateLines`, `SetSeed`, `SetCrossSeed`). The engine applies params
  on the audio thread, so that allocates on the audio thread.
- `Parameters.h` calls MSVC-only `strcpy_s` and needs `BUFFER_SIZE` /
  `MAX_STR_SIZE` from the build; modulation phases come from `std::rand()`.

## What changed

`cloudseed.h` is a single header holding the parts of upstream that Cloud
uses. The algorithm, topology, seed scheme and filter maths are upstream's.
The changes:

1. **Buffers are heap-allocated in `Allocate()`/`Prepare()`** and sized for
   the sample rate and the parameter ranges actually exposed. Reads are clamped
   into the allocated length. A stereo instance is about 4 MB at 48 kHz.
2. **Seed tables are fixed-size arrays.** `GenerateCrossSeeded` writes into
   caller storage, so no setter allocates.
3. **Deterministic modulation phases**, derived from fixed seeds per channel
   and line, instead of `std::rand()`. Two instances render identically.
4. **`BUFFER_SIZE` is `kChunk = 64`.** Each line's feedback comes back one
   chunk late (upstream's `CircularBuffer`), so the output is identical for
   any host block size that is a multiple of 64.
5. **Decay is the RT60 of the whole loop.** Upstream computes each line's
   feedback from the line delay alone. One trip round the loop also passes the
   in-loop allpass diffuser (a pure delay at zero feedback) and the
   one-chunk FIFO. Leaving them out made the measured RT60 run 25–35% long.
6. **`ReverbChannel` returns early and late separately** and takes settings in
   scaled units (ms, Hz, s). Dry mix, early/late gains and stereo width are
   done by the wrapper.
7. **Left out:** the multitap early-reflection stage, the biquad filter
   types other than the two shelves, the `Parameter` index table with its
   0..1 scaling and text formatting, and `ReverbController`.
8. **Lines switched back on are cleared.** Upstream keeps the buffers of
   lines above the current count and replays their old tail when the count
   goes back up. A shelf switched back on likewise restarts from silence.
9. `std::sinf`/`std::sqrtf`/`std::expf`/`pow10f`/`M_PI` were replaced with
   their portable equivalents.

The fixed voicing (stage counts, diffuser delays, seeds, input cross-feed) is
taken from Cloud Seed 2's "Dark Plate" factory program and lives in
`src/dsp/cloud_reverb.cpp`.

## Updating

There is no automatic sync. To take an upstream fix, diff upstream's `DSP/`
against the upstream snapshot above, port the change into `cloudseed.h` by
hand, then run `cloud_reverb_test`. `LICENSE` is the source of
`licenses/CloudSeedCore.txt` (`node scripts/sync-licenses.mjs`).
