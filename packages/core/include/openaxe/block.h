#pragma once

// Ported from apps/web/src/engine/blocks/Block.ts's BlockKind union and the
// MIXER_INPUT_COUNT constant from MixerBlock.ts.
namespace openaxe::graph {

// Every placeable grid block kind: the 10 synthetic effects, the 5 NAM-model
// gear kinds (structurally identical, kind only affects UI labeling/gear
// filtering), plus cab/mixer. The wire-format string mapping (the TS
// union's hyphenated literals, e.g. "noise-gate") lives in
// src/serialization/rig_state.cpp - the only place that speaks both this enum
// and the preset/state JSON dialect (issue #119).
enum class BlockKind {
  kNoiseGate,
  kCompressor,
  kEq,
  kChorus,
  kFlanger,
  kPhaser,
  kTremolo,
  kDelay,
  kReverb,
  kAmp,
  kAmpCab,
  kPedal,
  kOutboard,
  kSpace,
  kCab,
  kMixer,
  kRingMod,
  kFilter,
  kPitchShifter,
  kGranularDelay,
  kRotary,
  // Send/Return relays (issue #274, generalized in #566): a Send is an
  // input-only relay whose signal hops implicitly (no cable) to every Return
  // linked to it - a Return is an output-only relay - so a rig can jump across
  // the grid without long cables. The link is not the kind: each Send owns a
  // bus number and each Return names the bus it reads (AudioEngine's relay
  // link). The link is the one exception to the left-to-right column rule
  // (the exec order schedules a Send before its Returns regardless of
  // columns). No DSP, no params.
  kSend,
  kReturn,
  // Mono Synth (epic #588): a Minimoog-style monosynth played by MIDI or by
  // the pitch of the block's input (audio-to-MIDI). One input, one output.
  kSynth,
  // Looper (epic #710): records, repeats and layers what passes through it. At
  // most one per rig, so that a footswitch can mean "the Looper".
  kLooper,
  // Three-band compressor (issue #796).
  kMultibandCompressor,
  // Poly Synth: eight two-oscillator voices, played as the Mono Synth is.
  kPolySynth,
  // FM Synth (epic #854): sixteen six-operator voices, likewise. Its input can
  // modulate them too.
  kFmSynth,
};

inline constexpr int kMixerInputCount = 4;

// The kinds that play notes: they get MIDI, a pitch tracker and a synth config.
constexpr bool IsSynthKind(BlockKind kind) {
  return kind == BlockKind::kSynth || kind == BlockKind::kPolySynth || kind == BlockKind::kFmSynth;
}

// The two relay kinds (issue #566). Shared by graph validation (a Send has no
// output jack, a Return no input jack) and the engine's routing.
constexpr bool IsSendKind(BlockKind kind) { return kind == BlockKind::kSend; }
constexpr bool IsReturnKind(BlockKind kind) { return kind == BlockKind::kReturn; }
constexpr bool IsRelayKind(BlockKind kind) { return IsSendKind(kind) || IsReturnKind(kind); }

// The kinds that can listen to a Send instead of their own input (issue #723).
// Their relay link names its bus, 0 meaning their own input. The key has no jack:
// no cable can reach it.
constexpr bool HasKeyInput(BlockKind kind) {
  return kind == BlockKind::kNoiseGate || kind == BlockKind::kCompressor;
}

// The minimal per-block state the topology layer needs - kind (for port
// counting) plus row/col (grid position; row is pure UI/layout data, never
// used in validation or routing). No params field: GraphRig.ts's own
// topology-level state is exactly {kind, row, col} too - params and the live
// audio object live one layer up (BlockEntry in the TS original), which this
// PR doesn't port.
struct BlockRecord {
  BlockKind kind;
  int row = 0;
  int col = 0;
};

}  // namespace openaxe::graph
