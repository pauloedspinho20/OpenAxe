#include "openaxe/dsp/poly_synth_block.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstring>
#include <vector>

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
constexpr int kMaxTrackerEvents = 64;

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

float Unit(int value) { return static_cast<float>(value) / 127.0f; }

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
  // One per profile, built in Reset: switching must not allocate.
  std::array<PitchTracker, 3> trackers;
  int active = 0;
  bool tracked_gate = false;

  std::vector<float> mono;
  std::array<TrackerEvent, kMaxTrackerEvents> events{};

  std::atomic<float> hz{0.0f};
  std::atomic<float> confidence{0.0f};
  std::atomic<bool> gate{false};

  // Mod wheel, breath and pressure: the strongest wins.
  float wheel = 0.0f, breath = 0.0f, pressure = 0.0f;
  // The channel each held key came in on, 0 = up, so that its key-up is heard
  // even if the block has moved to another channel since.
  std::array<uint8_t, 128> key_channel{};

  Impl() { std::copy(std::begin(kDefaults), std::end(kDefaults), params); }

  SynthSource Source() const { return static_cast<SynthSource>(config[F::kSource]); }
  bool Tracks() const { return Source() != SynthSource::kMidi; }
  bool Hears() const { return Source() != SynthSource::kPitch; }

  void ModSources(int offset) { synth.ModWheel(offset, std::max({wheel, breath, pressure})); }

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

    if (config[F::kTrackProfile] != active) {
      if (tracked_gate) synth.TrackedOff(0);
      tracked_gate = false;
      active = config[F::kTrackProfile];
    }
    PitchTrackerConfig tc;
    tc.profile = static_cast<TrackerProfile>(active);
    tc.pitch_mode = static_cast<TrackerPitchMode>(config[F::kPitchMode]);
    tc.sensitivity = params[kTrackingSens];
    trackers[static_cast<size_t>(active)].SetConfig(tc);  // same profile: no rebuild
    dirty = false;
  }

  void Track(const float* in, int n) {
    const int count = trackers[static_cast<size_t>(active)].Process(in, n, events.data(), kMaxTrackerEvents);
    for (int e = 0; e < count; ++e) {
      const TrackerEvent& ev = events[static_cast<size_t>(e)];
      const int at = ev.offset;
      switch (ev.type) {
        case TrackerEvent::kNoteOn:
          synth.TrackedOn(at, ev.pitch, ev.velocity);
          tracked_gate = true;
          break;
        case TrackerEvent::kPitch:
          if (tracked_gate) synth.TrackedPitch(at, ev.pitch);
          break;
        case TrackerEvent::kNoteOff:
          synth.TrackedOff(at);
          tracked_gate = false;
          break;
      }
    }
  }

  void Publish() {
    const PitchTracker& tracker = trackers[static_cast<size_t>(active)];
    const bool on = Tracks();
    const float raw = on && tracker.Gate() ? tracker.RawPitch() : 0.0f;
    hz.store(raw > 0.0f ? 440.0f * std::exp2((raw - 69.0f) / 12.0f) : 0.0f, std::memory_order_relaxed);
    confidence.store(on ? tracker.Confidence() : 0.0f, std::memory_order_relaxed);
    gate.store(on && tracker.Gate(), std::memory_order_relaxed);
  }
};

PolySynthBlock::PolySynthBlock() : impl_(std::make_unique<Impl>()) { Reset(48000.0); }
PolySynthBlock::~PolySynthBlock() = default;

void PolySynthBlock::Reset(double sample_rate) {
  Impl& m = *impl_;
  m.synth.Reset(sample_rate);
  for (int i = 0; i < 3; ++i) {
    PitchTrackerConfig tc;
    tc.profile = static_cast<TrackerProfile>(i);
    m.trackers[static_cast<size_t>(i)].Reset(sample_rate);
    m.trackers[static_cast<size_t>(i)].SetConfig(tc);
  }
  m.mono.assign(kChunk, 0.0f);
  m.tracked_gate = false;
  m.key_channel.fill(0);
  m.dirty = true;
  m.hz.store(0.0f);
  m.confidence.store(0.0f);
  m.gate.store(false);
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
  const bool source_changed = c[F::kSource] != m.config[F::kSource];
  const bool channel_changed = c[F::kMidiChannel] != m.config[F::kMidiChannel];
  m.config = c;
  m.dirty = true;
  if (source_changed) {
    AllNotesOff(0);  // whatever the old source was holding
    m.key_channel.fill(0);
  }
  if (source_changed || channel_changed) {
    // The block may never hear the pedal or the bend wheel let go.
    m.synth.Sustain(0, false);
    m.synth.PitchBend(0, 0.0f);
  }
}

