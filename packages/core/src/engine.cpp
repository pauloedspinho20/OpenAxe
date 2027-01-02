#include "openaxe/engine.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <mutex>
#include <numbers>
#include <span>
#include <system_error>
#include <thread>
#include <type_traits>
#include <unordered_set>
#include <variant>

// Which block kinds this build contains is decided by
// packages/core/effects.config.json (issue #313); enabled_blocks.h turns
// that into the OPENAXE_BLOCK_* macros guarding every call site below, and
// generated/block_sources.cmake decides what reaches the compiler at all.
#include "openaxe/generated/enabled_blocks.h"
#include "openaxe/dsp/capture_align.h"
#if OPENAXE_BLOCK_CHORUS_COMPILED
#include "openaxe/dsp/chorus.h"
#endif
#include "openaxe/dsp/convolver.h"
#include "dsp/internal/smoothed_cut.h"
#if OPENAXE_BLOCK_COMPRESSOR_COMPILED
#include "openaxe/dsp/compressor.h"
#endif
#if OPENAXE_BLOCK_MULTIBAND_COMPRESSOR_COMPILED
#include "openaxe/dsp/multiband_compressor.h"
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
#include "openaxe/dsp/delay.h"
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
#include "openaxe/dsp/early_reflections.h"
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
#include "openaxe/dsp/hall_reverb.h"
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
#include "openaxe/dsp/plate_reverb.h"
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
#include "openaxe/dsp/room_reverb.h"
#include "openaxe/dsp/spring_reverb.h"
#endif
#if OPENAXE_BLOCK_EQ_COMPILED
#include "openaxe/dsp/equalizer.h"
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
#include "openaxe/dsp/filter.h"
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
#include "openaxe/dsp/flanger.h"
#endif
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
#include "openaxe/dsp/granular_delay.h"
#endif
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
#include "openaxe/dsp/noise_gate.h"
#endif
#if OPENAXE_BLOCK_PHASER_COMPILED
#include "openaxe/dsp/phaser.h"
#endif
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
#include "openaxe/dsp/pitch_shifter.h"
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
#include "openaxe/dsp/ring_mod.h"
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
#include "openaxe/dsp/rotary.h"
#endif
// Unconditional: BlockState's config atomics are sized by it (header only;
// the wrappers' sources are compiled only with their kinds).
#include "openaxe/dsp/fm_synth_block.h"
#include "openaxe/dsp/poly_synth_block.h"
#include "openaxe/dsp/synth_block.h"
#include "openaxe/dsp/smoothing.h"
#include "openaxe/dsp/tone_stack.h"
#if OPENAXE_BLOCK_TREMOLO_COMPILED
#include "openaxe/dsp/tremolo.h"
#endif
#include "openaxe/dsp/wav.h"

namespace openaxe::engine {
namespace {

// Largest ParamCount() among the wrapped DSP families, plus the engine-level
// mix/level appended after it (the eq's 31, its mix included)
// - every block gets a fixed-size atomic param array this big regardless of
// kind, so BlockState never needs to resize a container of atomics
// (std::atomic isn't move/copy-constructible, so a resizable one is awkward
// for no benefit here - 32 floats per block is nothing). Tied to the plugin
// automation stride: a block can never have more params than a slot exposes.
constexpr int kMaxParamsPerBlock = kAutomationParamsPerSlot;

static_assert((kBlockTapSize & (kBlockTapSize - 1)) == 0, "tap ring size must be a power of two");

constexpr int kAmpInputLevelParam = 0;
constexpr int kAmpOutputLevelParam = 1;
constexpr int kAmpSlimSizeParam = 2;
// The 4-band tone stack the engine runs after the model - contiguous so
// Process() can loop them (see ApplyRealtimeParams).
constexpr int kAmpBassParam = 3;
constexpr int kAmpToneBandCount = 4;
// Brings the capture to about the loudness of any other (issue #723), by how loud it
// played a piece of guitar when it was loaded (NamAmp::LevelDb): an amp to a fixed one,
// anything else to that of the signal going in, as it may feed an amp.
constexpr int kAmpMatchParam = 7;
// From the guitar to a matched amp: about as loud as captures are on average, with room
// for the peaks of a clean one.
constexpr double kMatchedAmpDb = 8.0;
constexpr double kMaxMatchBoostDb = 24.0;  // a very quiet capture is mostly noise
// Every amp-family block exposes the same 8: two calibration values, slim size,
// the four tone bands and the match switch. Fixed rather than growing with the loaded model -
// whether slim size does anything is a property of the capture
// (openaxe_block_model_info reports it), not of the param surface.
constexpr int kAmpParamCount = 8;

// Cab blocks: a wet/dry blend over the convolved signal, plus post-IR
// low-cut (HPF) and high-cut (LPF) biquads shaping the wet signal (issue
// #373). The blend starts fully wet (the IR alone), which is what a cabinet
// normally wants and what the web app's ConvolverNode wiring defaulted to.
constexpr int kCabMixParam = 0;
constexpr int kCabLowCutParam = 1;
constexpr int kCabHighCutParam = 2;
constexpr int kCabParamCount = 3;
// Transparent cut defaults: the schema range extremes, so a fresh block (and
// every preset saved before the cuts existed) skips both stages outright and
// is bit-identical to the pre-cut convolver. Keep in sync with
// param_schema.json's cab low_cut min / high_cut max.
constexpr float kCabLowCutDefaultHz = 20.0f;
constexpr float kCabHighCutDefaultHz = 20000.0f;
// A new cab starts 6 dB down: at unity it is much louder than the rest of the
// rig. Keep in sync with the web's cab Output knob default (paramSchema.ts).
constexpr float kCabDefaultOutputTrim = 0.5f;

// Mixer blocks expose per-input level and stereo pan for each of their
// kMixerInputCount independent input jacks (interleaved: in{p}_level at p*2,
// in{p}_pan at p*2+1), applied before the ports are summed into port 0 - the
// core replacement for the web MixerBlock's per-input GainNode + StereoPanner.
// Each input's polarity flip (in{p}_invert, inverted at >= 0.5) follows all of
// the level/pan pairs, so adding it moved no existing param index (#644).
constexpr int kMixerParamsPerInput = 2;
constexpr int kMixerInvertBase = graph::kMixerInputCount * kMixerParamsPerInput;
// Then each input's mute and solo, and the mixer's output level, appended for the
// same reason.
constexpr int kMixerMuteBase = kMixerInvertBase + graph::kMixerInputCount;
constexpr int kMixerSoloBase = kMixerMuteBase + graph::kMixerInputCount;
constexpr int kMixerOutLevelParam = kMixerSoloBase + graph::kMixerInputCount;
constexpr int kMixerParamCount = kMixerOutLevelParam + 1;


// ── Engine-level wet/dry mix (hybrid dry/wet, issue #263) ─────────────────
// The effects below are 100% wet out of their DSP; the engine owns a single
// 0..1 mix that blends dry input with wet output post-DSP. Both compressors,
// reverb and cab keep their native mix params and are excluded. Stored as the
// last param index for the kind, so ParamInfo/GetParam/SetParam see it as a
// regular param and automation/presets persist it without engine-specific API.
//
// One global linear crossfade dipped ~6dB at 50% for every decorrelated
// effect (issue #383), so the blend law is picked per family by signal
// correlation (see MixLawFor): sample-aligned inserts stay linear (0.5+0.5
// sums back to unity), decorrelated replacements use equal-power, and
// tails/voices over dry stay additive with kill-dry at the top end.
inline bool NeedsEngineMix(graph::BlockKind kind) {
  switch (kind) {
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
    case graph::BlockKind::kNoiseGate:
#endif
#if OPENAXE_BLOCK_EQ_COMPILED
    case graph::BlockKind::kEq:
#endif
#if OPENAXE_BLOCK_CHORUS_COMPILED
    case graph::BlockKind::kChorus:
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
    case graph::BlockKind::kFlanger:
#endif
#if OPENAXE_BLOCK_PHASER_COMPILED
    case graph::BlockKind::kPhaser:
#endif
#if OPENAXE_BLOCK_TREMOLO_COMPILED
    case graph::BlockKind::kTremolo:
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
    case graph::BlockKind::kDelay:
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
    case graph::BlockKind::kRingMod:
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
    case graph::BlockKind::kFilter:
#endif
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
    case graph::BlockKind::kPitchShifter:
#endif
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
    case graph::BlockKind::kGranularDelay:
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
    case graph::BlockKind::kRotary:
#endif
      return true;
    default:
      return false;
  }
}
inline int DspParamCountFor(graph::BlockKind kind) {
  switch (kind) {
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
    case graph::BlockKind::kNoiseGate: return dsp::NoiseGate::ParamCount();
#endif
#if OPENAXE_BLOCK_EQ_COMPILED
    case graph::BlockKind::kEq: return dsp::Equalizer::ParamCount();
#endif
#if OPENAXE_BLOCK_CHORUS_COMPILED
    case graph::BlockKind::kChorus: return dsp::Chorus::ParamCount();
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
    case graph::BlockKind::kFlanger: return dsp::Flanger::ParamCount();
#endif
#if OPENAXE_BLOCK_PHASER_COMPILED
    case graph::BlockKind::kPhaser: return dsp::Phaser::ParamCount();
#endif
#if OPENAXE_BLOCK_TREMOLO_COMPILED
    case graph::BlockKind::kTremolo: return dsp::Tremolo::ParamCount();
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
    case graph::BlockKind::kDelay: return dsp::Delay::ParamCount();
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
    case graph::BlockKind::kRingMod: return dsp::RingMod::ParamCount();
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
    case graph::BlockKind::kFilter: return dsp::Filter::ParamCount();
#endif
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
    case graph::BlockKind::kPitchShifter: return dsp::PitchShifter::ParamCount();
#endif
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
    case graph::BlockKind::kGranularDelay: return dsp::GranularDelay::ParamCount();
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
    case graph::BlockKind::kRotary: return dsp::Rotary::ParamCount();
#endif
    default: return 0;
  }
}
inline int EngineMixIndexFor(graph::BlockKind kind) {
#if OPENAXE_BLOCK_EQ_COMPILED
  // The EQ's table reserves Mix a slot, so params can follow it without moving it.
  if (kind == graph::BlockKind::kEq) return dsp::Equalizer::kMixParam;
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
  if (kind == graph::BlockKind::kFlanger) return dsp::Flanger::kMixParam;  // likewise
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
  if (kind == graph::BlockKind::kDelay) return dsp::Delay::kMixParam;  // and its Level
#endif
#if OPENAXE_BLOCK_TREMOLO_COMPILED
  if (kind == graph::BlockKind::kTremolo) return dsp::Tremolo::kMixParam;
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
  if (kind == graph::BlockKind::kRotary) return dsp::Rotary::kMixParam;
#endif
  return DspParamCountFor(kind);  // mix is appended after the DSP's table
}
// Per-family blend law for the engine mix (issue #383): the law is a property
// of the DSP's wet signal, so it is a pure function of kind - no param, no
// ABI/schema change, and the WASM worklet needs no update.
enum class EngineMixLaw {
  // Wet is sample-aligned dry (gate/eq/filter/tremolo): linear sums back to
  // unity at every position, so no compensation is correct.
  kLinear,
  // Wet is decorrelated but the block replaces dry (ring-mod/rotary):
  // sin/cos keeps perceived loudness flat instead of dipping at 50%.
  kEqualPower,
  // Wet is a tail/voice layered over dry (chorus/flanger/phaser/delay/
  // pitch-shifter/granular-delay): dry stays at unity while mix adds wet.
  // Dry mutes at the top end so 100% remains kill-dry (vibrato / FX-send /
  // whammy), preserving existing 100% patches.
  kAdditiveKillDry,
};
inline EngineMixLaw MixLawFor(graph::BlockKind kind) {
  switch (kind) {
#if OPENAXE_BLOCK_RING_MOD_COMPILED
    case graph::BlockKind::kRingMod:
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
    case graph::BlockKind::kRotary:
#endif
      return EngineMixLaw::kEqualPower;
#if OPENAXE_BLOCK_CHORUS_COMPILED
    case graph::BlockKind::kChorus:
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
    case graph::BlockKind::kFlanger:
#endif
#if OPENAXE_BLOCK_PHASER_COMPILED
    case graph::BlockKind::kPhaser:
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
    case graph::BlockKind::kDelay:
#endif
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
    case graph::BlockKind::kPitchShifter:
#endif
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
    case graph::BlockKind::kGranularDelay:
#endif
      return EngineMixLaw::kAdditiveKillDry;
    default:
      return EngineMixLaw::kLinear;
  }
}
// Smoothed-mix threshold where the additive law mutes dry (kill-dry at 100%).
// The ramp makes the handoff continuous; the mix==1 fast path in Process()
// keeps exact-full-wet identical for every law.
constexpr double kAdditiveKillDryThreshold = 0.999;
constexpr dsp::ParamSmoothing kEngineMixSmoothing{dsp::SmoothingMode::kExponential, 0.03f, 0.0f, 1.0f};
constexpr ParamDescriptor kEngineMixDescriptor{"Mix", "mix", 0.0f, 1.0f, "x"};
constexpr dsp::ParamSmoothing kEngineLevelSmoothing{dsp::SmoothingMode::kExponential, 0.03f, 0.0f, 1.5f};
constexpr ParamDescriptor kEngineLevelDescriptor{"Level", "level", 0.0f, 1.5f, "x"};
inline bool NeedsEngineLevel(graph::BlockKind kind) {
#if OPENAXE_BLOCK_DELAY_COMPILED
  if (kind == graph::BlockKind::kDelay) return true;
#endif
  (void)kind;
  return false;
}
inline int EngineLevelIndexFor(graph::BlockKind kind) {
  return EngineMixIndexFor(kind) + 1;  // after mix
}

// The five block kinds backed by a NAM capture. They are structurally
// identical - only the UI's gear category and labelling differ - so everything
// model-related in this file keys off this rather than a specific kind.
// A new effect must not change the scenes the player is not hearing; a new amp,
// cab or router has to be on everywhere for the rig to work at all (issue #711).
bool StartsBypassedInOtherScenes(graph::BlockKind kind) {
  switch (kind) {
    case graph::BlockKind::kAmp:
    case graph::BlockKind::kAmpCab:
    case graph::BlockKind::kCab:
    case graph::BlockKind::kMixer:
    case graph::BlockKind::kSend:
    case graph::BlockKind::kReturn:
    case graph::BlockKind::kLooper:  // silent until asked to record, and a loop spans scenes
      return false;
    default:
      return true;
  }
}

bool IsAmpFamily(graph::BlockKind kind) {
  switch (kind) {
    case graph::BlockKind::kAmp:
    case graph::BlockKind::kAmpCab:
    case graph::BlockKind::kPedal:
    case graph::BlockKind::kOutboard:
    case graph::BlockKind::kSpace:
      return true;
    default:
      return false;
  }
}

// Where a key arrives (graph::HasKeyInput), after the one input jack.
constexpr int kKeyPort = 1;

// How many input buffers a kind needs. Only the mixer has more than one jack; a
// key is a second buffer without one. Several *outputs* are edges from a block's
// single output, so they need no extra buffers.
int PortCountFor(graph::BlockKind kind) {
  if (kind == graph::BlockKind::kMixer) return graph::kMixerInputCount;
  return graph::HasKeyInput(kind) ? kKeyPort + 1 : 1;
}

// Kinds whose relay_link names a Send's bus.
bool ReadsBus(graph::BlockKind kind) { return graph::IsReturnKind(kind) || graph::HasKeyInput(kind); }

// Send/Return relays (issue #274, #566). A Send relays its single input
// straight through into the implicit link; a Return relays that link's signal
// out to cables. Neither has DSP, params or bypass - both are std::monostate
// passthrough blocks whose only quirk is that the routing layer links them by
// BlockState::relay_link. graph::IsSendKind / IsReturnKind come from block.h.

// The closed set of DSP objects a block can hold. std::monostate is a block
// with no DSP at all (cab/mixer, or an amp with no model loaded yet),
// which Process() treats as passthrough. A variant rather than virtual
// dispatch: every alternative is known here, so RunDsp's std::visit inlines
// instead of paying an indirect call per block per buffer.
// A kind compiled out by effects.config.json drops its alternative here too -
// in that build its type does not exist. The variant is only ever reached
// through std::visit, so shrinking it changes nothing for the kinds that stay.
using DspVariant = std::variant<std::monostate, dsp::NamAmp
#if OPENAXE_BLOCK_REVERB_COMPILED
                                , dsp::HallReverb, dsp::RoomReverb
                                , dsp::PlateReverb, dsp::EarlyReflections
                                , dsp::SpringReverb
#endif
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
                                , dsp::NoiseGate
#endif
#if OPENAXE_BLOCK_COMPRESSOR_COMPILED
                                , dsp::Compressor
#endif
#if OPENAXE_BLOCK_MULTIBAND_COMPRESSOR_COMPILED
                                , dsp::MultibandCompressor
#endif
#if OPENAXE_BLOCK_EQ_COMPILED
                                , dsp::Equalizer
#endif
#if OPENAXE_BLOCK_CHORUS_COMPILED
                                , dsp::Chorus
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
                                , dsp::Flanger
#endif
#if OPENAXE_BLOCK_PHASER_COMPILED
                                , dsp::Phaser
#endif
#if OPENAXE_BLOCK_TREMOLO_COMPILED
                                , dsp::Tremolo
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
                                , dsp::Delay
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
                                , dsp::RingMod
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
                                , dsp::Filter
#endif
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
                                , dsp::PitchShifter
#endif
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
                                , dsp::GranularDelay
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
                                , dsp::Rotary
#endif
#if OPENAXE_BLOCK_SYNTH_COMPILED
                                , dsp::SynthBlock
#endif
#if OPENAXE_BLOCK_POLY_SYNTH_COMPILED
                                , dsp::PolySynthBlock
#endif
#if OPENAXE_BLOCK_FM_SYNTH_COMPILED
                                , dsp::FmSynthBlock
#endif
#if OPENAXE_BLOCK_LOOPER_COMPILED
                                , dsp::Looper
#endif
                                >;

// Per-param smoothing policies, generated from param_schema.json by
// scripts/gen-param-schema.mjs (issue #122). These are the schema-derived,
// runtime-immutable ramp descriptors; the live, per-block ramp *state* lives in
// BlockState::smoothed and is re-seeded from these tables whenever the block's
// param surface changes (AddBlock / reverb algorithm switch / model load).
//
// kNone params snap to their target each block (discrete/enum/selector params,
// and the algorithmic reverbs, which already smooth internally - double-smoothing
// those would just waste the ramp). kExponential/kLinear params ramp toward the
// target the host/UI wrote into the atomic mirror.
constexpr dsp::ParamSmoothing kAmpSmoothing[] = {
#include "dsp/generated/engine_amp_smoothing.inc"
};
constexpr dsp::ParamSmoothing kCabSmoothing[] = {
#include "dsp/generated/engine_cab_smoothing.inc"
};
constexpr dsp::ParamSmoothing kMixerSmoothing[] = {
#include "dsp/generated/engine_mixer_smoothing.inc"
};
#if OPENAXE_BLOCK_COMPRESSOR_COMPILED
constexpr dsp::ParamSmoothing kCompressorSmoothing[] = {
#include "dsp/generated/compressor_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_MULTIBAND_COMPRESSOR_COMPILED
constexpr dsp::ParamSmoothing kMultibandCompressorSmoothing[] = {
#include "dsp/generated/multiband_compressor_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_EQ_COMPILED
constexpr dsp::ParamSmoothing kEqualizerSmoothing[] = {
#include "dsp/generated/equalizer_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
constexpr dsp::ParamSmoothing kNoiseGateSmoothing[] = {
#include "dsp/generated/noise_gate_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_CHORUS_COMPILED
constexpr dsp::ParamSmoothing kChorusSmoothing[] = {
#include "dsp/generated/chorus_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
constexpr dsp::ParamSmoothing kFlangerSmoothing[] = {
#include "dsp/generated/flanger_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_PHASER_COMPILED
constexpr dsp::ParamSmoothing kPhaserSmoothing[] = {
#include "dsp/generated/phaser_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_TREMOLO_COMPILED
constexpr dsp::ParamSmoothing kTremoloSmoothing[] = {
#include "dsp/generated/tremolo_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
constexpr dsp::ParamSmoothing kDelaySmoothing[] = {
#include "dsp/generated/delay_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
constexpr dsp::ParamSmoothing kHallReverbSmoothing[] = {
#include "dsp/generated/hall_reverb_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
constexpr dsp::ParamSmoothing kRoomReverbSmoothing[] = {
#include "dsp/generated/room_reverb_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
constexpr dsp::ParamSmoothing kPlateReverbSmoothing[] = {
#include "dsp/generated/plate_reverb_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
constexpr dsp::ParamSmoothing kEarlyReflectionsSmoothing[] = {
#include "dsp/generated/early_reflections_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
// The hand-rolled spring tank smooths no params internally (unlike the
// spring tank, unlike the algorithmic reverbs), so it carries engine-side exponential smoothing -
// see param_schema.json's reverb/spring variant.
constexpr dsp::ParamSmoothing kSpringReverbSmoothing[] = {
#include "dsp/generated/spring_reverb_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
constexpr dsp::ParamSmoothing kRingModSmoothing[] = {
#include "dsp/generated/ring_mod_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
constexpr dsp::ParamSmoothing kFilterSmoothing[] = {
#include "dsp/generated/filter_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
constexpr dsp::ParamSmoothing kPitchShifterSmoothing[] = {
#include "dsp/generated/pitch_shifter_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
constexpr dsp::ParamSmoothing kGranularDelaySmoothing[] = {
#include "dsp/generated/granular_delay_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
constexpr dsp::ParamSmoothing kRotarySmoothing[] = {
#include "dsp/generated/rotary_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_SYNTH_COMPILED
constexpr dsp::ParamSmoothing kSynthSmoothing[] = {
#include "dsp/generated/synth_block_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_POLY_SYNTH_COMPILED
constexpr dsp::ParamSmoothing kPolySynthSmoothing[] = {
#include "dsp/generated/poly_synth_block_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_FM_SYNTH_COMPILED
constexpr dsp::ParamSmoothing kFmSynthSmoothing[] = {
#include "dsp/generated/fm_synth_block_smoothing.inc"
};
#endif
#if OPENAXE_BLOCK_LOOPER_COMPILED
constexpr dsp::ParamSmoothing kLooperSmoothing[] = {
#include "dsp/generated/looper_smoothing.inc"
};
#endif

// Calls `fn` on the block's synth, whichever kind it is; not at all on others.
template <typename Dsp, typename Fn>
void WithSynth(Dsp& dsp, Fn&& fn) {
#if OPENAXE_BLOCK_SYNTH_COMPILED
  if (auto* synth = std::get_if<dsp::SynthBlock>(&dsp)) fn(*synth);
#endif
#if OPENAXE_BLOCK_POLY_SYNTH_COMPILED
  if (auto* synth = std::get_if<dsp::PolySynthBlock>(&dsp)) fn(*synth);
#endif
#if OPENAXE_BLOCK_FM_SYNTH_COMPILED
  if (auto* synth = std::get_if<dsp::FmSynthBlock>(&dsp)) fn(*synth);
#endif
  (void)dsp;
  (void)fn;
}

// How many config fields a synth kind has, 0 for the others.
int SynthFieldCount(graph::BlockKind kind) {
  if (kind == graph::BlockKind::kSynth) return dsp::kSynthConfigFieldCount;
  if (kind == graph::BlockKind::kPolySynth) return dsp::kPolySynthFieldCount;
  return kind == graph::BlockKind::kFmSynth ? static_cast<int>(dsp::kFmFieldCount) : 0;
}

}  // namespace

// Bypassing a block with a tail: how fast the input is moved off the DSP, and
// how quiet (-100 dBFS) the DSP must stay before it stops running.
constexpr double kBypassFadeSeconds = 0.010;
constexpr double kDcCornerHz = 5.0;  // of the high-pass on each output
constexpr float kTailSilencePeak = 1e-5f;

// How long that quiet must last, i.e. longer than any gap inside the block's
// tail. 0 for kinds without a tail worth keeping, which bypass on the spot.
constexpr double TailSilenceSecondsFor(graph::BlockKind kind) {
  switch (kind) {
    case graph::BlockKind::kReverb: return 0.5;         // pre-delay + reflections
    case graph::BlockKind::kDelay: return 1.5;          // 1 s between repeats
    case graph::BlockKind::kGranularDelay: return 8.0;  // grains start up to 4 s back, 1 s apart
    default: return 0.0;
  }
}

// Every other block with DSP crossfades to its input when bypassed, then runs on
// silence, unheard, until its filters and delay lines are empty - stopping at
// once would freeze them and replay them when it is switched back on (#644).
// It counts as empty after this much silent output...
constexpr double kBypassDrainSilenceSeconds = 0.25;
// ...or after this long, for a block that makes sound out of silence.
constexpr double kBypassDrainMaxSeconds = 30.0;
// A NAM model idles at its own noise or offset rather than at zero, so it gets a
// fixed time: longer than any model's memory, short enough to free the CPU.
constexpr double kAmpBypassDrainSeconds = 1.0;
// An amp's switch between hearing the left channel and both (see FoldAmpInput).
constexpr double kAmpFoldSeconds = 0.030;
// Delay's stereo_mode slot (0 stereo, 1 ping-pong) - dsp/delay.cpp's kStereoModeParam.
constexpr int kDelayStereoModeParam = 6;
// Its model slot - kModelParam there - and how many models there are.
constexpr int kDelayModelParam = 3;
constexpr int kDelayModelCount = 3;

// How long a meter keeps showing a peak, at least; twice this at most. Longer than
// the front ends' 50 ms poll, with room for a late one.
constexpr double kMeterHoldSeconds = 0.075;

namespace {

// A level meter's value: the loudest peak over the last one to two hold windows, so
// one shorter than the gap between two polls still shows. Reading it changes
// nothing, since several views can watch the same meter. Add() is audio thread only.
class PeakMeter {
 public:
  void Add(float peak, int num_frames, int window_frames) {
    current_ = std::max(current_, peak);
    value_.store(std::max(previous_, current_), std::memory_order_relaxed);
    frames_ += num_frames;
    if (frames_ < window_frames) return;
    previous_ = current_;
    current_ = 0.0f;
    frames_ = 0;
  }
  float Read() const { return value_.load(std::memory_order_relaxed); }

 private:
  std::atomic<float> value_{0.0f};
  float previous_ = 0.0f;
  float current_ = 0.0f;
  int frames_ = 0;
};

}  // namespace

// Every placeable block's live state: which DSP object (if any) backs it,
// the atomic param mirror Process() applies from, and its pre-allocated
// scratch buffers. Kept as a heap-allocated, never-moved object (owned via
// unique_ptr in block_states_) specifically so DspVariant's alternatives
// (NamAmp, the reverb algorithms, ...) never need to be move/copy-constructed
// - both delete their copy ops and neither declares a move op, so a variant
// holding them can only ever be constructed in place (emplace), never moved.
// The types one block can hold ready at once: the reverb algorithms are the most
// (a delay has 3 models). Every other kind uses type 0 only.
constexpr int kMaxTypes = 5;
// Each type has two lanes, so that a scene with other values for the same type
// can start on one while the last scene's sound fades or rings out on the other.
constexpr int kLanesPerType = 2;
constexpr size_t LaneIndex(int type, int twin = 0) {
  return static_cast<size_t>(type * kLanesPerType + twin);
}

// Whether a scene change crossfades the block between two lanes. The others keep
// one DSP and ease its params, because what it is doing matters more than a
// perfect fade: a gate or compressor's envelope, a rotary's motor, held notes, a
// loaded model, a granular buffer.
constexpr bool CrossfadesScenes(graph::BlockKind kind) {
  switch (kind) {
    case graph::BlockKind::kReverb:
    case graph::BlockKind::kDelay:
    case graph::BlockKind::kEq:
    case graph::BlockKind::kChorus:
    case graph::BlockKind::kFlanger:
    case graph::BlockKind::kPhaser:
    case graph::BlockKind::kTremolo:
    case graph::BlockKind::kRingMod:
    case graph::BlockKind::kFilter:
    case graph::BlockKind::kPitchShifter: return true;
    default: return false;
  }
}

// How long such a lane without a tail listens before it is faded in: its delay
// lines and filters start empty.
constexpr double SceneWarmupSeconds(graph::BlockKind kind) {
  return kind == graph::BlockKind::kChorus ? 0.030 : 0.010;
}
// The others' params take this long to ease over, in steps this short.
constexpr double kSceneGlideSeconds = 0.15;
constexpr int kSceneGlideFrames = 8;

// A switch between two amp channels is over in 50 ms (#727): the new model hears
// the input unheard for this long, because an idle one still holds old audio, and
// is then faded in over kBypassFadeSeconds.
constexpr double kChannelWarmupSeconds = 0.040;
// A choice made during another switch's fade had to wait for it. The next warm-up
// is shorter by that wait, so that it is no later: at most the length of a fade.
constexpr double kChannelMaxHeldSeconds = 0.010;
// Two channels with the same model only move the knobs and trims, over this long.
constexpr double kChannelRampSeconds = 0.040;
// How much audio to time a freshly loaded model or IR on. A convolver spreads its
// largest FFT over 4096 samples.
constexpr int kModelCostFrames = 2048;
constexpr int kIrCostFrames = 8192;
// How fast the measured loads follow the real ones.
constexpr double kLoadAverageSeconds = 0.25;

// One block's settings in one scene (issue #711). All atomic, so any thread may
// edit any scene while the audio thread plays one.
struct AudioEngine::SceneSettings {
  using Values = std::array<std::atomic<float>, kMaxParamsPerBlock>;
  std::atomic<int> type{0};
  // The atomic param mirror Process() applies from, one per type: a type's
  // table is its own, and going back to it finds its values as they were left.
  std::array<Values, kMaxTypes> values{};

  // Real-time safe: when true, Process() skips ApplyRealtimeParams/RunDsp
  // for this block entirely and passes port-0 input straight to output. A
  // reverb or delay keeps running, with no input, until its tail has died away.
  std::atomic<bool> bypassed{false};
  // Per-block I/O staging gain (see SetInputTrim). Unity by default (but see
  // kCabDefaultOutputTrim), and
  // Process() skips the multiply entirely at exactly 1.0f so an untouched
  // block costs nothing.
  std::atomic<float> input_trim{1.0f};
  std::atomic<float> output_trim{1.0f};
  std::atomic<bool> relay_muted{false};
  // Synth blocks only, empty on others: the structured settings, by
  // dsp::SynthConfigField, dsp::PolySynthField or dsp::FmField. Sized before the
  // audio thread can see the block, and never again.
  std::vector<std::atomic<int32_t>> synth_config;

  void CopyFrom(const SceneSettings& other) {
    const auto copy = [](auto& to, const auto& from) {
      to.store(from.load(std::memory_order_relaxed), std::memory_order_relaxed);
    };
    for (size_t t = 0; t < values.size(); ++t) {
      for (size_t i = 0; i < values[t].size(); ++i) copy(values[t][i], other.values[t][i]);
    }
    copy(bypassed, other.bypassed);
    copy(input_trim, other.input_trim);
    copy(output_trim, other.output_trim);
    copy(relay_muted, other.relay_muted);
    if (synth_config.size() != other.synth_config.size()) {
      synth_config = std::vector<std::atomic<int32_t>>(other.synth_config.size());
    }
    for (size_t i = 0; i < synth_config.size(); ++i) copy(synth_config[i], other.synth_config[i]);
    copy(type, other.type);
  }
};

// What belongs to one amp model or cab IR and its knobs (issues #727, #728). A block has one, or
// four when it has channels: then `values` and the trims are used instead of the
// scenes' own, so every scene on the channel hears an edit. Copied channels play
// through the same lane until one of them gets a model of its own.
struct AudioEngine::ChannelSettings {
  // The type whose first lane it plays through; -1 = never used. Published last.
  std::atomic<int> voice{-1};
  SceneSettings::Values values{};
  std::atomic<float> input_trim{1.0f};
  std::atomic<float> output_trim{1.0f};

  // Whether the input/output-level "param" should actually be reasserted onto the
  // live NamAmp each Process() call. Without this, ApplyRealtimeParams would
  // unconditionally call NamAmp::SetInputLevel(0) on every block that never had a
  // calibration override, which - because SetInputLevel unconditionally flips
  // NamAmp's own has_input_level to true - would silently fabricate a calibration
  // value for models that never defined one. Only true once the loaded model
  // itself defines that level, or the caller explicitly set it via SetParam.
  std::atomic<bool> input_level_active{false};
  std::atomic<bool> output_level_active{false};

  std::atomic<bool> loading{false};  // see SetChannelLoading

  // Control thread only (where the asset came from, issue #120).
  std::string asset_name;  // explicit name, may be empty
  std::string asset_path;  // source path, empty for JSON loads

  // Everything but the voice.
  void CopyFrom(const ChannelSettings& other) {
    const auto copy = [](auto& to, const auto& from) {
      to.store(from.load(std::memory_order_relaxed), std::memory_order_relaxed);
    };
    for (size_t i = 0; i < values.size(); ++i) copy(values[i], other.values[i]);
    copy(input_trim, other.input_trim);
    copy(output_trim, other.output_trim);
    copy(input_level_active, other.input_level_active);
    copy(output_level_active, other.output_level_active);
    asset_name = other.asset_name;
    asset_path = other.asset_path;
  }
};

// A cab's sound (its lane's `dsp` stays std::monostate, like every kind that is
// not a single DSP object).
struct AudioEngine::CabVoice {
  // One convolver per side: the IR is mono, but the two sides carry independent
  // audio and so need independent tails.
  std::array<dsp::Convolver, 2> ir;
  // Post-IR low-cut (HPF) + high-cut (LPF), stereo (issue #373). Audio-thread
  // state: their targets are read from the params in ApplyCabCuts, so the control
  // thread never touches them outside Reset. At the schema defaults both are
  // skipped outright, so a fresh block is bit-identical to the pre-cut path.
  dsp::internal::SmoothedCut low_cut{dsp::internal::SmoothedCut::Type::kLowCut};
  dsp::internal::SmoothedCut high_cut{dsp::internal::SmoothedCut::Type::kHighCut};
  // What a saved rig needs to carry its own IR (issue #120): the original WAV
  // bytes, or synthesized ones when the caller installed raw samples. An amp's
  // counterpart is NamAmp::SourceJson. Control thread only.
  std::vector<uint8_t> source_wav;

  // Drop the tails; the cuts then start where the params are. RT-safe.
  void Reset(double sample_rate) {
    for (auto& conv : ir) conv.ResetState();
    low_cut.Reset(sample_rate);
    high_cut.Reset(sample_rate);
  }
};

// One DSP object a block can play through, and what belongs to its param table.
struct AudioEngine::Lane {
  DspVariant dsp;
  std::unique_ptr<CabVoice> cab;  // cab blocks only

  // Amp-family only: the 4-band tone stack that runs after the model, driven
  // from the bass/mid/treble/presence params. Held here rather than inside
  // DspVariant because it is not an alternative to NamAmp - it is always in
  // series with one (and it stays flat, and free, until a knob moves).
  dsp::ToneStack tone;
  // Amps with channels only (#727). Holds this model back to meet the channel
  // whose resampler adds the most delay, so that switching never shifts the timing.
  std::vector<float> pad;
  size_t pad_pos = 0;
  // Share of real time one buffer of it takes; negative = not measured.
  float cost = -1.0f;
  // Going between channels that share this model: samples left of a straight ramp.
  int ramp_left = 0;
  // Logical param count; dynamic for Amp-family blocks (grows on model load)
  // and different per reverb algorithm. Atomic because SetParam/
  // GetParam/ParamInfo read it for bounds checks from threads that may run
  // concurrently with the Tier-2 writes that change it (the desktop webview
  // thread vs the control thread's model swaps - issue #211); the
  // audio thread reads it through the same atomics in Process().
  std::atomic<int> param_count{0};
  // What a newly chosen type starts from (reverb and delay lanes only).
  std::array<float, kMaxParamsPerBlock> defaults{};

  // Reverb blocks only (issue #211): the resolved (param index, clamp range)
  // for each user-facing ReverbControl under this lane's
  // algorithm. Refreshed by RefreshReverbControlSlots under the Tier-2
  // protocol; read by SetReverbControl from any thread - including the audio
  // thread on the web - without touching the live DspVariant, which is never
  // safely readable concurrently with an emplace. index < 0 = this algorithm
  // doesn't expose the control (a no-op).
  struct ReverbControlSlot {
    std::atomic<int32_t> index{-1};
    std::atomic<float> min{0.0f};
    std::atomic<float> max{0.0f};
  };
  std::array<ReverbControlSlot, kReverbControlCount> reverb_control_slots{};

  // Smoothing policy per param (schema-derived, immutable at runtime) and the
  // live ramp state the audio thread advances. `smoothed[i]` is the value
  // actually fed to the DSP / scalar multiply this sub-block - it eases toward
  // params[i] (the atomic target a UI/host wrote) per issue #122's ramp. Plain
  // float, not atomic: only Process() touches it, and it is re-seeded from the
  // policy + the param mirror on the control thread (AddBlock / reverb switch /
  // model load) so the first block after a change never sweeps from zero. The
  // control-thread seeding happens under the Tier-2 protocol, so it never
  // races the audio thread's advances (issue #211).
  std::array<dsp::ParamSmoothing, kMaxParamsPerBlock> smoothing{};
  // Live ramp state for issue #122. Held as double (not float) so the one-pole
  // ramp can actually reach its target: a float32 accumulator stalls ~1 ULP
  // before the value (e.g. at ~4e-5 from 0.5) because the per-sample step
  // rounds to zero, which would make "sample-accurate smoothing" never settle.
  std::array<double, kMaxParamsPerBlock> smoothed{};

  // Audio thread only, for a block that crossfades. The values the lane last
  // played, to tell whether a scene needs another one.
  std::array<float, kMaxParamsPerBlock> targets{};
  // For a reverb or delay, whose old lane rings out under the new. `send` is
  // the share of the input this lane hears; the lanes' shares always add up to
  // 1, so a reverb's own dry signal stays level through a switch.
  float send = 0.0f;
  float wet = 1.0f;  // engine-level Mix x Level it left with (delay)
  double silence_s = 0.0;
  // Cut short by a scene that needs this lane: its output fades to nothing.
  bool giving_up = false;
  float match_gain = 1.0f;  // an amp's, as of the last sub-block
  float gain = 1.0f;
  float peak = 0.0f;  // how loud it rings
  bool dormant = true;
};

// What a block needs to let one type ring out under another. Audio thread only,
// except that Tier-2 calls size it.
struct AudioEngine::TailMix {
  std::atomic<int> running{0};
  float dry = -1.0f;   // the engine-level dry gain, eased across a switch
  float peak = 0.0f;   // loudest ringing lane this buffer, before `wet`
  std::vector<float> in_l, in_r;      // the block's whole input
  std::vector<float> lane_l, lane_r;  // one lane's share of it
  std::vector<float> out_l, out_r;
  std::vector<float> sum_l, sum_r;  // every ringing lane

  // A kind without a tail: the scene, type and lane being faded out, if any, how
  // many samples until the fade, and how far it is.
  SceneSettings* from_scene = nullptr;
  int from_type = 0;
  Lane* from_lane = nullptr;
  int wait = 0;
  float fade = 0.0f;
  float feed = 0.0f;  // the new lane's share of the input: it eases in too

  // Amps with channels (#727) use the fields above too, but see SwitchChannels.
  enum class Switch {
    kNone,
    kCrossfade,  // both run, the new one unheard until it has warmed up
    kDipOut,     // too little time for two: fade the old one out first...
    kDipIn,      // ...then let the new one warm up in silence, and fade it in
  };
  Switch phase = Switch::kNone;
  float extra_load = 0.0f;  // what the second lane costs while both run
  int held = 0;             // samples a newer choice has waited for this fade
  int dip_wait = 0;         // how long the new one will warm up in silence
  // The lane was taken while nobody heard it, so it still holds old audio.
  bool stale = false;
  // What played before a load or Reset interrupted it, and can go on.
  const Lane* resume = nullptr;
  // What this buffer played through, for RetireLanes.
  std::atomic<const Lane*> heard{nullptr}, heard_from{nullptr};
  GainGlide from_in, from_out;  // the old channel's trims; the block has the new one's
  void Size(int frames) {
    for (auto* v : {&in_l, &in_r, &lane_l, &lane_r, &out_l, &out_r, &sum_l, &sum_r}) {
      v->assign(static_cast<size_t>(frames), 0.0f);
    }
  }
};

struct AudioEngine::BlockState {
  graph::BlockKind kind = graph::BlockKind::kReverb;

  // Lanes by type, published by PrepareLane while audio may be running and
  // freed only under the Tier-2 protocol. The current type's always exists.
  std::array<std::unique_ptr<Lane>, kMaxTypes * kLanesPerType> lane_owners;
  std::array<std::atomic<Lane*>, kMaxTypes * kLanesPerType> lanes{};
  // Eight scenes, or one that all eight entries point at before EnableScenes.
  std::array<std::unique_ptr<SceneSettings>, kSceneCount> scene_owners;
  std::array<SceneSettings*, kSceneCount> scenes{};
  const SceneSelection* selected_scene = nullptr;  // the engine's scene_

  // What a caller on any thread edits: the selected scene's settings and its
  // type's lane, both picked once, so one edit can never straddle two scenes.
  // Process() uses `playing` and `lane` instead.
  struct EditView {
    SceneSettings& scene;
    int type;  // the channel, for a block that has them
    Lane& lane;
    SceneSettings::Values& values;
    std::atomic<float>& input_trim;
    std::atomic<float>& output_trim;
    ChannelSettings& model;
  };
  EditView Edit() const {
    const int index = selected_scene ? selected_scene->ForThisThread() : 0;
    SceneSettings& scene = *scenes[static_cast<size_t>(index)];
    if (channels) {
      const int other = channel_edit->ForThisThread(this);
      if (other >= 0) return ViewOf(scene, other);
      // ClearChannel may empty the channel between our two reads. It only does once no
      // scene is on it, so then the scene has another type by now.
      while (true) {
        const int type = scene.type.load(std::memory_order_acquire);
        if (Lane* const own = LaneFor(type)) return ViewOf(scene, type, *own);
      }
    }
    return ViewOf(scene, scene.type.load(std::memory_order_acquire));
  }
  EditView ViewOf(SceneSettings& scene, int type) const { return ViewOf(scene, type, *LaneFor(type)); }
  EditView ViewOf(SceneSettings& scene, int type, Lane& own) const {
    if (channels) {
      ChannelSettings& channel = (*channels)[static_cast<size_t>(type)];
      return {scene, type, own, channel.values, channel.input_trim, channel.output_trim, channel};
    }
    return {scene, type, own, scene.values[static_cast<size_t>(type)],
            scene.input_trim, scene.output_trim, *block_model};
  }
  // The lane a type, or a used channel, plays through; null for an unused channel.
  Lane* LaneFor(int type) const {
    if (!channels) return lanes[LaneIndex(type)].load(std::memory_order_acquire);
    const std::atomic<int>& voice = (*channels)[static_cast<size_t>(type)].voice;
    // CommitAsset may move the channel to another slot and RetireLanes empty this one
    // between our two reads. The voice changes first, so look again.
    while (true) {
      const int slot = voice.load(std::memory_order_acquire);
      if (slot < 0) return nullptr;
      if (Lane* const own = lanes[LaneIndex(slot)].load(std::memory_order_acquire)) return own;
    }
  }
  // Put a new lane in place, where there is none.
  Lane& Install(size_t index, std::unique_ptr<Lane> fresh) {
    Lane& installed = *fresh;
    lane_owners[index] = std::move(fresh);
    lanes[index].store(&installed, std::memory_order_release);
    return installed;
  }
  // Amp-family blocks after EnableChannels; every scene's `type` is then the
  // channel it plays. `block_model` serves the others.
  std::unique_ptr<std::array<ChannelSettings, kChannelCount>> channels;
  std::unique_ptr<ChannelSettings> block_model = std::make_unique<ChannelSettings>();
  const ChannelEdit* channel_edit = nullptr;  // the engine's channel_edit_
  int channel_latency = 0;  // samples: an amp's, the same for every channel
  // Lanes a CommitAsset replaced. Out of their slot once the audio thread is done with
  // them, and emptied; the shells stay until a Tier-2 call, as other threads may be
  // looking up a param.
  struct Retired {
    int slot;
    uint64_t since;
  };
  std::vector<Retired> retired;
  std::vector<std::unique_ptr<Lane>> shells;

  BlockState() {
    scene_owners[0] = std::make_unique<SceneSettings>();
    scenes.fill(scene_owners[0].get());
  }

  // Audio thread only, set by TakeScene at the start of each buffer. A null lane
  // makes it take the scene's without a fade.
  SceneSettings* playing = nullptr;
  int playing_type = 0;
  Lane* lane = nullptr;
  SceneSettings::Values& values() const {
    return channels ? (*channels)[static_cast<size_t>(playing_type)].values
                    : playing->values[static_cast<size_t>(playing_type)];
  }
  float InputTrim() const {
    return (channels ? (*channels)[static_cast<size_t>(playing_type)].input_trim : playing->input_trim)
        .load(std::memory_order_relaxed);
  }
  float OutputTrim() const {
    return (channels ? (*channels)[static_cast<size_t>(playing_type)].output_trim : playing->output_trim)
        .load(std::memory_order_relaxed);
  }
  // With channels, a bypass may wait a few ms for a fade between two of them.
  bool channel_bypassed = false;
  // The input as it leaves a bypassed block: as late as its models are, so that
  // bypass does not shift the timing either. Empty when they add no delay.
  std::vector<float> channel_dry_l;
  std::vector<float> channel_dry_r;
  size_t channel_dry_pos = 0;
  // Trims and mute snap when edited but glide when a scene changes them.
  bool scene_changed = false;
  GainGlide in_gain;
  GainGlide out_gain;
  int glide_frames_left = 0;  // easing over to another scene in fine steps
  // Kinds that crossfade, in a rig with scenes.
  std::unique_ptr<TailMix> tails;

  // ── Threading discipline for the plain fields below (issue #211) ──────
  // The lanes' `dsp`, `smoothing[]` and `smoothed[]`, `tone`, `cab` and the
  // per-block buffers are written by the control thread ONLY under the
  // Tier-2 protocol (no Process() running) and read by Process() on the audio
  // thread; Process() never writes them concurrently with a control-thread
  // write. `kind` is set once at AddBlock and never changes. The asset-source
  // strings/bytes are control-thread data Process() never reads. The atomics
  // (params, trims, bypass, meter, the amp calibration gates, param_count,
  // reverb_control_slots) are the only fields shared across threads without
  // the protocol.

  // Send/Return relays (issue #566): a Send's bus number, or the bus a Return
  // reads (0 = unlinked). Written on the control thread under the Tier-2
  // protocol (always followed by RecomputeRouting); atomic only so
  // GetRelayLink may read it from any thread. Process() never reads it.
  std::atomic<int> relay_link{0};
  // Hardware I/O of a relay (#566): a RelayHardware code, 0 = none. Written
  // under the Tier-2 protocol; Process() reads it (relaxed) every buffer.
  std::atomic<int> relay_hw{0};
  // Delay compensation (#566), ms; see SetRelayCompensation.
  std::atomic<float> relay_comp_ms{0.0f};
  // Output latency in samples, as of the last RecomputeRouting.
  std::atomic<int> latency{0};

  // Mono Synth (#592): the structured config as one atomic per
  // dsp::SynthConfigField (Tier 1 - SetSynthConfigField writes them from any
  // thread and bumps the version; the audio thread rebuilds the SynthConfig
  // when the version moved, see ApplyRealtimeParams). synth_config_applied is
  // audio-thread only. The tracking readout is published back the same way.
  std::atomic<uint32_t> synth_config_version{0};
  uint32_t synth_config_applied = 0;
  const SceneSettings* synth_config_scene = nullptr;  // whose settings those were
  // Odd while SetSynthPatch writes: the audio thread then keeps the patch it has.
  std::atomic<uint32_t> synth_patch_version{0};
  uint32_t synth_patch_applied = 0;
  std::array<std::atomic<float>, dsp::kFmOperators> fm_levels{};
  std::atomic<int32_t> fm_solo{-1};
  std::atomic<float> synth_hz{0.0f};
  std::atomic<float> synth_confidence{0.0f};
  std::atomic<bool> synth_gate{false};
  // Audio thread only: the block's notes were released when it was bypassed.
  bool synth_bypass_released = false;

  // Bypass of a block with a tail, audio thread only. `bypass_send` is the share of the input
  // that still reaches the DSP: it ramps over kBypassFadeSeconds so the switch
  // doesn't click (negative: not processed yet, start at the target). The rest
  // goes around it through bypass_l/r.
  float bypass_send = -1.0f;
  // How long the bypassed DSP has been silent; past TailSilenceSecondsFor it
  // stops running.
  double bypass_silence_s = 0.0;
  // This block's DSP peak, before Mix and Level: those can hide a full line.
  float bypass_tail_peak = 0.0f;
  // Blocks without a tail: the share of the input the DSP still hears (it ramps
  // too, or a delay line would play the cut back as a click), how long it has run
  // on silence, whether it is
  // empty and stopped, and how many samples to wait before fading back in (a
  // wet path that lags its input has nothing to play until then).
  float bypass_feed = 1.0f;
  double bypass_drain_s = 0.0;
  bool bypass_stopped = false;
  int bypass_wait = 0;
  std::vector<float> bypass_l;
  std::vector<float> bypass_r;

  // Audio thread only. Whether this block's output may carry different content on
  // each side because something in its path made it so (see MakesStereo).
  bool stereo_out = false;
  // Amps only: how far the mono input has moved from the left channel (0) to the
  // average of both (1). Negative until the first buffer sets it.
  float amp_sum = -1.0f;

  // Whether a Send's signal arrives at kKeyPort. Set by RecomputeRouting.
  bool keyed = false;

  // input_l/input_r[port][frame]; most kinds use only port 0. kMixer uses
  // kMixerInputCount independent ports, summed together into port 0 right
  // before RunDsp (see AudioEngine::Process) - the block's single logical
  // output is that sum, matching MixerBlock.ts's several-independent-inputs
  // Web Audio topology.
  std::vector<std::vector<float>> input_l;
  std::vector<std::vector<float>> input_r;
  std::vector<float> output_l;
  std::vector<float> output_r;

  // A block whose wet path lags its input (the pitch shifter's vocoder,
  // the filter's oversampler) blends that wet against a dry copy delayed by the
  // same amount, or the mix control would comb-filter. The ring holds `dry_delay_len` frames per channel; it is
  // sized on the control thread (ConfigureDryDelay) and only indexed in
  // Process(). Empty for every block that adds no latency of its own.
  std::vector<float> dry_delay_l;
  std::vector<float> dry_delay_r;
  int dry_delay_pos = 0;

  PeakMeter meter;
  // Post-input-trim peak over the last Process() call: what the block's DSP
  // actually saw. Stored alongside `meter` (the post-output-trim peak) so a
  // UI can show per-block IN/OUT levels for gain staging.
  PeakMeter input_meter;
  // Mixers only: each input's peak after its own strip, before the sum.
  std::array<PeakMeter, graph::kMixerInputCount> strip_meter;

  // Analysis tap (real-time analyser in the block details dialog). Two mono
  // rings (L+R)/2 of the block's input (post input trim) and output (post
  // output trim), written only while `tap_enabled` is set, so a block nobody
  // is looking at costs one relaxed load per buffer. `tap_pos` is the total
  // number of frames ever written (both rings advance together). Single
  // writer (audio thread); the reader copies a snapshot and a torn read only
  // blurs one display frame, so no lock is needed.
  std::atomic<bool> tap_enabled{false};
  std::atomic<uint32_t> tap_pos{0};
  std::array<float, kBlockTapSize> tap_in{};
  std::array<float, kBlockTapSize> tap_out{};
};


// How many sub-blocks to split the buffer into for the SetParam-style ramp
// (generic DSP wrappers and the amp tone stack). Pure-passthrough/monostate
// blocks ramp their scalar levels per-sample in their own loops, so they never
// need sub-blocking. The count is bounded: enough sub-blocks that even the
// fastest time constant ramps in small steps, but never so many that the
// per-sub-block SetParam + Process overhead regresses the CPU load. Real-time
// safe.
int AudioEngine::SubBlocksForSmoothing(int num_frames, double sample_rate, const BlockState& state) {
  bool need = false;
  float min_tau = 1e9f;
  const int pc = state.lane->param_count.load(std::memory_order_relaxed);
  for (int i = 0; i < pc; ++i) {
    if (state.lane->smoothing[i].mode != dsp::SmoothingMode::kNone) {
      need = true;
      min_tau = std::min(min_tau, state.lane->smoothing[i].time_constant_s);
    }
  }
  if (!need) return 1;
  if (state.glide_frames_left > 0 || state.lane->ramp_left > 0) return std::max(1, num_frames / kSceneGlideFrames);
  const float block_s = num_frames > 0 ? num_frames / static_cast<float>(sample_rate) : 0.0f;
  float target_s = std::min(min_tau / 4.0f, 0.004f);
  // A schema row marked linear/exponential but missing (or carrying a
  // non-positive) time constant would make target_s <= 0 and the division
  // below +inf, whose int cast is UB before the clamp ever runs. The
  // generator now rejects such rows; this keeps the audio path safe even if
  // one slips through.
  if (!(target_s > 0.0f)) target_s = 0.004f;
  int n = static_cast<int>(std::ceil(block_s / target_s));
  return std::clamp(n, 1, 64);
}

AudioEngine::AudioEngine() = default;
AudioEngine::~AudioEngine() = default;

// This layer speaks int ids (portable across C/WASM/FFI); GraphRig speaks
// strings. These two convert between them, mapping the rail sentinels onto
// GraphRig's reserved rail names.
std::string AudioEngine::GraphIdOf(BlockId id) {
  if (id == kInRailId) return graph::kInRail;
  if (id == kOutRailId) return graph::kOutRail;
  return std::to_string(id);
}

// The inverse: a GraphRig string id back to this layer's int id.
BlockId AudioEngine::ParseGraphId(const std::string& graph_id) {
  if (graph_id == graph::kInRail) return kInRailId;
  if (graph_id == graph::kOutRail) return kOutRailId;
  return static_cast<BlockId>(std::stoi(graph_id));
}

// Look up a block without locking. Only safe on the control thread while no
// mutation is in flight - Process() and the public API use the ThreadSafe
// variants below instead.
AudioEngine::BlockState* AudioEngine::FindBlock(BlockId id) {
  auto it = block_states_.find(id);
  return it != block_states_.end() ? it->second.get() : nullptr;
}

// const overload of the unlocked lookup above.
const AudioEngine::BlockState* AudioEngine::FindBlock(BlockId id) const {
  auto it = block_states_.find(id);
  return it != block_states_.end() ? it->second.get() : nullptr;
}

// Look up a block under a shared (reader) lock, so a concurrent AddBlock /
// RemoveBlock can't rehash the map underneath us (issue #52). Returns a raw
// pointer: BlockStates are heap-allocated and never moved, and removal only
// happens on the control thread, which takes the unique lock.
AudioEngine::BlockState* AudioEngine::FindBlockThreadSafe(BlockId id) {
  std::shared_lock lock(block_states_mutex_);
  auto it = block_states_.find(id);
  return it != block_states_.end() ? it->second.get() : nullptr;
}

// const overload of the locked lookup above.
const AudioEngine::BlockState* AudioEngine::FindBlockThreadSafe(BlockId id) const {
  std::shared_lock lock(block_states_mutex_);
  auto it = block_states_.find(id);
  return it != block_states_.end() ? it->second.get() : nullptr;
}

// (Re)allocate a block's scratch buffers for the current max_block_size_ and
// its port count. Called from AddBlock and Reset - never from Process(), which
// is what keeps the audio path allocation-free.
void AudioEngine::EnsureBuffers(BlockState& state) {
  const int ports = PortCountFor(state.kind);
  state.input_l.assign(ports, std::vector<float>(static_cast<size_t>(max_block_size_), 0.0f));
  state.input_r.assign(ports, std::vector<float>(static_cast<size_t>(max_block_size_), 0.0f));
  state.output_l.assign(static_cast<size_t>(max_block_size_), 0.0f);
  state.output_r.assign(static_cast<size_t>(max_block_size_), 0.0f);
  state.bypass_l.assign(static_cast<size_t>(max_block_size_), 0.0f);
  state.bypass_r.assign(static_cast<size_t>(max_block_size_), 0.0f);
  state.bypass_send = -1.0f;
}

void AudioEngine::ConfigureDryDelay(BlockState& state) {
  int latency = 0;
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
  if (const auto* pitch = std::get_if<dsp::PitchShifter>(&state.Edit().lane.dsp)) {
    latency = pitch->LatencySamples();
  }
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
  if (const auto* filter = std::get_if<dsp::Filter>(&state.Edit().lane.dsp)) {
    latency = filter->LatencySamples();
  }
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
  if (const auto* ring = std::get_if<dsp::RingMod>(&state.Edit().lane.dsp)) {
    latency = ring->LatencySamples();
  }
#endif
  state.dry_delay_pos = 0;
  state.dry_delay_l.assign(static_cast<size_t>(latency), 0.0f);
  state.dry_delay_r.assign(static_cast<size_t>(latency), 0.0f);
  if (state.channels) return;  // PrepareChannelLanes sizes the one around those
  if (IsAmpFamily(state.kind)) {
    AlignModels(state);
    return;
  }
  WithSynth(state.Edit().lane.dsp, [&](const auto& synth) { latency = synth.LatencySamples(); });
  if (!bypass_keeps_time_) latency = 0;
  state.channel_dry_pos = 0;
  state.channel_dry_l.assign(static_cast<size_t>(latency), 0.0f);
  state.channel_dry_r.assign(static_cast<size_t>(latency), 0.0f);
}

void AudioEngine::SetBypassKeepsTime(bool keeps_time) {
  if (bypass_keeps_time_ == keeps_time) return;
  bypass_keeps_time_ = keeps_time;
  if (max_block_size_ <= 0) return;  // Reset() will
  for (auto& [id, state] : block_states_) ConfigureDryDelay(*state);
}

void AudioEngine::SetModelOversampling(bool on) {
  if (model_oversampling_ == on) return;
  model_oversampling_ = on;
  const bool prepared = max_block_size_ > 0;
  if (prepared) usual_model_latency_ = dsp::NamAmp::UsualLatency(sample_rate_, max_block_size_, on);
  steady_load_ = -1.0f;
  for (auto& [id, state] : block_states_) {
    if (!IsAmpFamily(state->kind)) continue;
    for (auto& lane : state->lane_owners) {
      auto* const amp = lane ? std::get_if<dsp::NamAmp>(&lane->dsp) : nullptr;
      if (!amp) continue;
      amp->SetOversampling(on);
      if (prepared) amp->Reset(sample_rate_, max_block_size_);
      lane->cost = -1.0f;
    }
    if (!prepared) continue;
    if (state->channels) {
      PrepareChannelLanes(*state);
    } else {
      AlignModels(*state);
    }
  }
  if (prepared) RecomputeRouting();
}

void AudioEngine::DelayDry(BlockState& state, int start, int len) {
  const int size = static_cast<int>(state.dry_delay_l.size());
  float* const in_l = &state.input_l[0][static_cast<size_t>(start)];
  float* const in_r = &state.input_r[0][static_cast<size_t>(start)];
  int pos = state.dry_delay_pos;
  for (int i = 0; i < len; ++i) {
    const float l = state.dry_delay_l[static_cast<size_t>(pos)];
    const float r = state.dry_delay_r[static_cast<size_t>(pos)];
    state.dry_delay_l[static_cast<size_t>(pos)] = in_l[i];
    state.dry_delay_r[static_cast<size_t>(pos)] = in_r[i];
    in_l[i] = l;
    in_r[i] = r;
    if (++pos == size) pos = 0;
  }
  state.dry_delay_pos = pos;
}

// Copy a freshly-constructed DSP object's own defaults into the atomic param
// mirror, so GetParam reports real values before anything is set and
// ApplyRealtimeParams doesn't overwrite good defaults with zeroes on the first
// block. Skipped for NamAmp, whose "params" are model calibration seeded by
// LoadNamModel instead (and whose param count isn't even known until a model
// loads).
void AudioEngine::SeedParamsFromDsp(BlockState& state) {
  const int count = state.Edit().lane.param_count.load(std::memory_order_relaxed);
  // Engine-level mix (issue #263) is not a DSP param — don't overwrite it with
  // the DSP's GetParam (which would return 0 for that index).
  int limit = count;
  if (NeedsEngineMix(state.kind)) limit = std::min(limit, DspParamCountFor(state.kind));
  std::visit(
      [&](auto& d) {
        using T = std::decay_t<decltype(d)>;
        if constexpr (!std::is_same_v<T, std::monostate> && !std::is_same_v<T, dsp::NamAmp>) {
          for (int i = 0; i < limit; ++i) {
            state.Edit().values[static_cast<size_t>(i)].store(d.GetParam(i), std::memory_order_relaxed);
          }
        }
      },
      state.Edit().lane.dsp);
}

// Copy the schema-derived smoothing policy for a block's current param surface
// into its BlockState, and seed the live ramp state from the param mirror so
// the next Process() eases from the *current* value rather than from zero
// (issue #122). Called on the control thread only - AddBlock, reverb algorithm
// switch, and model load - never from the audio path, and never concurrently
// with Process() (issue #211: the ramp state this writes is plain data read by
// the audio thread).
void AudioEngine::SeedSmoothing(BlockState& state) {
  const int pc = state.Edit().lane.param_count.load(std::memory_order_relaxed);
  const dsp::ParamSmoothing* table = nullptr;
  int count = 0;
  switch (state.kind) {
    case graph::BlockKind::kAmp:
    case graph::BlockKind::kAmpCab:
    case graph::BlockKind::kPedal:
    case graph::BlockKind::kOutboard:
    case graph::BlockKind::kSpace:
      table = kAmpSmoothing;
      count = kAmpParamCount;
      break;
    case graph::BlockKind::kCab:
      table = kCabSmoothing;
      count = kCabParamCount;
      break;
    case graph::BlockKind::kMixer:
      table = kMixerSmoothing;
      count = kMixerParamCount;
      break;
#if OPENAXE_BLOCK_REVERB_COMPILED
    case graph::BlockKind::kReverb: {
      if (std::holds_alternative<dsp::HallReverb>(state.Edit().lane.dsp)) {
        table = kHallReverbSmoothing;
      } else if (std::holds_alternative<dsp::RoomReverb>(state.Edit().lane.dsp)) {
        table = kRoomReverbSmoothing;
      } else if (std::holds_alternative<dsp::PlateReverb>(state.Edit().lane.dsp)) {
        table = kPlateReverbSmoothing;
      } else if (std::holds_alternative<dsp::EarlyReflections>(state.Edit().lane.dsp)) {
        table = kEarlyReflectionsSmoothing;
      } else {
        table = kSpringReverbSmoothing;
      }
      count = pc;
      break;
    }
#endif
#if OPENAXE_BLOCK_CHORUS_COMPILED
    case graph::BlockKind::kChorus:
      table = kChorusSmoothing;
      count = dsp::Chorus::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
    case graph::BlockKind::kFlanger:
      table = kFlangerSmoothing;
      count = dsp::Flanger::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_PHASER_COMPILED
    case graph::BlockKind::kPhaser:
      table = kPhaserSmoothing;
      count = dsp::Phaser::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
    case graph::BlockKind::kDelay:
      table = kDelaySmoothing;
      count = dsp::Delay::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_COMPRESSOR_COMPILED
    case graph::BlockKind::kCompressor:
      table = kCompressorSmoothing;
      count = dsp::Compressor::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_MULTIBAND_COMPRESSOR_COMPILED
    case graph::BlockKind::kMultibandCompressor:
      table = kMultibandCompressorSmoothing;
      count = dsp::MultibandCompressor::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_EQ_COMPILED
    case graph::BlockKind::kEq:
      table = kEqualizerSmoothing;
      count = dsp::Equalizer::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
    case graph::BlockKind::kNoiseGate:
      table = kNoiseGateSmoothing;
      count = dsp::NoiseGate::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_TREMOLO_COMPILED
    case graph::BlockKind::kTremolo:
      table = kTremoloSmoothing;
      count = dsp::Tremolo::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
    case graph::BlockKind::kRingMod:
      table = kRingModSmoothing;
      count = dsp::RingMod::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
    case graph::BlockKind::kFilter:
      table = kFilterSmoothing;
      count = dsp::Filter::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
    case graph::BlockKind::kPitchShifter:
      table = kPitchShifterSmoothing;
      count = dsp::PitchShifter::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
    case graph::BlockKind::kGranularDelay:
      table = kGranularDelaySmoothing;
      count = dsp::GranularDelay::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
    case graph::BlockKind::kRotary:
      table = kRotarySmoothing;
      count = dsp::Rotary::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_SYNTH_COMPILED
    case graph::BlockKind::kSynth:
      table = kSynthSmoothing;
      count = dsp::SynthBlock::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_POLY_SYNTH_COMPILED
    case graph::BlockKind::kPolySynth:
      table = kPolySynthSmoothing;
      count = dsp::PolySynthBlock::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_FM_SYNTH_COMPILED
    case graph::BlockKind::kFmSynth:
      table = kFmSynthSmoothing;
      count = dsp::FmSynthBlock::ParamCount();
      break;
#endif
#if OPENAXE_BLOCK_LOOPER_COMPILED
    case graph::BlockKind::kLooper:
      table = kLooperSmoothing;
      count = dsp::Looper::ParamCount();
      break;
#endif
    default:
      break;
  }
  if (table) {
    for (int i = 0; i < count && i < pc && i < kMaxParamsPerBlock; ++i) {
      state.Edit().lane.smoothing[static_cast<size_t>(i)] = table[i];
    }
  }
  if (NeedsEngineMix(state.kind)) {
    const int mixIdx = EngineMixIndexFor(state.kind);
    if (mixIdx < pc && mixIdx < kMaxParamsPerBlock) state.Edit().lane.smoothing[static_cast<size_t>(mixIdx)] = kEngineMixSmoothing;
    if (NeedsEngineLevel(state.kind)) {
      const int levelIdx = EngineLevelIndexFor(state.kind);
      if (levelIdx < pc && levelIdx < kMaxParamsPerBlock) state.Edit().lane.smoothing[static_cast<size_t>(levelIdx)] = kEngineLevelSmoothing;
    }
  }
  // Seed the live ramp state from the current param mirror.
  for (int i = 0; i < pc; ++i) {
    state.Edit().lane.smoothed[static_cast<size_t>(i)] =
        state.Edit().values[static_cast<size_t>(i)].load(std::memory_order_relaxed);
  }
}

// Grid column of a block, with the rails placed outside the grid on either
// side (IN before column 0, OUT after the last). That ordering is the whole
// cycle-prevention story: signal only ever flows to a higher column, so a
// left-to-right execution order is always a valid topological order and no
// cycle can exist to detect.
int AudioEngine::ColumnOfBlock(BlockId id) const {
  if (id == kInRailId) return -1;
  if (id == kOutRailId) return graph::kGridCols;
  const auto pos = rig_.GetBlockPosition(GraphIdOf(id));
  return pos ? pos->col : graph::kGridCols;
}

// Rebuild the two things Process() walks: exec_order_ (the execution order -
// normally blocks sorted by column, see RebuildExecOrder for the one
// exception) and routing_ (the edge list flattened into int ids). Called after
// every topology change rather than resolved per buffer - Process() must not
// touch the string-keyed rig or allocate.
void AudioEngine::RecomputeRouting() {
  exec_order_.clear();
  for (const auto& [id, state] : block_states_) exec_order_.push_back(id);

  routing_.clear();
  for (const auto& edge_graph_id : rig_.ListEdgeIds()) {
    const graph::EdgeRecord* edge = rig_.GetEdge(edge_graph_id);
    if (!edge) continue;
    routing_.push_back(RoutingEdge{ParseGraphId(edge->from.block_id), edge->from.port,
                                    ParseGraphId(edge->to.block_id), edge->to.port});
  }

  // Synthesize the implicit Send -> Return links (issue #274, #566): every
  // Send routes into every Return whose relay_link names its bus, with no
  // cable between them. The link is column-order-exempt, so the execution
  // order must be a topological sort (RebuildExecOrder), not a plain column
  // sort. An unlinked block simply goes nowhere - a Send no Return reads drops
  // its signal at the Send, an unlinked Return stays silent, exactly like an
  // unplugged bus.
  for (const auto& [send_id, send] : block_states_) {
    if (!IsSendKind(send->kind)) continue;
    for (const auto& [ret_id, ret] : block_states_) {
      if (IsReturnKind(ret->kind) && ret->relay_link.load(std::memory_order_relaxed) ==
                                           send->relay_link.load(std::memory_order_relaxed)) {
        routing_.push_back(RoutingEdge{send_id, 0, ret_id, 0, true});
      }
    }
  }

  // Keys (issue #723), after the Returns so that a key never costs a Return its
  // link: one that would close a loop is left out, and the block listens to its
  // own input.
  for (const auto& [id, state] : block_states_) {
    state->keyed = false;
    const int bus = state->relay_link.load(std::memory_order_relaxed);
    if (!graph::HasKeyInput(state->kind) || bus == 0) continue;
    for (const auto& [send_id, send] : block_states_) {
      if (!IsSendKind(send->kind) || send->relay_link.load(std::memory_order_relaxed) != bus) continue;
      if (Reaches(id, send_id)) continue;
      routing_.push_back(RoutingEdge{send_id, 0, id, kKeyPort, true});
      state->keyed = true;
    }
  }

  RebuildExecOrder();

  // Group edges by destination block so Process() only walks the edges that
  // actually feed each block (issue #66). OUT_RAIL is a sentinel not present
  // in exec_order_, so its edge falls out of incoming_ here - that's fine, it
  // is consumed separately when summing into the output bus. Implicit links
  // target a real Return block, so they land in the Return's incoming_ bucket.
  std::unordered_map<BlockId, size_t> index_of;
  index_of.reserve(exec_order_.size());
  for (size_t i = 0; i < exec_order_.size(); ++i) index_of.emplace(exec_order_[i], i);

  incoming_.assign(exec_order_.size(), {});
  for (const RoutingEdge& edge : routing_) {
    const auto it = index_of.find(edge.to);
    if (it != index_of.end()) incoming_[it->second].push_back(edge);
  }
  ComputeLatencyCompensation();
}

void AudioEngine::ComputeLatencyCompensation() {
  edge_lines_.clear();
  const auto latency_of = [&](BlockId id) {
    if (id == kInRailId) return 0;
    const BlockState* source = FindBlock(id);
    return source ? source->latency.load(std::memory_order_relaxed) : 0;
  };
  // exec_order_ is topological, so every source's latency is final before
  // its destinations read it.
  for (size_t bi = 0; bi < exec_order_.size(); ++bi) {
    BlockState& state = *block_states_.at(exec_order_[bi]);
    int slowest = 0;
    for (const RoutingEdge& edge : incoming_[bi]) slowest = std::max(slowest, latency_of(edge.from));
    for (RoutingEdge& edge : incoming_[bi]) {
      edge.delay = slowest - latency_of(edge.from);
      edge.line = -1;
      if (edge.delay > 0) {
        edge.line = static_cast<int>(edge_lines_.size());
        EdgeDelayLine line;
        line.l.assign(static_cast<size_t>(edge.delay) + 1, 0.0f);
        line.r.assign(static_cast<size_t>(edge.delay) + 1, 0.0f);
        edge_lines_.push_back(std::move(line));
      }
    }
    int own = 0;
    if (graph::IsReturnKind(state.kind) && state.relay_hw.load(std::memory_order_relaxed) != 0) {
      own = static_cast<int>(std::lround(
          state.relay_comp_ms.load(std::memory_order_relaxed) * sample_rate_ / 1000.0));
    }
    // A synth's oversampler delays its whole output (dry path included,
    // to keep blend phase-aligned), so it reports that as its own latency.
    WithSynth(state.Edit().lane.dsp, [&](const auto& synth) { own += synth.LatencySamples(); });
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
    // The pitch shifter's vocoder delays its wet output; the dry side of its
    // own mix is delayed to match (ConfigureDryDelay), so the block as a whole
    // lags by that amount in every mode and at every mix.
    if (const auto* pitch = std::get_if<dsp::PitchShifter>(&state.Edit().lane.dsp)) {
      own += pitch->LatencySamples();
    }
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
    // Same for the filter's oversampler.
    if (const auto* filter = std::get_if<dsp::Filter>(&state.Edit().lane.dsp)) {
      own += filter->LatencySamples();
    }
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
    // And the ring modulator's.
    if (const auto* ring = std::get_if<dsp::RingMod>(&state.Edit().lane.dsp)) {
      own += ring->LatencySamples();
    }
#endif
    own += state.channel_latency;  // an amp's resampler (#727)
    state.latency.store(slowest + own, std::memory_order_relaxed);
  }

  // Which port waits for which is up to Process(), since that follows settings that
  // change while it runs. Here each only gets room for the longest wait there could be.
  int slowest_port = 0;
  std::array<int, graph::kMaxRailOutputs> latency;
  latency.fill(-1);  // no cable
  for (const RoutingEdge& edge : routing_) {
    if (edge.to != kOutRailId) continue;
    int& port = latency[static_cast<size_t>(std::clamp(edge.to_port, 0, graph::kMaxRailOutputs - 1))];
    port = latency_of(edge.from);
    slowest_port = std::max(slowest_port, port);
  }
  for (size_t p = 0; p < port_delays_.size(); ++p) {
    PortDelay& port = port_delays_[p];
    const bool wired = latency[p] >= 0;
    port.wired.store(wired, std::memory_order_relaxed);
    port.latency.store(std::max(latency[p], 0), std::memory_order_relaxed);
    if (wired && slowest_port > latency[p]) port.Grow(static_cast<size_t>(slowest_port - latency[p]) + 1);
  }
}

// Each output waits for the slowest of those that are heard and have not asked for the
// lowest latency (#723).
std::array<int, graph::kMaxRailOutputs> AudioEngine::PortWaits() const {
  const int interface_outputs = interface_outputs_.load(std::memory_order_relaxed);
  std::array<int, graph::kMaxRailOutputs> waits{};
  std::array<bool, graph::kMaxRailOutputs> lined_up{};
  int slowest = 0;
  for (size_t p = 0; p < port_delays_.size(); ++p) {
    const auto& cfg = rail_out_cfg_[p];
    int left = 0;
    int right = 0;
    const bool heard = p == 0 || (DecodeRelayHardware(cfg.hw_code.load(std::memory_order_relaxed), left, right) &&
                                  left < interface_outputs && right < interface_outputs);
    lined_up[p] = heard && port_delays_[p].wired.load(std::memory_order_relaxed) &&
                  !cfg.low_latency.load(std::memory_order_relaxed);
    if (lined_up[p]) slowest = std::max(slowest, port_delays_[p].latency.load(std::memory_order_relaxed));
  }
  for (size_t p = 0; p < port_delays_.size(); ++p) {
    if (lined_up[p]) waits[p] = slowest - port_delays_[p].latency.load(std::memory_order_relaxed);
  }
  return waits;
}

void AudioEngine::PortDelay::Grow(size_t room) {
  const size_t old_room = l.size();
  if (room <= old_room) return;
  for (auto* side : {&l, &r}) {
    std::rotate(side->begin(), side->begin() + static_cast<std::ptrdiff_t>(pos), side->end());
    side->resize(room, 0.0f);
  }
  pos = old_room;
}

// Take out what amp models and drives leave of an offset: it costs headroom, and mutes and
// switches would thump. A 5 Hz high-pass, the input less its slow average; a bass low B
// loses 0.1 dB. RT-safe.
void AudioEngine::BlockDc(int port, const float*& left, const float*& right, int num_frames) {
  DcOffset& dc = dc_offsets_[static_cast<size_t>(port)];
  if (!left || !right) {
    dc = {};
    return;
  }
  float* const out_l = rail_out_l_[static_cast<size_t>(port)].data();
  float* const out_r = rail_out_r_[static_cast<size_t>(port)].data();
  const double pull = 1.0 - std::exp(-2.0 * std::numbers::pi * kDcCornerHz / sample_rate_);
  for (int i = 0; i < num_frames; ++i) {
    const double l = left[i] - dc.l;
    const double r = right[i] - dc.r;
    dc.l += pull * l;
    dc.r += pull * r;
    out_l[i] = static_cast<float>(l);
    out_r[i] = static_cast<float>(r);
  }
  // After silence, end at 0 and not in denormals.
  if (std::fabs(dc.l) < 1e-12) dc.l = 0.0;
  if (std::fabs(dc.r) < 1e-12) dc.r = 0.0;
  left = out_l;
  right = out_r;
}

void AudioEngine::DelayPort(int port, int target, const float*& left, const float*& right, int num_frames,
                            int fade_frames) {
  PortDelay& line = port_delays_[static_cast<size_t>(port)];
  const int room = static_cast<int>(line.l.size());
  if (!left || !right || room == 0) {
    line.Restart();
    return;
  }
  target = std::min(target, room - 1);
  fade_frames = std::max(fade_frames, 1);
  if (line.tap.delay < 0) line.tap.delay = target;
  const bool direct = line.tap.delay == 0 && target == 0 && line.fade == 0;
  float* const out_l = rail_out_l_[static_cast<size_t>(port)].data();
  float* const out_r = rail_out_r_[static_cast<size_t>(port)].data();
  for (int i = 0; i < num_frames; ++i) {
    line.l[line.pos] = left[i];
    line.r[line.pos] = right[i];
    line.filled = std::min(line.filled + 1, room);
    if (!direct) {
      if (line.fade == 0 && line.tap.delay != target) {
        line.old = line.tap;
        line.tap = {target, target < line.filled ? fade_frames : 0};
        line.fade = fade_frames;
      }
      float l = 0.0f, r = 0.0f;
      const auto add = [&](PortDelay::Tap& tap, float gain) {
        // The first sound to get this far fades in, or it would start with a click.
        if (tap.delay >= line.filled) return;
        if (tap.delay > 0) {
          tap.ready = std::min(tap.ready + 1, fade_frames);
          gain *= static_cast<float>(tap.ready) / static_cast<float>(fade_frames);
        }
        const size_t back = static_cast<size_t>(tap.delay);
        const size_t at = line.pos >= back ? line.pos - back : line.pos + line.l.size() - back;
        l += gain * line.l[at];
        r += gain * line.r[at];
      };
      if (line.fade > 0) {
        const float old = static_cast<float>(--line.fade) / static_cast<float>(fade_frames);
        add(line.old, old);
        add(line.tap, 1.0f - old);
      } else {
        add(line.tap, 1.0f);
      }
      out_l[i] = l;
      out_r[i] = r;
    }
    line.pos = line.pos + 1 == line.l.size() ? 0 : line.pos + 1;
  }
  if (!direct) {
    left = out_l;
    right = out_r;
  }
}

// Topological sort of the blocks in exec_order_ honoring every routing_ edge
// (cables + implicit Send->Return links). Cables are always left-to-right by
// column, so the only edges that can fight the column order are the implicit
// pair links - a Return placed left of its Send still runs after it. Ready
// nodes are picked in ascending column (ties: Send before Return, then by id)
// so the result stays deterministic and as close to the old column sort as the
// links allow. The Send-before-Return tie-break covers a Send and its Return
// sharing a column - the Return must not read a stale Send output.
std::vector<BlockId> AudioEngine::TopologicalOrder() const {
  const size_t n = exec_order_.size();
  std::vector<std::vector<size_t>> adj(n);
  std::vector<int> indeg(n, 0);
  std::unordered_map<BlockId, size_t> index_of;
  index_of.reserve(n);
  for (size_t i = 0; i < n; ++i) index_of.emplace(exec_order_[i], i);
  std::unordered_map<BlockId, bool> is_send;
  is_send.reserve(n);
  for (const auto& [id, state] : block_states_) is_send[id] = IsSendKind(state->kind);
  for (const RoutingEdge& edge : routing_) {
    const auto a = index_of.find(edge.from);
    const auto b = index_of.find(edge.to);
    if (a == index_of.end() || b == index_of.end()) continue;  // IN/OUT rails
    adj[a->second].push_back(b->second);
    ++indeg[b->second];
  }
  std::vector<char> placed(n, 0);
  std::vector<BlockId> ordered;
  ordered.reserve(n);
  while (ordered.size() < n) {
    int best = -1;
    for (size_t i = 0; i < n; ++i) {
      if (placed[i] || indeg[i] != 0) continue;
      if (best == -1) {
        best = static_cast<int>(i);
      } else {
        const int a_col = ColumnOfBlock(exec_order_[i]);
        const int b_col = ColumnOfBlock(exec_order_[static_cast<size_t>(best)]);
        bool prefer = false;
        if (a_col != b_col) {
          prefer = a_col < b_col;
        } else if (is_send[exec_order_[i]] != is_send[exec_order_[best]]) {
          prefer = is_send[exec_order_[i]];
        } else if (exec_order_[i] != exec_order_[best]) {
          prefer = exec_order_[i] < exec_order_[best];
        }
        if (prefer) best = static_cast<int>(i);
      }
    }
    if (best == -1) break;  // cycle
    placed[static_cast<size_t>(best)] = 1;
    ordered.push_back(exec_order_[static_cast<size_t>(best)]);
    for (size_t v : adj[static_cast<size_t>(best)]) --indeg[v];
  }
  return ordered;
}

bool AudioEngine::Reaches(BlockId from, BlockId to) const {
  std::vector<BlockId> found{from};
  for (size_t i = 0; i < found.size(); ++i) {
    if (found[i] == to) return true;
    for (const RoutingEdge& edge : routing_) {
      if (edge.from == found[i] && std::find(found.begin(), found.end(), edge.to) == found.end()) {
        found.push_back(edge.to);
      }
    }
  }
  return false;
}

// Set exec_order_ to the topological order of the current routing_. If a user
// wired a cable from a Return back around into the same pair's Send, that
// implicit link completes a cycle and no full order exists - cables alone are
// always acyclic (column rule), so the cycle must contain an implicit link, and
// breaking it (dropping the link and retrying) restores a valid order. The
// affected pair then behaves as if unpaired - the Send's signal goes nowhere -
// rather than deadlocking the whole grid.
void AudioEngine::RebuildExecOrder() {
  std::vector<BlockId> ordered = TopologicalOrder();
  while (ordered.size() < exec_order_.size()) {
    std::unordered_set<BlockId> placed(ordered.begin(), ordered.end());
    const size_t before = routing_.size();
    routing_.erase(
        std::remove_if(routing_.begin(), routing_.end(),
                       [&](const RoutingEdge& edge) {
                         return edge.implicit && placed.count(edge.to) == 0;
                       }),
        routing_.end());
    if (routing_.size() == before) break;  // nothing implicit to drop - safety net
    ordered = TopologicalOrder();
  }
  if (ordered.size() == exec_order_.size()) {
    exec_order_ = std::move(ordered);
  } else {
    // Unreachable for a well-formed graph; fall back to the plain column sort
    // so Process() never sees a partially-ordered exec_order_.
    std::sort(exec_order_.begin(), exec_order_.end(),
              [this](BlockId a, BlockId b) { return ColumnOfBlock(a) < ColumnOfBlock(b); });
  }
}

// ── Topology ────────────────────────────────────────────────────────────

// Place a block on the grid and construct the DSP object its kind calls for.
// Ids are handed out monotonically and never reused, so a stale id from a UI
// can only ever miss, never hit the wrong block.
//
// Not real-time safe (it allocates the DSP object and the block's buffers) and
// it mutates block_states_/routing, so callers suspend the audio thread around
// it - see StudioBridge::Mutate for the handshake.
BlockId AudioEngine::AddBlock(graph::BlockKind kind, int row, int col) {
  // A kind effects.config.json marked compiled:false has no DSP in this build,
  // so placing it would leave a permanently silent block on the grid. Refuse
  // it instead. The palette is generated from the same config and never offers
  // one, so this is the defence-in-depth path: a preset from a fuller build,
  // or a caller that bypasses the palette. state::LoadState checks the same
  // predicate and reports what it dropped rather than failing the document.
  if (!blocks::IsCompiled(kind)) return kInvalidBlockId;
  if (kind == graph::BlockKind::kLooper) {
    if (has_looper_.load(std::memory_order_relaxed)) return kInvalidBlockId;
    has_looper_.store(true, std::memory_order_relaxed);
  }

  const BlockId id = next_block_id_++;
  rig_.AddBlock(kind, row, col, GraphIdOf(id));

  auto state = std::make_unique<BlockState>();
  state->kind = kind;
  state->selected_scene = &scene_;
  state->channel_edit = &channel_edit_;
  state->Install(0, std::make_unique<Lane>());
  // A new Send takes the next bus number (one past the highest in use), so
  // Sends are uniquely numbered by construction. A new Return starts unlinked;
  // the front end picks its source (issue #566).
  if (graph::IsSendKind(kind)) {
    int highest = 0;
    for (const auto& [other_id, other] : block_states_) {
      if (graph::IsSendKind(other->kind)) highest = std::max(highest, other->relay_link.load(std::memory_order_relaxed));
    }
    state->relay_link.store(highest + 1, std::memory_order_relaxed);
  }
  if (IsAmpFamily(kind)) {
    state->Edit().lane.dsp.emplace<dsp::NamAmp>().SetOversampling(model_oversampling_);
    state->Edit().lane.param_count.store(kAmpParamCount, std::memory_order_relaxed);
  }
#if OPENAXE_BLOCK_REVERB_COMPILED
  else if (kind == graph::BlockKind::kReverb) {
    state->Edit().lane.dsp.emplace<dsp::HallReverb>();  // default algorithm; see SetReverbAlgorithm
    state->Edit().lane.param_count.store(dsp::HallReverb::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
    RefreshReverbControlSlots(*state);
  }
#endif
#if OPENAXE_BLOCK_CHORUS_COMPILED
  else if (kind == graph::BlockKind::kChorus) {
    state->Edit().lane.dsp.emplace<dsp::Chorus>();
    state->Edit().lane.param_count.store(dsp::Chorus::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_FLANGER_COMPILED
  else if (kind == graph::BlockKind::kFlanger) {
    state->Edit().lane.dsp.emplace<dsp::Flanger>();
    state->Edit().lane.param_count.store(dsp::Flanger::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_PHASER_COMPILED
  else if (kind == graph::BlockKind::kPhaser) {
    state->Edit().lane.dsp.emplace<dsp::Phaser>();
    state->Edit().lane.param_count.store(dsp::Phaser::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_DELAY_COMPILED
  else if (kind == graph::BlockKind::kDelay) {
    state->Edit().lane.dsp.emplace<dsp::Delay>();
    state->Edit().lane.param_count.store(dsp::Delay::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_COMPRESSOR_COMPILED
  else if (kind == graph::BlockKind::kCompressor) {
    state->Edit().lane.dsp.emplace<dsp::Compressor>();
    state->Edit().lane.param_count.store(dsp::Compressor::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_MULTIBAND_COMPRESSOR_COMPILED
  else if (kind == graph::BlockKind::kMultibandCompressor) {
    state->Edit().lane.dsp.emplace<dsp::MultibandCompressor>();
    state->Edit().lane.param_count.store(dsp::MultibandCompressor::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_EQ_COMPILED
  else if (kind == graph::BlockKind::kEq) {
    state->Edit().lane.dsp.emplace<dsp::Equalizer>();
    state->Edit().lane.param_count.store(dsp::Equalizer::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
  else if (kind == graph::BlockKind::kNoiseGate) {
    state->Edit().lane.dsp.emplace<dsp::NoiseGate>();
    state->Edit().lane.param_count.store(dsp::NoiseGate::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_TREMOLO_COMPILED
  else if (kind == graph::BlockKind::kTremolo) {
    state->Edit().lane.dsp.emplace<dsp::Tremolo>();
    state->Edit().lane.param_count.store(dsp::Tremolo::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_RING_MOD_COMPILED
  else if (kind == graph::BlockKind::kRingMod) {
    state->Edit().lane.dsp.emplace<dsp::RingMod>();
    state->Edit().lane.param_count.store(dsp::RingMod::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_FILTER_COMPILED
  else if (kind == graph::BlockKind::kFilter) {
    state->Edit().lane.dsp.emplace<dsp::Filter>();
    state->Edit().lane.param_count.store(dsp::Filter::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_PITCH_SHIFTER_COMPILED
  else if (kind == graph::BlockKind::kPitchShifter) {
    state->Edit().lane.dsp.emplace<dsp::PitchShifter>();
    state->Edit().lane.param_count.store(dsp::PitchShifter::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
  else if (kind == graph::BlockKind::kGranularDelay) {
    state->Edit().lane.dsp.emplace<dsp::GranularDelay>();
    state->Edit().lane.param_count.store(dsp::GranularDelay::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_ROTARY_COMPILED
  else if (kind == graph::BlockKind::kRotary) {
    state->Edit().lane.dsp.emplace<dsp::Rotary>();
    state->Edit().lane.param_count.store(dsp::Rotary::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
#if OPENAXE_BLOCK_SYNTH_COMPILED
  else if (kind == graph::BlockKind::kSynth) {
    state->Edit().lane.dsp.emplace<dsp::SynthBlock>();
    state->Edit().lane.param_count.store(dsp::SynthBlock::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
    const dsp::SynthConfig defaults;
    state->Edit().scene.synth_config = std::vector<std::atomic<int32_t>>(dsp::kSynthConfigFieldCount);
    for (int f = 0; f < dsp::kSynthConfigFieldCount; ++f) {
      state->Edit().scene.synth_config[static_cast<size_t>(f)].store(dsp::GetSynthConfigField(defaults, f),
                                                        std::memory_order_relaxed);
    }
    state->synth_config_version.fetch_add(1, std::memory_order_release);
  }
#endif
#if OPENAXE_BLOCK_POLY_SYNTH_COMPILED
  else if (kind == graph::BlockKind::kPolySynth) {
    state->Edit().lane.dsp.emplace<dsp::PolySynthBlock>();
    state->Edit().lane.param_count.store(dsp::PolySynthBlock::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
    const dsp::PolySynthConfig defaults;
    state->Edit().scene.synth_config = std::vector<std::atomic<int32_t>>(dsp::kPolySynthFieldCount);
    for (size_t f = 0; f < std::size(defaults.value); ++f) {
      state->Edit().scene.synth_config[f].store(defaults.value[f], std::memory_order_relaxed);
    }
    state->synth_config_version.fetch_add(1, std::memory_order_release);
  }
#endif
#if OPENAXE_BLOCK_FM_SYNTH_COMPILED
  else if (kind == graph::BlockKind::kFmSynth) {
    state->Edit().lane.dsp.emplace<dsp::FmSynthBlock>();
    state->Edit().lane.param_count.store(dsp::FmSynthBlock::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
    const dsp::FmFields defaults = dsp::FmDefaultFields();
    state->Edit().scene.synth_config = std::vector<std::atomic<int32_t>>(defaults.size());
    for (size_t f = 0; f < defaults.size(); ++f) {
      state->Edit().scene.synth_config[f].store(defaults[f], std::memory_order_relaxed);
    }
  }
#endif
#if OPENAXE_BLOCK_LOOPER_COMPILED
  else if (kind == graph::BlockKind::kLooper) {
    state->Edit().lane.dsp.emplace<dsp::Looper>();
    state->Edit().lane.param_count.store(dsp::Looper::ParamCount(), std::memory_order_relaxed);
    SeedParamsFromDsp(*state);
  }
#endif
  // Engine-level mix for the wet-only effects (hybrid, issue #263): append a
  // 0..1 mix after the DSP's own table. Chorus/flanger/phaser/tremolo/eq/gate
  // default 40% wet for a subtle effect, delay 10% per user feedback.
  // Delay also gets an additional level (volume) param after mix.
  if (NeedsEngineMix(kind)) {
    const int dspCount = DspParamCountFor(kind);
    const int mixIdx = EngineMixIndexFor(kind);
    const int total = std::max(dspCount, mixIdx + (NeedsEngineLevel(kind) ? 2 : 1));
    state->Edit().lane.param_count.store(total, std::memory_order_relaxed);
    float defaultMix = 0.4f;
    if (NeedsEngineLevel(kind)) defaultMix = 0.1f;  // delay family, per user feedback
    // A phaser's notches only exist where the allpass cascade's output cancels
    // against the dry path, so their depth is set entirely by this blend: at
    // 0.4 the deepest null is about -9.5 dB, which is a gentle swirl rather
    // than the pedal's swoosh. Equal dry/wet nulls completely.
    if (kind == graph::BlockKind::kPhaser) defaultMix = 0.5f;
    state->Edit().values[static_cast<size_t>(mixIdx)].store(defaultMix, std::memory_order_relaxed);
    if (NeedsEngineLevel(kind)) {
      const int levelIdx = EngineLevelIndexFor(kind);
      state->Edit().values[static_cast<size_t>(levelIdx)].store(1.0f, std::memory_order_relaxed);
    }
  }
  if (kind == graph::BlockKind::kCab) {
    // Cab stays std::monostate - its DSP is a CabVoice, not a DspVariant
    // alternative - but it does have params, and its blend starts
    // fully wet so loading an IR is immediately audible. The cuts start at
    // their transparent defaults (see kCabLowCutDefaultHz).
    state->Edit().lane.cab = std::make_unique<CabVoice>();
    state->Edit().lane.param_count.store(kCabParamCount, std::memory_order_relaxed);
    state->Edit().values[kCabMixParam].store(1.0f, std::memory_order_relaxed);
    state->Edit().values[kCabLowCutParam].store(kCabLowCutDefaultHz, std::memory_order_relaxed);
    state->Edit().values[kCabHighCutParam].store(kCabHighCutDefaultHz, std::memory_order_relaxed);
    state->Edit().output_trim.store(kCabDefaultOutputTrim, std::memory_order_relaxed);
  }
  if (kind == graph::BlockKind::kMixer) {
    // The mixer stays std::monostate - it is not a DSP effect kind -
    // but it exposes per-port level/pan/invert/mute/solo params and an output
    // level the engine's Process() applies during routing. Unity levels, centre
    // pan and every switch off by default.
    state->Edit().lane.param_count.store(kMixerParamCount, std::memory_order_relaxed);
    for (int i = 0; i < kMixerParamCount; ++i) {
      const bool is_level = i == kMixerOutLevelParam ||
                            (i < kMixerInvertBase && (i % kMixerParamsPerInput) == 0);
      state->Edit().values[static_cast<size_t>(i)].store(is_level ? 1.0f : 0.0f,
                                                  std::memory_order_relaxed);
    }
  }
  // kMixer is handled above - it keeps std::monostate but now carries
  // the per-port level/pan params, unlike the original design where neither was
  // a DSP effect kind and both had param_count 0.

  // New blocks added after the engine has been Reset (the worklet's normal
  // path: Reset at startup before any blocks exist, then AddBlock) need their
  // DSP prepared (e.g. Equalizer's dspark::Equalizer::prepare), otherwise
  // Process reads uninitialised state and produces silence/NaNs — EQ was
  // silent in the worklet for this reason.
  if (sample_rate_ > 0.0 && max_block_size_ > 0) {
    std::visit(
        [&](auto& d) {
          using T = std::decay_t<decltype(d)>;
          if constexpr (!std::is_same_v<T, std::monostate> && !std::is_same_v<T, dsp::NamAmp>) {
            d.Reset(sample_rate_);
          }
        },
        state->Edit().lane.dsp);
    if (kind == graph::BlockKind::kCab) {
      state->Edit().lane.cab->Reset(sample_rate_);
    }
  }

#if OPENAXE_BLOCK_LOOPER_COMPILED
  if (const auto* looper = std::get_if<dsp::Looper>(&state->Edit().lane.dsp)) PublishLooper(*looper);
#endif

  if (sample_rate_ > 0.0 && max_block_size_ > 0) ConfigureDryDelay(*state);
  // Seed the smoothing policy + live ramp state from the just-initialised param
  // mirror (issue #122) so the first Process() eases from the current value.
  SeedSmoothing(*state);

  if (max_block_size_ > 0) EnsureBuffers(*state);
  if (channels_enabled_.load(std::memory_order_relaxed)) AllocateChannels(*state);
  if (scenes_enabled_.load(std::memory_order_relaxed)) {
    AllocateScenes(*state);
    if (StartsBypassedInOtherScenes(kind)) {
      const SceneSettings* const current = &state->Edit().scene;
      for (SceneSettings* scene : state->scenes) {
        if (scene != current) scene->bypassed.store(true, std::memory_order_relaxed);
      }
    }
  }
  {
    // Excludes FindBlockThreadSafe's readers (issue #52) - never the audio
    // thread, which is excluded from touching block_states_ at all here by
    // the suspend handshake around this call (see StudioBridge::Mutate).
    std::unique_lock lock(block_states_mutex_);
    block_states_.emplace(id, std::move(state));
  }
  RecomputeRouting();
  return id;
}

// Remove a block and, through the rig, every edge that touched it. Any
// automation slot bound to it unbinds with it - a slot never dangles (#121).
// Not real-time safe: it frees the DSP object and rewrites the routing tables.
void AudioEngine::RemoveBlock(BlockId id) {
  EndChannelEdit();
  rig_.RemoveBlock(GraphIdOf(id));
  for (auto& slot : automation_slots_) {
    if (slot.bound && slot.block == id) {
      slot.bound = false;
      slot.block = -1;
    }
  }
  if (const BlockState* removed = FindBlock(id); removed && removed->kind == graph::BlockKind::kLooper) {
    has_looper_.store(false, std::memory_order_relaxed);
  }
  // Removing a Send unlinks every Return and key that read its bus, so a later
  // Send that reuses the number never silently re-attaches an old one (#566).
  if (const BlockState* removed = FindBlock(id); removed && graph::IsSendKind(removed->kind)) {
    for (auto& [other_id, other] : block_states_) {
      if (ReadsBus(other->kind) && other->relay_link.load(std::memory_order_relaxed) ==
                                       removed->relay_link.load(std::memory_order_relaxed)) {
        other->relay_link.store(0, std::memory_order_relaxed);
      }
    }
  }
  {
    std::unique_lock lock(block_states_mutex_);
    block_states_.erase(id);
  }
  RecomputeRouting();
}

bool AudioEngine::SetRelayLink(BlockId id, int link) {
  BlockState* state = FindBlock(id);
  if (!state) return false;
  if (graph::IsSendKind(state->kind)) {
    if (link <= 0) return false;
    const int previous = state->relay_link.load(std::memory_order_relaxed);
    if (link == previous) return true;
    // Taking a bus another Send owns swaps the two: Sends stay unique, and a
    // front end that adds every block before applying their links (each new
    // Send auto-numbered max+1) still lands on its own numbering.
    for (const auto& [other_id, other] : block_states_) {
      if (other_id != id && graph::IsSendKind(other->kind) &&
          other->relay_link.load(std::memory_order_relaxed) == link) {
        other->relay_link.store(previous, std::memory_order_relaxed);
      }
    }
  } else if (ReadsBus(state->kind)) {
    if (link < 0) return false;
    if (link == state->relay_link.load(std::memory_order_relaxed)) return true;
    // A Return reads a bus or the hardware, never both.
    if (link > 0) state->relay_hw.store(0, std::memory_order_relaxed);
  } else {
    return false;
  }
  state->relay_link.store(link, std::memory_order_relaxed);
  RecomputeRouting();
  return true;
}

bool AudioEngine::SetRelayCompensation(BlockId id, float ms) {
  BlockState* state = FindBlock(id);
  if (!state || !graph::IsReturnKind(state->kind) || !(ms >= 0.0f)) return false;
  state->relay_comp_ms.store(std::min(ms, kMaxRelayCompensationMs), std::memory_order_relaxed);
  RecomputeRouting();
  return true;
}

float AudioEngine::GetRelayCompensation(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || !graph::IsReturnKind(state->kind)) return 0.0f;
  return state->relay_comp_ms.load(std::memory_order_relaxed);
}

int AudioEngine::BlockLatencySamples(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state ? state->latency.load(std::memory_order_relaxed) : 0;
}

bool AudioEngine::SetRelayMuted(BlockId id, bool muted) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state || !graph::IsRelayKind(state->kind)) return false;
  state->Edit().scene.relay_muted.store(muted, std::memory_order_relaxed);
  return true;
}

bool AudioEngine::GetRelayMuted(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state && graph::IsRelayKind(state->kind) &&
         state->Edit().scene.relay_muted.load(std::memory_order_relaxed);
}

// ── Hardware latency ping (issue #566) ──────────────────────────────────

namespace {
constexpr double kPingProbeSeconds = 0.7;     // GenerateProbeTone: 50 ms lead, 200 ms tail
constexpr double kPingMaxLatencySeconds = 0.5;  // longest round trip searched
constexpr float kPingProbeGain = 0.25f;       // about -12 dBFS into the gear
constexpr float kPingMinCorrelation = 0.3f;
}  // namespace

bool AudioEngine::StartRelayPing(int out_code, int in_code) {
  int out_l = 0;
  int out_r = 0;
  int in_l = 0;
  int in_r = 0;
  if (!DecodeRelayHardware(out_code, out_l, out_r) || !DecodeRelayHardware(in_code, in_l, in_r)) {
    return false;
  }
  if (sample_rate_ <= 0.0 || max_block_size_ <= 0) return false;
  ping_probe_ = dsp::GenerateProbeTone(sample_rate_, kPingProbeSeconds);
  for (float& sample : ping_probe_) sample *= kPingProbeGain;
  ping_recorded_.assign(ping_probe_.size() +
                            static_cast<size_t>(kPingMaxLatencySeconds * sample_rate_),
                        0.0f);
  ping_out_l_ = out_l;
  ping_out_r_ = out_r;
  ping_in_ = in_l;  // a pair is measured on its first channel
  ping_pos_ = 0;
  ping_result_ = RelayPingResult{};
  ping_result_.state = RelayPingResult::State::kRunning;
  ping_state_.store(kPingRunning, std::memory_order_release);
  return true;
}

void AudioEngine::RunRelayPing(const HardwareIo& hardware, int hw_in_channels,
                               int hw_out_channels, int num_frames) {
  const int total = static_cast<int>(ping_recorded_.size());
  const int probe_len = static_cast<int>(ping_probe_.size());
  const int n = std::min(num_frames, total - ping_pos_);
  float* out_l = ping_out_l_ < hw_out_channels ? hardware.out[ping_out_l_] : nullptr;
  float* out_r = ping_out_r_ < hw_out_channels ? hardware.out[ping_out_r_] : nullptr;
  const float* in = ping_in_ < hw_in_channels ? hardware.in[ping_in_] : nullptr;
  for (int i = 0; i < n; ++i) {
    const int t = ping_pos_ + i;
    const float probe = t < probe_len ? ping_probe_[static_cast<size_t>(t)] : 0.0f;
    if (out_l) out_l[i] = probe;
    if (out_r && out_r != out_l) out_r[i] = probe;
    ping_recorded_[static_cast<size_t>(t)] = in ? in[i] : 0.0f;
  }
  ping_pos_ += n;
  if (ping_pos_ >= total) ping_state_.store(kPingRecorded, std::memory_order_release);
}

RelayPingResult AudioEngine::PollRelayPing() {
  int expected = kPingRecorded;
  if (ping_state_.compare_exchange_strong(expected, kPingAnalysed, std::memory_order_acq_rel)) {
    const dsp::CaptureAnalysis analysis = dsp::AnalyzeCapturePair(
        ping_probe_.data(), static_cast<int32_t>(ping_probe_.size()), ping_recorded_.data(),
        static_cast<int32_t>(ping_recorded_.size()), sample_rate_,
        static_cast<int32_t>(kPingMaxLatencySeconds * sample_rate_));
    RelayPingResult result;
    result.correlation = analysis.peak_correlation;
    if (analysis.valid && analysis.peak_correlation >= kPingMinCorrelation &&
        analysis.delay_samples >= 0) {
      result.state = RelayPingResult::State::kMeasured;
      result.latency_samples = analysis.delay_samples;
      result.latency_ms = 1000.0 * analysis.delay_samples / sample_rate_;
    } else {
      result.state = RelayPingResult::State::kFailed;
    }
    ping_result_ = result;
  }
  return ping_result_;
}

bool AudioEngine::SetRelayHardware(BlockId id, int code) {
  BlockState* state = FindBlock(id);
  if (!state || !graph::IsRelayKind(state->kind)) return false;
  int left = 0;
  int right = 0;
  if (code != 0 && !DecodeRelayHardware(code, left, right)) return false;
  state->relay_hw.store(code, std::memory_order_relaxed);
  if (code != 0 && graph::IsReturnKind(state->kind) &&
      state->relay_link.load(std::memory_order_relaxed) != 0) {
    state->relay_link.store(0, std::memory_order_relaxed);
  }
  // Rebuild routing: a Return's link may have dropped, and its compensation
  // latency only counts while it reads the interface.
  RecomputeRouting();
  return true;
}

int AudioEngine::GetRelayHardware(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || !graph::IsRelayKind(state->kind)) return 0;
  return state->relay_hw.load(std::memory_order_relaxed);
}

int AudioEngine::GetRelayLink(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state) return 0;
  return state->relay_link.load(std::memory_order_relaxed);
}

// Move a block on the grid. Column changes are what make this more than
// cosmetic: they change execution order, hence the RecomputeRouting. Not
// real-time safe.
void AudioEngine::MoveBlock(BlockId id, int row, int col) {
  rig_.MoveBlock(GraphIdOf(id), row, col);
  RecomputeRouting();
}

// Wire one jack to another, subject to the rig's validation rules (left to
// right by column, one cable per input jack). Returns {false, 0} when the rig
// rejects the connection, and only then does the edge id counter stay put, so
// ids stay dense across rejected attempts. Not real-time safe.
ConnectOutcome AudioEngine::Connect(BlockId from_block, int from_port, BlockId to_block, int to_port) {
  const graph::Jack from{GraphIdOf(from_block), from_port};
  const graph::Jack to{GraphIdOf(to_block), to_port};
  const EdgeId id = next_edge_id_;
  const auto result = rig_.Connect(from, to, GraphIdOf(id));
  if (!result.ok) return ConnectOutcome{};
  ++next_edge_id_;
  RecomputeRouting();
  return ConnectOutcome{true, id};
}

// Drop one edge by id; unknown ids are a no-op. Not real-time safe.
void AudioEngine::Disconnect(EdgeId id) {
  rig_.Disconnect(GraphIdOf(id));
  RecomputeRouting();
}

// ── Rig-state enumeration / clearing (issue #119) ────────────────────────

// Every block as a flat snapshot, sorted by id so serialized output is
// deterministic regardless of unordered_map iteration order.
std::vector<BlockSnapshot> AudioEngine::ListBlocks() const {
  std::vector<BlockSnapshot> out;
  out.reserve(block_states_.size());
  for (const auto& [id, state] : block_states_) {
    const graph::BlockRecord* record = rig_.GetBlock(GraphIdOf(id));
    // Can't legitimately miss - block_states_ and the rig are mutated
    // together on the control thread.
    if (!record) continue;
    out.push_back(BlockSnapshot{id, record->kind, record->row, record->col});
  }
  std::sort(out.begin(), out.end(), [](const BlockSnapshot& a, const BlockSnapshot& b) {
    return a.id < b.id;
  });
  return out;
}

// Every edge as a flat snapshot, sorted by id (same determinism argument).
std::vector<EdgeSnapshot> AudioEngine::ListEdges() const {
  std::vector<EdgeSnapshot> out;
  out.reserve(rig_.ListEdgeIds().size());
  for (const auto& edge_graph_id : rig_.ListEdgeIds()) {
    const graph::EdgeRecord* edge = rig_.GetEdge(edge_graph_id);
    if (!edge) continue;
    out.push_back(EdgeSnapshot{static_cast<EdgeId>(std::stoi(edge_graph_id)),
                               ParseGraphId(edge->from.block_id), edge->from.port,
                               ParseGraphId(edge->to.block_id), edge->to.port});
  }
  std::sort(out.begin(), out.end(),
            [](const EdgeSnapshot& a, const EdgeSnapshot& b) { return a.id < b.id; });
  return out;
}

// Clear the whole topology: remove each block through the ordinary path (so
// edges touching them go too and routing is rebuilt once at the end). Ids keep
// counting; the engine never reuses one. Every automation slot binding dies
// with its block - LoadState re-binds from the document it is loading (#121).
// Not real-time safe.
void AudioEngine::ClearTopology() {
  EndChannelEdit();
  for (auto& slot : automation_slots_) {
    slot.bound = false;
    slot.block = -1;
  }
  for (const auto& [id, state] : block_states_) {
    (void)state;
    rig_.RemoveBlock(GraphIdOf(id));
  }
  {
    std::unique_lock lock(block_states_mutex_);
    block_states_.clear();
  }
  has_looper_.store(false, std::memory_order_relaxed);
  RestartPorts();  // the next rig opens at its own level
  RecomputeRouting();
}

// ── Lifecycle / processing ─────────────────────────────────────────────

// Arm the engine for a given sample rate and maximum block size: re-prepare
// every block's DSP, re-allocate all scratch buffers, and rebuild the routing.
// Must be called at least once before Process(), and again whenever either
// value changes. Allocates - not real-time safe.
void AudioEngine::Reset(double sample_rate, int max_block_size) {
  if (!std::isfinite(sample_rate) || sample_rate <= 0.0 || max_block_size <= 0) return;
  if (sample_rate != sample_rate_ || max_block_size != max_block_size_) {
    usual_model_latency_ = dsp::NamAmp::UsualLatency(sample_rate, max_block_size, model_oversampling_);
  }
  sample_rate_ = sample_rate;
  max_block_size_ = max_block_size;
  steady_load_ = -1.0f;

  for (auto& [id, state] : block_states_) {
    EnsureBuffers(*state);
    for (auto& lane : state->lane_owners) {
      if (!lane) continue;
      if (IsAmpFamily(state->kind)) lane->tone.Reset(sample_rate);
      // The IR itself is rate-independent data the caller supplied; only the
      // tails and the cuts' memory have to go.
      if (lane->cab) lane->cab->Reset(sample_rate);
      std::visit(
          [&](auto& d) {
            using T = std::decay_t<decltype(d)>;
            if constexpr (std::is_same_v<T, dsp::NamAmp>) {
              d.Reset(sample_rate, max_block_size);
            } else if constexpr (!std::is_same_v<T, std::monostate>) {
              d.Reset(sample_rate);
            }
          },
          lane->dsp);
    }
    if (state->tails) state->tails->Size(max_block_size);
    state->lane = nullptr;  // every tail is gone: nothing to fade from
    if (state->channels) {
      for (auto& lane : state->lane_owners) {
        if (lane) lane->cost = -1.0f;
      }
    }
    if (state->channels) PrepareChannelLanes(*state);
    ConfigureDryDelay(*state);
  }

  for (int p = 0; p < graph::kMaxRailInputs; ++p) {
    rail_in_l_[static_cast<size_t>(p)].assign(static_cast<size_t>(max_block_size), 0.0f);
    rail_in_r_[static_cast<size_t>(p)].assign(static_cast<size_t>(max_block_size), 0.0f);
  }
  for (int p = 0; p < graph::kMaxRailOutputs; ++p) {
    rail_out_l_[static_cast<size_t>(p)].assign(static_cast<size_t>(max_block_size), 0.0f);
    rail_out_r_[static_cast<size_t>(p)].assign(static_cast<size_t>(max_block_size), 0.0f);
  }
  scene_gain_.assign(static_cast<size_t>(max_block_size), 1.0f);
  port_gain_.assign(static_cast<size_t>(max_block_size), 1.0f);
  RestartPorts();
  RecomputeRouting();
}

// Push the block's atomic param mirror into its DSP object. Called from
// Process() (i.e. on the audio thread) every buffer, which is why params are
// stored as plain atomics that any thread may write: the write itself is
// lock-free, and this is where it actually reaches the DSP.
//
// Reapplying every param every buffer sounds wasteful but is deliberate - it
// keeps the audio thread from needing a "which params changed" structure
// (which would need its own synchronization), and the setters are cheap
// arithmetic. The two exceptions that aren't cheap are handled above: the amp
// calibration levels are gated on having a real value, and slim size is
// applied synchronously by SetParam instead, because it can reallocate.
void AudioEngine::ApplyRealtimeParams(BlockState& state) {
  std::visit(
      [&](auto& d) {
        using T = std::decay_t<decltype(d)>;
        if constexpr (std::is_same_v<T, dsp::NamAmp>) {
          const ChannelSettings& model =
              state.channels ? (*state.channels)[static_cast<size_t>(state.playing_type)] : *state.block_model;
          if (model.input_level_active.load(std::memory_order_relaxed)) {
            d.SetInputLevel(state.lane->smoothed[kAmpInputLevelParam]);
          }
          if (model.output_level_active.load(std::memory_order_relaxed)) {
            d.SetOutputLevel(state.lane->smoothed[kAmpOutputLevelParam]);
          }
          // Slim size deliberately NOT reapplied here - NamAmp::SetSlimSize
          // is documented as not real-time safe (NAMCore may reallocate).
          // SetParam() below applies it synchronously and immediately
          // instead, off this hot path.
          //
          // The tone stack is real-time safe, so it is driven from here like
          // any other param. state.lane->smoothed[kAmpBassParam+band] already holds
          // the eased value for this sub-block (ramped in Process), so this
          // is sample-accurate rather than a per-block step (issue #122).
          for (int band = 0; band < kAmpToneBandCount; ++band) {
            state.lane->tone.SetGainDb(static_cast<dsp::ToneStack::Band>(band),
                                 state.lane->smoothed[static_cast<size_t>(kAmpBassParam + band)]);
          }
        } else if constexpr (std::is_same_v<T, dsp::FmSynthBlock>) {
          ApplyFmPatch(state, d);
        } else if constexpr (!std::is_same_v<T, std::monostate>) {
          if constexpr (std::is_same_v<T, dsp::SynthBlock> || std::is_same_v<T, dsp::PolySynthBlock>) {
            const uint32_t version = state.synth_config_version.load(std::memory_order_acquire);
            if (version != state.synth_config_applied || state.playing != state.synth_config_scene) {
              auto config = d.Config();
              const auto stored = [&](int f) {
                return state.playing->synth_config[static_cast<size_t>(f)].load(std::memory_order_relaxed);
              };
              for (int f = 0; f < SynthFieldCount(state.kind); ++f) {
                if constexpr (std::is_same_v<T, dsp::SynthBlock>) {
                  dsp::SetSynthConfigField(config, f, stored(f));
                } else {
                  config.value[f] = stored(f);
                }
              }
              d.SetConfig(config);
              state.synth_config_applied = version;
              state.synth_config_scene = state.playing;
            }
            // Publish the previous sub-block's tracking (one block behind -
            // a UI readout, not a control path).
            const dsp::SynthTracking t = d.Tracking();
            state.synth_hz.store(t.hz, std::memory_order_relaxed);
            state.synth_confidence.store(t.confidence, std::memory_order_relaxed);
            state.synth_gate.store(t.gate, std::memory_order_relaxed);
          }
          // state.lane->smoothed[i] is the eased value for this sub-block; feeding it
          // (not the raw atomic target) is what removes the zipper noise a host
          // automating a gain param would otherwise produce (issue #122).
          // Engine-level mix (issue #263) is not a DSP param — skip it.
          const int pc = state.lane->param_count.load(std::memory_order_relaxed);
          int limit = pc;
          if (NeedsEngineMix(state.kind)) limit = std::min(limit, DspParamCountFor(state.kind));
          for (int i = 0; i < limit; ++i) {
            d.SetParam(i, state.lane->smoothed[static_cast<size_t>(i)]);
          }
        }
      },
      state.lane->dsp);
}

// A whole patch at a time, or none of it while SetSynthPatch is writing one: a
// note must not play half of each. Real-time safe.
void AudioEngine::ApplyFmPatch(BlockState& state, dsp::FmSynthBlock& synth) {
  const uint32_t version = state.synth_patch_version.load(std::memory_order_acquire);
  if ((version & 1u) == 0) {
    dsp::FmFields fields;
    std::array<float, dsp::FmSynthBlock::kParams> params;
    for (size_t f = 0; f < fields.size(); ++f) {
      fields[f] = state.playing->synth_config[f].load(std::memory_order_relaxed);
    }
    for (size_t i = 0; i < params.size(); ++i) params[i] = state.values()[i].load(std::memory_order_relaxed);
    std::atomic_thread_fence(std::memory_order_acquire);
    if (state.synth_patch_version.load(std::memory_order_relaxed) == version) {
      synth.Apply(fields, params.data(), version != state.synth_patch_applied || state.playing != state.synth_config_scene);
      state.synth_patch_applied = version;
      state.synth_config_scene = state.playing;
    }
  }
  if (const core::BarClock* clock = bar_clock_.load(std::memory_order_relaxed)) {
    synth.SetTempo(60.0 * sample_rate_ / clock->QuarterFrames());
  }
  synth.SetSolo(state.fm_solo.load(std::memory_order_relaxed));
  for (size_t o = 0; o < state.fm_levels.size(); ++o) {
    state.fm_levels[o].store(synth.OperatorLevel(static_cast<int>(o)), std::memory_order_relaxed);
  }
  const dsp::SynthTracking t = synth.Tracking();
  state.synth_hz.store(t.hz, std::memory_order_relaxed);
  state.synth_confidence.store(t.confidence, std::memory_order_relaxed);
  state.synth_gate.store(t.gate, std::memory_order_relaxed);
}

// Run a cab block's post-IR cuts over the wet signal (issue #373). They shape
// the convolved signal only, before the dry blend - so ir_mix < 1 keeps a truly
// dry direct path, and with no IR loaded the block stays a pure passthrough.
// Real-time safe. SmoothedCut does its own smoothing, so the params arrive raw
// (kNone in param_schema.json).
void AudioEngine::ApplyCabCuts(AudioEngine::BlockState& state, float* out_l, float* out_r,
                               int num_frames) {
  const float low_cut =
      state.values()[static_cast<size_t>(kCabLowCutParam)].load(std::memory_order_relaxed);
  const float high_cut =
      state.values()[static_cast<size_t>(kCabHighCutParam)].load(std::memory_order_relaxed);
  CabVoice& cab = *state.lane->cab;
  cab.low_cut.SetTarget(low_cut, low_cut > kCabLowCutDefaultHz);
  cab.high_cut.SetTarget(high_cut, high_cut < kCabHighCutDefaultHz);
  cab.low_cut.Process(out_l, out_r, num_frames);
  cab.high_cut.Process(out_l, out_r, num_frames);
}

// Before the DSP of a block with a tail runs: take the bypassed share of the
// input out of it and park it in bypass_l/r. Returns false when there is nothing
// to do - no tail, fully on, or bypassed with the tail already gone. Skipping the DSP
// the moment bypass is pressed would freeze the tail and play it back later.
// RT-safe.
bool AudioEngine::SplitTailBypass(BlockState& state, bool bypassed, int num_frames) {
  const double hold_s = TailSilenceSecondsFor(state.kind);
  if (hold_s == 0.0) return false;
#if OPENAXE_BLOCK_GRANULAR_DELAY_COMPILED
  // A frozen texture never dies away: stop it, and keep it for later.
  if (const auto* granular = std::get_if<dsp::GranularDelay>(&state.lane->dsp);
      granular && granular->IsFrozen()) {
    return false;
  }
#endif
  const float target = bypassed ? 0.0f : 1.0f;
  if (state.bypass_send < 0.0f) {
    state.bypass_send = target;
    state.bypass_silence_s = hold_s;
  }
  if (state.bypass_send == target &&
      (!bypassed || state.bypass_silence_s >= hold_s)) {
    return false;
  }
  if (state.bypass_send != target) state.bypass_silence_s = 0.0;
  state.bypass_tail_peak = 0.0f;
  const float step = static_cast<float>(1.0 / (kBypassFadeSeconds * sample_rate_));
  float* in[2] = {state.input_l[0].data(), state.input_r[0].data()};
  for (int i = 0; i < num_frames; ++i) {
    state.bypass_send = bypassed ? std::max(state.bypass_send - step, 0.0f)
                                 : std::min(state.bypass_send + step, 1.0f);
    const float around = 1.0f - state.bypass_send;
    state.bypass_l[static_cast<size_t>(i)] = in[0][i] * around;
    state.bypass_r[static_cast<size_t>(i)] = in[1][i] * around;
    in[0][i] *= state.bypass_send;
    in[1][i] *= state.bypass_send;
  }
  return true;
}

// After the DSP ran: note whether the tail has died away, then add back what
// went around it. RT-safe.
void AudioEngine::JoinTailBypass(BlockState& state, bool bypassed, int num_frames) {
  for (int i = 0; i < num_frames; ++i) {
    state.output_l[static_cast<size_t>(i)] += state.bypass_l[static_cast<size_t>(i)];
    state.output_r[static_cast<size_t>(i)] += state.bypass_r[static_cast<size_t>(i)];
  }
  const bool silent =
      bypassed && state.bypass_send == 0.0f && state.bypass_tail_peak < kTailSilencePeak;
  state.bypass_silence_s = silent ? state.bypass_silence_s + num_frames / sample_rate_ : 0.0;
}

// Before the DSP of a block without a tail runs: keep a dry copy of its input in
// bypass_l/r for FadeBypass, and feed the DSP silence once it can no longer be
// heard. Returns false when there is nothing to do - fully on, bypassed and
// empty, or a block with no DSP to switch. RT-safe.
bool AudioEngine::BeginFadeBypass(BlockState& state, bool bypassed, int num_frames) {
  if (TailSilenceSecondsFor(state.kind) != 0.0) return false;
  const bool has_dsp =
      !std::holds_alternative<std::monostate>(state.lane->dsp) ||
      (state.lane->cab && state.lane->cab->ir[0].HasImpulseResponse());
  if (state.bypass_send < 0.0f || !has_dsp) {
    state.bypass_send = state.bypass_feed = bypassed ? 0.0f : 1.0f;
    state.bypass_stopped = bypassed;
    state.bypass_wait = 0;
  }
  if (bypassed ? state.bypass_stopped : state.bypass_send >= 1.0f && state.bypass_feed >= 1.0f) {
    return false;
  }
  if (state.channel_dry_l.empty()) {  // or DelayBypassed has filled them already
    std::copy_n(state.input_l[0].data(), num_frames, state.bypass_l.data());
    std::copy_n(state.input_r[0].data(), num_frames, state.bypass_r.data());
  }
  state.bypass_tail_peak = 0.0f;
  const bool feeding = !bypassed || state.bypass_send > 0.0f;
  if (!feeding) state.bypass_wait = static_cast<int>(state.dry_delay_l.size());
  if (!feeding && state.bypass_feed <= 0.0f) {
    std::fill_n(state.input_l[0].data(), num_frames, 0.0f);
    std::fill_n(state.input_r[0].data(), num_frames, 0.0f);
    state.bypass_drain_s += num_frames / sample_rate_;
    return true;
  }
  state.bypass_drain_s = 0.0;
  state.bypass_silence_s = 0.0;
  state.bypass_stopped = false;
  if (feeding && state.bypass_feed >= 1.0f) return true;
  const float step = static_cast<float>(1.0 / (kBypassFadeSeconds * sample_rate_));
  for (int i = 0; i < num_frames; ++i) {
    state.bypass_feed = feeding ? std::min(state.bypass_feed + step, 1.0f)
                                : std::max(state.bypass_feed - step, 0.0f);
    const float gain = state.bypass_feed * state.bypass_feed * (3.0f - 2.0f * state.bypass_feed);
    state.input_l[0][static_cast<size_t>(i)] *= gain;
    state.input_r[0][static_cast<size_t>(i)] *= gain;
  }
  return true;
}

// After the DSP ran: crossfade its output with the dry copy, and stop it once it
// has run empty. RT-safe.
void AudioEngine::FadeBypass(BlockState& state, bool bypassed, int num_frames) {
  const float step = static_cast<float>(1.0 / (kBypassFadeSeconds * sample_rate_));
  for (int i = 0; i < num_frames; ++i) {
    if (bypassed) {
      state.bypass_send = std::max(state.bypass_send - step, 0.0f);
    } else if (state.bypass_wait > 0) {
      --state.bypass_wait;
    } else {
      state.bypass_send = std::min(state.bypass_send + step, 1.0f);
    }
    const float send = state.bypass_send;
    if (send >= 1.0f) continue;
    float& l = state.output_l[static_cast<size_t>(i)];
    float& r = state.output_r[static_cast<size_t>(i)];
    const float dry_l = state.bypass_l[static_cast<size_t>(i)];
    const float dry_r = state.bypass_r[static_cast<size_t>(i)];
    if (send <= 0.0f) {
      l = dry_l;
      r = dry_r;
    } else {
      const float wet = send * send * (3.0f - 2.0f * send);  // no corner at either end
      l = dry_l + wet * (l - dry_l);
      r = dry_r + wet * (r - dry_r);
    }
  }
  if (state.bypass_drain_s <= 0.0) return;
  if (IsAmpFamily(state.kind)) {
    state.bypass_stopped = state.bypass_drain_s >= kAmpBypassDrainSeconds;
    return;
  }
  if (state.kind == graph::BlockKind::kCab) {
    // An IR may hold gaps, so wait out its whole length.
    state.bypass_stopped = state.bypass_drain_s >= state.lane->cab->ir[0].ImpulseResponseLength() / sample_rate_ +
                                                       kBypassDrainSilenceSeconds;
    return;
  }
  state.bypass_silence_s = state.bypass_tail_peak < kTailSilencePeak
                               ? state.bypass_silence_s + num_frames / sample_rate_
                               : 0.0;
  const double hold_s =
      kBypassDrainSilenceSeconds + static_cast<double>(state.dry_delay_l.size()) / sample_rate_;
  state.bypass_stopped =
      state.bypass_silence_s >= hold_s || state.bypass_drain_s >= kBypassDrainMaxSeconds;
}

// Whether a block can put different sound on each side of a centred mono source,
// in a way that matters to a mono listener: content that is only on one side, or
// mostly there. Stereo modulation (chorus, rotary, a stereo tremolo) is left out on
// purpose - either side alone carries the whole signal. RT-safe.
bool AudioEngine::MakesStereo(const BlockState& state, const std::vector<RoutingEdge>& incoming) {
  switch (state.kind) {
    case graph::BlockKind::kReverb:
    case graph::BlockKind::kGranularDelay: return true;
#if OPENAXE_BLOCK_LOOPER_COMPILED
    case graph::BlockKind::kLooper: return std::get<dsp::Looper>(state.lane->dsp).PlaysStereo();
#endif
    case graph::BlockKind::kFmSynth:
      return state.values()[dsp::FmSynthBlock::kSpreadParam].load(std::memory_order_relaxed) > 0.0f;
    case graph::BlockKind::kDelay:
      return state.values()[kDelayStereoModeParam].load(std::memory_order_relaxed) >= 0.5f;
    case graph::BlockKind::kMixer:
      return std::any_of(incoming.begin(), incoming.end(), [&](const RoutingEdge& edge) {
        const int port = std::clamp(edge.to_port, 0, graph::kMixerInputCount - 1);
        return state.values()[static_cast<size_t>(port * kMixerParamsPerInput + 1)].load(
                   std::memory_order_relaxed) != 0.0f;
      });
    default: return false;
  }
}

// An amp is mono and reads the left channel. When something before it made the
// signal stereo, give it the average of both sides instead, or whatever sits on the
// right would vanish (#644). Not always: a guitar on one cable of a stereo input
// arrives on the left alone, and averaging would halve its drive. RT-safe.
void AudioEngine::FoldAmpInput(BlockState& state, bool stereo_in, int num_frames) {
  const float target = stereo_in ? 1.0f : 0.0f;
  if (state.amp_sum < 0.0f) state.amp_sum = target;
  if (state.amp_sum == 0.0f && target == 0.0f) return;
  float* const l = state.input_l[0].data();
  const float* const r = state.input_r[0].data();
  if (state.amp_sum == target) {
    for (int i = 0; i < num_frames; ++i) l[i] = 0.5f * (l[i] + r[i]);
    return;
  }
  const float step = static_cast<float>(1.0 / (kAmpFoldSeconds * sample_rate_));
  for (int i = 0; i < num_frames; ++i) {
    state.amp_sum = stereo_in ? std::min(state.amp_sum + step, 1.0f)
                              : std::max(state.amp_sum - step, 0.0f);
    l[i] += 0.5f * state.amp_sum * (r[i] - l[i]);
  }
}

// Run one block's DSP over the [start, start+num_frames) slice of its buffers
// into its output buffers. The std::visit inlines to a switch over the
// variant's alternatives - no virtual dispatch on the audio path. Real-time
// safe. `start`/`num_frames` slice the pre-allocated per-block buffers so the
// caller can ramp params per sub-block (issue #122) without reallocating.
void AudioEngine::RunDsp(BlockState& state, int start, int num_frames) {
  std::visit(
      [&](auto& d) {
        using T = std::decay_t<decltype(d)>;
        if constexpr (std::is_same_v<T, dsp::NamAmp>) {
          // Mono model, stereo internal representation: process channel 0 (which
          // FoldAmpInput has already prepared), run
          // the tone stack over that same mono signal (where a real amp's tone
          // controls sit - after the amp, before the speaker), then duplicate to
          // both output channels. Mono for the same reason the web app's Web
          // Audio chain was mono here: the model's output is.
          //
          // With no model loaded the block passes audio through instead, like
          // every other DSP-less kind. NamAmp::Process leaves the output buffer
          // untouched in that case, so without this copy the block would repeat
          // whatever it produced on the previous buffer.
          if (d.HasModel()) {
            d.Process(&state.input_l[0][static_cast<size_t>(start)],
                      &state.output_l[static_cast<size_t>(start)], num_frames);
          } else {
            std::copy_n(&state.input_l[0][static_cast<size_t>(start)], num_frames,
                        &state.output_l[static_cast<size_t>(start)]);
          }
          if (Lane& lane = *state.lane; !lane.pad.empty()) {
            for (int i = start; i < start + num_frames; ++i) {
              std::swap(state.output_l[static_cast<size_t>(i)], lane.pad[lane.pad_pos]);
              if (++lane.pad_pos == lane.pad.size()) lane.pad_pos = 0;
            }
          }
          double match = 1.0;
          if (const auto level = d.LevelDb(); level && state.lane->smoothed[kAmpMatchParam] > 0.0) {
            const bool amp = state.kind == graph::BlockKind::kAmp || state.kind == graph::BlockKind::kAmpCab;
            const double boost = std::min((amp ? kMatchedAmpDb : 0.0) - *level, kMaxMatchBoostDb);
            match = std::pow(10.0, std::min(state.lane->smoothed[kAmpMatchParam], 1.0) * boost / 20.0);
          }
          if (float& gain = state.lane->match_gain; gain != 1.0f || match != 1.0) {
            const float step = (static_cast<float>(match) - gain) / static_cast<float>(num_frames);
            for (int i = start; i < start + num_frames; ++i) {
              gain += step;
              state.output_l[static_cast<size_t>(i)] *= gain;
            }
            gain = static_cast<float>(match);
          }
          state.lane->tone.Process(&state.output_l[static_cast<size_t>(start)], num_frames);
          std::copy_n(&state.output_l[static_cast<size_t>(start)], num_frames,
                      &state.output_r[static_cast<size_t>(start)]);
        } else if constexpr (std::is_same_v<T, std::monostate>) {
          std::copy_n(&state.input_l[0][static_cast<size_t>(start)], num_frames,
                      &state.output_l[static_cast<size_t>(start)]);
          std::copy_n(&state.input_r[0][static_cast<size_t>(start)], num_frames,
                      &state.output_r[static_cast<size_t>(start)]);
          if (CabVoice* const cab = state.lane->cab.get(); cab && cab->ir[0].HasImpulseResponse()) {
            // Convolve into the output buffers and blend the dry signal back in.
            // The wet/dry blend (ir_mix) is ramped per-sample below so a host
            // automating the cab level gets no zipper noise (issue #122); the
            // fully-wet common case skips the per-sample blend entirely.
            cab->ir[0].Process(&state.output_l[static_cast<size_t>(start)], num_frames);
            cab->ir[1].Process(&state.output_r[static_cast<size_t>(start)], num_frames);
            // Post-IR cuts (issue #373) shape the wet signal before the dry
            // blend below, so ir_mix < 1 keeps a truly dry direct path.
            ApplyCabCuts(state, &state.output_l[static_cast<size_t>(start)],
                         &state.output_r[static_cast<size_t>(start)], num_frames);
            double& smoothed_mix = state.lane->smoothed[kCabMixParam];
            const float target =
                state.values()[kCabMixParam].load(std::memory_order_relaxed);
            const float inv_sr = 1.0f / static_cast<float>(sample_rate_);
            const double m0 = std::clamp(smoothed_mix, 0.0, 1.0);
            if (m0 >= 1.0 && target >= 1.0f) {
              // Fully wet and staying there - the convolver already produced the
              // wet signal and nothing needs advancing.
            } else {
              for (int i = 0; i < num_frames; ++i) {
                const int left = state.lane->ramp_left - i;
                smoothed_mix = left > 0 ? smoothed_mix + (target - smoothed_mix) / left
                                        : dsp::RampStep(smoothed_mix, target,
                                                        state.lane->smoothing[kCabMixParam], inv_sr);
                const double m = std::clamp(smoothed_mix, 0.0, 1.0);
                const float dry = 1.0f - m;
                state.output_l[static_cast<size_t>(start + i)] =
                    m * state.output_l[static_cast<size_t>(start + i)] +
                    dry * state.input_l[0][static_cast<size_t>(start + i)];
                state.output_r[static_cast<size_t>(start + i)] =
                    m * state.output_r[static_cast<size_t>(start + i)] +
                    dry * state.input_r[0][static_cast<size_t>(start + i)];
              }
            }
          }
          // Every other monostate kind (unwrapped effects, Mixer - already summed
          // into port 0 by the caller) is a plain passthrough.
        } else {
          const float* in_ptrs[2] = {&state.input_l[0][static_cast<size_t>(start)],
                                     &state.input_r[0][static_cast<size_t>(start)]};
          float* out_ptrs[2] = {&state.output_l[static_cast<size_t>(start)],
                                &state.output_r[static_cast<size_t>(start)]};
          if constexpr (requires { d.Process(in_ptrs, in_ptrs, out_ptrs, num_frames); }) {
            if (state.keyed) {
              const float* key_ptrs[2] = {&state.input_l[kKeyPort][static_cast<size_t>(start)],
                                          &state.input_r[kKeyPort][static_cast<size_t>(start)]};
              d.Process(in_ptrs, key_ptrs, out_ptrs, num_frames);
              return;
            }
          }
          d.Process(in_ptrs, out_ptrs, num_frames);
        }
      },
      state.lane->dsp);
}

// Run the playing lane over the whole buffer. RT-safe.
void AudioEngine::RunLane(BlockState& state, int num_frames, const RunOptions& options) {
  TailMix* const tails = state.tails.get();
  const bool delay_lanes = tails != nullptr && state.kind == graph::BlockKind::kDelay;
  const auto started = state.channels ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};
  // Sample-accurate parameter smoothing (issue #122): rather than applying
  // the atomic param mirror once per block - which a host automating a gain
  // param would turn into a per-buffer step (zipper noise) - we ramp
  // smoothed[] toward the target and feed the eased value to the DSP.
  //
  // monostate blocks (cab/mixer/passthrough) ramp their scalar
  // levels per-sample inside their own loops above / in RunDsp, so they
  // don't sub-block. The SetParam-style wrappers and the amp tone stack
  // ramp per sub-block and re-apply the DSP, keeping reverb tails and
  // one-pole state continuous across the slice boundaries.
  if (std::holds_alternative<std::monostate>(state.lane->dsp)) {
    ApplyRealtimeParams(state);
    RunDsp(state, 0, num_frames);
    state.lane->ramp_left = std::max(0, state.lane->ramp_left - num_frames);
  } else {
    const int n_sub = SubBlocksForSmoothing(num_frames, sample_rate_, state);
    const int sub_len = num_frames / n_sub;
    for (int sb = 0; sb < n_sub; ++sb) {
      const int start = sb * sub_len;
      const int end = (sb == n_sub - 1) ? num_frames : start + sub_len;
      const int len = end - start;
      const float dt = len / static_cast<float>(sample_rate_);
      // Advance the SetParam-style ramp state for this sub-block. kNone
      // params snap to target; the rest ease toward it.
      const int pc = state.lane->param_count.load(std::memory_order_relaxed);
      if (state.lane->ramp_left > 0) {
        const double share = std::min(1.0, static_cast<double>(len) / state.lane->ramp_left);
        for (int i = 0; i < pc; ++i) {
          double& value = state.lane->smoothed[static_cast<size_t>(i)];
          const double target = state.values()[static_cast<size_t>(i)].load(std::memory_order_relaxed);
          value = share >= 1.0 ? target : value + (target - value) * share;
        }
        state.lane->ramp_left = std::max(0, state.lane->ramp_left - len);
      } else {
        for (int i = 0; i < pc; ++i) {
          state.lane->smoothed[static_cast<size_t>(i)] = dsp::RampStep(
              state.lane->smoothed[static_cast<size_t>(i)],
              state.values()[static_cast<size_t>(i)].load(std::memory_order_relaxed),
              state.lane->smoothing[static_cast<size_t>(i)], dt);
        }
      }
      ApplyRealtimeParams(state);
      if (graph::IsSynthKind(state.kind) && !options.bypassed) DeliverSynthMidi(state, start, end);
      RunDsp(state, start, len);
      if (options.measure_tail) {
        for (int i = start; i < end; ++i) {
          state.bypass_tail_peak = std::max({state.bypass_tail_peak,
                                             std::fabs(state.output_l[static_cast<size_t>(i)]),
                                             std::fabs(state.output_r[static_cast<size_t>(i)])});
        }
      }
      if (options.ringing) {
        // The DSP heard only its share; the mix below needs the whole input.
        std::copy_n(&tails->in_l[static_cast<size_t>(start)], len,
                    &state.input_l[0][static_cast<size_t>(start)]);
        std::copy_n(&tails->in_r[static_cast<size_t>(start)], len,
                    &state.input_r[0][static_cast<size_t>(start)]);
      }
      // Line the dry side up with a wet path that lags it (pitch
      // shifter), in place: the DSP has consumed the input and nothing
      // reads it after the mix below. Runs at every mix so the ring keeps
      // its history for the moment the mix moves off 100%.
      if (options.dry_l) {
        std::copy_n(options.dry_l + start, len, &state.input_l[0][static_cast<size_t>(start)]);
        std::copy_n(options.dry_r + start, len, &state.input_r[0][static_cast<size_t>(start)]);
      } else if (!state.dry_delay_l.empty()) DelayDry(state, start, len);
#if OPENAXE_BLOCK_FLANGER_COMPILED
      // Through-zero flanging holds the dry side back too, by its own sweep.
      if (auto* flanger = std::get_if<dsp::Flanger>(&state.lane->dsp)) {
        flanger->AlignDry(&state.input_l[0][static_cast<size_t>(start)],
                          &state.input_r[0][static_cast<size_t>(start)], len);
      }
#endif
      // Engine-level wet/dry mix (hybrid dry/wet, issue #263; per-family
      // laws, issue #383): blend dry input with wet DSP output per
      // sub-block using the smoothed mix for this slice. Bypass already
      // dominates above, so this only runs on the wet path. Fully wet
      // (mix==1) is the common case and keeps the fast path - pure DSP
      // output, identical for every law; fully dry copies input.
      if (delay_lanes) {
        // Two types can differ in Mix and Level, and both scale the dry
        // signal, which no lane fades. Ease its gain instead (delay only).
        const double mix = std::clamp(
            state.lane->smoothed[static_cast<size_t>(EngineMixIndexFor(state.kind))], 0.0, 1.0);
        const double level = std::clamp(
            state.lane->smoothed[static_cast<size_t>(EngineLevelIndexFor(state.kind))], 0.0, 1.5);
        const float wet = static_cast<float>(mix * level);
        const float dry_target = mix >= kAdditiveKillDryThreshold ? 0.0f : static_cast<float>(level);
        if (tails->dry < 0.0f) tails->dry = dry_target;
        const float step = static_cast<float>(1.0 / (kBypassFadeSeconds * sample_rate_));
        for (int i = start; i < end; ++i) {
          const size_t n = static_cast<size_t>(i);
          tails->dry += std::clamp(dry_target - tails->dry, -step, step);
          state.output_l[n] = state.input_l[0][n] * tails->dry + state.output_l[n] * wet;
          state.output_r[n] = state.input_r[0][n] * tails->dry + state.output_r[n] * wet;
        }
      } else if (NeedsEngineMix(state.kind)) {
        const int mixIdx = EngineMixIndexFor(state.kind);
        const double mix = std::clamp(state.lane->smoothed[static_cast<size_t>(mixIdx)], 0.0, 1.0);
        if (mix < 1.0) {
          if (mix <= 0.0) {
            std::copy_n(&state.input_l[0][static_cast<size_t>(start)], len,
                        &state.output_l[static_cast<size_t>(start)]);
            std::copy_n(&state.input_r[0][static_cast<size_t>(start)], len,
                        &state.output_r[static_cast<size_t>(start)]);
          } else {
            float dryGain = 0.0f;
            float wetGain = 0.0f;
            switch (MixLawFor(state.kind)) {
              case EngineMixLaw::kEqualPower: {
                const double angle = mix * 1.5707963267948966;  // mix * pi/2
                dryGain = static_cast<float>(std::cos(angle));
                wetGain = static_cast<float>(std::sin(angle));
                break;
              }
              case EngineMixLaw::kAdditiveKillDry:
                dryGain = (mix >= kAdditiveKillDryThreshold) ? 0.0f : 1.0f;
                wetGain = static_cast<float>(mix);
                break;
              case EngineMixLaw::kLinear:
              default:
                dryGain = 1.0f - static_cast<float>(mix);
                wetGain = static_cast<float>(mix);
                break;
            }
            for (int i = 0; i < len; ++i) {
              const int idx = start + i;
              state.output_l[static_cast<size_t>(idx)] =
                  state.input_l[0][static_cast<size_t>(idx)] * dryGain +
                  state.output_l[static_cast<size_t>(idx)] * wetGain;
              state.output_r[static_cast<size_t>(idx)] =
                  state.input_r[0][static_cast<size_t>(idx)] * dryGain +
                  state.output_r[static_cast<size_t>(idx)] * wetGain;
            }
          }
        }
      }
#if OPENAXE_BLOCK_EQ_COMPILED
      // The EQ's output level, also after the mix so it moves the whole block.
      if (state.kind == graph::BlockKind::kEq) {
        const double db = state.lane->smoothed[dsp::Equalizer::kOutLevelParam];
        if (db != 0.0) {
          const float gain = static_cast<float>(std::pow(10.0, db / 20.0));
          for (int i = start; i < end; ++i) {
            state.output_l[static_cast<size_t>(i)] *= gain;
            state.output_r[static_cast<size_t>(i)] *= gain;
          }
        }
      }
#endif
      // Engine-level level (volume) for delay after mix
      if (!delay_lanes && NeedsEngineLevel(state.kind)) {
        const int levelIdx = EngineLevelIndexFor(state.kind);
        const double level = std::clamp(state.lane->smoothed[static_cast<size_t>(levelIdx)], 0.0, 1.5);
        if (level != 1.0) {
          const float gain = static_cast<float>(level);
          for (int i = 0; i < len; ++i) {
            const int idx = start + i;
            state.output_l[static_cast<size_t>(idx)] *= gain;
            state.output_r[static_cast<size_t>(idx)] *= gain;
          }
        }
      }
    }
  }
  if (state.channels && num_frames > 0) {
    const std::chrono::duration<double> spent = std::chrono::steady_clock::now() - started;
    Follow(state.lane->cost, spent.count(), num_frames);
  }
}

// Move a measured load towards what the last buffer took, as a share of its
// length. A single reading is worthless where the clock only counts whole ms.
void AudioEngine::Follow(float& load, double spent_s, int num_frames) const {
  const double buffer_s = num_frames / sample_rate_;
  const float now = static_cast<float>(spent_s / buffer_s);
  load = load < 0.0f ? now : load + (now - load) * static_cast<float>(std::min(1.0, buffer_s / kLoadAverageSeconds));
}

// A block without a tail, on its way from one scene's lane to another's: both
// hear the input, and the output moves over once the new one has warmed up.
// RT-safe.
void AudioEngine::CrossfadeLanes(BlockState& state, int num_frames, RunOptions options) {
  TailMix& mix = *state.tails;
  std::vector<float>& in_l = state.input_l[0];
  std::vector<float>& in_r = state.input_r[0];
  std::copy_n(in_l.data(), num_frames, mix.in_l.data());
  std::copy_n(in_r.data(), num_frames, mix.in_r.data());

  const auto swap_lanes = [&] {
    std::swap(state.playing, mix.from_scene);
    std::swap(state.playing_type, mix.from_type);
    std::swap(state.lane, mix.from_lane);
  };
  swap_lanes();
  RunLane(state, num_frames, {});
  swap_lanes();
  std::copy_n(state.output_l.data(), num_frames, mix.out_l.data());
  std::copy_n(state.output_r.data(), num_frames, mix.out_r.data());
  // That pass left the delayed dry signal in the input and moved its ring on.
  if (!state.dry_delay_l.empty()) {
    std::copy_n(in_l.data(), num_frames, mix.lane_l.data());
    std::copy_n(in_r.data(), num_frames, mix.lane_r.data());
    options.dry_l = mix.lane_l.data();
    options.dry_r = mix.lane_r.data();
  }
  const float step = static_cast<float>(1.0 / (kBypassFadeSeconds * sample_rate_));
  for (int i = 0; i < num_frames; ++i) {
    const size_t n = static_cast<size_t>(i);
    mix.feed = std::min(mix.feed + step, 1.0f);
    const float share = mix.feed * mix.feed * (3.0f - 2.0f * mix.feed);
    in_l[n] = mix.in_l[n] * share;
    in_r[n] = mix.in_r[n] * share;
  }
  RunLane(state, num_frames, options);

  for (int i = 0; i < num_frames; ++i) {
    if (mix.wait > 0) {
      --mix.wait;
    } else {
      mix.fade = std::min(mix.fade + step, 1.0f);
    }
    const float in = mix.fade * mix.fade * (3.0f - 2.0f * mix.fade);
    const size_t n = static_cast<size_t>(i);
    state.output_l[n] = mix.out_l[n] * (1.0f - in) + state.output_l[n] * in;
    state.output_r[n] = mix.out_r[n] * (1.0f - in) + state.output_r[n] * in;
  }
  mix.running.store(2, std::memory_order_relaxed);
  if (mix.fade >= 1.0f) {
    mix.from_lane->dormant = true;
    mix.from_lane = nullptr;
  }
}

// The audio callback. Runs the whole graph for one buffer and must stay
// real-time safe end to end: no allocation, no locking, no file or system IO.
// Everything it reads was prepared by Reset()/RecomputeRouting() on the control
// thread, and every value a UI can change reaches it through a plain atomic.
//
// Per buffer:
//   1. Fan the host's input into the IN rail's stereo scratch (mono is
//      duplicated to both sides).
//   2. Walk exec_order_ - blocks sorted by grid column, so a block always runs
//      after everything feeding it. For each: clear its input ports, sum every
//      incoming edge into them, fold a mixer's extra ports into port 0, apply
//      the input trim, run the DSP (or copy through when bypassed), apply the
//      output trim, and store the block's peak for metering.
//   3. Take whatever edge feeds the OUT rail, apply master level/mute, and
//      write the host's output (folding to mono if it only wants one channel).
//   4. Record how much of the buffer's real-time budget this took (cpu_load_).
//
// num_frames is clamped to max_block_size_ rather than trusted: every scratch
// buffer was sized for that maximum, and a host handing us a larger block must
// not become an out-of-bounds write.
void AudioEngine::Process(const float* const* input, int input_channels, float* const* output,
                           int output_channels, int num_frames, const HardwareIo& hardware) {
  struct Count {
    std::atomic<uint64_t>& n;
    explicit Count(std::atomic<uint64_t>& count) : n(count) { n.fetch_add(1); }
    ~Count() { n.fetch_add(1); }
  } const count(process_count_);
  const auto start = std::chrono::steady_clock::now();
  if (num_frames > max_block_size_) num_frames = max_block_size_;  // defensive clamp, no OOB writes
  if (num_frames < 0) num_frames = 0;

  // Hardware Sends sum into hardware.out below, so start it silent.
  const int rail_hw_channels =
      hardware.in ? std::min(hardware.in_channels, kMaxHardwareChannels) : 0;
  const int hw_in_channels = hardware.rails_only ? 0 : rail_hw_channels;
  const int hw_out_channels =
      hardware.out ? std::min(hardware.out_channels, kMaxHardwareChannels) : 0;
  for (int c = 0; c < hw_out_channels; ++c) {
    if (hardware.out[c]) std::fill_n(hardware.out[c], num_frames, 0.0f);
  }
  // A latency ping owns the interface while it runs (see StartRelayPing).
  const bool pinging = ping_state_.load(std::memory_order_acquire) == kPingRunning;
  const int meter_window = static_cast<int>(kMeterHoldSeconds * sample_rate_);
  // Read once, so that every block changes scene in the same buffer (#711).
  const int scene = CurrentScene();
  const int glide_frames = static_cast<int>(kBypassFadeSeconds * sample_rate_);

  // Populate logical rail inputs 0..kMaxRailInputs-1 (issue #697).
  // Port 0 reads hardware.in when mapped to a valid channel, otherwise falls
  // back to the primary `input` buffer (100% backward compatible). Ports 1..3
  // read hardware.in when mapped and stay silent when unmapped/unavailable.
  // A DI audition replaces all of that: see SetRailLiveState.
  const int audition_port = rail_audition_port_.load(std::memory_order_relaxed);
  const bool live_muted = rail_live_muted_.load(std::memory_order_relaxed);
  const float* rail_gain = hardware.rail_gain;
  for (int p = 0; p < graph::kMaxRailInputs; ++p) {
    auto& cfg = rail_in_cfg_[static_cast<size_t>(p)];
    auto& dst_l = rail_in_l_[static_cast<size_t>(p)];
    auto& dst_r = rail_in_r_[static_cast<size_t>(p)];
    const int hw_code = cfg.hw_code.load(std::memory_order_relaxed);
    const bool muted = cfg.muted.load(std::memory_order_relaxed);
    const float trim = muted ? 0.0f : cfg.trim.load(std::memory_order_relaxed);
    const float* gliding = GlidePort(cfg.glide, trim, num_frames, glide_frames);

    int left = 0;
    int right = 0;
    const bool use_hw = audition_port < 0 && !live_muted && !pinging && hw_code != 0 &&
                        DecodeRelayHardware(hw_code, left, right) && left < rail_hw_channels &&
                        right < rail_hw_channels && hardware.in[left] && hardware.in[right];
    const bool use_primary = audition_port < 0 ? p == 0 : p == audition_port;

    for (int i = 0; i < num_frames; ++i) {
      float l = 0.0f;
      float r = 0.0f;
      const float gain = gliding ? gliding[i] : trim;
      if (use_hw) {
        const float g = rail_gain ? gain * rail_gain[i] : gain;
        l = hardware.in[left][i] * g;
        r = hardware.in[right][i] * g;
      } else if (use_primary) {
        if (input_channels == 1 && input && input[0]) {
          l = r = input[0][i] * gain;
        } else if (input_channels >= 2 && input && input[0] && input[1]) {
          l = input[0][i] * gain;
          r = input[1][i] * gain;
        }
      }
      dst_l[static_cast<size_t>(i)] = l;
      dst_r[static_cast<size_t>(i)] = r;
    }
  }
  switch_load_ = 0.0f;
  if (channels_enabled_.load(std::memory_order_relaxed)) {
    for (const BlockId id : exec_order_) {
      const BlockState& state = *block_states_.at(id);
      if (state.channels && state.tails->phase == TailMix::Switch::kCrossfade) {
        switch_load_ += state.tails->extra_load;
      }
    }
  }
  const bool switching_channels = switch_load_ > 0.0f;
  PrepareSynthMidi(num_frames);
  if (!has_looper_.load(std::memory_order_relaxed)) DrainLooperCommands(nullptr);
  for (size_t bi = 0; bi < exec_order_.size(); ++bi) {
    const BlockId id = exec_order_[bi];
    BlockState& state = *block_states_.at(id);
    if (static_cast<int>(state.output_l.size()) < num_frames) continue;  // not yet Reset - stay silent
    if (state.channels) {
      TakeChannel(state, scene, num_frames);
      state.tails->heard.store(state.lane, std::memory_order_relaxed);
      state.tails->heard_from.store(state.tails->from_lane, std::memory_order_relaxed);
    } else {
      TakeScene(state, scene);
    }
    const bool switching = state.channels && state.tails->phase != TailMix::Switch::kNone;
    state.glide_frames_left = std::max(0, state.glide_frames_left - num_frames);

    const int ports = static_cast<int>(state.input_l.size());
    for (int p = 0; p < ports; ++p) {
      std::fill_n(state.input_l[static_cast<size_t>(p)].begin(), num_frames, 0.0f);
      std::fill_n(state.input_r[static_cast<size_t>(p)].begin(), num_frames, 0.0f);
    }

    const float inv_sr = 1.0f / static_cast<float>(sample_rate_);
    bool stereo_in = false;
    uint32_t wired_ports = 0;
    for (const RoutingEdge& edge : incoming_[bi]) {
      BlockState* source = nullptr;
      const float* src_l = nullptr;
      const float* src_r = nullptr;
      if (edge.from == kInRailId) {
        const int in_port = std::clamp(edge.from_port, 0, graph::kMaxRailInputs - 1);
        src_l = rail_in_l_[static_cast<size_t>(in_port)].data();
        src_r = rail_in_r_[static_cast<size_t>(in_port)].data();
      } else {
        source = FindBlock(edge.from);
        if (!source || static_cast<int>(source->output_l.size()) < num_frames) continue;
        src_l = source->output_l.data();
        src_r = source->output_r.data();
        // A key is only listened to.
        const bool key = edge.to_port == kKeyPort && graph::HasKeyInput(state.kind);
        stereo_in |= source->stereo_out && !key;
      }
      const int port = std::clamp(edge.to_port, 0, ports - 1);
      wired_ports |= 1u << port;
      if (edge.line >= 0) {
        // Delay compensation (#566): hold this path back to meet the
        // block's slowest input (a hardware Return's round trip).
        EdgeDelayLine& line = edge_lines_[static_cast<size_t>(edge.line)];
        const size_t cap = line.l.size();
        const size_t delay = static_cast<size_t>(edge.delay);
        for (int i = 0; i < num_frames; ++i) {
          line.l[line.pos] = src_l[i];
          line.r[line.pos] = src_r[i];
          const size_t read = (line.pos + cap - delay) % cap;
          state.input_l[static_cast<size_t>(port)][static_cast<size_t>(i)] += line.l[read];
          state.input_r[static_cast<size_t>(port)][static_cast<size_t>(i)] += line.r[read];
          line.pos = line.pos + 1 == cap ? 0 : line.pos + 1;
        }
      } else {
        for (int i = 0; i < num_frames; ++i) {
          state.input_l[static_cast<size_t>(port)][static_cast<size_t>(i)] += src_l[i];
          state.input_r[static_cast<size_t>(port)][static_cast<size_t>(i)] += src_r[i];
        }
      }
    }

    // A Return reading the interface (#566): the hardware input arrives at
    // its (otherwise cable-less) input jack. It is not linked to any Send in
    // the graph - whatever the interface delivers this buffer is what the
    // outboard gear sent back from earlier buffers.
    if (hw_in_channels > 0 && !pinging && graph::IsReturnKind(state.kind)) {
      int left = 0;
      int right = 0;
      if (DecodeRelayHardware(state.relay_hw.load(std::memory_order_relaxed), left, right)) {
        const float* src_l = left < hw_in_channels ? hardware.in[left] : nullptr;
        const float* src_r = right < hw_in_channels ? hardware.in[right] : nullptr;
        for (int i = 0; i < num_frames; ++i) {
          state.input_l[0][static_cast<size_t>(i)] += src_l ? src_l[i] : 0.0f;
          state.input_r[0][static_cast<size_t>(i)] += src_r ? src_r[i] : 0.0f;
        }
        stereo_in |= left != right;
      }
    }

    // The mixer's IN meter reads what arrives at it: the plain sum of its
    // jacks, before the strips and the Output level reshape it below.
    // Measured after it would match OUT exactly, the mixer having no DSP
    // after the mix.
    float mixer_in_peak = -1.0f;
    if (state.kind == graph::BlockKind::kMixer) {
      mixer_in_peak = 0.0f;
      for (int i = 0; i < num_frames; ++i) {
        float sum_l = 0.0f;
        float sum_r = 0.0f;
        for (int p = 0; p < ports; ++p) {
          sum_l += state.input_l[static_cast<size_t>(p)][static_cast<size_t>(i)];
          sum_r += state.input_r[static_cast<size_t>(p)][static_cast<size_t>(i)];
        }
        mixer_in_peak = std::max({mixer_in_peak, std::fabs(sum_l), std::fabs(sum_r)});
      }
    }

    if (state.kind == graph::BlockKind::kMixer) {
      // Per-input level, pan and polarity, applied to each independent input jack
      // before they're summed into port 0. All three are ramped per-sample (issue
      // #122) so automating a mixer control is zipper-free; the polarity gain eases
      // +1..-1 through zero, so flipping it mid-note doesn't click (#644).
      //
      // Pan is equal-power with unity at centre. Moving off centre also folds the
      // far channel into the near one, in StereoPanner's proportions, so a stereo
      // source moves over instead of losing a side. The near side's two shares add
      // up to the plain equal-power gain: identical channels sound as they would
      // without the fold.
      struct Gains {
        float left;
        float right;
        float right_to_left;
        float left_to_right;
      };
      const auto gains_of = [](double level, double pan, double invert) -> Gains {
        constexpr float kPanScale = 1.41421356f;  // sqrt(2) - normalises the equal-power law to unity at pan=0
        const float a = static_cast<float>((pan + 1.0) * 0.78539816);  // (pan+1) * pi/4
        // Smoothstep over the linear ramp: no corner where the flip starts or ends.
        const double polarity = 1.0 - 2.0 * invert * invert * (3.0 - 2.0 * invert);
        const float g = static_cast<float>(level * polarity) * kPanScale;
        Gains out{g * std::cos(a), g * std::sin(a), 0.0f, 0.0f};
        if (pan != 0.0) {
          const float fold = std::fabs(std::cos(2.0f * a));  // 0 at centre, 1 hard over
          float& near_gain = pan < 0.0 ? out.left : out.right;
          float& folded = pan < 0.0 ? out.right_to_left : out.left_to_right;
          folded = near_gain * fold / (1.0f + fold);
          near_gain -= folded;
        }
        return out;
      };
      const auto apply = [](const Gains& g, float& l, float& r) {
        const float in_l = l;
        l = in_l * g.left + r * g.right_to_left;
        r = r * g.right + in_l * g.left_to_right;
      };
      const auto switched_on = [&](int index) {
        return state.values()[static_cast<size_t>(index)].load(std::memory_order_relaxed) >= 0.5f;
      };
      // A solo on an input with no cable is ignored: it would only silence the rest.
      bool any_solo = false;
      for (int p = 0; p < ports; ++p) {
        any_solo |= (wired_ports >> p & 1u) != 0 && switched_on(kMixerSoloBase + p);
      }
      const auto measure = [&](int p) {
        const float* const l = state.input_l[static_cast<size_t>(p)].data();
        const float* const r = state.input_r[static_cast<size_t>(p)].data();
        float peak = 0.0f;
        for (int i = 0; i < num_frames; ++i) peak = std::max({peak, std::fabs(l[i]), std::fabs(r[i])});
        state.strip_meter[static_cast<size_t>(p)].Add(peak, num_frames, meter_window);
      };
      for (int p = 0; p < ports; ++p) {
        const size_t level_i = static_cast<size_t>(p * kMixerParamsPerInput);
        const size_t pan_i = level_i + 1;
        const size_t invert_i = static_cast<size_t>(kMixerInvertBase + p);
        double& level = state.lane->smoothed[level_i];
        double& pan = state.lane->smoothed[pan_i];
        double& invert = state.lane->smoothed[invert_i];
        // The mute slot ramps the audible outcome of mute and solo together, 1 being
        // silent. Mute wins over the same input's solo.
        const size_t silent_i = static_cast<size_t>(kMixerMuteBase + p);
        double& silent = state.lane->smoothed[silent_i];
        const float target_silent =
            switched_on(kMixerMuteBase + p) || (any_solo && !switched_on(kMixerSoloBase + p))
                ? 1.0f
                : 0.0f;
        const float target_level = state.values()[level_i].load(std::memory_order_relaxed);
        const float target_pan = state.values()[pan_i].load(std::memory_order_relaxed);
        const float target_invert =
            state.values()[invert_i].load(std::memory_order_relaxed) >= 0.5f ? 1.0f : 0.0f;
        float* const l = state.input_l[static_cast<size_t>(p)].data();
        float* const r = state.input_r[static_cast<size_t>(p)].data();
        if (level == target_level && pan == target_pan && invert == target_invert &&
            silent == target_silent) {
          if (target_silent == 1.0f) {
            std::fill_n(l, num_frames, 0.0f);
            std::fill_n(r, num_frames, 0.0f);
            measure(p);
            continue;
          }
          // Settled: nothing to do at the defaults, else one pair of gains for
          // the whole block instead of a sin/cos and two exps per sample.
          if (target_level != 1.0f || target_pan != 0.0f || target_invert != 0.0f) {
            const Gains g = gains_of(level, pan, invert);
            for (int i = 0; i < num_frames; ++i) apply(g, l[i], r[i]);
          }
          measure(p);
          continue;
        }
        for (int i = 0; i < num_frames; ++i) {
          level = dsp::RampStep(level, target_level, state.lane->smoothing[level_i], inv_sr);
          pan = dsp::RampStep(pan, target_pan, state.lane->smoothing[pan_i], inv_sr);
          invert = dsp::RampStep(invert, target_invert, state.lane->smoothing[invert_i], inv_sr);
          silent = dsp::RampStep(silent, target_silent, state.lane->smoothing[silent_i], inv_sr);
          const double open = 1.0 - silent * silent * (3.0 - 2.0 * silent);
          apply(gains_of(level * open, pan, invert), l[i], r[i]);
        }
        measure(p);
      }
      for (int p = 1; p < ports; ++p) {
        for (int i = 0; i < num_frames; ++i) {
          state.input_l[0][static_cast<size_t>(i)] += state.input_l[static_cast<size_t>(p)][static_cast<size_t>(i)];
          state.input_r[0][static_cast<size_t>(i)] += state.input_r[static_cast<size_t>(p)][static_cast<size_t>(i)];
        }
      }
      double& out_level = state.lane->smoothed[kMixerOutLevelParam];
      const float target_out = state.values()[kMixerOutLevelParam].load(std::memory_order_relaxed);
      if (out_level != 1.0 || target_out != 1.0f) {
        for (int i = 0; i < num_frames; ++i) {
          out_level = dsp::RampStep(out_level, target_out, state.lane->smoothing[kMixerOutLevelParam], inv_sr);
          const float g = static_cast<float>(out_level);
          state.input_l[0][static_cast<size_t>(i)] *= g;
          state.input_r[0][static_cast<size_t>(i)] *= g;
        }
      }
    }

    // I/O trims stage what enters and leaves the block, so they apply on the
    // bypassed path too - the DSP is what bypass skips, not the block's
    // level staging. Trims aren't part of the param schema, so they snap,
    // except when it is a scene change that moves them.
    // Two channels on their way from one to the other each have their own (#727).
    // Between two that share a model the trims move with the knobs.
    const int trim_frames = std::max(glide_frames, state.lane->ramp_left);
    if (!switching) state.in_gain.Aim(state.InputTrim(), state.scene_changed, trim_frames);
    if (!switching && !state.in_gain.Unity()) {
      for (int i = 0; i < num_frames; ++i) {
        const float in_trim = state.in_gain.Next();
        state.input_l[0][static_cast<size_t>(i)] *= in_trim;
        state.input_r[0][static_cast<size_t>(i)] *= in_trim;
      }
    }

    // Post-input-trim peak: what the DSP (or the bypass copy below) actually
    // receives, so the Input knob moves this meter and the Output knob moves
    // the output one - each trim owns its meter. A mixer's is its raw input
    // sum (measured above, before the mix) times the input trim.
    const float unapplied_trim = switching ? std::fabs(state.InputTrim()) : 1.0f;
    if (mixer_in_peak >= 0.0f) {
      state.input_meter.Add(
          mixer_in_peak * std::fabs(state.InputTrim()), num_frames,
          meter_window);
    } else {
      float in_peak = 0.0f;
      for (int i = 0; i < num_frames; ++i) {
        in_peak = std::max({in_peak, std::fabs(state.input_l[0][static_cast<size_t>(i)]),
                            std::fabs(state.input_r[0][static_cast<size_t>(i)])});
      }
      state.input_meter.Add(in_peak * unapplied_trim, num_frames, meter_window);
    }
    const bool tap = state.tap_enabled.load(std::memory_order_relaxed);
    const uint32_t tap_start = state.tap_pos.load(std::memory_order_relaxed);
    if (tap) {
      for (int i = 0; i < num_frames; ++i) {
        state.tap_in[(tap_start + static_cast<uint32_t>(i)) & (kBlockTapSize - 1)] =
            0.5f * unapplied_trim *
            (state.input_l[0][static_cast<size_t>(i)] + state.input_r[0][static_cast<size_t>(i)]);
      }
    }

    bool bypassed =
        state.channels ? state.channel_bypassed : state.playing->bypassed.load(std::memory_order_relaxed);
#if OPENAXE_BLOCK_LOOPER_COMPILED
    // A bypassed Looper is only muted: it runs on, to come back in time.
    dsp::Looper* const looper = std::get_if<dsp::Looper>(&state.lane->dsp);
    if (looper) {
      looper->SetMuted(bypassed);
      looper->SetStereoInput(stereo_in);
      looper->SetClock(bar_clock_.load(std::memory_order_relaxed));
      DrainLooperCommands(looper);
      ServeLoopRequest(*looper, num_frames);
      bypassed = false;
    }
#endif
    if (!state.channel_dry_l.empty()) DelayBypassed(state, switching ? state.InputTrim() : 1.0f, num_frames);
    const bool ring_out = SplitTailBypass(state, bypassed, num_frames);
    const bool fading = BeginFadeBypass(state, bypassed, num_frames);
    // Lanes of other types still ringing (#711). A block whose bypass has
    // settled is silent, so its switch needs no fade.
    bool ringing = false;
    if (bypassed && !ring_out && !fading) {
      SettleLanes(state);
    } else {
      ringing = RunRingingLanes(state, num_frames);
    }
    TailMix* const tails = state.tails.get();
    state.stereo_out = stereo_in || ringing || ((!bypassed || ring_out) && MakesStereo(state, incoming_[bi]));
    if (IsAmpFamily(state.kind)) {
      // Not once bypass has settled: the input then is the output.
      if (!bypassed || fading) FoldAmpInput(state, stereo_in, num_frames);
      if (!bypassed) state.stereo_out = false;  // the model's output is mono
    }

    // A bypassed synth would otherwise keep its notes held until it came
    // back - release them once, as the bypass starts.
    if (bypassed && !state.synth_bypass_released) {
      WithSynth(state.lane->dsp, [&](auto& synth) {
        synth.AllNotesOff(0);
        state.synth_bypass_released = true;
      });
    }
    if (bypassed && !ring_out && !fading) {
      const bool late = !state.channel_dry_l.empty();
      std::copy_n((late ? state.bypass_l : state.input_l[0]).data(), num_frames, state.output_l.data());
      std::copy_n((late ? state.bypass_r : state.input_r[0]).data(), num_frames, state.output_r.data());
    } else {
      const RunOptions options{bypassed, ring_out || fading, ringing};
      if (switching) {
        SwitchChannels(state, num_frames);
      } else if (tails && tails->from_lane) {
        CrossfadeLanes(state, num_frames, options);
      } else {
        RunLane(state, num_frames, options);
      }
    }

#if OPENAXE_BLOCK_LOOPER_COMPILED
    if (looper) PublishLooper(*looper);
#endif

    if (ringing) {
      for (int i = 0; i < num_frames; ++i) {
        state.output_l[static_cast<size_t>(i)] += tails->sum_l[static_cast<size_t>(i)];
        state.output_r[static_cast<size_t>(i)] += tails->sum_r[static_cast<size_t>(i)];
      }
      state.bypass_tail_peak = std::max(state.bypass_tail_peak, tails->peak);
    }
    if (ring_out) JoinTailBypass(state, bypassed, num_frames);
    if (fading) FadeBypass(state, bypassed, num_frames);

    // A muted relay (#566) outputs silence; its IN meter, measured above,
    // still shows what arrives.
    const bool muted =
        graph::IsRelayKind(state.kind) && state.playing->relay_muted.load(std::memory_order_relaxed);
    if (!switching) state.out_gain.Aim(muted ? 0.0f : state.OutputTrim(), state.scene_changed, trim_frames);
    if (!switching && !state.out_gain.Unity()) {
      for (int i = 0; i < num_frames; ++i) {
        const float out_trim = state.out_gain.Next();
        state.output_l[static_cast<size_t>(i)] *= out_trim;
        state.output_r[static_cast<size_t>(i)] *= out_trim;
      }
    }

    float peak = 0.0f;
    for (int i = 0; i < num_frames; ++i) {
      peak = std::max({peak, std::fabs(state.output_l[static_cast<size_t>(i)]),
                        std::fabs(state.output_r[static_cast<size_t>(i)])});
    }
    state.meter.Add(peak, num_frames, meter_window);

    // A Send driving the interface (#566): a mono channel gets the stereo
    // pair averaged down; a pair gets L/R. Several Sends on one channel sum.
    if (hw_out_channels > 0 && !pinging && graph::IsSendKind(state.kind)) {
      int left = 0;
      int right = 0;
      if (DecodeRelayHardware(state.relay_hw.load(std::memory_order_relaxed), left, right)) {
        float* dst_l = left < hw_out_channels ? hardware.out[left] : nullptr;
        float* dst_r = right < hw_out_channels ? hardware.out[right] : nullptr;
        for (int i = 0; i < num_frames; ++i) {
          const float l = state.output_l[static_cast<size_t>(i)];
          const float r = state.output_r[static_cast<size_t>(i)];
          if (left == right) {
            if (dst_l) dst_l[i] += 0.5f * (l + r);
          } else {
            if (dst_l) dst_l[i] += l;
            if (dst_r) dst_r[i] += r;
          }
        }
      }
    }
    if (tap) {
      for (int i = 0; i < num_frames; ++i) {
        state.tap_out[(tap_start + static_cast<uint32_t>(i)) & (kBlockTapSize - 1)] =
            0.5f * (state.output_l[static_cast<size_t>(i)] + state.output_r[static_cast<size_t>(i)]);
      }
      state.tap_pos.store(tap_start + static_cast<uint32_t>(num_frames), std::memory_order_release);
    }
  }

  if (pinging) RunRelayPing(hardware, hw_in_channels, hw_out_channels, num_frames);

  std::array<const float*, graph::kMaxRailOutputs> final_l{};
  std::array<const float*, graph::kMaxRailOutputs> final_r{};
  for (const RoutingEdge& edge : routing_) {
    if (edge.to != kOutRailId) continue;
    const int out_port = std::clamp(edge.to_port, 0, graph::kMaxRailOutputs - 1);
    if (edge.from == kInRailId) {
      const int in_port = std::clamp(edge.from_port, 0, graph::kMaxRailInputs - 1);
      final_l[static_cast<size_t>(out_port)] = rail_in_l_[static_cast<size_t>(in_port)].data();
      final_r[static_cast<size_t>(out_port)] = rail_in_r_[static_cast<size_t>(in_port)].data();
    } else if (const BlockState* source = FindBlock(edge.from);
               source && static_cast<int>(source->output_l.size()) >= num_frames) {
      final_l[static_cast<size_t>(out_port)] = source->output_l.data();
      final_r[static_cast<size_t>(out_port)] = source->output_r.data();
    }
  }

  // Line the outputs up (#723).
  if (hw_out_channels > 0) interface_outputs_.store(hw_out_channels, std::memory_order_relaxed);
  const auto waits = PortWaits();
  for (size_t p = 0; p < waits.size(); ++p) {
    DelayPort(static_cast<int>(p), waits[p], final_l[p], final_r[p], num_frames, glide_frames);
    if (blocks_dc) BlockDc(static_cast<int>(p), final_l[p], final_r[p], num_frames);
  }

  // The scene's own output level (#711), the same on every output port.
  scene_glide_.Aim(scene_levels_[static_cast<size_t>(scene)].load(std::memory_order_relaxed), true,
                   glide_frames);
  const float* scene_gain = nullptr;  // null = unity
  if (!scene_glide_.Unity()) {
    for (int i = 0; i < num_frames; ++i) scene_gain_[static_cast<size_t>(i)] = scene_glide_.Next();
    scene_gain = scene_gain_.data();
  }

  const bool silent = master_muted_.load(std::memory_order_relaxed) ||
                      tuner_muted_.load(std::memory_order_relaxed);
  const float master_level = master_level_.load(std::memory_order_relaxed);
  const float master_gain = silent ? 0.0f : master_level;

  if (master_tap_enabled_.load(std::memory_order_relaxed)) {
    // Pre-mute: the preset level knob still applies, the mute does not.
    const float port0_level = rail_out_cfg_[0].level.load(std::memory_order_relaxed);
    const float level = master_level * port0_level;
    const uint32_t start_pos = master_tap_pos_.load(std::memory_order_relaxed);
    for (int i = 0; i < num_frames; ++i) {
      const float l = final_l[0] ? final_l[0][i] : 0.0f;
      const float r = final_r[0] ? final_r[0][i] : 0.0f;
      master_tap_[(start_pos + static_cast<uint32_t>(i)) & (kBlockTapSize - 1)] = 0.5f * (l + r) * level * (scene_gain ? scene_gain[i] : 1.0f);
    }
    master_tap_pos_.store(start_pos + static_cast<uint32_t>(num_frames), std::memory_order_release);
  }

  const bool aux_bypass = rail_aux_hw_bypass_.load(std::memory_order_relaxed);
  for (int p = 0; p < graph::kMaxRailOutputs; ++p) {
    auto& cfg = rail_out_cfg_[static_cast<size_t>(p)];
    auto& dst_l = rail_out_l_[static_cast<size_t>(p)];
    auto& dst_r = rail_out_r_[static_cast<size_t>(p)];
    const bool port_muted = cfg.muted.load(std::memory_order_relaxed);
    const float port_level = cfg.level.load(std::memory_order_relaxed);
    const float level = port_muted ? 0.0f : master_gain * port_level;
    const float* gliding = GlidePort(cfg.glide, level, num_frames, glide_frames);
    // A latency ping owns the interface outputs, so OUT 2..4 are off them at once.
    if (pinging && p > 0) gliding = nullptr;
    const float gain = pinging && p > 0 ? 0.0f : level;
    const float* src_l = final_l[static_cast<size_t>(p)];
    const float* src_r = final_r[static_cast<size_t>(p)];

    for (int i = 0; i < num_frames; ++i) {
      const float port_gain = gliding ? gliding[i] : gain;
      const float g = scene_gain ? port_gain * scene_gain[i] : port_gain;
      const float l = (src_l ? src_l[i] : 0.0f) * g;
      const float r = (src_r ? src_r[i] : 0.0f) * g;
      dst_l[static_cast<size_t>(i)] = l;
      dst_r[static_cast<size_t>(i)] = r;
    }

    if (p == 0) {
      for (int i = 0; i < num_frames; ++i) {
        const float l = dst_l[static_cast<size_t>(i)];
        const float r = dst_r[static_cast<size_t>(i)];
        if (output_channels == 1 && output && output[0]) {
          output[0][i] = 0.5f * (l + r);
        } else if (output_channels >= 2 && output && output[0] && output[1]) {
          output[0][i] = l;
          output[1][i] = r;
        }
      }
    } else if (!aux_bypass && hw_out_channels > 0 && !pinging) {
      int left = 0;
      int right = 0;
      const int hw_code = cfg.hw_code.load(std::memory_order_relaxed);
      if (hw_code != 0 && DecodeRelayHardware(hw_code, left, right) &&
          left < hw_out_channels && right < hw_out_channels) {
        if (left == right) {
          if (hardware.out[left]) {
            for (int i = 0; i < num_frames; ++i) {
              hardware.out[left][i] += 0.5f * (dst_l[static_cast<size_t>(i)] + dst_r[static_cast<size_t>(i)]);
            }
          }
        } else {
          if (hardware.out[left]) {
            for (int i = 0; i < num_frames; ++i) hardware.out[left][i] += dst_l[static_cast<size_t>(i)];
          }
          if (hardware.out[right]) {
            for (int i = 0; i < num_frames; ++i) hardware.out[right][i] += dst_r[static_cast<size_t>(i)];
          }
        }
      }
    }
  }

  const auto elapsed = std::chrono::steady_clock::now() - start;
  const double elapsed_s = std::chrono::duration<double>(elapsed).count();
  const double budget_s = sample_rate_ > 0.0 && num_frames > 0 ? num_frames / sample_rate_ : -1.0;
  // The load without any second channel, which TakeChannel adds to.
  if (budget_s > 0.0 && !switching_channels) Follow(steady_load_, elapsed_s, num_frames);
  cpu_load_.store(budget_s > 0.0 ? static_cast<float>(elapsed_s / budget_s) : 0.0f,
                   std::memory_order_relaxed);
}

// ── Params ──────────────────────────────────────────────────────────────

std::optional<graph::BlockKind> AudioEngine::KindOf(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state ? std::optional(state->kind) : std::nullopt;
}

// How many params the block currently exposes. "Currently" matters for the amp
// family: loading a slimmable model adds the slim-size param, so this can grow
// (see LoadNamModel). 0 for unknown blocks and for the kinds with no DSP.
// Atomic read (issue #211): this changes under Tier-2 writes on the control
// thread, which may run concurrently with this caller on another thread.
int AudioEngine::ParamCount(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state ? state->Edit().lane.param_count.load(std::memory_order_relaxed) : 0;
}

// Name/symbol/range/unit for one param, or nullopt for an unknown block, an
// out-of-range index, or a block with no DSP. The descriptor's strings are
// static storage owned by the DSP wrappers, so they outlive any caller - which
// is what lets them cross the extern "C" boundary as bare const char*.
//
// Reads the live DspVariant (ParamInfoOf), so like every variant read it must
// not race a Tier-2 emplace. On the desktop this is only ever called from the
// control thread (the bridge resolves param keys inside Call()), which is
// serialized against the Tier-2 writes; on the web it runs on the same thread
// as everything else. SetReverbControl no longer uses this for that reason.
std::optional<ParamDescriptor> AudioEngine::ParamInfo(BlockId id, int index) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || index < 0 || index >= state->Edit().lane.param_count.load(std::memory_order_relaxed)) {
    return std::nullopt;
  }
  return ParamInfoOf(*state, index);
}

// The shared std::visit over a block's live DSP for a valid index.
std::optional<ParamDescriptor> AudioEngine::ParamInfoOf(const BlockState& state, int index) {
  return ParamInfoOf(state, state.Edit().lane, index);
}

std::optional<ParamDescriptor> AudioEngine::ParamInfoOf(const BlockState& state, const Lane& lane,
                                                        int index) {
  // Engine-level mix (issue #263).
  if (NeedsEngineMix(state.kind) && index == EngineMixIndexFor(state.kind)) {
    return kEngineMixDescriptor;
  }
  if (NeedsEngineLevel(state.kind) && index == EngineLevelIndexFor(state.kind)) {
    return kEngineLevelDescriptor;
  }
  // By kind where that is enough: RetireLanes may be emptying the lane of a block with
  // channels right now, so its `dsp` must not be read.
  if (IsAmpFamily(state.kind)) {
    // Approximate/normalized ranges - NamAmp's own calibration units
    // are dBu/x, not a fixed hardware surface with published bounds.
    // Generated from packages/core/param_schema.json (issue #51) - run
    // scripts/gen-param-schema.mjs after editing the schema.
    static constexpr ParamDescriptor kAmpParams[kAmpParamCount] = {
#include "dsp/generated/engine_amp_params.inc"
    };
    return kAmpParams[index];
  }
  if (state.kind == graph::BlockKind::kCab) {
    static constexpr ParamDescriptor kCabParams[kCabParamCount] = {
#include "dsp/generated/engine_cab_params.inc"
    };
    return kCabParams[index];
  }
  if (state.kind == graph::BlockKind::kMixer) {
    static constexpr ParamDescriptor kMixerParams[kMixerParamCount] = {
#include "dsp/generated/engine_mixer_params.inc"
    };
    return kMixerParams[index];
  }
  return std::visit(
      [&](const auto& d) -> std::optional<ParamDescriptor> {
        using T = std::decay_t<decltype(d)>;
        if constexpr (std::is_same_v<T, dsp::NamAmp> || std::is_same_v<T, std::monostate>) {
          return std::nullopt;
        } else {
          const auto& info = T::GetParamInfo(index);
          return ParamDescriptor{info.name, info.symbol, info.min_value, info.max_value, info.unit};
        }
      },
      lane.dsp);
}

// Read one param from the atomic mirror (not from the DSP object, which may
// have transformed it). Real-time safe, callable from any thread.
float AudioEngine::GetParam(BlockId id, int index) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state) return 0.0f;
  const auto view = state->Edit();
  if (index < 0 || index >= view.lane.param_count.load(std::memory_order_relaxed)) return 0.0f;
  return view.values[static_cast<size_t>(index)].load(std::memory_order_relaxed);
}

// Write one param into the atomic mirror; Process() applies it to the DSP on
// the next buffer. Real-time safe and callable from any thread - with one
// documented exception, the amp's slim size, which reallocates inside NAMCore
// and is therefore applied here, synchronously, instead of on the audio thread.
// (That one call is Tier 2: it must not be made concurrently with Process; the
// desktop bridge routes it through its suspend handshake - see issue #211.)
//
// The bounds check reads param_count atomically so it can't tear against the
// control thread's model/algorithm swaps (issue #211). Out-of-range indices
// and unknown blocks are silently ignored: param tables change shape when a
// model loads or a reverb algorithm switches, so a UI can legitimately be one
// message behind.
void AudioEngine::SetParam(BlockId id, int index, float value) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state) return;
  const auto view = state->Edit();
  if (index < 0 || index >= view.lane.param_count.load(std::memory_order_relaxed)) return;
#if OPENAXE_BLOCK_DELAY_COMPILED
  // With scenes a delay's models are separate types (#711): move to the model if
  // one of the scenes has it ready. SetBlockType is what prepares a new one.
  if (state->kind == graph::BlockKind::kDelay && index == kDelayModelParam &&
      scenes_enabled_.load(std::memory_order_acquire)) {
    const int model = std::clamp(static_cast<int>(std::lround(value)), 0, kDelayModelCount - 1);
    if (state->lanes[LaneIndex(model)].load(std::memory_order_acquire)) SelectType(*state, model);
    return;
  }
#endif
  if (state->channels && IsAmpFamily(state->kind) && index == kAmpSlimSizeParam &&
      value != view.values[kAmpSlimSizeParam].load(std::memory_order_relaxed)) {
    SplitVoice(*state);  // another channel may share this model at its own size
    // `view` may name the lane this channel has just left.
    SetSlimSize(*state, value);
    return;
  }
  view.values[static_cast<size_t>(index)].store(value, std::memory_order_relaxed);

  if (IsAmpFamily(state->kind)) {
    // Calibration and slim size describe the loaded model, which the scenes share.
    if (index <= kAmpSlimSizeParam && !state->channels) {
      for (SceneSettings* scene : state->scenes) {
        scene->values[0][static_cast<size_t>(index)].store(value, std::memory_order_relaxed);
      }
    }
    if (index == kAmpInputLevelParam) {
      view.model.input_level_active.store(true, std::memory_order_relaxed);
    } else if (index == kAmpOutputLevelParam) {
      view.model.output_level_active.store(true, std::memory_order_relaxed);
    } else if (index == kAmpSlimSizeParam) {
      // Tier 2 - matches NamAmp::SetSlimSize's own contract: NAMCore may
      // reallocate, so the caller must not run this concurrently with
      // Process() (the desktop bridge's suspend handshake covers it). The
      // std::get_if here is a read of the variant's active alternative, which
      // for amp-family blocks is always NamAmp and never reconstructed, so
      // the read itself is safe.
      SetSlimSize(*state, value);
    }
  }
}

// ── NAM model management ───────────────────────────────────────────────

// Load a .nam capture into an amp-family block and re-arm it at the engine's
// current rate/block size. Returns an error code on failure (kFileNotFound also
// covers "no such block" and "block isn't an amp kind" - the caller can't act
// differently on those anyway), std::nullopt on success.
//
// The model's own calibration and slim-size surface become the block's params
// here, which is why param_count can grow after a load. Not real-time safe:
// file IO plus allocation inside NAMCore, so the caller suspends audio first.
std::optional<dsp::NamLoadError> AudioEngine::LoadNamModel(BlockId id, const std::string& file_path) {
  BlockState* state = FindBlock(id);
  if (!state) return dsp::NamLoadError::kFileNotFound;
  auto* amp = std::get_if<dsp::NamAmp>(&state->Edit().lane.dsp);
  if (!amp) return dsp::NamLoadError::kFileNotFound;

  // Issue #69's ceiling, enforced in-core: an oversized user file or non-regular
  // file (e.g. /dev/zero, FIFO) is rejected before NamAmp reads it, whatever
  // front end let it through.
  std::error_code size_error;
  if (!std::filesystem::is_regular_file(file_path, size_error) || size_error) {
    return dsp::NamLoadError::kFileNotFound;
  }
  const auto file_size = std::filesystem::file_size(file_path, size_error);
  if (size_error) return dsp::NamLoadError::kFileNotFound;
  if (file_size > kMaxModelBytes) return dsp::NamLoadError::kInvalidFormat;

  // Record where this capture came from (serialization's relink field).
  return LoadModelInto(*state, file_path, [&](dsp::NamAmp& into) { return into.LoadModel(file_path); });
}

// Same, from the model's JSON content rather than a path. Identical contract to
// LoadNamModel - including not being real-time safe, since NAMCore parses and
// allocates either way.
std::optional<dsp::NamLoadError> AudioEngine::LoadNamModelJson(BlockId id,
                                                               const std::string& json_text) {
  BlockState* state = FindBlock(id);
  if (!state) return dsp::NamLoadError::kFileNotFound;
  auto* amp = std::get_if<dsp::NamAmp>(&state->Edit().lane.dsp);
  if (!amp) return dsp::NamLoadError::kFileNotFound;

  // Same in-core ceiling as the path form; this is also the entry point the
  // state loader feeds embedded payloads through (#120 - untrusted bytes).
  if (json_text.size() > kMaxModelBytes) return dsp::NamLoadError::kInvalidFormat;

  // No path or display name travels with raw JSON.
  return LoadModelInto(*state, {}, [&](dsp::NamAmp& into) { return into.LoadModelFromJson(json_text); });
}

// Load into the block, or into the channel being edited. A failed load leaves
// everything as it was, including which model a copied channel shares.
template <typename Load>
std::optional<dsp::NamLoadError> AudioEngine::LoadModelInto(BlockState& state, const std::string& path,
                                                           Load&& load) {
  const auto view = state.Edit();
  if (const int slot = FreeVoiceFor(state, view.type); slot >= 0) {
    auto lane = NewVoice(view.lane);
    if (auto err = load(std::get<dsp::NamAmp>(lane->dsp))) return err;
    state.Install(LaneIndex(slot), std::move(lane));
    view.model.voice.store(slot, std::memory_order_release);
  } else if (auto err = load(std::get<dsp::NamAmp>(view.lane.dsp))) {
    return err;
  }
  // Forget any name the previous asset had rather than mislabelling the new one.
  view.model.asset_path = path;
  view.model.asset_name.clear();
  AdoptLoadedModel(state, std::get<dsp::NamAmp>(state.Edit().lane.dsp));
  return std::nullopt;
}

// Re-arm a block around its newly loaded model: prepare the DSP at the engine's
// current rate/block size, seed the calibration params from the model's own
// metadata, and grow the param surface if the capture is slimmable. Shared by
// both load paths so a model loaded from JSON behaves exactly like one loaded
// from a file.
void AudioEngine::AdoptLoadedModel(BlockState& state, dsp::NamAmp& amp) {
  if (max_block_size_ > 0) amp.Reset(sample_rate_, max_block_size_);

  SeedModelParams(state, amp);
  // Re-seed the smoothing policy (unchanged for amp) and the live ramp state so
  // the freshly-loaded calibration eases in rather than from a stale value.
  SeedSmoothing(state);
  if (state.channels) {
    state.Edit().lane.cost = -1.0f;
    ShareVoice(state);
    PrepareChannelLanes(state);
  } else if (max_block_size_ > 0) {
    AlignModels(state);
  }
  RecomputeRouting();  // its latency may have changed
}

// The params that describe the model, from its own metadata. Without a model, unset.
void AudioEngine::SeedModelParams(BlockState& state, const dsp::NamAmp& amp) {
  const auto& info = amp.ModelInfo();
  const auto view = state.Edit();
  view.model.input_level_active.store(info.has_input_level, std::memory_order_relaxed);
  view.model.output_level_active.store(info.has_output_level, std::memory_order_relaxed);
  state.Edit().values[kAmpInputLevelParam].store(
      info.has_input_level ? static_cast<float>(info.input_level_dbu) : 0.0f, std::memory_order_relaxed);
  state.Edit().values[kAmpOutputLevelParam].store(
      info.has_output_level ? static_cast<float>(info.output_level_dbu) : 0.0f,
      std::memory_order_relaxed);
  if (info.is_slimmable) {
    state.Edit().values[kAmpSlimSizeParam].store(static_cast<float>(amp.SlimSize()), std::memory_order_relaxed);
  }
  for (const int i : {kAmpInputLevelParam, kAmpOutputLevelParam, kAmpSlimSizeParam}) {
    if (state.channels) break;  // they stay with the channel
    const float value = state.Edit().values[static_cast<size_t>(i)].load(std::memory_order_relaxed);
    for (SceneSettings* scene : state.scenes) {
      scene->values[0][static_cast<size_t>(i)].store(value, std::memory_order_relaxed);
    }
  }
}

// Drop the block's model; it becomes a passthrough and its param surface
// shrinks back to the two calibration slots. Frees - not real-time safe.
void AudioEngine::UnloadNamModel(BlockId id) {
  BlockState* state = FindBlock(id);
  if (!state) return;
  auto* amp = std::get_if<dsp::NamAmp>(&state->Edit().lane.dsp);
  if (!amp) return;
  ChannelSettings& model = state->Edit().model;
  if (!GiveOwnVoice(*state)) amp->UnloadModel();
  model.input_level_active.store(false, std::memory_order_relaxed);
  model.output_level_active.store(false, std::memory_order_relaxed);
  model.asset_name.clear();
  model.asset_path.clear();
  if (state->channels) {
    PrepareChannelLanes(*state);
  } else if (max_block_size_ > 0) {
    AlignModels(*state);
  }
  RecomputeRouting();
}

// Whether an amp-family block currently has a capture loaded. False for every
// other kind and for unknown ids. Control-thread only (unlocked lookup).
bool AudioEngine::BlockHasModel(BlockId id) const {
  const BlockState* state = FindBlock(id);
  if (!state) return false;
  const auto* amp = std::get_if<dsp::NamAmp>(&state->Edit().lane.dsp);
  return amp && amp->HasModel();
}

// Metadata of the block's loaded capture, or nullopt when there is none. A copy
// rather than a reference: the next load replaces it, and the ABI layer hands
// the values out one by one anyway.
std::optional<dsp::NamModelInfo> AudioEngine::BlockModelInfo(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state) return std::nullopt;
  const auto* amp = std::get_if<dsp::NamAmp>(&state->Edit().lane.dsp);
  if (!amp || !amp->HasModel()) return std::nullopt;
  return amp->ModelInfo();
}

// ── Cab impulse responses ──────────────────────────────────────────────
namespace {

// Cab IRs ship at wildly different levels - commercial IRs are commonly
// peak-normalized near 0 dBFS, which still carries ~+20 dB of broadband
// convolution gain into whatever feeds the cab (issue #365: input wired
// straight to a cab block clips with the input trim at unity). Installing
// them verbatim therefore makes the block's loudness a property of the IR
// file rather than the rig.
//
// Level the installed IR to unit energy (sum of squares == 1), which is
// unity gain for broadband signals, attenuate-only so a quiet IR never gets
// louder than its file: silent IRs install untouched (scale would divide by
// zero), and IRs already at or below unit energy are left alone. Tonal
// signals sitting exactly on a resonance can still exceed unity -
// convolution gain is frequency-dependent, no scalar fixes that - but the
// broadband case that clips real rigs is gone. Runs on the control thread at
// load time, never on the audio thread.
void NormalizeIrLevel(std::vector<float>& samples) {
  double energy_squared = 0.0;
  for (float sample : samples) energy_squared += static_cast<double>(sample) * sample;
  if (!(energy_squared > 1.0)) return;  // silent, quiet, or NaN: install verbatim
  const float scale = static_cast<float>(1.0 / std::sqrt(energy_squared));
  for (float& sample : samples) sample *= scale;
}

// Copy an IR, cut to kMaxIrSeconds at `rate`. A cut one ends in a fade, so a tail
// that was still ringing doesn't stop with a click.
std::vector<float> CopyIrWithinLimit(const float* samples, size_t length, double rate) {
  constexpr double kFadeSeconds = 0.05;
  if (!(rate > 0.0)) rate = 48000.0;  // an engine not given a rate yet
  const auto limit = static_cast<size_t>(kMaxIrSeconds * rate);
  if (length <= limit) return std::vector<float>(samples, samples + length);
  std::vector<float> cut(samples, samples + limit);
  const auto fade = static_cast<size_t>(kFadeSeconds * rate);
  for (size_t i = 0; i < fade; ++i) {
    cut[limit - 1 - i] *= static_cast<float>(i) / static_cast<float>(fade);
  }
  return cut;
}

}  // namespace

// Install one IR on both of a cab block's channels. The two convolvers share the
// same IR data but keep independent tails, since the channels carry different
// audio. Not real-time safe (allocates and transforms); the caller suspends
// audio, as with model loading.
//
// Raw samples carry no file bytes, so a 32-bit-float WAV is synthesized at the
// engine's rate and kept as the block's retained IR source (#120) -
// serialization embeds it, and DecodeWav hands the exact samples back.
void AudioEngine::LoadIr(BlockId id, const float* samples, int length) {
  BlockState* state = FindBlock(id);
  if (!state || state->kind != graph::BlockKind::kCab) return;
  std::vector<float> source;
  std::vector<float> leveled;
  if (samples != nullptr && length > 0) {
    // Level what the convolvers hear; the retained source below stays the
    // caller's samples (cut to the length limit) so save/restore re-runs this
    // same pipeline.
    source = CopyIrWithinLimit(samples, static_cast<size_t>(length), sample_rate_);
    leveled = source;
    NormalizeIrLevel(leveled);
  }
  // Clearing with no samples forgets the retained source along with the IR.
  InstallIr(*state, leveled, source.empty() ? std::vector<uint8_t>() : dsp::EncodeWavF32(source, sample_rate_));
}

// Put an IR, already leveled and at the engine's rate, into the block or into the
// channel being edited; an empty one unloads. Tier 2.
void AudioEngine::InstallIr(BlockState& state, const std::vector<float>& samples,
                            std::vector<uint8_t> source_wav) {
  GiveOwnVoice(state);
  const auto view = state.Edit();
  for (auto& conv : view.lane.cab->ir) {
    conv.SetImpulseResponse(samples.data(), static_cast<int>(samples.size()));
  }
  view.lane.cab->source_wav = std::move(source_wav);
  view.model.asset_name.clear();
  view.model.asset_path.clear();
  if (!state.channels) return;
  view.lane.cost = -1.0f;
  ShareVoice(state);
  PrepareChannelLanes(state);
}

// Decode a WAV file, match it to the engine's sample rate, and install it. The
// decode and the resample both happen here rather than in each front end so a
// 44.1kHz cab IR in a 48kHz session sounds the same everywhere. The original
// bytes are retained verbatim as the block's IR source (#120): restoration
// re-runs this exact pipeline from them.
int AudioEngine::LoadIrWav(BlockId id, const uint8_t* bytes, size_t size) {
  BlockState* state = FindBlock(id);
  if (!state || state->kind != graph::BlockKind::kCab) return 0;
  // Issue #69's ceiling, enforced in-core (#120 loads embedded payloads here).
  if (size > kMaxIrBytes) return 0;

  const auto decoded = dsp::DecodeWav(bytes, size);
  if (!decoded || decoded->samples.empty()) return 0;

  // Cut before resampling, so the limit also bounds the resampler's output.
  const std::vector<float> source =
      CopyIrWithinLimit(decoded->samples.data(), decoded->samples.size(), decoded->sample_rate);
  std::vector<float> samples =
      sample_rate_ > 0.0 ? dsp::ResampleMono(source, decoded->sample_rate, sample_rate_) : source;

  // Same leveling as LoadIr (issue #365); the retained bytes below stay the
  // original file so restore re-runs this exact pipeline from them.
  NormalizeIrLevel(samples);
  if (samples.empty()) return 0;

  InstallIr(*state, samples, std::vector<uint8_t>(bytes, bytes + size));
  return static_cast<int>(samples.size());
}

// Drop the IR; the block goes back to passing audio through. The retained
// source and its metadata go with it.
void AudioEngine::UnloadIr(BlockId id) {
  BlockState* state = FindBlock(id);
  if (!state || state->kind != graph::BlockKind::kCab) return;
  InstallIr(*state, {}, {});
}

// Length of the installed IR in samples, 0 when there is none.
int AudioEngine::IrLength(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || state->kind != graph::BlockKind::kCab) return 0;
  return state->Edit().lane.cab->ir[0].ImpulseResponseLength();
}

// ── Asset-source retention (issue #120) ────────────────────────────────

// Copy out an amp-family block's retained model source plus its recorded
// name/path. Nullopt for unknown ids, non-amp kinds, and blocks with no model.
std::optional<ModelAssetSource> AudioEngine::BlockModelAsset(BlockId id) const {
  const BlockState* state = FindBlock(id);
  if (!state) return std::nullopt;
  const auto view = state->Edit();
  return ModelAssetOf(view.lane, view.model);
}

// Same for a cab block's retained WAV bytes. Nullopt unless the block is a cab
// with an IR installed (LoadIr synthesizes bytes for raw-sample installs, so
// every loaded IR has them).
std::optional<IrAssetSource> AudioEngine::BlockIrAsset(BlockId id) const {
  const BlockState* state = FindBlock(id);
  if (!state) return std::nullopt;
  const auto view = state->Edit();
  return IrAssetOf(view.lane, view.model);
}

std::optional<ModelAssetSource> AudioEngine::ModelAssetOf(const Lane& lane, const ChannelSettings& settings) {
  const auto* amp = std::get_if<dsp::NamAmp>(&lane.dsp);
  if (!amp || !amp->HasModel()) return std::nullopt;
  return ModelAssetSource{amp->SourceJson(), settings.asset_name, settings.asset_path};
}

std::optional<IrAssetSource> AudioEngine::IrAssetOf(const Lane& lane, const ChannelSettings& settings) {
  if (!lane.cab || lane.cab->source_wav.empty()) return std::nullopt;
  return IrAssetSource{lane.cab->source_wav, settings.asset_name, settings.asset_path};
}

// Record display name / source path alongside the current asset - the state
// loader's bookkeeping so re-serializing a restored rig reproduces the
// document byte for byte (#120). No-ops for unknown/wrong-kind blocks.
void AudioEngine::SetModelSourceInfo(BlockId id, const std::string& name,
                                     const std::string& path) {
  BlockState* state = FindBlock(id);
  if (!state || !IsAmpFamily(state->kind)) return;
  ChannelSettings& model = state->Edit().model;
  model.asset_name = name;
  model.asset_path = path;
}

void AudioEngine::SetIrSourceInfo(BlockId id, const std::string& name, const std::string& path) {
  BlockState* state = FindBlock(id);
  if (!state || state->kind != graph::BlockKind::kCab) return;
  ChannelSettings& ir = state->Edit().model;
  ir.asset_name = name;
  ir.asset_path = path;
}

// ── Automation slots (issue #121) ──────────────────────────────────────

namespace {

// Normalized 0..1 <-> native range. Degenerate ranges (max <= min - a pinned
// param) normalize to 0 and denormalize to min: the entry stays addressable
// but moves nothing.
float NormalizeTo(float value, float min, float max) {
  if (!(max > min)) return 0.0f;
  return std::clamp((value - min) / (max - min), 0.0f, 1.0f);
}

float DenormalizeFrom(float normalized, float min, float max) {
  if (!(max > min)) return min;
  return min + (max - min) * normalized;
}

// Whether `slot` names one of the bindable block slots (slot 0 is the master
// bus and plays by its own rules everywhere below).
bool IsBlockSlot(int slot) { return slot >= 1 && slot < kAutomationSlotCount; }

}  // namespace

bool AudioEngine::BindAutomationSlot(int slot, BlockId block) {
  if (!IsBlockSlot(slot)) return false;
  BlockState* state = FindBlock(block);
  if (!state) return false;

  auto& s = automation_slots_[slot];
  s.bound = true;
  s.block = block;
  s.type = state->Edit().type;
  // Carry whatever this slot had automated onto its new target through the
  // new target's own ranges. Only entries actually written through the slot
  // apply, so a first-time binding never stomps the block's existing values.
  ApplySlotMirror(s);
  return true;
}

bool AudioEngine::UnbindAutomationSlot(int slot) {
  if (!IsBlockSlot(slot)) return false;  // includes slot 0: never unbindable
  auto& s = automation_slots_[slot];
  if (!s.bound) return false;
  s.bound = false;
  s.block = -1;
  // Mirror/dirty deliberately survive: rebinding later still carries the
  // lane's position.
  return true;
}

// -3 for slot 0 says "exists, permanently something else" - distinct from
// plain "unbound" (-1) so a UI can grey the master slot out rather than offer
// it as free.
BlockId AudioEngine::AutomationSlotBlock(int slot) const {
  if (slot == kMasterAutomationSlot) return -3;
  if (!IsBlockSlot(slot)) return -2;
  const auto& s = automation_slots_[slot];
  return s.bound ? s.block : -1;
}

int AudioEngine::AutomationSlotParamCount(int slot) const {
  if (slot == kMasterAutomationSlot) return kMasterAutomationParamCount;
  if (IsBlockSlot(slot)) return kAutomationParamsPerSlot;
  return 0;
}

std::optional<ParamDescriptor> AudioEngine::AutomationParamInfo(int slot, int entry) const {
  if (entry < 0) return std::nullopt;
  if (slot == kMasterAutomationSlot) {
    if (entry >= kMasterAutomationParamCount) return std::nullopt;
    return ParamDescriptor{kMasterAutomationLabels[entry], kMasterAutomationSymbols[entry],
                          kMasterAutomationMin[entry], kMasterAutomationMax[entry],
                          kMasterAutomationUnits[entry]};
  }
  if (!IsBlockSlot(slot)) return std::nullopt;
  const auto& s = automation_slots_[slot];
  if (!s.bound) return std::nullopt;
  return SlotEntryInfo(s, entry);  // nullopt past the block's own table
}

namespace {

// One param of a reverb algorithm, whether or not a DSP of that type exists.
std::optional<ParamDescriptor> ReverbParamInfo(int type, int index) {
  const auto of = [index]<typename T>(const T*) -> std::optional<ParamDescriptor> {
    if (index < 0 || index >= T::ParamCount()) return std::nullopt;
    const auto& info = T::GetParamInfo(index);
    return ParamDescriptor{info.name, info.symbol, info.min_value, info.max_value, info.unit};
  };
  switch (static_cast<ReverbAlgorithm>(type)) {
    case ReverbAlgorithm::kHall: return of(static_cast<const dsp::HallReverb*>(nullptr));
    case ReverbAlgorithm::kRoom: return of(static_cast<const dsp::RoomReverb*>(nullptr));
    case ReverbAlgorithm::kPlate: return of(static_cast<const dsp::PlateReverb*>(nullptr));
    case ReverbAlgorithm::kEarlyReflections:
      return of(static_cast<const dsp::EarlyReflections*>(nullptr));
    case ReverbAlgorithm::kSpring: return of(static_cast<const dsp::SpringReverb*>(nullptr));
  }
  return std::nullopt;
}

}  // namespace

// Only a reverb's types have different tables; a delay's models share one.
std::optional<ParamDescriptor> AudioEngine::SlotEntryInfo(const AutomationSlotState& slot,
                                                          int entry) const {
  const BlockState* state = FindBlockThreadSafe(slot.block);
  if (state && state->kind == graph::BlockKind::kReverb && ScenesEnabled()) {
    return ReverbParamInfo(slot.type, entry);
  }
  return ParamInfo(slot.block, entry);
}

int AudioEngine::SlotEntryParam(const AutomationSlotState& slot, int entry) const {
  const BlockState* state = FindBlockThreadSafe(slot.block);
  if (!state) return -1;
  const auto view = state->Edit();
  const int count = view.lane.param_count.load(std::memory_order_relaxed);
  if (state->kind != graph::BlockKind::kReverb || !ScenesEnabled() || view.type == slot.type) {
    return entry < count ? entry : -1;
  }
  const auto wanted = ReverbParamInfo(slot.type, entry);
  for (int i = 0; wanted && i < count; ++i) {
    const auto info = ReverbParamInfo(view.type, i);
    if (info && std::strcmp(info->symbol, wanted->symbol) == 0) return i;
  }
  return -1;
}

bool AudioEngine::SetAutomationSlotType(int slot, int type) {
  if (!IsBlockSlot(slot) || !automation_slots_[slot].bound) return false;
  auto& s = automation_slots_[slot];
  const BlockState* state = FindBlock(s.block);
  if (!state || state->kind != graph::BlockKind::kReverb || type < 0 || type >= kMaxTypes) return false;
  s.type = type;
  return true;
}

void AudioEngine::ApplySlotMirror(AutomationSlotState& state) {
  for (int i = 0; i < kAutomationParamsPerSlot; ++i) {
    if (state.dirty[i]) ApplySlotEntry(state, i);
  }
}

void AudioEngine::ApplySlotEntry(const AutomationSlotState& state, int entry) {
  if (!state.bound) return;
  const BlockState* block_state = FindBlockThreadSafe(state.block);
  if (!block_state) return;
  // The amp family's slim size is Tier 2 - SetParam forwards it synchronously
  // into NAMCore, which may reallocate (issue #211). This slot path is
  // lock-free and explicitly safe from a host's parameter-automation thread,
  // so it cannot forward that one entry; the caller must resolve the bound
  // block and call openaxe_set_param on it under its own suspend handshake
  // (the VST3 layer already reroutes it - see automation_params.cpp). Ignoring
  // it here is what keeps the "safe from host parameter threads" promise true.
  if (IsAmpFamily(block_state->kind) && entry == kAmpSlimSizeParam) return;
  const int param = SlotEntryParam(state, entry);
  if (param < 0) return;
  const auto from = SlotEntryInfo(state, entry);
  const auto to = ParamInfo(state.block, param);
  if (!from || !to) return;
  const float value = DenormalizeFrom(state.mirror[entry], from->min_value, from->max_value);
  SetParam(state.block, param, std::clamp(value, to->min_value, std::max(to->min_value, to->max_value)));
}

void AudioEngine::SetAutomationParamNormalized(int slot, int entry, float value) {
  if (entry < 0) return;
  const float clamped = std::clamp(value, 0.0f, 1.0f);

  if (slot == kMasterAutomationSlot) {
    if (entry >= kMasterAutomationParamCount) return;
    if (entry == 0) {
      SetMasterLevel(DenormalizeFrom(clamped, kMasterAutomationMin[0], kMasterAutomationMax[0]));
    } else {
      SetMasterMuted(clamped >= 0.5f);
    }
    return;
  }
  if (!IsBlockSlot(slot)) return;

  auto& s = automation_slots_[slot];
  if (entry >= kAutomationParamsPerSlot) return;
  s.mirror[entry] = clamped;
  s.dirty[entry] = true;
  ApplySlotEntry(s, entry);
}

float AudioEngine::GetAutomationParamNormalized(int slot, int entry) const {
  if (entry < 0) return 0.0f;
  if (slot == kMasterAutomationSlot) {
    if (entry >= kMasterAutomationParamCount) return 0.0f;
    if (entry == 0) {
      return NormalizeTo(GetMasterLevel(), kMasterAutomationMin[0], kMasterAutomationMax[0]);
    }
    return IsMasterMuted() ? 1.0f : 0.0f;
  }
  if (!IsBlockSlot(slot) || entry >= kAutomationParamsPerSlot) return 0.0f;

  const auto& s = automation_slots_[slot];
  if (const int param = s.bound ? SlotEntryParam(s, entry) : -1; param >= 0) {
    // Live read: a knob moved outside the slot surface (web UI, desktop
    // bridge) is what the host sees. The mirror follows along (it's a cache,
    // hence mutable) so a later rebind carries the current truth, not a stale
    // write. Dirty is deliberately untouched - observing isn't automating.
    if (const auto info = SlotEntryInfo(s, entry)) {
      const float normalized =
          NormalizeTo(GetParam(s.block, param), info->min_value, info->max_value);
      s.mirror[entry] = normalized;
      return normalized;
    }
  }
  return s.mirror[entry];
}

std::vector<AudioEngine::AutomationSlotSnapshot> AudioEngine::ListBoundAutomationSlots() const {
  std::vector<AutomationSlotSnapshot> out;
  for (int slot = 1; slot < kAutomationSlotCount; ++slot) {
    if (automation_slots_[slot].bound) {
      out.push_back(AutomationSlotSnapshot{slot, automation_slots_[slot].block, automation_slots_[slot].type});
    }
  }
  return out;
}

// ── Session-state carryover for gapless switching (issue #367) ──────────

void AudioEngine::ImportSessionStateFrom(const AudioEngine& other) {
  RestartPorts();
  master_level_.store(other.master_level_.load(std::memory_order_relaxed), std::memory_order_relaxed);
  master_muted_.store(other.master_muted_.load(std::memory_order_relaxed), std::memory_order_relaxed);
  tuner_muted_.store(other.tuner_muted_.load(std::memory_order_relaxed), std::memory_order_relaxed);
  bar_clock_.store(other.bar_clock_.load(std::memory_order_relaxed), std::memory_order_relaxed);
  SetBypassKeepsTime(other.bypass_keeps_time_);
  SetModelOversampling(other.model_oversampling_);
  rail_aux_hw_bypass_.store(other.rail_aux_hw_bypass_.load(std::memory_order_relaxed),
                            std::memory_order_relaxed);
  rail_audition_port_.store(other.rail_audition_port_.load(std::memory_order_relaxed),
                            std::memory_order_relaxed);
  rail_live_muted_.store(other.rail_live_muted_.load(std::memory_order_relaxed),
                         std::memory_order_relaxed);
  for (int p = 0; p < graph::kMaxRailInputs; ++p) {
    auto& dst = rail_in_cfg_[static_cast<size_t>(p)];
    const auto& src = other.rail_in_cfg_[static_cast<size_t>(p)];
    dst.hw_code.store(src.hw_code.load(std::memory_order_relaxed), std::memory_order_relaxed);
    dst.trim.store(src.trim.load(std::memory_order_relaxed), std::memory_order_relaxed);
    dst.muted.store(src.muted.load(std::memory_order_relaxed), std::memory_order_relaxed);
  }
  for (int p = 0; p < graph::kMaxRailOutputs; ++p) {
    auto& dst = rail_out_cfg_[static_cast<size_t>(p)];
    const auto& src = other.rail_out_cfg_[static_cast<size_t>(p)];
    dst.hw_code.store(src.hw_code.load(std::memory_order_relaxed), std::memory_order_relaxed);
    dst.level.store(src.level.load(std::memory_order_relaxed), std::memory_order_relaxed);
    dst.low_latency.store(src.low_latency.load(std::memory_order_relaxed), std::memory_order_relaxed);
    dst.muted.store(src.muted.load(std::memory_order_relaxed), std::memory_order_relaxed);
  }

  // Wholesale copy, then unbind slots whose block is missing here or is a
  // different kind. other.FindBlock is an unguarded map read of an engine
  // Process() may be running on concurrently - safe: the map itself is only
  // mutated under other's Tier-2 protocol (so no writer exists during
  // other's Process()), and kind is immutable after AddBlock.
  automation_slots_ = other.automation_slots_;
  for (int slot = 1; slot < kAutomationSlotCount; ++slot) {
    auto& s = automation_slots_[slot];
    if (!s.bound) continue;
    const BlockState* mine = FindBlock(s.block);
    const BlockState* theirs = other.FindBlock(s.block);
    if (!mine || !theirs || mine->kind != theirs->kind) {
      s.bound = false;  // lane memory (mirror/dirty) survives, like Unbind
      s.block = -1;
    } else {
      // Re-assert remembered lanes onto the new target through its own
      // ranges - the same carry-the-lane semantics as BindAutomationSlot.
      ApplySlotMirror(s);
    }
  }

  ClearMidiMappings();
  for (const auto& mapping : other.ListMidiMappings()) {
    AddMidiMapping(mapping.match, mapping.action, mapping.has_release);
  }
  if (const auto target = other.MidiLearnTarget()) {
    ArmMidiLearn(*target);
  }
}

// ── MIDI mapping (issue #124) ──────────────────────────────────────────

std::vector<midi::MidiMapping> AudioEngine::ListMidiMappings() const {
  std::shared_lock lock(midi_mutex_);
  return midi_mappings_;
}

size_t AudioEngine::MidiMappingCount() const {
  std::shared_lock lock(midi_mutex_);
  return midi_mappings_.size();
}

std::optional<midi::MidiMapping> AudioEngine::MidiMappingAt(size_t index) const {
  std::shared_lock lock(midi_mutex_);
  if (index >= midi_mappings_.size()) return std::nullopt;
  return midi_mappings_[index];
}

bool AudioEngine::AddMidiMapping(const midi::MidiMatch& match, const midi::MidiAction& action, bool has_release) {
  if (!midi::IsValidMatch(match) || !midi::IsValidAction(action)) return false;
  std::unique_lock lock(midi_mutex_);
  const std::string action_key = midi::ActionKey(action);
  const std::string match_key = midi::MatchKey(match);
  // Dedup like midiStore.completeLearn: remove any mapping that shares the
  // same action key or the same match key, then append.
  midi_mappings_.erase(
      std::remove_if(midi_mappings_.begin(), midi_mappings_.end(),
                     [&](const midi::MidiMapping& m) {
                       return midi::ActionKey(m.action) == action_key ||
                              midi::MatchKey(m.match) == match_key;
                     }),
      midi_mappings_.end());
  midi_mappings_.push_back(midi::MidiMapping{match, action, has_release});
  return true;
}

void AudioEngine::ClearMidiMappings() {
  std::unique_lock lock(midi_mutex_);
  midi_mappings_.clear();
  midi_learn_target_.reset();
}

bool AudioEngine::ArmMidiLearn(const midi::MidiAction& action) {
  if (!midi::IsValidAction(action)) return false;
  std::unique_lock lock(midi_mutex_);
  midi_learn_target_ = action;
  return true;
}

void AudioEngine::CancelMidiLearn() {
  std::unique_lock lock(midi_mutex_);
  midi_learn_target_.reset();
}

bool AudioEngine::IsMidiLearning() const {
  std::shared_lock lock(midi_mutex_);
  return midi_learn_target_.has_value();
}

std::optional<midi::MidiAction> AudioEngine::MidiLearnTarget() const {
  std::shared_lock lock(midi_mutex_);
  return midi_learn_target_;
}

AudioEngine::MidiHandleResult AudioEngine::HandleMidiMessage(const uint8_t* data, size_t size,
                                                             int32_t sample_offset) {
  // A scene change happens now; a Looper press at its own place in the buffer.
  MidiHandleResult result;
  if (const auto released = midi::ParseMidiRelease(data, size)) {
    std::shared_lock lock(midi_mutex_);
    for (const auto& mapping : midi_mappings_) {
      if (mapping.has_release && mapping.action.kind == midi::ActionKind::kLooper &&
          mapping.match.type == released->type && mapping.match.channel == released->channel &&
          mapping.match.number == released->number) {
        ReleaseLooperPedal(static_cast<dsp::LooperCommand>(mapping.action.looper), sample_offset);
      }
    }
    return result;
  }
  const auto maybe_msg = midi::ParseMidiMessage(data, size);
  if (!maybe_msg) return result;
  if (!midi::IsTriggerEdge(*maybe_msg)) return result;

  // Take shared lock to read learn target + mappings. If learning, we need to
  // upgrade to exclusive to bind — do it by releasing shared and taking unique.
  {
    std::shared_lock lock(midi_mutex_);
    if (midi_learn_target_.has_value()) {
      const midi::MidiAction target = *midi_learn_target_;
      // Copy needed keys before releasing lock; the bind will dedup under exclusive.
      lock.unlock();
      std::unique_lock ulock(midi_mutex_);
      if (!midi_learn_target_.has_value() || midi::ActionKey(*midi_learn_target_) != midi::ActionKey(target)) {
        // Lost race — another thread cancelled or re-armed.
        return result;
      }
      const midi::MidiMatch match{maybe_msg->type, maybe_msg->channel, maybe_msg->number};
      const std::string action_key = midi::ActionKey(target);
      const std::string match_key = midi::MatchKey(match);
      midi_mappings_.erase(
          std::remove_if(midi_mappings_.begin(), midi_mappings_.end(),
                         [&](const midi::MidiMapping& m) {
                           return midi::ActionKey(m.action) == action_key ||
                                  midi::MatchKey(m.match) == match_key;
                         }),
          midi_mappings_.end());
      midi_mappings_.push_back(midi::MidiMapping{match, target});
      midi_learn_target_.reset();
      result.kind = MidiHandleResult::kLearnCompleted;
      result.action = target;
      result.match = match;
      return result;
    }

    for (const auto& mapping : midi_mappings_) {
      if (midi::MessageMatches(*maybe_msg, mapping.match)) {
        result.kind = MidiHandleResult::kDispatched;
        result.action = mapping.action;
        result.match = mapping.match;
        if (mapping.action.kind == midi::ActionKind::kLooper) {
          PressLooperPedal(static_cast<dsp::LooperCommand>(mapping.action.looper), mapping.has_release, sample_offset);
        }
        break;
      }
    }
  }
  if (result.action && ScenesEnabled()) {
    int scene = -1;
    switch (result.action->kind) {
      case midi::ActionKind::kSlot: scene = result.action->slot; break;
      case midi::ActionKind::kNextSlot: scene = (CurrentScene() + 1) % kSceneCount; break;
      case midi::ActionKind::kPrevSlot: scene = (CurrentScene() + kSceneCount - 1) % kSceneCount; break;
      default: break;
    }
    if (RecallScene(scene)) midi_scene_changes_.fetch_add(1, std::memory_order_release);
  }
  return result;
}

// ── Reverb algorithm choice ─────────────────────────────────────────────

namespace {

// Room size (0..0.97) -> decay seconds, and damping (0..1) -> high-cut Hz.
// These two ranges are the whole definition of the kRoomSize/kDamping
// abstractions; they were previously duplicated as literals inside the web
// app's reverb worklet, which is why the desktop path had no room size or
// damping control at all.
constexpr float kDecayMinSeconds = 0.1f;
constexpr float kDecayMaxSeconds = 10.0f;
constexpr float kRoomSizeMax = 0.97f;
constexpr float kHighCutMinHz = 1000.0f;
constexpr float kHighCutMaxHz = 16000.0f;

// Ordered symbol candidates per control: the first symbol the current
// algorithm's param table actually has wins, and nothing happens when it has
// none of them (Early Reflections has no pre-delay, decay or spin).
std::span<const char* const> ReverbControlSymbols(ReverbControl control) {
  static constexpr const char* kRoomSize[] = {"decay"};
  static constexpr const char* kDamping[] = {"high_cut", "in_high_cut"};
  static constexpr const char* kWidth[] = {"width"};
  static constexpr const char* kPredelay[] = {"predelay", "delay"};
  static constexpr const char* kSpin[] = {"spin"};
  static constexpr const char* kWander[] = {"wander"};
  static constexpr const char* kEarlySend[] = {"early_send"};
  static constexpr const char* kDryLevel[] = {"dry_level"};
  static constexpr const char* kWetLevel[] = {"wet_level"};
  static constexpr const char* kDuck[] = {"duck"};
  switch (control) {
    case ReverbControl::kRoomSize: return kRoomSize;
    case ReverbControl::kDamping: return kDamping;
    case ReverbControl::kWidth: return kWidth;
    case ReverbControl::kPredelay: return kPredelay;
    case ReverbControl::kSpin: return kSpin;
    case ReverbControl::kWander: return kWander;
    case ReverbControl::kEarlySend: return kEarlySend;
    case ReverbControl::kDryLevel: return kDryLevel;
    case ReverbControl::kWetLevel: return kWetLevel;
    case ReverbControl::kDuck: return kDuck;
  }
  return {};
}

}  // namespace

// Re-resolve every user-facing ReverbControl onto the algorithm currently
// installed on `state` (issue #211): for each control, the first symbol the
// algorithm's own param table exposes (ReverbControlSymbols) is located and
// its index + clamp range published into the block's atomic
// reverb_control_slots; the index stays -1 when the algorithm has none of the
// candidate symbols (a no-op). Tier 2 - only called from AddBlock and
// SetReverbAlgorithm, both under the no-concurrent-Process protocol, so the
// std::visit here (via ParamInfoOf) never races Process()'s own visit. This is
// what lets SetReverbControl run on any thread without ever touching the live
// DspVariant.
void AudioEngine::RefreshReverbControlSlots(BlockState& state) {
  for (auto& slot : state.Edit().lane.reverb_control_slots) {
    slot.index.store(-1, std::memory_order_relaxed);
    slot.min.store(0.0f, std::memory_order_relaxed);
    slot.max.store(0.0f, std::memory_order_relaxed);
  }
  const int pc = state.Edit().lane.param_count.load(std::memory_order_relaxed);
  for (int c = 0; c < kReverbControlCount; ++c) {
    const ReverbControl control = static_cast<ReverbControl>(c);
    auto& slot = state.Edit().lane.reverb_control_slots[static_cast<size_t>(c)];
    for (const char* symbol : ReverbControlSymbols(control)) {
      for (int i = 0; i < pc; ++i) {
        const std::optional<ParamDescriptor> info = ParamInfoOf(state, i);
        if (!info || !info->symbol || std::strcmp(info->symbol, symbol) != 0) continue;
        slot.index.store(i, std::memory_order_relaxed);
        slot.min.store(info->min_value, std::memory_order_relaxed);
        slot.max.store(info->max_value, std::memory_order_relaxed);
        break;
      }
      if (slot.index.load(std::memory_order_relaxed) >= 0) break;
    }
  }
}

// Apply one user-facing reverb control to whatever algorithm currently backs
// the block: scale the two abstractions (room size -> decay, damping -> high
// cut) and then write the resolved param through the block's atomic control
// cache (RefreshReverbControlSlots), clamped into that param's declared range.
// Real-time safe and callable from any thread - it reads only atomics and ends
// in the same atomic SetParam a raw index write would, so it can't race an
// algorithm swap (issue #211).
void AudioEngine::SetReverbControl(BlockId id, ReverbControl control, float value) {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || state->kind != graph::BlockKind::kReverb) return;
  if (static_cast<int>(control) < 0 || static_cast<int>(control) >= kReverbControlCount) return;

  float scaled = value;
  if (control == ReverbControl::kRoomSize) {
    const float t = std::clamp(value, 0.0f, kRoomSizeMax) / kRoomSizeMax;
    scaled = kDecayMinSeconds + t * (kDecayMaxSeconds - kDecayMinSeconds);
  } else if (control == ReverbControl::kDamping) {
    const float t = std::clamp(value, 0.0f, 1.0f);
    scaled = kHighCutMaxHz - t * (kHighCutMaxHz - kHighCutMinHz);
  }

  const auto view = state->Edit();
  const auto& slot = view.lane.reverb_control_slots[static_cast<size_t>(control)];
  const int index = slot.index.load(std::memory_order_relaxed);
  if (index < 0) return;  // this algorithm doesn't expose the control
  const float min = slot.min.load(std::memory_order_relaxed);
  const float max = slot.max.load(std::memory_order_relaxed);
  view.values[static_cast<size_t>(index)].store(std::clamp(scaled, min, max), std::memory_order_relaxed);
}

namespace {

// Install an algorithm's DSP object and return its param count. Allocates.
int EmplaceReverb(DspVariant& target, ReverbAlgorithm algorithm) {
  switch (algorithm) {
    case ReverbAlgorithm::kHall: target.emplace<dsp::HallReverb>(); return dsp::HallReverb::ParamCount();
    case ReverbAlgorithm::kRoom: target.emplace<dsp::RoomReverb>(); return dsp::RoomReverb::ParamCount();
    case ReverbAlgorithm::kPlate: target.emplace<dsp::PlateReverb>(); return dsp::PlateReverb::ParamCount();
    case ReverbAlgorithm::kEarlyReflections:
      target.emplace<dsp::EarlyReflections>();
      return dsp::EarlyReflections::ParamCount();
    case ReverbAlgorithm::kSpring: target.emplace<dsp::SpringReverb>(); return dsp::SpringReverb::ParamCount();
  }
  return 0;
}

}  // namespace

// ── Scenes (issue #711) ─────────────────────────────────────────────────

// A second DSP of the same type, empty and prepared. Its params reach it through
// ApplyRealtimeParams, like the first one's. Allocates.
std::unique_ptr<AudioEngine::Lane> AudioEngine::CloneLane(const Lane& lane, double sample_rate) {
  auto twin = std::make_unique<Lane>();
  std::visit(
      [&](const auto& d) {
        using T = std::decay_t<decltype(d)>;
        if constexpr (!std::is_same_v<T, std::monostate> && !std::is_same_v<T, dsp::NamAmp>) {
          T& fresh = twin->dsp.emplace<T>();
          if constexpr (std::is_same_v<T, dsp::Delay>) fresh.SetModel(d.GetModel());
          if (sample_rate > 0.0) fresh.Reset(sample_rate);
        }
      },
      lane.dsp);
  twin->param_count.store(lane.param_count.load(std::memory_order_relaxed), std::memory_order_relaxed);
  twin->defaults = lane.defaults;
  twin->smoothing = lane.smoothing;
  return twin;
}

// Give one block its eight scenes, copies of its settings now. Tier 2.
void AudioEngine::AllocateScenes(BlockState& state) {
  if (state.scene_owners[1]) return;
#if OPENAXE_BLOCK_DELAY_COMPILED
  // Without scenes one DSP changes model in place, so it may be filed under
  // another. Give it the place its model has from here on.
  if (state.kind == graph::BlockKind::kDelay) {
    const auto view = state.Edit();
    const int model = std::clamp(
        static_cast<int>(std::lround(view.values[kDelayModelParam].load(std::memory_order_relaxed))),
        0, kDelayModelCount - 1);
    if (model != view.type) {
      for (size_t i = 0; i < view.values.size(); ++i) {
        view.scene.values[static_cast<size_t>(model)][i].store(
            view.values[i].load(std::memory_order_relaxed), std::memory_order_relaxed);
      }
      const size_t from = LaneIndex(view.type);
      auto lane = std::move(state.lane_owners[from]);
      state.lanes[from].store(nullptr, std::memory_order_relaxed);
      state.Install(LaneIndex(model), std::move(lane));
      view.scene.type.store(model, std::memory_order_relaxed);
      state.playing_type = model;
    }
  }
#endif
  for (size_t s = 1; s < state.scenes.size(); ++s) {
    state.scene_owners[s] = std::make_unique<SceneSettings>();
    state.scene_owners[s]->CopyFrom(*state.scene_owners[0]);
    state.scenes[s] = state.scene_owners[s].get();
  }
  if (CrossfadesScenes(state.kind)) {
    state.tails = std::make_unique<TailMix>();
    state.tails->Size(max_block_size_);
    const auto view = state.Edit();
    view.lane.send = 1.0f;
    view.lane.dormant = false;
    state.Install(LaneIndex(view.type, 1), CloneLane(view.lane, max_block_size_ > 0 ? sample_rate_ : 0.0));
  }
}

void AudioEngine::EnableScenes() {
  if (ScenesEnabled()) return;
  for (auto& [id, state] : block_states_) AllocateScenes(*state);
  for (auto& slot : automation_slots_) {
    if (const BlockState* state = slot.bound ? FindBlock(slot.block) : nullptr) slot.type = state->Edit().type;
  }
  scenes_enabled_.store(true, std::memory_order_release);
}

void AudioEngine::DisableScenes() {
  if (!block_states_.empty()) return;
  scenes_enabled_.store(false, std::memory_order_release);
  scene_.current.store(0, std::memory_order_release);
  for (auto& level : scene_levels_) level.store(1.0f, std::memory_order_relaxed);
  scene_glide_ = {};
  std::lock_guard<std::mutex> lock(scene_labels_mutex_);
  scene_labels_ = {};
}

std::optional<AudioEngine::SceneSnapshot> AudioEngine::ReadScene(BlockId id, int scene) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || scene < 0 || scene >= kSceneCount) return std::nullopt;
  SceneSettings& settings = *state->scenes[static_cast<size_t>(scene)];
  const auto view = state->ViewOf(settings, settings.type.load(std::memory_order_acquire));
  SceneSnapshot out;
  out.type = view.type;
  out.bypassed = settings.bypassed.load(std::memory_order_relaxed);
  out.relay_muted = settings.relay_muted.load(std::memory_order_relaxed);
  out.input_trim = view.input_trim.load(std::memory_order_relaxed);
  out.output_trim = view.output_trim.load(std::memory_order_relaxed);
  for (int f = 0; f < SynthFieldCount(state->kind); ++f) {
    out.synth_config.push_back(settings.synth_config[static_cast<size_t>(f)].load(std::memory_order_relaxed));
  }
  const Lane& lane = view.lane;
  const int count = lane.param_count.load(std::memory_order_relaxed);
  for (int i = IsAmpFamily(state->kind) ? kAmpSlimSizeParam + 1 : 0; i < count; ++i) {
    const auto info = ParamInfoOf(*state, lane, i);
    if (!info || !info->symbol) continue;
    out.params.emplace_back(
        info->symbol,
        view.values[static_cast<size_t>(i)].load(std::memory_order_relaxed));
  }
  return out;
}

bool AudioEngine::RecallScene(int scene) {
  if (scene < 0 || scene >= kSceneCount || !scenes_enabled_.load(std::memory_order_acquire)) return false;
  scene_.current.store(scene, std::memory_order_release);
  return true;
}

bool AudioEngine::BeginSceneEdit(int scene) {
  if (scene < 0 || scene >= kSceneCount || !ScenesEnabled()) return false;
  int free = SceneSelection::kNoEdit;
  if (!scene_.edited.compare_exchange_strong(free, SceneSelection::kClaimed, std::memory_order_acquire)) return false;
  scene_.editor.store(std::this_thread::get_id(), std::memory_order_relaxed);
  scene_.edited.store(scene, std::memory_order_release);
  return true;
}

void AudioEngine::EndSceneEdit() {
  if (scene_.edited.load(std::memory_order_acquire) >= 0 &&
      scene_.editor.load(std::memory_order_relaxed) == std::this_thread::get_id()) {
    scene_.edited.store(SceneSelection::kNoEdit, std::memory_order_release);
  }
}

void AudioEngine::SetSceneLabel(int scene, std::string name) {
  if (scene < 0 || scene >= kSceneCount || !ScenesEnabled()) return;
  std::lock_guard<std::mutex> lock(scene_labels_mutex_);
  scene_labels_[static_cast<size_t>(scene)] = std::move(name);
}

std::string AudioEngine::GetSceneLabel(int scene) const {
  if (scene < 0 || scene >= kSceneCount) return {};
  std::lock_guard<std::mutex> lock(scene_labels_mutex_);
  return scene_labels_[static_cast<size_t>(scene)];
}

void AudioEngine::SetSceneLevel(int scene, float gain) {
  if (scene < 0 || scene >= kSceneCount || !std::isfinite(gain) || !ScenesEnabled()) return;
  scene_levels_[static_cast<size_t>(scene)].store(std::clamp(gain, 0.0f, kMaxSceneLevel),
                                                  std::memory_order_relaxed);
}

float AudioEngine::GetSceneLevel(int scene) const {
  if (scene < 0 || scene >= kSceneCount) return 1.0f;
  return scene_levels_[static_cast<size_t>(scene)].load(std::memory_order_relaxed);
}

// Build the DSP for one more type of a reverb or delay, ready to play, and give
// every scene its starting values. Allocates. Safe while Process() runs: nothing
// reads a type's values or lane until the lane is published, whole, at the end.
bool AudioEngine::PrepareLane(BlockState& state, int type) {
  const bool reverb = state.kind == graph::BlockKind::kReverb;
  if (!reverb && state.kind != graph::BlockKind::kDelay) return false;
  if (type < 0 || type >= (reverb ? kMaxTypes : kDelayModelCount)) return false;
  if (state.lane_owners[LaneIndex(type)]) return true;

  // Seed it inside a block of its own, so that the ordinary seeding code stays
  // the only place that knows each param table. On the heap: it is large.
  const auto scratch = std::make_unique<BlockState>();
  scratch->kind = state.kind;
  scratch->scenes[0]->type.store(type, std::memory_order_relaxed);
  Lane& lane = scratch->Install(LaneIndex(type), std::make_unique<Lane>());
  if (reverb) {
    lane.param_count.store(EmplaceReverb(lane.dsp, static_cast<ReverbAlgorithm>(type)),
                           std::memory_order_relaxed);
  } else {
    lane.dsp.emplace<dsp::Delay>().SetModel(static_cast<dsp::Delay::Model>(type));
    lane.param_count.store(dsp::Delay::ParamCount(), std::memory_order_relaxed);
  }
  if (max_block_size_ > 0) {
    std::visit(
        [&](auto& d) {
          using T = std::decay_t<decltype(d)>;
          if constexpr (!std::is_same_v<T, std::monostate> && !std::is_same_v<T, dsp::NamAmp>) {
            d.Reset(sample_rate_);
          }
        },
        lane.dsp);
  }
  SeedParamsFromDsp(*scratch);
  if (reverb) RefreshReverbControlSlots(*scratch);
  SeedSmoothing(*scratch);
  const auto& values = scratch->Edit().values;
  for (size_t i = 0; i < values.size(); ++i) {
    lane.defaults[i] = values[i].load(std::memory_order_relaxed);
    for (SceneSettings* scene : state.scenes) {
      scene->values[static_cast<size_t>(type)][i].store(lane.defaults[i], std::memory_order_relaxed);
    }
  }
  if (state.tails) {
    state.Install(LaneIndex(type, 1), CloneLane(lane, max_block_size_ > 0 ? sample_rate_ : 0.0));
  }
  state.Install(LaneIndex(type), std::move(scratch->lane_owners[LaneIndex(type)]));
  return true;
}

// Move the current scene to a type that is ready. Lock-free.
void AudioEngine::SelectType(BlockState& state, int type) {
  const auto from = state.Edit();
  if (from.type == type) return;
  // A delay's Mix and Level belong to the block, not to its model.
  if (NeedsEngineMix(state.kind)) {
    for (const int i : {EngineMixIndexFor(state.kind), EngineLevelIndexFor(state.kind)}) {
      from.scene.values[static_cast<size_t>(type)][static_cast<size_t>(i)].store(
          from.values[static_cast<size_t>(i)].load(std::memory_order_relaxed), std::memory_order_relaxed);
    }
  }
  from.scene.type.store(type, std::memory_order_release);
}

bool AudioEngine::SetBlockType(BlockId id, int type) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state || max_block_size_ <= 0 || !scenes_enabled_.load(std::memory_order_acquire)) return false;
  if (!PrepareLane(*state, type)) return false;
  SelectType(*state, type);
  return true;
}

// ── Channels (issue #727) ───────────────────────────────────────────────
//
// A channel is a scene's `type`, but its values live with the channel instead of
// the scene. The models are lanes, called voices here: a copied channel plays
// through the voice it was copied from until its model or slim size changes.

bool AudioEngine::EnableChannels() {
  if (ChannelsEnabled()) return true;
  if (ScenesEnabled() && !block_states_.empty()) return false;
  for (auto& [id, state] : block_states_) AllocateChannels(*state);
  channels_enabled_.store(true, std::memory_order_release);
  RecomputeRouting();
  return true;
}

void AudioEngine::DisableChannels() {
  if (!block_states_.empty()) return;
  channels_enabled_.store(false, std::memory_order_release);
}

// Turn what the block has into its first channel. Tier 2.
void AudioEngine::AllocateChannels(BlockState& state) {
  if ((!IsAmpFamily(state.kind) && state.kind != graph::BlockKind::kCab) || state.channels) return;
  const SceneSettings& scene = *state.scenes[0];
  auto channels = std::make_unique<std::array<ChannelSettings, kChannelCount>>();
  ChannelSettings& first = (*channels)[0];
  first.CopyFrom(*state.block_model);
  for (size_t i = 0; i < first.values.size(); ++i) {
    first.values[i].store(scene.values[0][i].load(std::memory_order_relaxed), std::memory_order_relaxed);
  }
  first.input_trim.store(scene.input_trim.load(std::memory_order_relaxed), std::memory_order_relaxed);
  first.output_trim.store(scene.output_trim.load(std::memory_order_relaxed), std::memory_order_relaxed);
  first.voice.store(0, std::memory_order_release);
  state.channels = std::move(channels);
  state.tails = std::make_unique<TailMix>();
  state.tails->Size(max_block_size_);
  PrepareChannelLanes(state);
}

// Start a channel never used before as a copy of the one being edited. It shares
// the model, so this may run while Process() does.
bool AudioEngine::FillChannel(BlockState& state, int channel) {
  if (!state.channels || channel < 0 || channel >= kChannelCount) return false;
  ChannelSettings& fresh = (*state.channels)[static_cast<size_t>(channel)];
  if (fresh.voice.load(std::memory_order_acquire) >= 0) return true;
  const ChannelSettings& from = state.Edit().model;
  fresh.CopyFrom(from);
  fresh.voice.store(from.voice.load(std::memory_order_relaxed), std::memory_order_release);
  return true;
}

bool AudioEngine::SelectChannel(BlockId id, int channel) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state || !FillChannel(*state, channel)) return false;
  state->Edit().scene.type.store(channel, std::memory_order_release);
  return true;
}

int AudioEngine::GetChannel(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state && state->channels ? state->Edit().scene.type.load(std::memory_order_acquire) : -1;
}

bool AudioEngine::ChannelUsed(BlockId id, int channel) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state && state->channels && channel >= 0 && channel < kChannelCount &&
         (*state->channels)[static_cast<size_t>(channel)].voice.load(std::memory_order_acquire) >= 0;
}

bool AudioEngine::CopyChannel(BlockId id, int from, int to) {
  BlockState* state = FindBlock(id);
  if (!state || to < 0 || to >= kChannelCount || !ChannelUsed(id, from)) return false;
  if (from == to) return true;
  const ChannelSettings& source = (*state->channels)[static_cast<size_t>(from)];
  ChannelSettings& copy = (*state->channels)[static_cast<size_t>(to)];
  copy.CopyFrom(source);
  copy.voice.store(source.voice.load(std::memory_order_relaxed), std::memory_order_release);
  PrepareChannelLanes(*state);
  RecomputeRouting();  // the model it had may have been the latest one
  return true;
}

std::optional<AudioEngine::ChannelSnapshot> AudioEngine::ReadChannel(BlockId id, int channel) const {
  if (!ChannelUsed(id, channel)) return std::nullopt;
  const BlockState& state = *FindBlockThreadSafe(id);
  const ChannelSettings& settings = (*state.channels)[static_cast<size_t>(channel)];
  const Lane& lane = *state.LaneFor(channel);
  ChannelSnapshot out;
  out.input_trim = settings.input_trim.load(std::memory_order_relaxed);
  out.output_trim = settings.output_trim.load(std::memory_order_relaxed);
  const bool amp = IsAmpFamily(state.kind);
  const int count = lane.param_count.load(std::memory_order_relaxed);
  for (int i = 0; i < count; ++i) {
    if (amp && i == kAmpInputLevelParam && !settings.input_level_active.load(std::memory_order_relaxed)) continue;
    if (amp && i == kAmpOutputLevelParam && !settings.output_level_active.load(std::memory_order_relaxed)) continue;
    const auto info = ParamInfoOf(state, lane, i);
    if (!info || !info->symbol) continue;
    out.params.emplace_back(info->symbol, settings.values[static_cast<size_t>(i)].load(std::memory_order_relaxed));
  }
  out.model = ModelAssetOf(lane, settings);
  out.ir = IrAssetOf(lane, settings);
  return out;
}

bool AudioEngine::BeginChannelEdit(BlockId id, int channel) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state || !state->channels || channel < 0 || channel >= kChannelCount) return false;
  int free = SceneSelection::kNoEdit;
  if (!channel_edit_.edited.compare_exchange_strong(free, SceneSelection::kClaimed, std::memory_order_acquire)) {
    return false;
  }
  FillChannel(*state, channel);
  channel_edit_.block.store(state, std::memory_order_relaxed);
  channel_edit_.editor.store(std::this_thread::get_id(), std::memory_order_relaxed);
  channel_edit_.edited.store(channel, std::memory_order_release);
  return true;
}

void AudioEngine::EndChannelEdit() {
  if (channel_edit_.edited.load(std::memory_order_acquire) >= 0 &&
      channel_edit_.editor.load(std::memory_order_relaxed) == std::this_thread::get_id()) {
    channel_edit_.edited.store(SceneSelection::kNoEdit, std::memory_order_release);
  }
}

// Where to put a model of its own for a channel that shares one; -1 when it does
// not. With one channel sharing, at least one place is free.
int AudioEngine::FreeVoiceFor(const BlockState& state, int channel) {
  if (!state.channels) return -1;
  const auto voice_of = [&](int c) {
    return (*state.channels)[static_cast<size_t>(c)].voice.load(std::memory_order_relaxed);
  };
  bool shared = false;
  std::array<bool, kMaxTypes> taken{};
  for (int c = 0; c < kChannelCount; ++c) {
    const int voice = voice_of(c);
    if (voice < 0) continue;
    taken[static_cast<size_t>(voice)] = true;
    shared |= c != channel && voice == voice_of(channel);
  }
  if (!shared) return -1;
  return static_cast<int>(std::find(taken.begin(), taken.end(), false) - taken.begin());
}

// Before a load or unload in place: a channel that shares its voice gets an empty
// one. Returns whether it did. Tier 2.
bool AudioEngine::GiveOwnVoice(BlockState& state) {
  const auto view = state.Edit();
  const int slot = FreeVoiceFor(state, view.type);
  if (slot < 0) return false;
  state.Install(LaneIndex(slot), NewVoice(view.lane));
  view.model.voice.store(slot, std::memory_order_release);
  SeedSmoothing(state);
  return true;
}

// A voice without a model or IR, for the same block as `like`.
std::unique_ptr<AudioEngine::Lane> AudioEngine::NewVoice(const Lane& like) const {
  auto lane = std::make_unique<Lane>();
  if (like.cab) {
    lane->cab = std::make_unique<CabVoice>();
    if (sample_rate_ > 0.0) lane->cab->Reset(sample_rate_);
  } else {
    lane->dsp.emplace<dsp::NamAmp>().SetOversampling(model_oversampling_);
    if (sample_rate_ > 0.0) lane->tone.Reset(sample_rate_);
  }
  lane->param_count.store(like.param_count.load(std::memory_order_relaxed), std::memory_order_relaxed);
  lane->smoothing = like.smoothing;
  return lane;
}

// Before the edited channel's model changes in place: give it a copy of its own if
// another channel plays through it too. Tier 2.
void AudioEngine::SplitVoice(BlockState& state) {
  const auto view = state.Edit();
  const int slot = FreeVoiceFor(state, view.type);
  if (slot < 0) return;
  const auto& shared = std::get<dsp::NamAmp>(view.lane.dsp);
  if (!shared.HasModel() || !shared.ModelInfo().is_slimmable) return;
  auto lane = NewVoice(view.lane);
  auto& own = std::get<dsp::NamAmp>(lane->dsp);
  if (own.LoadModelFromJson(shared.SourceJson())) return;
  own.SetSlimSize(shared.SlimSize());
  if (max_block_size_ > 0) own.Reset(sample_rate_, max_block_size_);
  state.Install(LaneIndex(slot), std::move(lane));
  view.model.voice.store(slot, std::memory_order_release);
  SeedSmoothing(state);
}

bool AudioEngine::SameAsset(const Lane& a, const Lane& b) {
  if (a.cab) return a.cab->source_wav == b.cab->source_wav;
  const auto& x = std::get<dsp::NamAmp>(a.dsp);
  const auto& y = std::get<dsp::NamAmp>(b.dsp);
  return x.SlimSize() == y.SlimSize() && x.SourceJson() == y.SourceJson();
}

// After a load: if another channel has the very same model or IR, play through that one.
// Tier 2; PrepareChannelLanes frees the spare copy.
void AudioEngine::ShareVoice(BlockState& state) {
  const auto view = state.Edit();
  for (int c = 0; c < kChannelCount; ++c) {
    const int voice = (*state.channels)[static_cast<size_t>(c)].voice.load(std::memory_order_relaxed);
    if (voice < 0 || state.LaneFor(c) == &view.lane) continue;
    if (SameAsset(*state.LaneFor(c), view.lane)) {
      view.model.voice.store(voice, std::memory_order_release);
      return;
    }
  }
}

// Tier 2, see NamAmp::SetSlimSize.
void AudioEngine::SetSlimSize(BlockState& state, float value) {
  const auto view = state.Edit();
  auto* amp = std::get_if<dsp::NamAmp>(&view.lane.dsp);
  if (!amp) return;
  view.values[kAmpSlimSizeParam].store(value, std::memory_order_relaxed);
  amp->SetSlimSize(value);
  if (!state.channels) return;
  view.lane.cost = -1.0f;
  ShareVoice(state);  // another channel may be at this size already
  PrepareChannelLanes(state);
}

void AudioEngine::DropUnusedVoices(BlockState& state) {
  for (int slot = 0; slot < kMaxTypes; ++slot) {
    if (std::any_of(state.channels->begin(), state.channels->end(), [&](const ChannelSettings& channel) {
          return channel.voice.load(std::memory_order_relaxed) == slot;
        })) {
      continue;
    }
    auto& owner = state.lane_owners[LaneIndex(slot)];
    if (!owner) continue;
    if (state.lane == owner.get() || state.tails->from_lane == owner.get()) {
      state.lane = nullptr;
      state.tails->from_lane = nullptr;
      state.tails->phase = TailMix::Switch::kNone;
    }
    state.lanes[LaneIndex(slot)].store(nullptr, std::memory_order_release);
    owner.reset();
    // The slot is free now, so nothing may free what it holds next.
    std::erase_if(state.retired, [&](const BlockState::Retired& old) { return old.slot == slot; });
  }
}

// Make every model of a block as late as the latest of them, or as one at the usual rate,
// and its bypass too. The block then has one latency, whatever plays in it. Tier 2.
void AudioEngine::AlignModels(BlockState& state) {
  const auto latency_of = [](const Lane& lane) {
    return lane.cab ? 0 : std::get<dsp::NamAmp>(lane.dsp).ResamplingLatency();
  };
  int latest = IsAmpFamily(state.kind) ? usual_model_latency_ : 0;
  for (const auto& lane : state.lane_owners) {
    if (lane) latest = std::max(latest, latency_of(*lane));
  }
  state.channel_latency = latest;
  const auto size = [](std::vector<float>& ring, int frames, size_t& pos) {
    if (ring.size() == static_cast<size_t>(frames)) return;
    ring.assign(static_cast<size_t>(frames), 0.0f);
    pos = 0;
  };
  size(state.channel_dry_l, latest, state.channel_dry_pos);
  size(state.channel_dry_r, latest, state.channel_dry_pos);
  for (auto& lane : state.lane_owners) {
    if (lane) size(lane->pad, latest - latency_of(*lane), lane->pad_pos);
  }
}

// After any change of models: free the unused ones, make all equally late, and
// time the new ones. Tier 2; the next buffer starts on its channel without a fade.
void AudioEngine::PrepareChannelLanes(BlockState& state) {
  state.retired.clear();
  state.shells.clear();
  DropUnusedVoices(state);
  if (state.lane) state.tails->resume = state.lane;
  state.lane = nullptr;
  state.tails->from_lane = nullptr;
  state.tails->phase = TailMix::Switch::kNone;
  if (max_block_size_ <= 0) return;

  AlignModels(state);
  std::vector<float> in, out;
  for (auto& lane : state.lane_owners) {
    if (!lane) continue;
    if (lane->cost >= 0.0f) continue;
    auto* const amp = std::get_if<dsp::NamAmp>(&lane->dsp);
    if (amp ? !amp->HasModel() : !lane->cab->ir[0].HasImpulseResponse()) {
      lane->cost = 0.0f;
      continue;
    }
    in.resize(static_cast<size_t>(max_block_size_));
    out.resize(in.size());
    const int length = amp ? kModelCostFrames : kIrCostFrames;
    int frames = 0;
    const auto start = std::chrono::steady_clock::now();
    for (; frames < length; frames += max_block_size_) {
      for (size_t i = 0; i < in.size(); ++i) in[i] = (i & 1) ? 1e-3f : -1e-3f;
      if (amp) {
        amp->Process(in.data(), out.data(), max_block_size_);
      } else {
        for (auto& conv : lane->cab->ir) conv.Process(in.data(), max_block_size_);
      }
    }
    const std::chrono::duration<double> spent = std::chrono::steady_clock::now() - start;
    lane->cost = static_cast<float>(spent.count() * sample_rate_ / frames);
    // Forget that test signal.
    if (amp) {
      amp->Reset(sample_rate_, max_block_size_);
    } else {
      lane->cab->Reset(sample_rate_);
    }
  }
}

// ── Loading without a pause (issue #730) ─────────────────────────────────

struct AudioEngine::PreparedAsset::State {
  double sample_rate = 0.0;
  int max_block_size = 0;
  bool is_ir = false;
  std::unique_ptr<Lane> lane = std::make_unique<Lane>();
  Status status = Status::kMore;

  std::unique_ptr<dsp::NamModelLoader> model;

  int stage = 0;
  std::vector<uint8_t> wav;     // a file, or empty for samples
  std::vector<float> samples;
  double wav_rate = 0.0;
  int frames_run = 0;
  double seconds = 0.0;

  // The same as LoadIrWav or LoadIr, then a run to tell its cost.
  Status StepIr() {
    CabVoice& cab = *lane->cab;
    switch (stage++) {
      case 0:
        if (wav.empty()) {
          samples = CopyIrWithinLimit(samples.data(), samples.size(), sample_rate);
          cab.source_wav = dsp::EncodeWavF32(samples, sample_rate);
          stage = 2;
          return Status::kMore;
        }
        if (wav.size() > kMaxIrBytes) return Status::kFailed;
        if (auto decoded = dsp::DecodeWav(wav.data(), wav.size()); decoded && !decoded->samples.empty()) {
          samples = CopyIrWithinLimit(decoded->samples.data(), decoded->samples.size(), decoded->sample_rate);
          wav_rate = decoded->sample_rate;
          return Status::kMore;
        }
        return Status::kFailed;
      case 1:
        samples = dsp::ResampleMono(samples, wav_rate, sample_rate);
        if (samples.empty()) return Status::kFailed;
        cab.source_wav = std::move(wav);
        return Status::kMore;
      case 2:
      case 3:
        if (stage == 3) NormalizeIrLevel(samples);
        cab.ir[static_cast<size_t>(stage - 3)].BeginImpulseResponse(samples.data(), static_cast<int>(samples.size()));
        return Status::kMore;
      case 4:
        for (auto& conv : cab.ir) {
          if (!conv.LoadStep()) {
            stage = 4;
            return Status::kMore;
          }
        }
        return Status::kMore;
      default: break;
    }
    if (frames_run < kIrCostFrames) {
      std::array<float, 128> buffer;
      const int frames = std::min(max_block_size, static_cast<int>(buffer.size()));
      const auto start = std::chrono::steady_clock::now();
      for (int done = 0; done < 4 * static_cast<int>(buffer.size()); done += frames) {
        for (auto& conv : cab.ir) {
          for (size_t i = 0; i < buffer.size(); ++i) buffer[i] = (i & 1) ? 1e-3f : -1e-3f;
          conv.Process(buffer.data(), frames);
        }
        frames_run += frames;
      }
      seconds += std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
      return Status::kMore;
    }
    lane->cost = static_cast<float>(seconds * sample_rate / frames_run);
    cab.Reset(sample_rate);
    return Status::kReady;
  }
};

AudioEngine::PreparedAsset::PreparedAsset(std::unique_ptr<State> state) : state_(std::move(state)) {}
AudioEngine::PreparedAsset::~PreparedAsset() = default;

std::unique_ptr<AudioEngine::PreparedAsset> AudioEngine::PreparedAsset::Model(std::string json, double sample_rate,
                                                                              int max_block_size, double slim_size) {
  if (!(sample_rate > 0.0) || max_block_size <= 0 || json.size() > kMaxModelBytes) return nullptr;
  auto state = std::make_unique<State>();
  state->sample_rate = sample_rate;
  state->max_block_size = max_block_size;
  auto& amp = state->lane->dsp.emplace<dsp::NamAmp>();
  state->lane->tone.Reset(sample_rate);
  if (json.empty()) {
    state->lane->cost = 0.0f;
    state->status = Status::kReady;
  } else {
    state->model =
        std::make_unique<dsp::NamModelLoader>(amp, std::move(json), sample_rate, max_block_size, slim_size);
  }
  return std::unique_ptr<PreparedAsset>(new PreparedAsset(std::move(state)));
}

std::unique_ptr<AudioEngine::PreparedAsset> AudioEngine::PreparedAsset::IrWav(std::vector<uint8_t> bytes,
                                                                              double sample_rate, int max_block_size) {
  auto asset = Ir({}, sample_rate, max_block_size);
  if (!asset || bytes.empty()) return asset;
  asset->state_->wav = std::move(bytes);
  asset->state_->status = Status::kMore;
  return asset;
}

std::unique_ptr<AudioEngine::PreparedAsset> AudioEngine::PreparedAsset::Ir(std::vector<float> samples,
                                                                           double sample_rate, int max_block_size) {
  if (!(sample_rate > 0.0) || max_block_size <= 0) return nullptr;
  auto state = std::make_unique<State>();
  state->sample_rate = sample_rate;
  state->max_block_size = max_block_size;
  state->is_ir = true;
  state->lane->cab = std::make_unique<CabVoice>();
  state->lane->cab->Reset(sample_rate);
  state->samples = std::move(samples);
  if (state->samples.empty()) {
    state->lane->cost = 0.0f;
    state->status = Status::kReady;
  }
  return std::unique_ptr<PreparedAsset>(new PreparedAsset(std::move(state)));
}

void AudioEngine::PreparedAsset::SetModelOversampling(bool on) {
  if (auto* amp = std::get_if<dsp::NamAmp>(&state_->lane->dsp)) amp->SetOversampling(on);
}

AudioEngine::PreparedAsset::Status AudioEngine::PreparedAsset::Step() {
  State& s = *state_;
  if (s.status != Status::kMore) return s.status;
  if (s.is_ir) return s.status = s.StepIr();
  switch (s.model->Step()) {
    case dsp::NamModelLoader::Status::kMore: break;
    case dsp::NamModelLoader::Status::kFailed: s.status = Status::kFailed; break;
    case dsp::NamModelLoader::Status::kReady:
      s.lane->cost = s.model->Cost();
      s.model.reset();
      s.status = Status::kReady;
      break;
  }
  return s.status;
}

AudioEngine::PreparedAsset::Status AudioEngine::PreparedAsset::Finish() {
  while (Step() == Status::kMore) {
  }
  return state_->status;
}

bool AudioEngine::SetChannelLoading(BlockId id, int channel, bool loading) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state || !state->channels || channel < 0 || channel >= kChannelCount) return false;
  (*state->channels)[static_cast<size_t>(channel)].loading.store(loading, std::memory_order_release);
  return true;
}

bool AudioEngine::ClearChannel(BlockId id, int channel) {
  BlockState* const state = FindBlock(id);
  if (!state || !ChannelUsed(id, channel)) return false;
  for (const SceneSettings* scene : state->scenes) {
    if (scene->type.load(std::memory_order_acquire) == channel) return false;
  }
  RetireLanes(*state);
  ChannelSettings& settings = (*state->channels)[static_cast<size_t>(channel)];
  const int slot = settings.voice.load(std::memory_order_relaxed);
  settings.voice.store(-1, std::memory_order_seq_cst);
  settings.loading.store(false, std::memory_order_release);
  const bool in_use = std::any_of(state->channels->begin(), state->channels->end(), [&](const ChannelSettings& c) {
    return c.voice.load(std::memory_order_relaxed) == slot;
  });
  if (!in_use) state->retired.push_back({slot, process_count_.load()});
  return true;
}

// Empty the slots of replaced lanes that the audio thread can no longer reach: it has
// run a whole buffer since, and was not on them at its end.
void AudioEngine::RetireLanes(BlockState& state) {
  const uint64_t now = process_count_.load();
  std::erase_if(state.retired, [&](const BlockState::Retired& old) {
    const uint64_t whole = old.since + ((old.since & 1) ? 3 : 2);
    if (now < whole) return false;
    auto& owner = state.lane_owners[LaneIndex(old.slot)];
    if (state.tails->heard.load() == owner.get() || state.tails->heard_from.load() == owner.get()) return false;
    state.lanes[LaneIndex(old.slot)].store(nullptr, std::memory_order_release);
    owner->dsp.emplace<std::monostate>();
    owner->cab.reset();
    std::vector<float>().swap(owner->pad);
    state.shells.push_back(std::move(owner));
    return true;
  });
}

AudioEngine::CommitResult AudioEngine::CommitAsset(BlockId id, int channel, std::unique_ptr<PreparedAsset>& asset,
                                                   bool suspended) {
  BlockState* const state = FindBlock(id);
  if (!state || !asset || asset->state_->status != PreparedAsset::Status::kReady) return CommitResult::kRejected;
  PreparedAsset::State& ready = *asset->state_;
  if (ready.is_ir ? state->kind != graph::BlockKind::kCab : !IsAmpFamily(state->kind)) return CommitResult::kRejected;
  if (ready.sample_rate != sample_rate_ || ready.max_block_size != max_block_size_) return CommitResult::kRejected;
  if (auto* amp = std::get_if<dsp::NamAmp>(&ready.lane->dsp); amp && amp->Oversampling() != model_oversampling_) {
    if (!suspended && amp->HasModel()) return CommitResult::kNeedsSuspend;
    amp->SetOversampling(model_oversampling_);
    amp->Reset(sample_rate_, max_block_size_);
    ready.lane->cost = -1.0f;
  }
  const auto finish = [&](ChannelSettings& settings) {
    settings.asset_name = asset->name;
    settings.asset_path = asset->path;
    asset.reset();
    return CommitResult::kDone;
  };
  const auto take_table = [&](const Lane& from) {
    ready.lane->param_count.store(from.param_count.load(std::memory_order_relaxed), std::memory_order_relaxed);
    ready.lane->smoothing = from.smoothing;
    ready.lane->defaults = from.defaults;
  };

  if (!state->channels) {
    if (!suspended) return CommitResult::kNeedsSuspend;
    if (channel >= 0) return CommitResult::kRejected;
    const int slot = state->Edit().type;
    take_table(state->Edit().lane);
    Lane& lane = state->Install(LaneIndex(slot), std::move(ready.lane));
    state->lane = nullptr;
    if (!ready.is_ir) {
      SeedModelParams(*state, std::get<dsp::NamAmp>(lane.dsp));
      AlignModels(*state);
      RecomputeRouting();
    }
    SeedSmoothing(*state);
    return finish(state->Edit().model);
  }

  if (channel < 0) channel = state->Edit().type;
  if (channel >= kChannelCount) return CommitResult::kRejected;
  RetireLanes(*state);
  if (!suspended && !ready.is_ir &&
      std::get<dsp::NamAmp>(ready.lane->dsp).ResamplingLatency() > state->channel_latency) {
    return CommitResult::kNeedsSuspend;
  }
  // Its calibration, from the new copy: one that plays is the audio thread's to change.
  dsp::NamModelInfo info;
  double slim_size = 1.0;
  if (!ready.is_ir) {
    const auto& amp = std::get<dsp::NamAmp>(ready.lane->dsp);
    info = amp.ModelInfo();
    slim_size = amp.SlimSize();
  }
  // Tier-2 housekeeping frees everything unused, so there is always room after it.
  if (suspended) PrepareChannelLanes(*state);

  FillChannel(*state, channel);
  ChannelSettings& settings = (*state->channels)[static_cast<size_t>(channel)];
  const int old_slot = settings.voice.load(std::memory_order_relaxed);
  int slot = -1;
  for (int c = 0; c < kChannelCount && slot < 0; ++c) {  // another channel may have it
    const int voice = (*state->channels)[static_cast<size_t>(c)].voice.load(std::memory_order_relaxed);
    if (voice >= 0 && SameAsset(*state->LaneFor(c), *ready.lane)) slot = voice;
  }
  const bool shares = slot >= 0;
  if (!shares) {
    for (int s = 0; s < kMaxTypes && slot < 0; ++s) {
      if (!state->lane_owners[LaneIndex(s)]) slot = s;
    }
    if (slot < 0) return CommitResult::kBusy;
    take_table(state->Edit().lane);
    if (!ready.is_ir) {
      const int early = state->channel_latency - std::get<dsp::NamAmp>(ready.lane->dsp).ResamplingLatency();
      ready.lane->pad.assign(static_cast<size_t>(std::max(0, early)), 0.0f);
    }
    state->Install(LaneIndex(slot), std::move(ready.lane));
  }
  if (!ready.is_ir) {
    settings.input_level_active.store(info.has_input_level, std::memory_order_relaxed);
    settings.output_level_active.store(info.has_output_level, std::memory_order_relaxed);
    settings.values[kAmpInputLevelParam].store(
        info.has_input_level ? static_cast<float>(info.input_level_dbu) : 0.0f, std::memory_order_relaxed);
    settings.values[kAmpOutputLevelParam].store(
        info.has_output_level ? static_cast<float>(info.output_level_dbu) : 0.0f, std::memory_order_relaxed);
    if (info.is_slimmable) {
      settings.values[kAmpSlimSizeParam].store(static_cast<float>(slim_size), std::memory_order_relaxed);
    }
  }
  settings.voice.store(slot, std::memory_order_seq_cst);
  settings.loading.store(false, std::memory_order_release);
  const bool old_in_use = std::any_of(state->channels->begin(), state->channels->end(), [&](const ChannelSettings& c) {
    return c.voice.load(std::memory_order_relaxed) == old_slot;
  });
  if (!old_in_use) state->retired.push_back({old_slot, process_count_.load()});
  if (suspended) {
    PrepareChannelLanes(*state);
    RecomputeRouting();
  }
  return finish(settings);
}

// Audio thread, at the start of each buffer: move towards the channel and bypass of
// the scene that plays now. While two channels cross over (`phase`), the block is
// fully on: a bypass waits for the end of a fade, and a new channel for the end of
// a bypass fade. Both last 10 ms, and `held` takes that off the next warm-up.
void AudioEngine::TakeChannel(BlockState& state, int scene, int num_frames) {
  using Switch = TailMix::Switch;
  TailMix& mix = *state.tails;
  SceneSettings* const next = state.scenes[static_cast<size_t>(scene)];
  int want = next->type.load(std::memory_order_acquire);
  // Not there yet: go on with what plays (#730).
  if (state.lane != nullptr && (*state.channels)[static_cast<size_t>(want)].loading.load(std::memory_order_acquire)) {
    want = state.playing_type;
  }
  const bool bypass = next->bypassed.load(std::memory_order_relaxed);
  Lane* lane = state.LaneFor(want);
  // Cleared (#731) while it plays on, for a channel that is still loading.
  if (lane == nullptr) lane = state.lane;
  state.scene_changed = false;
  state.playing = next;

  // Point the block at the channel, its knobs already where they belong.
  // Unless it goes on where it was, a cab also forgets its tails: they would play
  // back whatever it heard last time, as late as its IR is long.
  const auto start_on = [&](bool goes_on = false) {
    if (lane->cab && !goes_on) lane->cab->Reset(sample_rate_);
    state.playing_type = want;
    state.lane = lane;
    lane->ramp_left = 0;
    const auto& values = state.values();
    for (size_t i = 0; i < values.size(); ++i) lane->smoothed[i] = values[i].load(std::memory_order_relaxed);
  };
  const auto warmup = [&] {
    const double held_s = std::min(mix.held / sample_rate_, kChannelMaxHeldSeconds);
    mix.held = 0;
    return static_cast<int>((kChannelWarmupSeconds - held_s) * sample_rate_);
  };
  const int full_dip_wait = static_cast<int>((kChannelWarmupSeconds - kBypassFadeSeconds) * sample_rate_);
  // Only the dry signal is heard, and the model has stopped.
  const auto park = [&] {
    state.bypass_send = state.bypass_feed = 0.0f;
    state.bypass_drain_s = 0.0;
    state.bypass_stopped = true;
  };
  const auto swap_back = [&] {
    std::swap(state.playing_type, mix.from_type);
    std::swap(state.lane, mix.from_lane);
    std::swap(state.in_gain, mix.from_in);
    std::swap(state.out_gain, mix.from_out);
  };

  if (state.lane == nullptr) {
    start_on(lane == mix.resume);
    mix.resume = nullptr;
    mix.phase = Switch::kNone;
    mix.from_lane = nullptr;
    mix.held = 0;
    mix.stale = false;
    state.channel_bypassed = bypass;
    return;
  }

  if (mix.phase != Switch::kNone && want == state.playing_type && !bypass) {
    mix.held = 0;
    return;  // on its way there
  }
  switch (mix.phase) {
    case Switch::kNone: break;
    case Switch::kCrossfade:
      if (mix.fade <= 0.0f) {  // the new one is still unheard: forget it
        swap_back();
        mix.from_lane = nullptr;
        mix.phase = Switch::kNone;
        switch_load_ -= mix.extra_load;
        break;
      }
      if (lane == mix.from_lane && !bypass && want == mix.from_type) {
        swap_back();
        mix.fade = 1.0f - mix.fade;
        mix.held = 0;
        return;
      }
      mix.held += num_frames;
      return;
    case Switch::kDipOut:
      if (bypass || lane == mix.from_lane) {  // the old one has not stopped: fade it back in
        const bool there = !bypass && want == mix.from_type;
        swap_back();
        mix.from_lane = nullptr;
        mix.fade = 1.0f - mix.fade;
        mix.wait = 0;
        mix.phase = Switch::kDipIn;
        mix.held = there ? 0 : num_frames;
      } else {
        start_on();
        state.in_gain = state.out_gain = {};
        mix.dip_wait = full_dip_wait;
      }
      return;
    case Switch::kDipIn:
      if (mix.fade <= 0.0f && mix.wait > 0) {  // silent: anything can take over
        const bool same = lane == state.lane;
        start_on(same);
        state.in_gain = state.out_gain = {};
        if (bypass) {  // the output trim fades the input in
          mix.phase = Switch::kNone;
          mix.stale = true;
          mix.held = 0;
          park();
          state.out_gain.now = 0.0f;
          state.scene_changed = true;
          state.channel_bypassed = true;
        } else if (!same) {
          mix.wait = full_dip_wait;
        }
        return;
      }
      mix.held += num_frames;
      return;
  }

  const bool was_bypassed = state.channel_bypassed;
  const bool unheard = state.bypass_send <= 0.0f;
  bool taken = false;
  // Another channel, or another model in the same one (CommitAsset).
  if (want != state.playing_type || lane != state.lane) {
    if (lane == state.lane) {  // the same model: only the knobs and trims move
      state.playing_type = want;
      lane->ramp_left = static_cast<int>(kChannelRampSeconds * sample_rate_);
      state.scene_changed = true;
    } else if (unheard) {
      start_on();
      state.scene_changed = true;
      park();
      mix.stale = taken = true;
    } else if (bypass) {
      state.channel_bypassed = true;  // first fade out what plays
      return;
    } else if (was_bypassed || state.bypass_send < 1.0f || state.bypass_feed < 1.0f) {
      mix.held += num_frames;
      return;
    } else {
      mix.from_type = state.playing_type;
      mix.from_lane = state.lane;
      mix.from_in = state.in_gain;
      mix.from_out = state.out_gain;
      state.in_gain = state.out_gain = {};
      start_on();
      mix.fade = 0.0f;
      mix.extra_load = std::max(lane->cost, 0.0f);
      const float load = std::max(steady_load_, 0.0f) + switch_load_ + mix.extra_load;
      if (load <= channel_load_limit_.load(std::memory_order_relaxed)) {
        mix.phase = Switch::kCrossfade;
        mix.wait = warmup();
        switch_load_ += mix.extra_load;
      } else {
        mix.phase = Switch::kDipOut;
        mix.dip_wait = warmup() - static_cast<int>(kBypassFadeSeconds * sample_rate_);
      }
      return;
    }
  }
  if (!bypass && mix.stale && unheard && (was_bypassed || taken)) state.bypass_wait = warmup();
  if (!bypass && !unheard) mix.stale = false;
  state.channel_bypassed = bypass;
  mix.held = 0;
}

// One buffer of a block between two channels. The old one is heard until the new
// one has listened for long enough, each with its own trims. RT-safe.
void AudioEngine::SwitchChannels(BlockState& state, int num_frames) {
  using Switch = TailMix::Switch;
  TailMix& mix = *state.tails;
  const int sides = IsAmpFamily(state.kind) ? 1 : 2;  // a model is mono
  float* const in[2] = {state.input_l[0].data(), state.input_r[0].data()};
  float* const out[2] = {state.output_l.data(), state.output_r.data()};
  float* const kept_in[2] = {mix.in_l.data(), mix.in_r.data()};
  float* const kept_out[2] = {mix.out_l.data(), mix.out_r.data()};
  const float step = static_cast<float>(1.0 / (kBypassFadeSeconds * sample_rate_));
  const auto curve = [](float x) { return x * x * (3.0f - 2.0f * x); };
  const auto scale = [&](float* const* audio, auto next) {
    for (int i = 0; i < num_frames; ++i) {
      const float gain = next();
      for (int s = 0; s < sides; ++s) audio[s][i] *= gain;
    }
  };
  const auto copy = [&](float* const* from, float* const* to) {
    for (int s = 0; s < sides; ++s) std::copy_n(from[s], num_frames, to[s]);
  };
  const auto run = [&](GainGlide& in_gain, GainGlide& out_gain) {
    const int glide = static_cast<int>(kBypassFadeSeconds * sample_rate_);
    in_gain.Aim(state.InputTrim(), false, glide);
    out_gain.Aim(state.OutputTrim(), false, glide);
    if (!in_gain.Unity()) scale(in, [&] { return in_gain.Next(); });
    RunLane(state, num_frames, {});
    if (!out_gain.Unity()) scale(out, [&] { return out_gain.Next(); });
  };
  const auto run_old = [&] {
    std::swap(state.playing_type, mix.from_type);
    std::swap(state.lane, mix.from_lane);
    run(mix.from_in, mix.from_out);
    std::swap(state.playing_type, mix.from_type);
    std::swap(state.lane, mix.from_lane);
  };
  const auto advance = [&] {
    if (mix.wait > 0) {
      --mix.wait;
    } else {
      mix.fade = std::min(mix.fade + step, 1.0f);
    }
    return curve(mix.fade);
  };

  switch (mix.phase) {
    case Switch::kNone: return;
    case Switch::kCrossfade: {
      copy(in, kept_in);
      run_old();
      copy(out, kept_out);
      copy(kept_in, in);
      run(state.in_gain, state.out_gain);
      for (int i = 0; i < num_frames; ++i) {
        const float share = advance();
        if (share >= 1.0f) continue;
        for (int s = 0; s < sides; ++s) out[s][i] = kept_out[s][i] + share * (out[s][i] - kept_out[s][i]);
      }
      break;
    }
    case Switch::kDipOut:
      run_old();
      mix.wait = 0;
      scale(out, [&] { return 1.0f - advance(); });
      break;
    case Switch::kDipIn:
      run(state.in_gain, state.out_gain);
      scale(out, advance);
      break;
  }
  if (sides == 1) std::copy_n(out[0], num_frames, out[1]);
  mix.running.store(mix.phase == Switch::kCrossfade ? 2 : 1, std::memory_order_relaxed);
  if (mix.fade < 1.0f) return;
  mix.from_lane = nullptr;
  if (mix.phase == Switch::kDipOut) {
    mix.phase = Switch::kDipIn;
    mix.fade = 0.0f;
    mix.wait = mix.dip_wait;
  } else {
    mix.phase = Switch::kNone;
  }
}

// The input, times `gain`, as late as the block's models, into bypass_l/r. RT-safe.
void AudioEngine::DelayBypassed(BlockState& state, float gain, int num_frames) {
  for (int i = 0; i < num_frames; ++i) {
    const size_t n = static_cast<size_t>(i);
    state.bypass_l[n] = std::exchange(state.channel_dry_l[state.channel_dry_pos], state.input_l[0][n] * gain);
    state.bypass_r[n] = std::exchange(state.channel_dry_r[state.channel_dry_pos], state.input_r[0][n] * gain);
    if (++state.channel_dry_pos == state.channel_dry_l.size()) state.channel_dry_pos = 0;
  }
}

// Tier 2.
void AudioEngine::DropUnusedLanes(BlockState& state) {
  if (state.channels) {
    DropUnusedVoices(state);
    return;
  }
  for (int t = 0; t < kMaxTypes; ++t) {
    if (std::any_of(state.scenes.begin(), state.scenes.end(), [&](const SceneSettings* scene) {
          return scene->type.load(std::memory_order_relaxed) == t;
        })) {
      continue;
    }
    for (int twin = 0; twin < kLanesPerType; ++twin) {
      auto& owner = state.lane_owners[LaneIndex(t, twin)];
      if (!owner) continue;
      if (state.lane == owner.get()) state.lane = nullptr;
      state.lanes[LaneIndex(t, twin)].store(nullptr, std::memory_order_release);
      owner.reset();
    }
  }
}

void AudioEngine::ReleaseUnusedTypes() {
  for (auto& [id, state] : block_states_) DropUnusedLanes(*state);
}

int AudioEngine::RunningLanes(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state && state->tails ? state->tails->running.load(std::memory_order_relaxed) : 0;
}

// Start of a block's buffer, audio thread: settle which scene it plays, and on
// which lane. No allocation, and no values are copied between scenes.
//
// A block that has no lane free yet stays on its scene for another buffer or two,
// at most the 10 ms it takes to fade one out. It then takes whichever scene is
// current by that time.
void AudioEngine::TakeScene(BlockState& state, int scene) {
  SceneSettings* const next = state.scenes[static_cast<size_t>(scene)];
  const int type = next->type.load(std::memory_order_acquire);
  const auto& values = next->values[static_cast<size_t>(type)];
  const auto play = [&](Lane* lane) {
    state.scene_changed = state.playing != nullptr && state.playing != next;
    state.playing = next;
    state.playing_type = type;
    state.lane = lane;
  };
  const auto same_values = [&](const Lane& lane) {
    for (size_t i = 0; i < values.size(); ++i) {
      if (lane.targets[i] != values[i].load(std::memory_order_relaxed)) return false;
    }
    return true;
  };
  // Start a lane on this scene, empty: what is left in its delay lines from last
  // time would come out as a click where the new sound joins it.
  const auto load_values = [&](Lane& lane) {
    std::visit(
        [](auto& d) {
          if constexpr (requires { d.Mute(); }) d.Mute();
        },
        lane.dsp);
    lane.giving_up = false;
    lane.gain = 1.0f;
    for (size_t i = 0; i < values.size(); ++i) {
      lane.targets[i] = values[i].load(std::memory_order_relaxed);
      lane.smoothed[i] = lane.targets[i];
    }
  };
  state.scene_changed = false;
  TailMix* const mix = state.tails.get();

  if (state.lane == nullptr) {
    Lane* const lane = state.lanes[LaneIndex(type)].load(std::memory_order_acquire);
    // A rig with scenes opens on its scene's sound, with nothing easing in.
    if (state.scene_owners[1]) load_values(*lane);
    play(lane);
    SettleLanes(state);
    return;
  }
  if (state.playing == next && state.playing_type == type) {
    // The scene it is on already. Edits ease, as in a rig without scenes.
    if (mix) {
      for (size_t i = 0; i < values.size(); ++i) {
        state.lane->targets[i] = values[i].load(std::memory_order_relaxed);
      }
    }
    return;
  }
  if (!mix) {
    if (state.playing != next) state.glide_frames_left = static_cast<int>(kSceneGlideSeconds * sample_rate_);
    play(state.lane);
    return;
  }
  if (state.playing_type == type && same_values(*state.lane)) {
    play(state.lane);
    return;
  }

  Lane* const lanes[kLanesPerType] = {state.lanes[LaneIndex(type, 0)].load(std::memory_order_acquire),
                                      state.lanes[LaneIndex(type, 1)].load(std::memory_order_acquire)};
  if (state.lane->dormant) {  // bypassed and silent: nothing to fade from
    load_values(*lanes[0]);
    play(lanes[0]);
    return;
  }
  if (TailSilenceSecondsFor(state.kind) == 0.0) {
    if (mix->from_lane) return;
    Lane* const other = lanes[state.lane == lanes[0] ? 1 : 0];
    mix->from_scene = state.playing;
    mix->from_type = state.playing_type;
    mix->from_lane = state.lane;
    mix->fade = 0.0f;
    mix->feed = 0.0f;
    mix->wait = static_cast<int>(SceneWarmupSeconds(state.kind) * sample_rate_) +
                static_cast<int>(state.dry_delay_l.size());
    load_values(*other);
    other->dormant = false;
    play(other);
    return;
  }

  // A reverb or delay. Best is a lane still ringing with these very values (going
  // back to the scene before), then an empty one, then the quietest.
  Lane* take = nullptr;
  Lane* quietest = nullptr;
  bool empty = false;
  for (Lane* const lane : lanes) {
    if (lane == state.lane) continue;
    if (!lane->dormant && !lane->giving_up && same_values(*lane)) {
      take = lane;
      empty = false;
      break;
    }
    if (lane->dormant && !take) {
      take = lane;
      empty = true;
    }
    if (!quietest || lane->giving_up || (!quietest->giving_up && lane->peak < quietest->peak)) quietest = lane;
  }
  if (!take) {
    quietest->giving_up = true;
    return;
  }
  Lane& old = *state.lane;
  old.silence_s = 0.0;
  if (NeedsEngineMix(state.kind)) {
    const double wet = std::clamp(old.smoothed[static_cast<size_t>(EngineMixIndexFor(state.kind))], 0.0, 1.0);
    const double level =
        std::clamp(old.smoothed[static_cast<size_t>(EngineLevelIndexFor(state.kind))], 0.0, 1.5);
    old.wet = static_cast<float>(wet * level);
  }
  if (empty) {
    load_values(*take);
    take->dormant = false;
  }
  play(take);
}

// Nothing is sounding: the playing lane takes the whole input at once, and the
// next scene may start on any lane without a fade.
void AudioEngine::SettleLanes(BlockState& state) {
  if (!state.tails) return;
  for (auto& slot : state.lanes) {
    Lane* const lane = slot.load(std::memory_order_acquire);
    if (!lane) continue;
    lane->send = lane == state.lane ? 1.0f : 0.0f;
    lane->dormant = true;
  }
  state.tails->from_lane = nullptr;
  state.tails->dry = -1.0f;
  state.tails->running.store(0, std::memory_order_relaxed);
}

// Run every lane that is still ringing into sum_l/r, and leave the playing one
// its share of the input in input_l/r. Returns false when only the playing one
// runs, which then costs nothing extra. RT-safe.
bool AudioEngine::RunRingingLanes(BlockState& state, int num_frames) {
  TailMix* const mix = state.tails.get();
  if (!mix) return false;
  state.lane->dormant = false;
  if (TailSilenceSecondsFor(state.kind) == 0.0) {  // see CrossfadeLanes
    mix->running.store(1, std::memory_order_relaxed);
    return false;
  }
  std::array<Lane*, kMaxTypes * kLanesPerType> ringing{};
  int count = 0;
  for (auto& slot : state.lanes) {
    Lane* const lane = slot.load(std::memory_order_acquire);
    if (lane && lane != state.lane && !lane->dormant) ringing[static_cast<size_t>(count++)] = lane;
  }
  mix->running.store(count + 1, std::memory_order_relaxed);
  if (count == 0) return false;

  const size_t frames = static_cast<size_t>(num_frames);
  std::copy_n(state.input_l[0].data(), frames, mix->in_l.data());
  std::copy_n(state.input_r[0].data(), frames, mix->in_r.data());
  std::fill_n(mix->sum_l.data(), frames, 0.0f);
  std::fill_n(mix->sum_r.data(), frames, 0.0f);
  mix->peak = 0.0f;
  const float step = static_cast<float>(1.0 / (kBypassFadeSeconds * sample_rate_));
  const double hold_s = TailSilenceSecondsFor(state.kind);
  float share = 1.0f;
  for (int k = 0; k < count; ++k) {
    Lane& lane = *ringing[static_cast<size_t>(k)];
    for (size_t i = 0; i < frames; ++i) {
      lane.send = std::max(lane.send - step, 0.0f);
      mix->lane_l[i] = mix->in_l[i] * lane.send;
      mix->lane_r[i] = mix->in_r[i] * lane.send;
      state.input_l[0][i] -= mix->lane_l[i];
      state.input_r[0][i] -= mix->lane_r[i];
    }
    const float* in[2] = {mix->lane_l.data(), mix->lane_r.data()};
    float* out[2] = {mix->out_l.data(), mix->out_r.data()};
    std::visit(
        [&](auto& d) {
          using T = std::decay_t<decltype(d)>;
          if constexpr (!std::is_same_v<T, std::monostate> && !std::is_same_v<T, dsp::NamAmp>) {
            d.Process(in, out, num_frames);
          }
        },
        lane.dsp);
    float peak = 0.0f;
    for (size_t i = 0; i < frames; ++i) {
      if (lane.giving_up) lane.gain = std::max(lane.gain - step, 0.0f);
      peak = std::max({peak, std::fabs(mix->out_l[i]), std::fabs(mix->out_r[i])});
      mix->sum_l[i] += mix->out_l[i] * lane.wet * lane.gain;
      mix->sum_r[i] += mix->out_r[i] * lane.wet * lane.gain;
    }
    lane.peak = peak * lane.wet;
    mix->peak = std::max(mix->peak, peak);
    lane.silence_s = lane.send <= 0.0f && peak < kTailSilencePeak
                         ? lane.silence_s + num_frames / sample_rate_
                         : 0.0;
    lane.dormant = lane.silence_s >= hold_s;
    if (lane.giving_up && lane.gain <= 0.0f && lane.send <= 0.0f) lane.dormant = true;
    share -= lane.send;
  }
  state.lane->send = share;
  return true;
}

// Swap which reverb algorithm backs a block. This *replaces* the DSP
// object, so it allocates and is Tier 2 (must not run concurrently with
// Process()) - algorithm choice is a deliberate user action, not automation.
// The new object is re-prepared at the engine's current sample rate and its own
// defaults are seeded into the param mirror, because each algorithm has a
// different param table (which is also why a UI should drive reverb through
// SetReverbControl rather than raw indices).
void AudioEngine::SetReverbAlgorithm(BlockId id, ReverbAlgorithm algorithm) {
  BlockState* state = FindBlock(id);
  if (!state || state->kind != graph::BlockKind::kReverb) return;
  const int type = static_cast<int>(algorithm);
  if (type < 0 || type >= kMaxTypes) return;
  // Redundant resend (the UI replays the full param object, algorithm
  // included, on every knob turn): rebuilding would wipe the ringing tail
  // and reseed every param to defaults, so it must be a no-op.
  if (state->Edit().type == type) return;

  PrepareLane(*state, type);
  SceneSettings& scene = state->Edit().scene;
  const Lane& lane = *state->lanes[LaneIndex(type)].load(std::memory_order_relaxed);
  for (size_t i = 0; i < lane.defaults.size(); ++i) {
    scene.values[static_cast<size_t>(type)][i].store(lane.defaults[i], std::memory_order_relaxed);
  }
  scene.type.store(type, std::memory_order_release);
  DropUnusedLanes(*state);
}

// ── Delay model choice ──────────────────────────────────────────────────

// Switch a delay block's model (Digital / Tape / Analog). Unlike the reverb
// algorithms this keeps the same DSP object - only what happens inside the
// feedback loop changes - so the delay buffer's contents survive and a repeat
// in flight isn't cut off. No-op for other kinds.
void AudioEngine::SetDelayModel(BlockId id, dsp::Delay::Model model) {
  BlockState* state = FindBlock(id);
  if (!state || state->kind != graph::BlockKind::kDelay) return;

  if (scenes_enabled_.load(std::memory_order_relaxed)) {
    // Each model is a type of its own; as below, it starts from its defaults
    // apart from Mix and Level.
    const int type = static_cast<int>(model);
    if (type < 0 || type >= kDelayModelCount) return;
    PrepareLane(*state, type);
    SelectType(*state, type);
    const auto view = state->Edit();
    for (int i = 0; i < dsp::Delay::ParamCount(); ++i) {
      if (i == dsp::Delay::kMixParam || i == dsp::Delay::kLevelParam) continue;
      view.values[static_cast<size_t>(i)].store(view.lane.defaults[static_cast<size_t>(i)],
                                                std::memory_order_relaxed);
    }
    DropUnusedLanes(*state);
    return;
  }

  auto* delay = std::get_if<dsp::Delay>(&state->Edit().lane.dsp);
  if (!delay) return;

  // Preserve engine mix/level across model switches (hybrid dry/wet, #263).
  float savedMix = 1.0f;
  float savedLevel = 1.0f;
  bool hadMix = false;
  bool hadLevel = false;
  if (NeedsEngineMix(state->kind)) {
    const int mixIdx = EngineMixIndexFor(state->kind);
    if (mixIdx < state->Edit().lane.param_count.load(std::memory_order_relaxed)) {
      savedMix = state->Edit().values[static_cast<size_t>(mixIdx)].load(std::memory_order_relaxed);
      hadMix = true;
    }
    if (NeedsEngineLevel(state->kind)) {
      const int levelIdx = EngineLevelIndexFor(state->kind);
      if (levelIdx < state->Edit().lane.param_count.load(std::memory_order_relaxed)) {
        savedLevel = state->Edit().values[static_cast<size_t>(levelIdx)].load(std::memory_order_relaxed);
        hadLevel = true;
      }
    }
  }
  delay->SetModel(model);
  SeedParamsFromDsp(*state);
  if (hadMix) {
    const int mixIdx = EngineMixIndexFor(state->kind);
    state->Edit().values[static_cast<size_t>(mixIdx)].store(savedMix, std::memory_order_relaxed);
  }
  if (hadLevel) {
    const int levelIdx = EngineLevelIndexFor(state->kind);
    state->Edit().values[static_cast<size_t>(levelIdx)].store(savedLevel, std::memory_order_relaxed);
  }
  // Same param table across delay models, so the policy is unchanged - this
  // just re-seeds the live ramp state from the (re-defaulted) mirror.
  SeedSmoothing(*state);
}

// ── Mono Synth config (#592) ────────────────────────────────────────────

// Tier 1: rebuilds a SynthConfig from the atomics, applies the one field,
// sanitizes the whole and stores it back, then bumps the version the audio
// thread watches. Concurrent writers to the same block could interleave a
// field; the front ends drive this from one control thread.
void AudioEngine::SetSynthConfigField(BlockId id, int field, int32_t value) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state || field < 0 || field >= SynthFieldCount(state->kind)) return;
  if (state->kind != graph::BlockKind::kSynth) {  // fields that don't constrain each other
    const int32_t v = state->kind == graph::BlockKind::kPolySynth ? dsp::ClampPolySynthField(field, value)
                                                                  : dsp::ClampFmField(field, value);
    if (state->Edit().scene.synth_config[static_cast<size_t>(field)].exchange(v, std::memory_order_relaxed) != v) {
      state->synth_config_version.fetch_add(1, std::memory_order_release);
    }
    return;
  }
#if OPENAXE_BLOCK_SYNTH_COMPILED
  auto& stored = state->Edit().scene.synth_config;
  dsp::SynthConfig config;
  for (int f = 0; f < dsp::kSynthConfigFieldCount; ++f) {
    dsp::SetSynthConfigField(config, f,
                             stored[static_cast<size_t>(f)].load(std::memory_order_relaxed));
  }
  dsp::SetSynthConfigField(config, field, value);
  dsp::SanitizeSynthConfig(config);
  bool changed = false;
  for (int f = 0; f < dsp::kSynthConfigFieldCount; ++f) {
    const int32_t v = dsp::GetSynthConfigField(config, f);
    auto& slot = stored[static_cast<size_t>(f)];
    if (slot.load(std::memory_order_relaxed) != v) {
      slot.store(v, std::memory_order_relaxed);
      changed = true;
    }
  }
  if (changed) state->synth_config_version.fetch_add(1, std::memory_order_release);
#else
  (void)value;
#endif
}

// Tier 1. One writer at a time, as the other setters.
bool AudioEngine::SetSynthPatch(BlockId id, const int32_t* fields, int field_count, const float* params,
                                int param_count) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state || state->kind != graph::BlockKind::kFmSynth || !fields || !params ||
      field_count != dsp::kFmFieldCount || param_count != dsp::FmSynthBlock::kParams ||
      !std::all_of(params, params + param_count, [](float v) { return std::isfinite(v); })) {
    return false;
  }
  state->synth_patch_version.fetch_add(1, std::memory_order_relaxed);
  std::atomic_thread_fence(std::memory_order_release);
  auto& stored = state->Edit().scene.synth_config;
  for (int f = 0; f < field_count; ++f) {
    stored[static_cast<size_t>(f)].store(dsp::ClampFmField(f, fields[f]), std::memory_order_relaxed);
  }
  for (int i = 0; i < param_count; ++i) SetParam(id, i, params[i]);
  state->synth_patch_version.fetch_add(1, std::memory_order_release);
  return true;
}

bool AudioEngine::GetFmOperatorLevels(BlockId id, float* levels) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || !levels || state->kind != graph::BlockKind::kFmSynth) return false;
  for (size_t o = 0; o < state->fm_levels.size(); ++o) levels[o] = state->fm_levels[o].load(std::memory_order_relaxed);
  return true;
}

bool AudioEngine::SetFmSolo(BlockId id, int op) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state || state->kind != graph::BlockKind::kFmSynth) return false;
  state->fm_solo.store(op >= 0 && op < dsp::kFmOperators ? op : -1, std::memory_order_relaxed);
  return true;
}

int32_t AudioEngine::GetSynthConfigField(BlockId id, int field) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || field < 0 || field >= SynthFieldCount(state->kind)) return 0;
  return state->Edit().scene.synth_config[static_cast<size_t>(field)].load(std::memory_order_relaxed);
}

bool AudioEngine::GetSynthTracking(BlockId id, float* hz, float* confidence, bool* gate) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || !graph::IsSynthKind(state->kind)) return false;
  if (hz) *hz = state->synth_hz.load(std::memory_order_relaxed);
  if (confidence) *confidence = state->synth_confidence.load(std::memory_order_relaxed);
  if (gate) *gate = state->synth_gate.load(std::memory_order_relaxed);
  return true;
}

// ── Synth MIDI (#593) ───────────────────────────────────────────────────

void AudioEngine::PushSynthMidi(const uint8_t* data, int size, int sample_offset) {
  synth_midi_->Push(data, size, sample_offset);
}

void AudioEngine::SynthAllNotesOff() { synth_midi_->PushEvent({0, 0xFF, 0, 0}); }

uint64_t AudioEngine::SynthMidiDropped() const {
  return synth_midi_->Dropped() + synth_pending_dropped_pub_.load(std::memory_order_relaxed);
}

// Audio thread, start of Process(): drop what the previous call already
// played, rebase the rest onto this call, then merge in everything newly
// queued, keeping the list sorted by offset (stable: same-offset messages
// stay in arrival order).
void AudioEngine::PrepareSynthMidi(int num_frames) {
  const int shift = synth_last_frames_;
  int kept = 0;
  for (int i = 0; i < synth_pending_count_; ++i) {
    dsp::SynthMidiQueue::Event e = synth_pending_[static_cast<size_t>(i)];
    if (e.offset < shift) continue;
    e.offset -= shift;
    synth_pending_[static_cast<size_t>(kept++)] = e;
  }
  synth_pending_count_ = kept;
  synth_last_frames_ = num_frames;

  const int horizon = static_cast<int>(2.0 * sample_rate_);
  std::array<dsp::SynthMidiQueue::Event, 128> batch;
  for (;;) {
    const int n = synth_midi_->Drain(batch.data(), static_cast<int>(batch.size()));
    if (n == 0) break;
    for (int k = 0; k < n; ++k) {
      dsp::SynthMidiQueue::Event e = batch[static_cast<size_t>(k)];
      e.offset = std::clamp(e.offset, 0, horizon);
      if (synth_pending_count_ == kMaxPendingSynthMidi) {
        // Full: the earliest pending message goes, as in the queue itself.
        std::copy(synth_pending_.begin() + 1, synth_pending_.end(), synth_pending_.begin());
        --synth_pending_count_;
        ++synth_pending_dropped_;
      }
      int at = synth_pending_count_;
      while (at > 0 && synth_pending_[static_cast<size_t>(at - 1)].offset > e.offset) {
        synth_pending_[static_cast<size_t>(at)] = synth_pending_[static_cast<size_t>(at - 1)];
        --at;
      }
      synth_pending_[static_cast<size_t>(at)] = e;
      ++synth_pending_count_;
    }
  }
  synth_pending_dropped_pub_.store(synth_pending_dropped_, std::memory_order_relaxed);
}

// Hands a synth block the pending messages that fall inside [start, end) of
// this call, re-based onto that sub-block.
void AudioEngine::DeliverSynthMidi(BlockState& state, int start, int end) {
  WithSynth(state.lane->dsp, [&](auto& synth) {
    state.synth_bypass_released = false;
    for (int i = 0; i < synth_pending_count_; ++i) {
      const dsp::SynthMidiQueue::Event& e = synth_pending_[static_cast<size_t>(i)];
      if (e.offset >= end) break;
      if (e.offset >= start) synth.Midi(e.offset - start, e.status, e.data1, e.data2);
    }
  });
}

// ── Looper (#715) ───────────────────────────────────────────────────────

void AudioEngine::PushLooperCommand(dsp::LooperCommand command, int sample_offset) {
  const uint32_t offset = static_cast<uint32_t>(std::max(sample_offset, 0));
  uint32_t written = looper_written_.load(std::memory_order_relaxed);
  do {
    if (written - looper_read_.load(std::memory_order_acquire) >= kLooperQueue) return;
  } while (!looper_written_.compare_exchange_weak(written, written + 1, std::memory_order_relaxed));
  looper_queue_[written % kLooperQueue].store((uint64_t{offset} << 8) | (static_cast<uint64_t>(command) + 1),
                            std::memory_order_release);
}

void AudioEngine::PressLooperPedal(dsp::LooperCommand command, bool has_release, int sample_offset) {
  PushLooperCommand(command, sample_offset);
  if (!has_release) ReleaseLooperPedal(command, sample_offset);
}

void AudioEngine::ReleaseLooperPedal(dsp::LooperCommand command, int sample_offset) {
  if (command == dsp::LooperCommand::kCyclePress) PushLooperCommand(dsp::LooperCommand::kCycleRelease, sample_offset);
}

// Audio thread, once per Process(). Without a Looper the commands are dropped.
void AudioEngine::DrainLooperCommands(dsp::Looper* looper) {
  const double horizon = 2.0 * sample_rate_;
  for (uint32_t n = 0; n < kLooperQueue; ++n) {
    const uint32_t read = looper_read_.load(std::memory_order_relaxed);
    const uint64_t packed = looper_queue_[read % kLooperQueue].exchange(0, std::memory_order_acquire);
    if (packed == 0) return;
    looper_read_.store(read + 1, std::memory_order_release);
#if OPENAXE_BLOCK_LOOPER_COMPILED
    if (looper) {
      looper->Command(static_cast<int>(std::min(static_cast<double>(packed >> 8), horizon)),
                      static_cast<dsp::LooperCommand>((packed & 0xFF) - 1));
    }
#else
    (void)looper;
    (void)horizon;
#endif
  }
}

#if OPENAXE_BLOCK_LOOPER_COMPILED
void AudioEngine::PublishLooper(const dsp::Looper& looper) {
  const dsp::LooperStatus s = looper.Status();
  const int32_t fields[kLooperStatusFieldCount] = {
      static_cast<int32_t>(s.state), static_cast<int32_t>(s.position), static_cast<int32_t>(s.length),
      static_cast<int32_t>(s.max_length), s.half_speed, s.reverse, s.once, s.can_undo, s.can_redo,
      s.unsaved, s.beats_left, s.bars, s.beats, s.beat_unit, s.off_grid};
  for (size_t i = 0; i < looper_status_.size(); ++i) {
    looper_status_[i].store(fields[i], std::memory_order_relaxed);
  }
}

// Audio thread. Copies at most 64 times as fast as the audio runs, so that saving a
// long loop costs each buffer next to nothing.
void AudioEngine::ServeLoopRequest(dsp::Looper& looper, int num_frames) {
  LoopRequestState expected = LoopRequestState::kPosted;
  if (!loop_request_state_.compare_exchange_strong(expected, LoopRequestState::kRunning,
                                                   std::memory_order_acquire, std::memory_order_relaxed)) {
    return;
  }
  LoopRequest& r = loop_request_;
  LoopRequestState next = LoopRequestState::kDone;
  if (r.op == dsp::LoopTransfer::kRead || r.op == dsp::LoopTransfer::kLoadWrite) {
    const int frames = std::min(r.frames - r.moved, 64 * num_frames);
    const int moved = looper.Transfer(r.op, r.offset + r.moved, r.audio + 2 * static_cast<ptrdiff_t>(r.moved), frames);
    r.moved += moved;
    r.result = moved == frames ? r.moved : 0;
    if (moved == frames && r.moved < r.frames) next = LoopRequestState::kPosted;
  } else {
    r.result = looper.Transfer(r.op, r.offset, r.audio, r.frames);
  }
  loop_request_state_.store(next, std::memory_order_release);
}
#endif

int AudioEngine::TransferLoop(dsp::LoopTransfer op, int offset, float* audio, int frames) {
#if OPENAXE_BLOCK_LOOPER_COMPILED
  for (auto& [id, state] : block_states_) {
    if (state->kind != graph::BlockKind::kLooper) continue;
    dsp::Looper& looper = std::get<dsp::Looper>(state->Edit().lane.dsp);
    const int result = looper.Transfer(op, offset, audio, frames);
    PublishLooper(looper);
    return result;
  }
#else
  (void)op, (void)offset, (void)audio, (void)frames;
#endif
  return 0;
}

bool AudioEngine::TransferLoopWhileProcessing(dsp::LoopTransfer op, int offset, float* audio, int frames,
                                              int timeout_ms, int* result) {
  if (!has_looper_.load(std::memory_order_relaxed)) {
    *result = 0;
    return true;
  }
  loop_request_ = {op, offset, audio, frames, 0, 0};
  loop_request_state_.store(LoopRequestState::kPosted, std::memory_order_release);
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
  for (;;) {
    if (loop_request_state_.load(std::memory_order_acquire) == LoopRequestState::kDone) break;
    if (std::chrono::steady_clock::now() >= deadline) {
      // Take it back, unless the audio thread has it right now.
      LoopRequestState expected = LoopRequestState::kPosted;
      if (loop_request_state_.compare_exchange_strong(expected, LoopRequestState::kIdle, std::memory_order_acquire)) {
        return false;
      }
    }
    std::this_thread::sleep_for(std::chrono::microseconds(500));
  }
  *result = loop_request_.result;
  loop_request_state_.store(LoopRequestState::kIdle, std::memory_order_relaxed);
  return true;
}

bool AudioEngine::GetLooperStatus(int32_t* out, int count) const {
  if (!out || !has_looper_.load(std::memory_order_relaxed)) return false;
  for (int i = 0; i < std::min(count, kLooperStatusFieldCount); ++i) {
    out[i] = looper_status_[static_cast<size_t>(i)].load(std::memory_order_relaxed);
  }
  return true;
}

// ── Per-block state readers for serialization (issue #119) ──────────────

// Which reverb algorithm currently backs a block. It is the
// current scene's type. kHall for anything else (the default every
// new reverb block starts on).
ReverbAlgorithm AudioEngine::GetReverbAlgorithm(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || state->kind != graph::BlockKind::kReverb) return ReverbAlgorithm::kHall;
  return static_cast<ReverbAlgorithm>(state->Edit().type);
}

// Which delay character the block plays through. Read from the atomic param
// MIRROR rather than the DSP object: a SetParam('model', n) write lands in
// the mirror immediately but reaches the DSP only on the next Process()
// buffer, and serialization must capture what the user set, not what the DSP
// object last heard. The mirror is seeded from the DSP on every
// re-seed/re-prepare, so the two agree except inside that window - and the
// mirror is the authoritative side of it. kDigital for anything that isn't a
// kDelay block or whose table somehow lacks the symbol.
dsp::Delay::Model AudioEngine::GetDelayModel(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || state->kind != graph::BlockKind::kDelay) return dsp::Delay::Model::kDigital;
  const int pc = state->Edit().lane.param_count.load(std::memory_order_relaxed);
  for (int i = 0; i < pc; ++i) {
    const std::optional<ParamDescriptor> info = ParamInfo(id, i);
    if (info && info->symbol && std::strcmp(info->symbol, "model") == 0) {
      const int value = static_cast<int>(std::lround(GetParam(id, i)));
      if (value >= 0 && value <= 2) {
        return static_cast<dsp::Delay::Model>(value);
      }
      break;
    }
  }
  return dsp::Delay::Model::kDigital;
}

// The amp calibration gates - true once the model defined the level or the
// caller wrote the param explicitly (see BlockState's doc comment).
bool AudioEngine::IsAmpInputLevelActive(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || !IsAmpFamily(state->kind)) return false;
  return state->Edit().model.input_level_active.load(std::memory_order_relaxed);
}

bool AudioEngine::IsAmpOutputLevelActive(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || !IsAmpFamily(state->kind)) return false;
  return state->Edit().model.output_level_active.load(std::memory_order_relaxed);
}

// ── Bypass / master bus ────────────────────────────────────────────────

// Skip a block's DSP, passing its port-0 input through to its output. The
// block's I/O trims still apply (they stage the block, not its DSP), and the
// DSP object is kept, so unbypassing doesn't re-prepare anything. Process()
// crossfades the switch (BeginFadeBypass / SplitTailBypass).
// Real-time safe, callable from any thread.
void AudioEngine::SetBypass(BlockId id, bool bypassed) {
  BlockState* state = FindBlockThreadSafe(id);
  if (state) state->Edit().scene.bypassed.store(bypassed, std::memory_order_relaxed);
}

// Per-block I/O staging gain, 1.0 = unity. These four are the user-facing
// Input/Output knobs for every block kind, and are deliberately separate from
// the amp family's input_level/output_level params, which carry the loaded NAM
// capture's dBu calibration (see engine.h). Lock-free; any thread.
void AudioEngine::SetInputTrim(BlockId id, float gain) {
  BlockState* state = FindBlockThreadSafe(id);
  if (state) state->Edit().input_trim.store(gain, std::memory_order_relaxed);
}

// Current input trim, 1.0 (unity) for unknown blocks.
float AudioEngine::GetInputTrim(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state ? state->Edit().input_trim.load(std::memory_order_relaxed) : 1.0f;
}

// Output-side trim, applied after the block's DSP (or after the bypass copy).
void AudioEngine::SetOutputTrim(BlockId id, float gain) {
  BlockState* state = FindBlockThreadSafe(id);
  if (state) state->Edit().output_trim.store(gain, std::memory_order_relaxed);
}

// Current output trim, 1.0 (unity) for unknown blocks.
float AudioEngine::GetOutputTrim(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state ? state->Edit().output_trim.load(std::memory_order_relaxed) : 1.0f;
}

// Whether a block is bypassed; false for unknown ids.
bool AudioEngine::IsBypassed(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state && state->Edit().scene.bypassed.load(std::memory_order_relaxed);
}

// The output bus, applied after the graph and before the host's buffers.
// All four of these are lock-free and callable from any thread.
void AudioEngine::SetMasterLevel(float level) {
  master_level_.store(level, std::memory_order_relaxed);
}

// Current master level.
float AudioEngine::GetMasterLevel() const { return master_level_.load(std::memory_order_relaxed); }

// Master mute - independent of the tuner mute, so neither clears the other.
void AudioEngine::SetMasterMuted(bool muted) {
  master_muted_.store(muted, std::memory_order_relaxed);
}

// Whether the master mute is engaged.
bool AudioEngine::IsMasterMuted() const { return master_muted_.load(std::memory_order_relaxed); }

// A second, independent mute source, so a tuner overlay can silence the output
// without disturbing whatever the user set the master mute to.
void AudioEngine::SetTunerMuted(bool muted) { tuner_muted_.store(muted, std::memory_order_relaxed); }

// Whether the tuner mute is engaged.
bool AudioEngine::IsTunerMuted() const { return tuner_muted_.load(std::memory_order_relaxed); }

// ── Multi-I/O rail ports (issue #697) ───────────────────────────────────

const float* AudioEngine::GlidePort(GainGlide& glide, float target, int num_frames, int glide_frames) {
  glide.Aim(target, true, glide_frames);
  if (glide.Settled()) return nullptr;
  for (int i = 0; i < num_frames; ++i) port_gain_[static_cast<size_t>(i)] = glide.Next();
  return port_gain_.data();
}

void AudioEngine::RestartPorts() {
  for (auto& line : port_delays_) line.Restart();
  dc_offsets_ = {};
  for (auto& cfg : rail_in_cfg_) cfg.glide = {};
  for (auto& cfg : rail_out_cfg_) cfg.glide = {};
}

void AudioEngine::SetRailInputConfig(int port, int hw_code, float trim, bool muted) {
  if (port < 0 || port >= graph::kMaxRailInputs) return;
  int l = 0, r = 0;
  const int valid_code = (hw_code == 0 || DecodeRelayHardware(hw_code, l, r)) ? hw_code : 0;
  auto& cfg = rail_in_cfg_[static_cast<size_t>(port)];
  cfg.hw_code.store(valid_code, std::memory_order_relaxed);
  cfg.trim.store(std::clamp(trim, 0.0f, 4.0f), std::memory_order_relaxed);
  cfg.muted.store(muted, std::memory_order_relaxed);
}

void AudioEngine::SetRailOutputConfig(int port, int hw_code, float level, bool muted) {
  if (port < 0 || port >= graph::kMaxRailOutputs) return;
  int l = 0, r = 0;
  const int valid_code = (hw_code == 0 || DecodeRelayHardware(hw_code, l, r)) ? hw_code : 0;
  auto& cfg = rail_out_cfg_[static_cast<size_t>(port)];
  cfg.hw_code.store(valid_code, std::memory_order_relaxed);
  cfg.level.store(std::clamp(level, 0.0f, 2.0f), std::memory_order_relaxed);
  cfg.muted.store(muted, std::memory_order_relaxed);
}

int AudioEngine::LatencySamples() const {
  return port_delays_[0].latency.load(std::memory_order_relaxed) + PortWaits()[0];
}

void AudioEngine::SetRailOutputLowLatency(int port, bool low_latency) {
  if (port < 0 || port >= graph::kMaxRailOutputs) return;
  rail_out_cfg_[static_cast<size_t>(port)].low_latency.store(low_latency, std::memory_order_relaxed);
}

int AudioEngine::GetRailOutputHwCode(int port) const {
  if (port < 0 || port >= graph::kMaxRailOutputs) return 0;
  return rail_out_cfg_[static_cast<size_t>(port)].hw_code.load(std::memory_order_relaxed);
}

void AudioEngine::SetRailAuxHwBypass(bool bypass) {
  rail_aux_hw_bypass_.store(bypass, std::memory_order_relaxed);
}

namespace {
void CopyRailPort(const std::vector<float>& src_l, const std::vector<float>& src_r, float* out_l,
                  float* out_r, int num_frames) {
  const int n = std::min(num_frames, static_cast<int>(src_l.size()));
  if (out_l) {
    if (n > 0) std::memcpy(out_l, src_l.data(), static_cast<size_t>(n) * sizeof(float));
    if (n < num_frames) std::fill_n(out_l + n, num_frames - n, 0.0f);
  }
  if (out_r) {
    if (n > 0) std::memcpy(out_r, src_r.data(), static_cast<size_t>(n) * sizeof(float));
    if (n < num_frames) std::fill_n(out_r + n, num_frames - n, 0.0f);
  }
}
}  // namespace

void AudioEngine::CopyRailOutput(int port, float* out_l, float* out_r, int num_frames) const {
  if (port < 0 || port >= graph::kMaxRailOutputs || num_frames <= 0) return;
  CopyRailPort(rail_out_l_[static_cast<size_t>(port)], rail_out_r_[static_cast<size_t>(port)],
               out_l, out_r, num_frames);
}

void AudioEngine::CopyRailInput(int port, float* out_l, float* out_r, int num_frames) const {
  if (port < 0 || port >= graph::kMaxRailInputs || num_frames <= 0) return;
  CopyRailPort(rail_in_l_[static_cast<size_t>(port)], rail_in_r_[static_cast<size_t>(port)],
               out_l, out_r, num_frames);
}

bool AudioEngine::RailOutputBuffers(int port, int num_frames, float*& left, float*& right) {
  if (port < 0 || port >= graph::kMaxRailOutputs) return false;
  auto& l = rail_out_l_[static_cast<size_t>(port)];
  auto& r = rail_out_r_[static_cast<size_t>(port)];
  if (static_cast<int>(l.size()) < num_frames || static_cast<int>(r.size()) < num_frames) {
    return false;
  }
  left = l.data();
  right = r.data();
  return true;
}

void AudioEngine::SetRailLiveState(int audition_port, bool live_muted) {
  rail_audition_port_.store(std::clamp(audition_port, -1, graph::kMaxRailInputs - 1),
                            std::memory_order_relaxed);
  rail_live_muted_.store(live_muted, std::memory_order_relaxed);
}

// ── Metering ────────────────────────────────────────────────────────────

// Recent peak |sample| (see PeakMeter) across the block's output, 0 for
// unknown ids. Peak rather than RMS because this drives clip-aware level
// meters; a UI that wants ballistics smooths it itself.
float AudioEngine::GetMeter(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state ? state->meter.Read() : 0.0f;
}

void AudioEngine::SetMasterTap(bool enabled) {
  master_tap_enabled_.store(enabled, std::memory_order_relaxed);
}

// Most recent `count` mono samples (oldest first) of the master bus, before the mute.
// 0 if the tap is off or has not yet accumulated `count` frames.
int AudioEngine::GetMasterSamples(float* out, int count) const {
  if (!out || count <= 0 || !master_tap_enabled_.load(std::memory_order_relaxed)) return 0;
  count = std::min(count, static_cast<int>(kBlockTapSize));
  const uint32_t pos = master_tap_pos_.load(std::memory_order_acquire);
  if (pos < static_cast<uint32_t>(count)) return 0;
  const uint32_t first = pos - static_cast<uint32_t>(count);
  for (int i = 0; i < count; ++i) out[i] = master_tap_[(first + static_cast<uint32_t>(i)) & (kBlockTapSize - 1)];
  return count;
}

void AudioEngine::SetBlockTap(BlockId id, bool enabled) {
  BlockState* state = FindBlockThreadSafe(id);
  if (!state) return;
  state->tap_enabled.store(enabled, std::memory_order_relaxed);
}

// Copy the most recent `count` mono samples (oldest first) of the block's input
// (tap 0) or output (tap 1) into `out`. Returns how many were written: 0 for an
// unknown id, a tap that is off, or one that has not yet filled `count` frames.
int AudioEngine::GetBlockSamples(BlockId id, int tap, float* out, int count) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || !out || count <= 0 || !state->tap_enabled.load(std::memory_order_relaxed)) return 0;
  count = std::min(count, static_cast<int>(kBlockTapSize));
  const uint32_t pos = state->tap_pos.load(std::memory_order_acquire);
  if (pos < static_cast<uint32_t>(count)) return 0;
  const auto& ring = tap == 0 ? state->tap_in : state->tap_out;
  const uint32_t first = pos - static_cast<uint32_t>(count);
  for (int i = 0; i < count; ++i) out[i] = ring[(first + static_cast<uint32_t>(i)) & (kBlockTapSize - 1)];
  return count;
}

// Recent post-input-trim peak - the level the block's
// DSP actually received - 0 for unknown ids. Pairs with GetMeter (the
// post-output-trim peak) for per-block IN/OUT gain-staging meters.
float AudioEngine::GetInputMeter(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  return state ? state->input_meter.Read() : 0.0f;
}

// Peak of one mixer input after its level, pan, phase, mute and solo, before the
// inputs are summed. -1 if the block is not a mixer or has no such input.
float AudioEngine::GetMixerInputMeter(BlockId id, int input) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state || state->kind != graph::BlockKind::kMixer || input < 0 ||
      input >= graph::kMixerInputCount) {
    return -1.0f;
  }
  return state->strip_meter[static_cast<size_t>(input)].Read();
}

// What fraction of one buffer's real-time budget the last Process() call used
// (0.5 = half the available time). Measured with a steady_clock read at each
// end of Process, so it includes everything the audio thread did, and it is the
// number a UI should surface as "CPU" - not a process-wide figure.
float AudioEngine::GetCpuLoad() const { return cpu_load_.load(std::memory_order_relaxed); }

// Compressor gain reduction in dB (≤0), 0 if unknown or not a compressor/gate. Tier 1.
float AudioEngine::GetGainReduction(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state) return 0.0f;
  return std::visit(
      [](auto& dsp) -> float {
        using T = std::decay_t<decltype(dsp)>;
#if OPENAXE_BLOCK_COMPRESSOR_COMPILED
        if constexpr (std::is_same_v<T, dsp::Compressor>) return dsp.GetGainReductionDb();
#endif
#if OPENAXE_BLOCK_MULTIBAND_COMPRESSOR_COMPILED
        if constexpr (std::is_same_v<T, dsp::MultibandCompressor>) return dsp.GetGainReductionDb();
#endif
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
        if constexpr (std::is_same_v<T, dsp::NoiseGate>) return dsp.GetGainReductionDb();
#endif
        return 0.0f;
      },
      state->Edit().lane.dsp);
}

// One band's gain reduction in dB (≤0). Positive when there is no such band. Tier 1.
float AudioEngine::GetBandGainReduction(BlockId id, int band) const {
  constexpr float kNoSuchBand = 1.0f;
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state) return kNoSuchBand;
#if OPENAXE_BLOCK_MULTIBAND_COMPRESSOR_COMPILED
  if (const auto* dsp = std::get_if<dsp::MultibandCompressor>(&state->Edit().lane.dsp)) {
    if (band >= 0 && band < dsp::MultibandCompressor::kBandCount) return dsp->GetBandGainReductionDb(band);
  }
#endif
  (void)band;
  return kNoSuchBand;
}

// Gate openness 0..1 (1 = open), 0 if unknown or not a gate. Tier 1.
float AudioEngine::GetGateGain(BlockId id) const {
  const BlockState* state = FindBlockThreadSafe(id);
  if (!state) return 0.0f;
  return std::visit(
      [](auto& dsp) -> float {
        using T = std::decay_t<decltype(dsp)>;
#if OPENAXE_BLOCK_NOISE_GATE_COMPILED
        if constexpr (std::is_same_v<T, dsp::NoiseGate>) return dsp.GetGateGain();
#endif
        return 0.0f;
      },
      state->Edit().lane.dsp);
}

}  // namespace openaxe::engine
