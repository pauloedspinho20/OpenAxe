#include "openaxe/dsp/synth_block.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <utility>
#include <vector>

namespace openaxe::dsp {

namespace {

enum Param : int {
  kOsc2Detune,
  kOsc3Detune,
  kOsc1Level,
  kOsc2Level,
  kOsc3Level,
  kNoiseLevel,
  kExtLevel,
  kCutoff,
  kEmphasis,
  kContourAmount,
  kKbdTrack,
  kFAttack,
  kFDecay,
  kFSustain,
  kAAttack,
  kADecay,
  kASustain,
  kRelease,
  kGlide,
  kModMix,
  kModAmount,
  kModOsc,
  kModFilter,
  kLfoRate,
  kBendRange,
  kVelocity,
  kTrackingSens,
  kCharacter,
  kTune,
  kBlend,
  kLevel,
  kParamCount,
};

const DsparkParamInfo kParamInfo[kParamCount] = {
#include "generated/synth_block_params.inc"
};

// Defaults: a playable lead out of the box (two detuned saws, filter half
// open with some contour), in the order of Param.
constexpr float kDefaults[kParamCount] = {
    0.07f, 0.0f,  1.0f,  0.8f, 0.0f,  0.0f,   0.0f, 1200.0f, 0.3f, 0.5f, 1.0f / 3.0f,
    5.0f,  300.0f, 0.3f, 2.0f, 400.0f, 0.8f,  1.0f, 0.0f,    0.0f, 0.0f, 0.0f,
    0.0f,  5.0f,  2.0f,  0.5f, 0.5f,  0.2f,   0.0f, 1.0f,    0.0f,
};

constexpr int kChunk = 256;   // input slicing: the tracker and the mono sum work in chunks
constexpr int kMaxEvents = 64;  // tracker events per chunk (a handful in practice)

bool On(float v) { return v >= 0.5f; }

}  // namespace

bool SanitizeSynthConfig(SynthConfig& c) {
  const SynthConfig before = c;
  for (int i = 0; i < 3; ++i) {
    c.osc_range[i] = static_cast<OscRange>(std::clamp(static_cast<int>(c.osc_range[i]), 0, 5));
    // Reverse saw is OSC3's alternative to shark (as on the original).
    const int max_wave = i == 2 ? 6 : 5;
    int w = std::clamp(static_cast<int>(c.osc_wave[i]), 0, max_wave);
    if (i == 2 && w == static_cast<int>(SynthWave::kShark)) w = static_cast<int>(SynthWave::kReverseSaw);
    c.osc_wave[i] = static_cast<SynthWave>(w);
  }
  c.source = static_cast<SynthSource>(std::clamp(static_cast<int>(c.source), 0, 2));
  c.midi_channel = std::clamp(c.midi_channel, 0, 16);
  c.key_priority = static_cast<KeyPriority>(std::clamp(static_cast<int>(c.key_priority), 0, 2));
  c.track_profile = static_cast<TrackerProfile>(std::clamp(static_cast<int>(c.track_profile), 0, 2));
  c.pitch_mode = static_cast<TrackerPitchMode>(std::clamp(static_cast<int>(c.pitch_mode), 0, 2));
  c.amp_source = static_cast<AmpSource>(std::clamp(static_cast<int>(c.amp_source), 0, 1));
  c.octave = std::clamp(c.octave, -2, 2);
  // Hex mode (#597) is not implemented: only the rig input is accepted.
  c.input_mode = SynthInputMode::kRig;
  for (int& ch : c.hex_channels) ch = std::clamp(ch, 0, 63);
  bool same = before.osc3_key_track == c.osc3_key_track && before.pink_noise == c.pink_noise &&
              before.source == c.source && before.midi_channel == c.midi_channel &&
              before.key_priority == c.key_priority && before.multi_trigger == c.multi_trigger &&
              before.track_profile == c.track_profile && before.pitch_mode == c.pitch_mode &&
              before.amp_source == c.amp_source && before.octave == c.octave && before.input_mode == c.input_mode;
  for (int i = 0; i < 3; ++i)
    same = same && before.osc_range[i] == c.osc_range[i] && before.osc_wave[i] == c.osc_wave[i];
  for (int i = 0; i < kSynthHexStrings; ++i) same = same && before.hex_channels[i] == c.hex_channels[i];
  return same;
}

namespace {

// Value names per field, indexed by the field's value; nullptr-terminated.
const char* const kRangeNames[] = {"lo", "32", "16", "8", "4", "2", nullptr};
const char* const kWaveNames[] = {"triangle", "shark", "saw", "square", "wide", "narrow", "reverse-saw", nullptr};
const char* const kNoiseNames[] = {"white", "pink", nullptr};
const char* const kSourceNames[] = {"midi", "pitch", "both", nullptr};
const char* const kPriorityNames[] = {"last", "low", "high", nullptr};
const char* const kTriggerNames[] = {"single", "multi", nullptr};
const char* const kProfileNames[] = {"guitar", "baritone", "bass", nullptr};
const char* const kPitchModeNames[] = {"quantize", "bend", "free", nullptr};
const char* const kAmpSourceNames[] = {"contour", "input", nullptr};
const char* const kInputModeNames[] = {"rig", "hex", nullptr};

const char* const* ValueNames(int field) {
  switch (static_cast<SynthConfigField>(field)) {
    case SynthConfigField::kOsc1Range:
    case SynthConfigField::kOsc2Range:
    case SynthConfigField::kOsc3Range: return kRangeNames;
    case SynthConfigField::kOsc1Wave:
    case SynthConfigField::kOsc2Wave:
    case SynthConfigField::kOsc3Wave: return kWaveNames;
    case SynthConfigField::kNoiseColor: return kNoiseNames;
    case SynthConfigField::kSource: return kSourceNames;
    case SynthConfigField::kKeyPriority: return kPriorityNames;
    case SynthConfigField::kTrigger: return kTriggerNames;
    case SynthConfigField::kTrackProfile: return kProfileNames;
    case SynthConfigField::kPitchMode: return kPitchModeNames;
    case SynthConfigField::kAmpSource: return kAmpSourceNames;
    case SynthConfigField::kInputMode: return kInputModeNames;
    default: return nullptr;
  }
}

const char* const kFieldKeys[kSynthConfigFieldCount] = {
    "osc1Range", "osc2Range",   "osc3Range",   "osc1Wave",     "osc2Wave",     "osc3Wave",
    "osc3KeyTrack", "noiseColor", "source",     "midiChannel",  "keyPriority",  "trigger",
    "trackProfile", "pitchMode",  "ampSource",  "octave",       "inputMode",    "hexChannel1",
    "hexChannel2",  "hexChannel3", "hexChannel4", "hexChannel5", "hexChannel6",
};

}  // namespace

int32_t GetSynthConfigField(const SynthConfig& c, int field) {
  using F = SynthConfigField;
  if (field >= static_cast<int>(F::kHexChannel1) && field < kSynthConfigFieldCount)
    return c.hex_channels[field - static_cast<int>(F::kHexChannel1)];
  switch (static_cast<F>(field)) {
    case F::kOsc1Range: return static_cast<int32_t>(c.osc_range[0]);
    case F::kOsc2Range: return static_cast<int32_t>(c.osc_range[1]);
    case F::kOsc3Range: return static_cast<int32_t>(c.osc_range[2]);
    case F::kOsc1Wave: return static_cast<int32_t>(c.osc_wave[0]);
    case F::kOsc2Wave: return static_cast<int32_t>(c.osc_wave[1]);
    case F::kOsc3Wave: return static_cast<int32_t>(c.osc_wave[2]);
    case F::kOsc3KeyTrack: return c.osc3_key_track ? 1 : 0;
    case F::kNoiseColor: return c.pink_noise ? 1 : 0;
    case F::kSource: return static_cast<int32_t>(c.source);
    case F::kMidiChannel: return c.midi_channel;
    case F::kKeyPriority: return static_cast<int32_t>(c.key_priority);
    case F::kTrigger: return c.multi_trigger ? 1 : 0;
    case F::kTrackProfile: return static_cast<int32_t>(c.track_profile);
    case F::kPitchMode: return static_cast<int32_t>(c.pitch_mode);
    case F::kAmpSource: return static_cast<int32_t>(c.amp_source);
    case F::kOctave: return c.octave;
    case F::kInputMode: return static_cast<int32_t>(c.input_mode);
    default: return 0;
  }
}

void SetSynthConfigField(SynthConfig& c, int field, int32_t v) {
  using F = SynthConfigField;
  if (field >= static_cast<int>(F::kHexChannel1) && field < kSynthConfigFieldCount) {
    c.hex_channels[field - static_cast<int>(F::kHexChannel1)] = v;
    return;
  }
  switch (static_cast<F>(field)) {
    case F::kOsc1Range: c.osc_range[0] = static_cast<OscRange>(v); break;
    case F::kOsc2Range: c.osc_range[1] = static_cast<OscRange>(v); break;
    case F::kOsc3Range: c.osc_range[2] = static_cast<OscRange>(v); break;
    case F::kOsc1Wave: c.osc_wave[0] = static_cast<SynthWave>(v); break;
    case F::kOsc2Wave: c.osc_wave[1] = static_cast<SynthWave>(v); break;
    case F::kOsc3Wave: c.osc_wave[2] = static_cast<SynthWave>(v); break;
    case F::kOsc3KeyTrack: c.osc3_key_track = v != 0; break;
    case F::kNoiseColor: c.pink_noise = v != 0; break;
    case F::kSource: c.source = static_cast<SynthSource>(v); break;
    case F::kMidiChannel: c.midi_channel = v; break;
    case F::kKeyPriority: c.key_priority = static_cast<KeyPriority>(v); break;
    case F::kTrigger: c.multi_trigger = v != 0; break;
    case F::kTrackProfile: c.track_profile = static_cast<TrackerProfile>(v); break;
    case F::kPitchMode: c.pitch_mode = static_cast<TrackerPitchMode>(v); break;
    case F::kAmpSource: c.amp_source = static_cast<AmpSource>(v); break;
    case F::kOctave: c.octave = v; break;
    case F::kInputMode: c.input_mode = static_cast<SynthInputMode>(v); break;
    default: break;
  }
}

const char* SynthConfigFieldKey(int field) {
  return field >= 0 && field < kSynthConfigFieldCount ? kFieldKeys[field] : nullptr;
}

const char* SynthConfigValueName(int field, int32_t value) {
  const char* const* names = ValueNames(field);
  if (!names || value < 0) return nullptr;
  for (int32_t i = 0; names[i]; ++i)
    if (i == value) return names[i];
  return nullptr;
}

bool SynthConfigValueFromName(int field, const char* name, int32_t* out) {
  const char* const* names = ValueNames(field);
  if (!names || !name) return false;
  for (int32_t i = 0; names[i]; ++i) {
    if (std::strcmp(names[i], name) == 0) {
      *out = i;
      return true;
    }
  }
  return false;
}

struct SynthBlock::Impl {
  float params[kParamCount];
  SynthConfig config;
  bool dirty = true;

