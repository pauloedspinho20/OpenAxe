#include "openaxe/dsp/fm_synth_block.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <string>
#include <vector>

#include "internal/synth_note_input.h"

namespace openaxe::dsp {

namespace {

enum Param : int {
  kOp1Level,
  kOp6Level = kOp1Level + 5,
  kBrightness,
  kFeedback,
  kAttack,
  kDecay,
  kRelease,
  kInputMod,
  kCharacter,
  kLfoRate,
  kLfoPitch,
  kLfoAmp,
  kCutoff,
  kResonance,
  kFilterEnv,
  kFAttack,
  kFDecay,
  kFSustain,
  kFRelease,
  kUnisonDetune,
  kSpread,
  kGlide,
  kVelocity,
  kTrackingSens,
  kBlend,
  kLevel,
  kParamCount,
};
static_assert(kParamCount == FmSynthBlock::kParams);
static_assert(kSpread == FmSynthBlock::kSpreadParam);

const DsparkParamInfo kParamInfo[] = {
#include "generated/fm_synth_block_params.inc"
};
static_assert(std::size(kParamInfo) == kParamCount);

// The electric piano of FmDefaultFields(), in the order of Param.
constexpr float kDefaults[] = {
    96.0f, 56.0f, 92.0f, 74.0f, 86.0f, 66.0f,     // operators
    0.0f, 3.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f,     // macros: brightness .. character
    5.0f, 0.0f, 0.0f,                             // LFO
    8000.0f, 0.1f, 0.0f, 5.0f, 600.0f, 0.5f, 400.0f,  // filter
    8.0f, 0.0f, 0.0f, 1.0f, 0.5f,                 // voices
    1.0f, 0.0f,                                   // output
};
static_assert(std::size(kDefaults) == kParamCount);

constexpr int kChunk = 256;

const char* const kSwitchNames[] = {"off", "on", nullptr};
const char* const kCurveNames[] = {"-lin", "-exp", "+exp", "+lin", nullptr};
const char* const kModeNames[] = {"ratio", "fixed", nullptr};
const char* const kWaveNames[] = {"sine", "squared", "half", "half-squared", "double", "double-squared",
                                  "double-half", "double-half-squared", nullptr};
const char* const kLfoNames[] = {"triangle", "saw-down", "saw-up", "square", "sine", "random", nullptr};
const char* const kDivisionNames[] = {"off", "1/1", "1/2", "1/4", "1/4d", "1/8", "1/8d", "1/8t", "1/16", nullptr};
const char* const kTargetNames[] = {"carriers", "modulators", nullptr};
const char* const kSourceNames[] = {"midi", "pitch", "both", nullptr};
const char* const kProfileNames[] = {"guitar", "baritone", "bass", nullptr};
const char* const kPitchModeNames[] = {"quantize", "bend", "free", nullptr};

constexpr const char* kOpKeys[kFmOpFieldCount] = {
    "Rate1", "Rate2", "Rate3", "Rate4", "Level1", "Level2", "Level3", "Level4", "BreakPoint", "LeftDepth", "RightDepth",
    "LeftCurve", "RightCurve", "RateScaling", "AmpSens", "VelSens", "Mode", "Coarse", "Fine", "Detune", "Wave", "On"};
constexpr const char* kPatchKeys[] = {
    "algorithm", "oscSync", "pitchRate1", "pitchRate2", "pitchRate3", "pitchRate4", "pitchLevel1", "pitchLevel2",
    "pitchLevel3", "pitchLevel4", "lfoWave", "lfoSync", "lfoDelay", "lfoPitchSens", "lfoDivision", "filterOn",
    "filterKeys", "transpose", "fineTune", "bendRange", "unison", "inputTarget", "source", "midiChannel",
    "trackProfile", "pitchMode"};
static_assert(std::size(kPatchKeys) == kFmFieldCount - kFmAlgorithm);

const std::array<std::string, kFmFieldCount>& Keys() {
  static const std::array<std::string, kFmFieldCount> keys = [] {
    std::array<std::string, kFmFieldCount> k;
    for (int f = 0; f < kFmFieldCount; ++f) {
      k[static_cast<size_t>(f)] = f < kFmAlgorithm
                                      ? "op" + std::to_string(f / kFmOpFieldCount + 1) + kOpKeys[f % kFmOpFieldCount]
                                      : kPatchKeys[f - kFmAlgorithm];
    }
    return k;
  }();
  return keys;
}

// nullptr: a plain number.
const char* const* Names(int field) {
  if (field < 0 || field >= kFmFieldCount) return nullptr;
  if (field < kFmAlgorithm) {
    switch (field % kFmOpFieldCount) {
      case kFmLeftCurve:
      case kFmRightCurve: return kCurveNames;
      case kFmFixed: return kModeNames;
      case kFmWave: return kWaveNames;
      case kFmOn: return kSwitchNames;
      default: return nullptr;
    }
  }
  switch (field) {
    case kFmOscSync:
    case kFmLfoSync:
    case kFmFilterOn:
    case kFmUnison: return kSwitchNames;
    case kFmLfoWave: return kLfoNames;
    case kFmLfoDivision: return kDivisionNames;
    case kFmInputTarget: return kTargetNames;
    case kFmSource: return kSourceNames;
    case kFmTrackProfile: return kProfileNames;
    case kFmPitchMode: return kPitchModeNames;
    default: return nullptr;
  }
}

}  // namespace

int32_t ClampFmField(int field, int32_t value) {
  const FmFieldRange r = FmRange(field);
  return std::clamp(value, r.min, r.max);
}

const char* FmFieldKey(int field) {
  return field >= 0 && field < kFmFieldCount ? Keys()[static_cast<size_t>(field)].c_str() : nullptr;
}

const char* FmValueName(int field, int32_t value) {
  const char* const* names = Names(field);
  const FmFieldRange r = FmRange(field);
  return names && value >= r.min && value <= r.max ? names[value] : nullptr;
}

bool FmValueFromName(int field, const char* name, int32_t* out) {
  const char* const* names = Names(field);
  if (!names || !name) return false;
  for (int32_t i = 0; names[i]; ++i) {
    if (std::strcmp(names[i], name) == 0) {
      *out = i;
      return true;
    }
  }
  return false;
}

struct FmSynthBlock::Impl {
  std::array<float, kParamCount> params;
  FmFields fields = FmDefaultFields();
  bool dirty = true;
  bool replace = true;