const PolySynthConfig& PolySynthBlock::Config() const { return impl_->config; }

void PolySynthBlock::AllNotesOff(int offset) {
  impl_->synth.AllNotesOff(offset);
  impl_->tracked_gate = false;
}

void PolySynthBlock::Midi(int offset, uint8_t status, uint8_t data1, uint8_t data2) {
  Impl& m = *impl_;
  if (!m.Hears()) return;
  if (status == 0xFC || status == 0xFF) {  // transport stop / reset: on every channel
    m.synth.AllNotesOff(offset);
    return;
  }
  if (status < 0x80 || status >= 0xF0) return;
  const int type = status & 0xF0;
  const int channel = (status & 0x0F) + 1;
  const int number = data1 & 0x7F;
  const int value = data2 & 0x7F;
  const bool key_down = type == 0x90 && value > 0;
  const bool key_up = type == 0x80 || (type == 0x90 && value == 0);
  uint8_t& key = m.key_channel[static_cast<size_t>(number)];
  const int listens = m.config[PolySynthField::kMidiChannel];
  if (listens != 0 && listens != channel && !(key_up && key == channel)) return;
  if (key_down) {
    key = static_cast<uint8_t>(channel);
    m.synth.NoteOn(offset, number, Unit(value));
  } else if (key_up) {
    key = 0;
    m.synth.NoteOff(offset, number);
  } else if (type == 0xB0) {
    switch (number) {
      case 1: m.wheel = Unit(value); m.ModSources(offset); break;
      case 2: m.breath = Unit(value); m.ModSources(offset); break;
      case 11: m.synth.Expression(offset, Unit(value)); break;
      case 64: m.synth.Sustain(offset, value >= 64); break;
      case 120:
      case 123: m.synth.AllNotesOff(offset); break;
      case 121:  // reset all controllers: back to the panel's own LFO amount
        m.wheel = m.breath = m.pressure = 0.0f;
        m.synth.ModWheel(offset, m.params[kLfoAmount]);
        m.synth.PitchBend(offset, 0.0f);
        m.synth.Sustain(offset, false);
        m.synth.Expression(offset, 1.0f);
        break;
      default: break;
    }
  } else if (type == 0xD0) {
    m.pressure = Unit(number);
    m.ModSources(offset);
  } else if (type == 0xE0) {
    m.synth.PitchBend(offset, static_cast<float>(((value << 7) | number) - 8192) / 8192.0f);
  }
}

void PolySynthBlock::Process(const float* const* input, float* const* output, int num_frames) {
  Impl& m = *impl_;
  if (m.dirty) m.Apply();
  for (int pos = 0; pos < num_frames; pos += kChunk) {
    const int n = std::min(kChunk, num_frames - pos);
    for (int i = 0; i < n; ++i) m.mono[static_cast<size_t>(i)] = 0.5f * (input[0][pos + i] + input[1][pos + i]);
    if (m.Tracks()) m.Track(m.mono.data(), n);
    m.synth.Process(m.mono.data(), output[0] + pos, n);
    std::copy_n(output[0] + pos, n, output[1] + pos);
  }
  m.Publish();
}

int PolySynthBlock::LatencySamples() const { return impl_->synth.LatencySamples(); }
int PolySynthBlock::ActiveVoices() const { return impl_->synth.ActiveVoices(); }

SynthTracking PolySynthBlock::Tracking() const {
  return {impl_->hz.load(std::memory_order_relaxed), impl_->confidence.load(std::memory_order_relaxed),
          impl_->gate.load(std::memory_order_relaxed)};
}

}  // namespace openaxe::dsp