  MonoSynth synth;
  // One tracker per profile, all built in Reset: a profile switch on the
  // audio thread must not allocate.
  std::array<PitchTracker, 3> trackers;
  int active = 0;
  bool tracked_gate = false;
  float tracked_pitch = 0.0f;

  std::vector<float> mono;
  std::array<TrackerEvent, kMaxEvents> events{};

  std::atomic<float> hz{0.0f};
  std::atomic<float> confidence{0.0f};
  std::atomic<bool> gate{false};

  // MIDI performance controls (#593). Mod wheel, breath (CC2) and channel
  // pressure all drive the modulation amount - the strongest wins.
  float wheel = 0.0f, breath = 0.0f, pressure = 0.0f;
  // The channel each held key came in on, 0 = up. Its key-up must be heard even
  // when a scene has moved the block to another channel since.
  std::array<uint8_t, 128> key_channel{};
  // Expression (CC11) scales the block's output like a volume pedal,
  // de-zippered and placed at the message's sample offset.
  static constexpr int kMaxExpressionEvents = 32;
  std::array<std::pair<int, float>, kMaxExpressionEvents> expression_events{};
  int expression_count = 0;
  float expression_target = 1.0f;
  float expression_gain = 1.0f;
  float expression_coef = 0.0f;

  void ModSources(int offset) { synth.ModWheel(offset, std::max({wheel, breath, pressure})); }

