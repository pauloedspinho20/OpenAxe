#include "openaxe/dsp/poly_synth_block.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <vector>

#include "internal/synth_note_input.h"
#include "openaxe/dsp/poly_synth.h"

namespace openaxe::dsp {

namespace {

enum Param : int {
  kOscBDetune,
  kOscALevel,
  kOscBLevel,
  kNoiseLevel,
  kPwA,
  kPwB,
  kCutoff,
  kResonance,
  kEnvAmount,
  kKbdTrack,
  kFAttack,
  kFDecay,
  kFSustain,
  kFRelease,
  kAAttack,
  kADecay,
  kASustain,
  kARelease,
  kGlide,
  kLfoRate,
  kLfoAmount,
  kPmodEnv,
  kPmodOscB,
  kUnisonDetune,
  kBendRange,
  kVelocity,
  kTrackingSens,
  kCharacter,
  kTune,
  kBlend,
  kLevel,
  kParamCount,
};

const DsparkParamInfo kParamInfo[] = {
#include "generated/poly_synth_block_params.inc"
};
static_assert(std::size(kParamInfo) == kParamCount);

// A playable brass/pad out of the box, in the order of Param.
constexpr float kDefaults[] = {
    0.07f, 0.8f, 0.8f, 0.0f, 0.5f, 0.5f,       // oscillators, mixer, pulse widths
    1400.0f, 0.2f, 0.4f, 0.5f,                 // filter
    5.0f, 600.0f, 0.4f, 500.0f,                // filter envelope
    5.0f, 600.0f, 0.8f, 400.0f,                // amp envelope
    0.0f, 4.0f, 0.0f, 0.0f, 0.0f, 8.0f,        // glide, LFO, poly-mod, unison
    2.0f, 0.5f, 0.5f, 0.2f, 0.0f, 1.0f, 0.0f,  // bend, velocity, tracking, character, tune, output
};
static_assert(std::size(kDefaults) == kParamCount);

constexpr int kChunk = 256;

const char* const kRangeNames[] = {"32", "16", "8", "4", "2", nullptr};
const char* const kShapeNames[] = {"off",   "saw",       "triangle",       "saw-triangle",
                                   "pulse", "saw-pulse", "triangle-pulse", "all", nullptr};
const char* const kSwitchNames[] = {"off", "on", nullptr};
const char* const kLfoNames[] = {"triangle", "square", nullptr};
const char* const kSourceNames[] = {"midi", "pitch", "both", nullptr};
const char* const kProfileNames[] = {"guitar", "baritone", "bass", nullptr};
const char* const kPitchModeNames[] = {"quantize", "bend", "free", nullptr};

struct Field {
  const char* key;
  int32_t min, max, fallback;
  const char* const* names;  // nullptr: a plain number
};
// In the order of PolySynthField.
constexpr Field kFields[] = {
    {"oscARange", 0, 4, 2, kRangeNames},     {"oscBRange", 0, 4, 2, kRangeNames},
    {"oscAShape", 0, 7, 1, kShapeNames},     {"oscBShape", 0, 7, 1, kShapeNames},
    {"sync", 0, 1, 0, kSwitchNames},         {"unison", 0, 1, 0, kSwitchNames},
    {"lfoShape", 0, 1, 0, kLfoNames},        {"lfoPitch", 0, 1, 0, kSwitchNames},
    {"lfoPw", 0, 1, 0, kSwitchNames},        {"lfoFilter", 0, 1, 0, kSwitchNames},
    {"pmodPitch", 0, 1, 0, kSwitchNames},    {"pmodFilter", 0, 1, 0, kSwitchNames},
    {"source", 0, 2, 2, kSourceNames},       {"midiChannel", 0, 16, 0, nullptr},
    {"trackProfile", 0, 2, 0, kProfileNames}, {"pitchMode", 0, 2, 0, kPitchModeNames},
    {"octave", -2, 2, 0, nullptr},
};
static_assert(std::size(kFields) == kPolySynthFieldCount);

const Field* FieldAt(int field) {
  return field >= 0 && field < kPolySynthFieldCount ? &kFields[field] : nullptr;
}

}  // namespace

PolySynthConfig::PolySynthConfig() {
  for (int f = 0; f < kPolySynthFieldCount; ++f) value[f] = kFields[f].fallback;
}

int32_t ClampPolySynthField(int field, int32_t value) {
  const Field* f = FieldAt(field);
  return f ? std::clamp(value, f->min, f->max) : 0;
}

const char* PolySynthFieldKey(int field) {
  const Field* f = FieldAt(field);
  return f ? f->key : nullptr;
}

const char* PolySynthValueName(int field, int32_t value) {
  const Field* f = FieldAt(field);
  return f && f->names && value >= f->min && value <= f->max ? f->names[value] : nullptr;
}

bool PolySynthValueFromName(int field, const char* name, int32_t* out) {
  const Field* f = FieldAt(field);
  if (!f || !f->names || !name) return false;
  for (int32_t i = 0; f->names[i]; ++i) {
    if (std::strcmp(f->names[i], name) == 0) {
      *out = i;
      return true;
    }
  }
  return false;
}

struct PolySynthBlock::Impl {
  using F = PolySynthField;

  float params[kParamCount];
  PolySynthConfig config;
  bool dirty = true;

  PolySynth synth;
  internal::SynthNoteInput<PolySynth> notes;
  std::vector<float> mono;

  Impl() { std::copy(std::begin(kDefaults), std::end(kDefaults), params); }