  FmSynth synth;
  internal::SynthNoteInput<FmSynth> notes;
  std::vector<float> mono;

  Impl() { std::copy(std::begin(kDefaults), std::end(kDefaults), params.begin()); }

  void Push() {
    FmSynthParams p;
    for (int o = 0; o < kFmOperators; ++o) p.op_level[o] = params[static_cast<size_t>(kOp1Level + o)];
    p.brightness = params[kBrightness];
    p.feedback = params[kFeedback];
    p.attack = params[kAttack];
    p.decay = params[kDecay];
    p.release = params[kRelease];
    p.input_mod = params[kInputMod];
    p.character = params[kCharacter];
    p.lfo_hz = params[kLfoRate];
    p.lfo_pitch = params[kLfoPitch];
    p.lfo_amp = params[kLfoAmp];
    p.cutoff_hz = params[kCutoff];
    p.resonance = params[kResonance];
    p.filter_env = params[kFilterEnv];
    p.f_attack_ms = params[kFAttack];
    p.f_decay_ms = params[kFDecay];
    p.f_sustain = params[kFSustain];
    p.f_release_ms = params[kFRelease];
    p.unison_cents = params[kUnisonDetune];
    p.spread = params[kSpread];
    p.glide_s = params[kGlide];
    p.velocity = params[kVelocity];
    p.blend = params[kBlend];
    p.level_db = params[kLevel];
    synth.SetPatch(fields, p, replace);
    notes.SetSource(synth, fields[kFmSource], fields[kFmMidiChannel]);
    notes.SetTracking(synth, fields[kFmTrackProfile], fields[kFmPitchMode], params[kTrackingSens]);
    dirty = replace = false;
  }
};

FmSynthBlock::FmSynthBlock() : impl_(std::make_unique<Impl>()) { Reset(48000.0); }
FmSynthBlock::~FmSynthBlock() = default;

void FmSynthBlock::Reset(double sample_rate) {
  Impl& m = *impl_;
  m.synth.Reset(sample_rate);
  m.notes.Reset(sample_rate);
  m.mono.assign(kChunk, 0.0f);
  m.dirty = m.replace = true;
}

const FmSynthBlock::ParamInfo& FmSynthBlock::GetParamInfo(int index) {
  return kParamInfo[std::clamp(index, 0, kParamCount - 1)];
}

float FmSynthBlock::GetParam(int index) const {
  return index < 0 || index >= kParamCount ? 0.0f : impl_->params[static_cast<size_t>(index)];
}

void FmSynthBlock::SetParam(int index, float value) {
  if (index < 0 || index >= kParamCount || !std::isfinite(value)) return;
  const float v = std::clamp(value, kParamInfo[index].min_value, kParamInfo[index].max_value);
  float& stored = impl_->params[static_cast<size_t>(index)];
  if (stored == v) return;
  stored = v;
  impl_->dirty = true;
}

const FmFields& FmSynthBlock::Fields() const { return impl_->fields; }

void FmSynthBlock::Apply(const FmFields& fields, const float* params, bool new_patch) {
  Impl& m = *impl_;
  bool changed = false;
  for (int f = 0; f < kFmFieldCount; ++f) {
    const int32_t v = ClampFmField(f, fields[static_cast<size_t>(f)]);
    int32_t& stored = m.fields[static_cast<size_t>(f)];
    if (stored == v) continue;
    stored = v;
    m.dirty = true;
    changed |= f < kFmSource;  // who plays it is not its sound
  }
  for (int i = 0; i < kParamCount; ++i) SetParam(i, params[i]);
  if (changed && new_patch) m.replace = true;
}

void FmSynthBlock::SetSolo(int op) { impl_->synth.SetSolo(op); }
void FmSynthBlock::SetTempo(double bpm) { impl_->synth.SetTempo(bpm); }

void FmSynthBlock::AllNotesOff(int offset) { impl_->notes.AllNotesOff(impl_->synth, offset); }

void FmSynthBlock::Midi(int offset, uint8_t status, uint8_t data1, uint8_t data2) {
  if (impl_->dirty) impl_->Push();  // a patch that came with these notes is theirs
  impl_->notes.Midi(impl_->synth, offset, status, data1, data2, 0.0f);
}

void FmSynthBlock::Process(const float* const* input, float* const* output, int num_frames) {
  Impl& m = *impl_;
  if (m.dirty) m.Push();
  for (int pos = 0; pos < num_frames; pos += kChunk) {
    const int n = std::min(kChunk, num_frames - pos);
    for (int i = 0; i < n; ++i) m.mono[static_cast<size_t>(i)] = 0.5f * (input[0][pos + i] + input[1][pos + i]);
    m.notes.Track(m.synth, m.mono.data(), n);
    m.synth.Process(m.mono.data(), output[0] + pos, output[1] + pos, n);
  }
  m.notes.Publish();
}

int FmSynthBlock::LatencySamples() const { return impl_->synth.LatencySamples(); }
int FmSynthBlock::ActiveVoices() const { return impl_->synth.ActiveVoices(); }
float FmSynthBlock::OperatorLevel(int op) const { return impl_->synth.OperatorLevel(op); }
SynthTracking FmSynthBlock::Tracking() const { return impl_->notes.Tracking(); }

}  // namespace openaxe::dsp