  void Expression(int offset, float value) {
    if (expression_count == kMaxExpressionEvents) --expression_count;  // keep the latest
    expression_events[static_cast<size_t>(expression_count++)] = {offset, value};
  }

  // Applies expression over [pos, pos + n) of the block's output.
  void ApplyExpression(float* l, float* r, int pos, int n) {
    if (expression_count == 0 && expression_target == 1.0f && expression_gain == 1.0f) return;
    int e = 0;
    for (int i = 0; i < n; ++i) {
      while (e < expression_count && expression_events[static_cast<size_t>(e)].first <= pos + i) {
        expression_target = expression_events[static_cast<size_t>(e++)].second;
      }
      expression_gain += expression_coef * (expression_target - expression_gain);
      if (std::fabs(expression_gain - 1.0f) < 1e-5f && expression_target == 1.0f) expression_gain = 1.0f;
      l[i] *= expression_gain;
      r[i] *= expression_gain;
    }
    // Consumed events leave the list (offsets are relative to this block).
    int keep = 0;
    for (int k = e; k < expression_count; ++k) expression_events[static_cast<size_t>(keep++)] = expression_events[static_cast<size_t>(k)];
    expression_count = keep;
  }

  Impl() { std::copy(std::begin(kDefaults), std::end(kDefaults), params); }