  void Apply() {
    PolySynthParams p;
    p.osc_octave[0] = static_cast<float>(config[F::kOscARange] - 2);
    p.osc_octave[1] = static_cast<float>(config[F::kOscBRange] - 2);
    p.osc_shape[0] = config[F::kOscAShape];
    p.osc_shape[1] = config[F::kOscBShape];
    p.osc_b_detune = params[kOscBDetune];
    p.pulse_width[0] = params[kPwA];
    p.pulse_width[1] = params[kPwB];
    p.sync = config[F::kSync] != 0;
    p.osc_level[0] = params[kOscALevel];
    p.osc_level[1] = params[kOscBLevel];
    p.noise_level = params[kNoiseLevel];
    p.cutoff_hz = params[kCutoff];
    p.resonance = params[kResonance];
    p.env_amount = params[kEnvAmount];
    p.kbd_track = params[kKbdTrack];
    p.f_attack_ms = params[kFAttack];
    p.f_decay_ms = params[kFDecay];
    p.f_sustain = params[kFSustain];
    p.f_release_ms = params[kFRelease];
    p.a_attack_ms = params[kAAttack];
    p.a_decay_ms = params[kADecay];
    p.a_sustain = params[kASustain];
    p.a_release_ms = params[kARelease];
    p.lfo_hz = params[kLfoRate];
    p.lfo_amount = params[kLfoAmount];
    p.lfo_square = config[F::kLfoShape] != 0;
    p.lfo_pitch = config[F::kLfoPitch] != 0;
    p.lfo_pw = config[F::kLfoPw] != 0;
    p.lfo_filter = config[F::kLfoFilter] != 0;
    p.pmod_env = params[kPmodEnv];
    p.pmod_osc_b = params[kPmodOscB];
    p.pmod_pitch = config[F::kPmodPitch] != 0;
    p.pmod_filter = config[F::kPmodFilter] != 0;
    p.unison = config[F::kUnison] != 0;
    p.unison_cents = params[kUnisonDetune];
    p.glide_s = params[kGlide];
    p.bend_range = params[kBendRange];
    p.velocity_amount = params[kVelocity];
    p.character = params[kCharacter];
    p.tune_cents = params[kTune];
    p.octave = config[F::kOctave];
    p.blend = params[kBlend];
    p.level_db = params[kLevel];
    synth.SetParams(p);

    notes.SetTracking(synth, config[F::kTrackProfile], config[F::kPitchMode], params[kTrackingSens]);
    dirty = false;
  }
};

PolySynthBlock::PolySynthBlock() : impl_(std::make_unique<Impl>()) { Reset(48000.0); }
PolySynthBlock::~PolySynthBlock() = default;

void PolySynthBlock::Reset(double sample_rate) {
  Impl& m = *impl_;
  m.synth.Reset(sample_rate);
  m.notes.Reset(sample_rate);
  m.mono.assign(kChunk, 0.0f);
  m.dirty = true;
}

int PolySynthBlock::ParamCount() { return kParamCount; }

const PolySynthBlock::ParamInfo& PolySynthBlock::GetParamInfo(int index) {
  return kParamInfo[std::clamp(index, 0, kParamCount - 1)];
}

float PolySynthBlock::GetParam(int index) const {
  return index < 0 || index >= kParamCount ? 0.0f : impl_->params[index];
}

void PolySynthBlock::SetParam(int index, float value) {
  if (index < 0 || index >= kParamCount || !std::isfinite(value)) return;
  const float v = std::clamp(value, kParamInfo[index].min_value, kParamInfo[index].max_value);
  if (impl_->params[index] == v) return;
  impl_->params[index] = v;
  impl_->dirty = true;
}

void PolySynthBlock::SetConfig(const PolySynthConfig& config) {
  using F = PolySynthField;
  Impl& m = *impl_;
  PolySynthConfig c = config;
  for (int f = 0; f < kPolySynthFieldCount; ++f) c.value[f] = ClampPolySynthField(f, c.value[f]);
  m.config = c;
  m.dirty = true;
  m.notes.SetSource(m.synth, c[F::kSource], c[F::kMidiChannel]);
}

const PolySynthConfig& PolySynthBlock::Config() const { return impl_->config; }

void PolySynthBlock::AllNotesOff(int offset) { impl_->notes.AllNotesOff(impl_->synth, offset); }

void PolySynthBlock::Midi(int offset, uint8_t status, uint8_t data1, uint8_t data2) {
  impl_->notes.Midi(impl_->synth, offset, status, data1, data2, impl_->params[kLfoAmount]);
}

void PolySynthBlock::Process(const float* const* input, float* const* output, int num_frames) {
  Impl& m = *impl_;
  if (m.dirty) m.Apply();
  for (int pos = 0; pos < num_frames; pos += kChunk) {
    const int n = std::min(kChunk, num_frames - pos);
    for (int i = 0; i < n; ++i) m.mono[static_cast<size_t>(i)] = 0.5f * (input[0][pos + i] + input[1][pos + i]);
    m.notes.Track(m.synth, m.mono.data(), n);
    m.synth.Process(m.mono.data(), output[0] + pos, n);
    std::copy_n(output[0] + pos, n, output[1] + pos);
  }
  m.notes.Publish();
}

int PolySynthBlock::LatencySamples() const { return impl_->synth.LatencySamples(); }
int PolySynthBlock::ActiveVoices() const { return impl_->synth.ActiveVoices(); }

SynthTracking PolySynthBlock::Tracking() const { return impl_->notes.Tracking(); }

}  // namespace openaxe::dsp