  bool Tracks() const { return config.source != SynthSource::kMidi; }
  bool Hears() const { return config.source != SynthSource::kPitch; }

  void Apply() {
    MonoSynthParams p;
    for (int i = 0; i < 3; ++i) {
      p.osc_range[i] = config.osc_range[i];
      p.osc_wave[i] = config.osc_wave[i];
    }
    p.osc3_key_track = config.osc3_key_track;
    p.osc2_detune = params[kOsc2Detune];
    p.osc3_detune = params[kOsc3Detune];
    p.osc_level[0] = params[kOsc1Level];
    p.osc_level[1] = params[kOsc2Level];
    p.osc_level[2] = params[kOsc3Level];
    p.noise_level = params[kNoiseLevel];
    p.pink_noise = config.pink_noise;
    p.ext_level = params[kExtLevel];
    p.cutoff_hz = params[kCutoff];
    p.emphasis = params[kEmphasis];
    p.contour_amount = params[kContourAmount];
    p.kbd_track = params[kKbdTrack];
    p.f_attack_ms = params[kFAttack];
    p.f_decay_ms = params[kFDecay];
    p.f_sustain = params[kFSustain];
    p.a_attack_ms = params[kAAttack];
    p.a_decay_ms = params[kADecay];
    p.a_sustain = params[kASustain];
    p.release_on_decay = On(params[kRelease]);
    p.glide_s = params[kGlide];
    p.mod_mix = params[kModMix];
    p.mod_amount = params[kModAmount];
    p.mod_osc = On(params[kModOsc]);
    p.mod_filter = On(params[kModFilter]);
    p.lfo_hz = params[kLfoRate];
    p.bend_range = params[kBendRange];
    p.velocity_amount = params[kVelocity];
    p.character = params[kCharacter];
    p.tune_cents = params[kTune];
    p.octave = config.octave;
    p.key_priority = config.key_priority;
    p.multi_trigger = config.multi_trigger;
    p.amp_source = config.amp_source;
    p.blend = params[kBlend];
    p.level_db = params[kLevel];
    synth.SetParams(p);

    const int want = static_cast<int>(config.track_profile);
    if (want != active) {
      if (tracked_gate) synth.TrackedPitch(0, tracked_pitch, false, 0.0f);
      tracked_gate = false;
      active = want;
    }
    PitchTrackerConfig tc;
    tc.profile = config.track_profile;
    tc.pitch_mode = config.pitch_mode;
    tc.sensitivity = params[kTrackingSens];
    trackers[static_cast<size_t>(active)].SetConfig(tc);  // same profile: no rebuild
    dirty = false;
  }
};

SynthBlock::SynthBlock() : impl_(std::make_unique<Impl>()) { Reset(48000.0, 512); }
SynthBlock::~SynthBlock() = default;

void SynthBlock::Reset(double sample_rate) { Reset(sample_rate, kChunk); }

void SynthBlock::Reset(double sample_rate, int max_block_size) {
  Impl& m = *impl_;
  m.synth.Reset(sample_rate, std::max(max_block_size, kChunk));
  for (int i = 0; i < 3; ++i) {
    PitchTrackerConfig tc;
    tc.profile = static_cast<TrackerProfile>(i);
    m.trackers[static_cast<size_t>(i)].Reset(sample_rate);
    m.trackers[static_cast<size_t>(i)].SetConfig(tc);
  }
  m.mono.assign(kChunk, 0.0f);
  m.expression_coef = static_cast<float>(1.0 - std::exp(-1.0 / (0.005 * sample_rate)));
  m.tracked_gate = false;
  m.active = static_cast<int>(m.config.track_profile);
  m.dirty = true;
  m.hz.store(0.0f);
  m.confidence.store(0.0f);
  m.gate.store(false);
}

int SynthBlock::ParamCount() { return kParamCount; }

const SynthBlock::ParamInfo& SynthBlock::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(std::clamp(index, 0, kParamCount - 1))];
}

float SynthBlock::GetParam(int index) const {
  if (index < 0 || index >= kParamCount) return 0.0f;
  return impl_->params[index];
}

void SynthBlock::SetParam(int index, float value) {
  if (index < 0 || index >= kParamCount || !std::isfinite(value)) return;
  const ParamInfo& info = kParamInfo[index];
  const float v = std::clamp(value, info.min_value, info.max_value);
  if (impl_->params[index] != v) {
    impl_->params[index] = v;
    impl_->dirty = true;
  }
}

void SynthBlock::SetConfig(const SynthConfig& config) {
  SynthConfig c = config;
  SanitizeSynthConfig(c);
  const bool source_changed = c.source != impl_->config.source;
  const bool channel_changed = c.midi_channel != impl_->config.midi_channel;
  impl_->config = c;
  impl_->dirty = true;
  if (source_changed) {
    // Whatever the old source was holding is released.
    impl_->synth.AllNotesOff(0);
    impl_->tracked_gate = false;
    impl_->key_channel.fill(0);
  }
  if (source_changed || channel_changed) {
    // The block may never hear the pedal or the bend wheel let go.
    impl_->synth.Sustain(0, false);
    impl_->synth.PitchBend(0, 0.0f);
  }
}

const SynthConfig& SynthBlock::Config() const { return impl_->config; }

void SynthBlock::AllNotesOff(int offset) {
  impl_->synth.AllNotesOff(offset);
  impl_->tracked_gate = false;
}

void SynthBlock::Midi(int offset, uint8_t status, uint8_t data1, uint8_t data2) {
  Impl& m = *impl_;
  if (!m.Hears()) return;
  if (status == 0xFC || status == 0xFF) {  // transport stop / reset: on every channel
    m.synth.AllNotesOff(offset);
    return;
  }
  if (status < 0x80 || status >= 0xF0) return;
  const int channel = (status & 0x0F) + 1;
  const int note = data1 & 0x7F;
  const int value = data2 & 0x7F;
  const int type = status & 0xF0;
  uint8_t& key = m.key_channel[static_cast<size_t>(note)];
  const bool key_up = type == 0x80 || (type == 0x90 && value == 0);
  const bool ours = m.config.midi_channel == 0 || m.config.midi_channel == channel;
  if (!ours && !(key_up && key == channel)) return;
  if (key_up) key = 0;
  if (type == 0x90 && value > 0) key = static_cast<uint8_t>(channel);
  switch (status & 0xF0) {
    case 0x90:
      if (value > 0) {
        m.synth.NoteOn(offset, note, static_cast<float>(value) / 127.0f);
        break;
      }
      [[fallthrough]];  // note-on at velocity 0 is a note-off
    case 0x80: m.synth.NoteOff(offset, note); break;
    case 0xB0:
      switch (note) {
        case 1: m.wheel = static_cast<float>(value) / 127.0f; m.ModSources(offset); break;
        case 2: m.breath = static_cast<float>(value) / 127.0f; m.ModSources(offset); break;
        case 11: m.Expression(offset, static_cast<float>(value) / 127.0f); break;
        case 64: m.synth.Sustain(offset, value >= 64); break;
        case 120:  // all sound off
        case 123: m.synth.AllNotesOff(offset); break;  // all notes off
        case 121:  // reset all controllers: back to the panel's own mod amount
          m.wheel = m.breath = m.pressure = 0.0f;
          m.synth.ModWheel(offset, m.params[kModAmount]);
          m.synth.PitchBend(offset, 0.0f);
          m.synth.Sustain(offset, false);
          m.Expression(offset, 1.0f);
          break;
        default: break;
      }
      break;
    case 0xD0:  // channel pressure (aftertouch)
      m.pressure = static_cast<float>(note) / 127.0f;
      m.ModSources(offset);
      break;
    case 0xE0: {
      const int bend = ((value << 7) | note) - 8192;
      m.synth.PitchBend(offset, static_cast<float>(bend) / 8192.0f);
      break;
    }
    default: break;
  }
}

void SynthBlock::Process(const float* const* input, float* const* output, int num_frames) {
  Impl& m = *impl_;
  if (m.dirty) m.Apply();
  PitchTracker& tracker = m.trackers[static_cast<size_t>(m.active)];
  for (int pos = 0; pos < num_frames; pos += kChunk) {
    const int n = std::min(kChunk, num_frames - pos);
    for (int i = 0; i < n; ++i) m.mono[static_cast<size_t>(i)] = 0.5f * (input[0][pos + i] + input[1][pos + i]);
    if (m.Tracks()) {
      const int count = tracker.Process(m.mono.data(), n, m.events.data(), kMaxEvents);
      for (int e = 0; e < count; ++e) {
        const TrackerEvent& ev = m.events[static_cast<size_t>(e)];
        const int at = pos + ev.offset;
        switch (ev.type) {
          case TrackerEvent::kNoteOn:
            m.synth.TrackedPitch(at, ev.pitch, true, ev.velocity);
            m.tracked_gate = true;
            break;
          case TrackerEvent::kPitch:
            if (m.tracked_gate) m.synth.TrackedPitch(at, ev.pitch, true, 0.0f);
            break;
          case TrackerEvent::kNoteOff:
            m.synth.TrackedPitch(at, ev.pitch, false, 0.0f);
            m.tracked_gate = false;
            break;
        }
        m.tracked_pitch = ev.pitch;
      }
    }
    float* out[2] = {output[0] + pos, output[1] + pos};
    m.synth.Process(m.mono.data(), out, n);
    m.ApplyExpression(out[0], out[1], pos, n);
  }
  if (m.Tracks()) {
    const float raw = tracker.RawPitch();
    m.hz.store(tracker.Gate() && raw > 0.0f ? 440.0f * std::exp2((raw - 69.0f) / 12.0f) : 0.0f,
               std::memory_order_relaxed);
    m.confidence.store(tracker.Confidence(), std::memory_order_relaxed);
    m.gate.store(tracker.Gate(), std::memory_order_relaxed);
  } else {
    m.hz.store(0.0f, std::memory_order_relaxed);
    m.confidence.store(0.0f, std::memory_order_relaxed);
    m.gate.store(false, std::memory_order_relaxed);
  }
}

int SynthBlock::LatencySamples() const { return impl_->synth.LatencySamples(); }

SynthTracking SynthBlock::Tracking() const {
  return {impl_->hz.load(std::memory_order_relaxed), impl_->confidence.load(std::memory_order_relaxed),
          impl_->gate.load(std::memory_order_relaxed)};
}

}  // namespace openaxe::dsp
