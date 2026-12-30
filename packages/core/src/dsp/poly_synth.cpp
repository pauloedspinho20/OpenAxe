#include "openaxe/dsp/poly_synth.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

#include "Core/AudioBuffer.h"
#include "Core/AudioSpec.h"
#include "Core/DenormalGuard.h"
#include "Core/Oversampling.h"

namespace openaxe::dsp {

namespace {

// The voices run at 2x, as MonoSynth's do and with the same oversampler: the
// mixer drive, the filter's saturation and audio-rate poly-mod all make
// harmonics that would fold back at the base rate.
constexpr int kFactor = 2;
constexpr int kChunk = 256;  // base-rate frames per oversampler pass

constexpr double kControlHz = 6000.0;        // envelopes, glide, LFO
constexpr double kCvSeconds = 2200.0 * 330e-9;  // the CV outputs' RC
constexpr float kEnvOctaves = 6.0f;          // full envelope amount -> filter
constexpr float kLfoSemitones = 12.0f;       // full LFO -> pitch (squared travel)
constexpr float kLfoOctaves = 3.0f;          // full LFO -> filter
constexpr float kPmodSemitones = 48.0f;      // full poly-mod -> osc A (squared travel)
constexpr float kPmodOctaves = 4.0f;         // full poly-mod -> filter
constexpr float kTrackRefNote = 60.0f;
constexpr float kDriftCents = 4.0f;          // at character 1
constexpr float kToleranceCents = 3.0f;      // voice to voice, at character 1
constexpr float kToleranceOctaves = 0.12f;   // cutoff, voice to voice, at character 1
constexpr float kMaxResonance = 4.3f;        // feedback at 1; the loop oscillates from 4
constexpr float kVoiceGain = 0.6f;
constexpr float kUnisonGain = 0.45f;         // against 8 near-uncorrelated voices
constexpr float kPi = 3.14159265358979f;

uint32_t XorShift(uint32_t& s) {
  s ^= s << 13;
  s ^= s >> 17;
  s ^= s << 5;
  return s;
}
float Uniform(uint32_t& s) { return static_cast<float>(XorShift(s) >> 8) * (2.0f / 16777216.0f) - 1.0f; }

// tanh to within 3%, bounded to +-1.
float Saturate(float x) {
  x = std::clamp(x, -3.0f, 3.0f);
  const float x2 = x * x;
  return x * (27.0f + x2) / (27.0f + 9.0f * x2);
}

float Coeff(double seconds, double rate) {
  return seconds <= 0.0 ? 1.0f : static_cast<float>(1.0 - std::exp(-1.0 / (seconds * rate)));
}

// One phase accumulator giving saw, triangle and pulse at once. Every step and
// corner is band-limited with the two-point polyBLEP/polyBLAMP residual, put
// where it falls between samples; that covers wraps, pulse edges and hard sync
// alike. The output is one (oversampled) sample late, so the residual can reach
// the sample before the step.
struct Vco {
  float phase = 0.0f;
  bool high = true;     // the pulse's state, so that a moving width can't skip an edge
  float pending = 0.0f;
  float wrapped_at = -1.0f;  // where in this sample the phase wrapped (0..1), -1 if it did not

  // `reset_at`: where in this sample the sync master wrapped, -1 for none.
  float Next(float inc, float pw, int32_t shape, float norm, float reset_at) {
    before_ = after_ = 0.0f;
    wrapped_at = -1.0f;
    if (reset_at < 0.0f) {
      Run(inc, 0.0f, 1.0f, pw, shape);
    } else {
      Run(inc, 0.0f, reset_at, pw, shape);
      const float t = 1.0f - reset_at;
      if (shape & kPolyShapeSaw) Step(-2.0f * phase, t);
      if (shape & kPolyShapeTriangle) {
        Step(1.0f - Triangle(), t);
        if (phase > 0.5f) Corner(-8.0f * inc, t);
      }
      if (!high) {
        high = true;
        if (shape & kPolyShapePulse) Step(2.0f, t);
      }
      phase = 0.0f;
      Run(inc, reset_at, 1.0f, pw, shape);
    }
    float now = 0.0f;
    if (shape & kPolyShapeSaw) now += 2.0f * phase - 1.0f;
    if (shape & kPolyShapeTriangle) now += Triangle();
    // Less the pulse's own DC, which the envelopes would turn into thumps.
    if (shape & kPolyShapePulse) now += (high ? 1.0f : -1.0f) - (2.0f * pw - 1.0f);
    const float out = (pending + before_) * norm;
    pending = now + after_;
    return out;
  }

 private:
  float before_ = 0.0f, after_ = 0.0f;

  float Triangle() const { return 4.0f * std::fabs(phase - 0.5f) - 1.0f; }
  // A step / change of slope (per sample), `t` samples before the current one.
  void Step(float height, float t) {
    before_ += height * 0.5f * t * t;
    after_ -= height * 0.5f * (1.0f - t) * (1.0f - t);
  }
  void Corner(float slope, float t) {
    before_ += slope * t * t * t * (1.0f / 6.0f);
    after_ += slope * (1.0f - t) * (1.0f - t) * (1.0f - t) * (1.0f / 6.0f);
  }

  // Advances from `from` to `to` (fractions of this sample). inc < 0.5, so at
  // most one wrap.
  void Run(float inc, float from, float to, float pw, int32_t shape) {
    const float end = phase + inc * (to - from);
    const auto left = [&](float at) {  // samples from phase `at` to the current sample
      return std::clamp(1.0f - (from + (at - phase) / inc), 0.0f, 1.0f);
    };
    if (phase < 0.5f && end >= 0.5f && (shape & kPolyShapeTriangle)) Corner(8.0f * inc, left(0.5f));
    if (high && std::min(end, 1.0f) >= pw) {
      high = false;
      if (shape & kPolyShapePulse) Step(-2.0f, left(std::max(pw, phase)));
    }
    if (end < 1.0f) {
      phase = end;
      return;
    }
    const float t = left(1.0f);
    wrapped_at = 1.0f - t;
    if (shape & kPolyShapeSaw) Step(-2.0f, t);
    if (shape & kPolyShapeTriangle) Corner(-8.0f * inc, t);
    if (!high) {
      high = true;
      if (shape & kPolyShapePulse) Step(2.0f, t);
    }
    phase = end - 1.0f;
    if (phase >= pw) {
      high = false;
      if (shape & kPolyShapePulse) Step(-2.0f, std::clamp((phase - pw) / inc, 0.0f, 1.0f));
    }
  }
};

// Four one-pole low-passes in a zero-delay feedback loop. The input stage
// saturates, which bounds self-oscillation; the lows thin out as the resonance
// rises, only partly made up for, as in the four-pole chips of the time.
struct Filter {
  float s[4] = {};

  float Next(float in, float g, float k) {
    const float G = g / (1.0f + g);
    const float a = 1.0f - G;  // each stage: y = G * x + a * s
    const float state = a * (s[3] + G * (s[2] + G * (s[1] + G * s[0])));
    const float G2 = G * G;
    float x = Saturate((in * (1.0f + 0.25f * k) - k * state) / (1.0f + k * G2 * G2));
    for (float& z : s) {
      const float v = (x - z) * G;
      x = v + z;
      z = x + v;
    }
    return x;
  }
  void Clear() { std::fill(std::begin(s), std::end(s), 0.0f); }
};

struct EnvRates {
  float attack = 1.0f, decay = 1.0f, sustain = 1.0f, release = 1.0f;
};

// Exponential segments: the attack aims past the top and is cut off there, so
// it lasts exactly its time; decay and release are within 1% after theirs.
struct Envelope {
  enum Stage : uint8_t { kIdle, kAttack, kDecay, kRelease } stage = kIdle;
  float value = 0.0f;

  void On() { stage = kAttack; }  // from wherever it is, so a stolen voice doesn't click
  void Off() {
    if (stage != kIdle) stage = kRelease;
  }
  float Tick(const EnvRates& r) {
    switch (stage) {
      case kIdle: break;
      case kAttack:
        value += r.attack * (1.5819767f - value);
        if (value >= 1.0f) {
          value = 1.0f;
          stage = kDecay;
        }
        break;
      case kDecay: value += r.decay * (r.sustain - value); break;
      case kRelease:
        value -= r.release * value;
        if (value < 1e-4f) {
          value = 0.0f;
          stage = kIdle;
        }
        break;
    }
    return value;
  }
};

struct Voice {
  Vco a, b;
  Filter filter;
  Envelope fenv, aenv;
  int key = -1;          // MIDI note, -1 for a tracked one
  bool gate = false;
  bool tracked = false;
  bool played = false;   // has a pitch to glide from
  uint64_t started = 0;
  float target = 60.0f, pitch = 60.0f, velocity = 1.0f;
  float octaves = 0.0f, amp = 0.0f;  // the smoothed control voltages
  float amp_step = 0.0f, amp_now = 0.0f;
  float g = 0.0f, g_step = 0.0f;
  float inc_a = 0.0f, inc_b = 0.0f;
  uint32_t seed = 1;
  float drift = 0.0f, drift_target = 0.0f;
  int drift_left = 0;
  float tolerance_pitch = 0.0f, tolerance_cutoff = 0.0f;  // -1..1, fixed

  bool Silent() const { return !gate && aenv.stage == Envelope::kIdle && amp < 1e-5f; }
};

struct Event {
  enum Type : uint8_t { kOn, kOff, kAllOff, kBend, kMod, kExpression, kSustain, kTrackOn, kTrackPitch, kTrackOff };
  int offset = 0;
  Type type = kOn;
  int note = 0;
  float value = 0.0f;
  float velocity = 0.0f;
};

}  // namespace

struct PolySynth::Impl {
  PolySynthParams p;
  double fs_hi = 96000.0;
  double control_hz = kControlHz;
  int tick_period = 16;  // oversampled frames per control tick
  int tick_left = 0;

  std::array<Voice, kVoices> voices;
  uint64_t clock = 0;

  // Keys, for the pedal and for unison's return to the key still held.
  std::array<bool, 128> down{};
  std::array<bool, 128> pedalled{};
  std::array<uint64_t, 128> pressed{};
  std::array<float, 128> key_velocity{};
  bool pedal = false;
  bool tracked_on = false;
  float tracked_pitch = 60.0f;
  float tracked_velocity = 1.0f;

  std::array<Event, kMaxEvents> events{};
  int event_count = 0;
  int dropped = 0;

  float bend = 0.0f;
  bool wheel_set = false;
  float wheel = 0.0f;
  float expression = 1.0f, expression_now = 1.0f, expression_coeff = 1.0f;
  float dc = 0.0f, dc_coeff = 0.0f;

  EnvRates frates, arates;
  float glide_coeff = 1.0f;
  float cv_coeff = 1.0f;
  float level = 1.0f;
  float shape_norm[2] = {1.0f, 1.0f};
  float pmod_env_semis = 0.0f, pmod_b_semis = 0.0f;

  float lfo_phase = 0.0f;
  float pw[2] = {0.5f, 0.5f};
  uint32_t noise_seed = 0x1234567u;

  dspark::Oversampling<float> os{kFactor, dspark::Oversampling<float>::Quality::High,
                                 dspark::Oversampling<float>::Mode::PolyphaseIir};
  int latency = 0;
  std::vector<float> dry_delay;
  size_t dry_pos = 0;
  std::vector<float> synth_out;

  void Derive() {
    const auto ms = [&](float v) { return static_cast<double>(std::max(v, 0.5f)) * 1e-3; };
    constexpr double kTo1Percent = 1.0 / 4.605;
    frates = {Coeff(ms(p.f_attack_ms), control_hz), Coeff(ms(p.f_decay_ms) * kTo1Percent, control_hz),
              std::clamp(p.f_sustain, 0.0f, 1.0f), Coeff(ms(p.f_release_ms) * kTo1Percent, control_hz)};
    arates = {Coeff(ms(p.a_attack_ms), control_hz), Coeff(ms(p.a_decay_ms) * kTo1Percent, control_hz),
              std::clamp(p.a_sustain, 0.0f, 1.0f), Coeff(ms(p.a_release_ms) * kTo1Percent, control_hz)};
    glide_coeff = p.glide_s > 0.0005f ? Coeff(p.glide_s, control_hz) : 1.0f;
    cv_coeff = Coeff(kCvSeconds, control_hz);
    level = p.level_db <= -60.0f ? 0.0f : std::pow(10.0f, std::min(p.level_db, 12.0f) / 20.0f);
    for (int i = 0; i < 2; ++i) {
      int count = 0;
      for (int32_t bits = p.osc_shape[i] & 7; bits; bits >>= 1) count += bits & 1;
      shape_norm[i] = count > 1 ? 1.0f / std::sqrt(static_cast<float>(count)) : 1.0f;
    }
    pmod_env_semis = p.pmod_pitch ? kPmodSemitones * p.pmod_env * p.pmod_env : 0.0f;
    pmod_b_semis = p.pmod_pitch ? kPmodSemitones * p.pmod_osc_b * p.pmod_osc_b : 0.0f;
  }

  // ── Notes ───────────────────────────────────────────────────────────────

  void Start(Voice& v, int key, bool tracked, float pitch, float velocity) {
    v.key = key;
    v.tracked = tracked;
    v.target = pitch;
    if (glide_coeff >= 1.0f || !v.played) v.pitch = pitch;
    v.played = true;
    v.velocity = velocity;
    v.gate = true;
    v.started = ++clock;
    v.fenv.On();
    v.aenv.On();
  }

  static void Release(Voice& v) {
    v.gate = false;
    v.tracked = false;
    v.fenv.Off();
    v.aenv.Off();
  }

  // The voice for a new note: the one already on that key, else one that is
  // silent (longest unused first, so releases overlap), else the quietest
  // release, else the oldest held note.
  Voice& Allocate(int key) {
    Voice* silent = nullptr;
    Voice* releasing = nullptr;
    Voice* oldest = &voices[0];
    for (Voice& v : voices) {
      if (key >= 0 && v.key == key && !v.tracked && !v.Silent()) return v;
      if (v.Silent()) {
        if (!silent || v.started < silent->started) silent = &v;
      } else if (!v.gate) {
        if (!releasing || v.aenv.value < releasing->aenv.value) releasing = &v;
      }
      if (v.started < oldest->started) oldest = &v;
    }
    return silent ? *silent : releasing ? *releasing : *oldest;
  }

  // Unison: all voices play the newest key held, else the tracked note.
  void EvaluateUnison(bool retrigger) {
    int key = -1;
    for (int n = 0; n < 128; ++n) {
      if ((down[n] || pedalled[n]) && (key < 0 || pressed[n] > pressed[key])) key = n;
    }
    if (key < 0 && !tracked_on) {
      for (Voice& v : voices) Release(v);
      return;
    }
    const float pitch = key >= 0 ? static_cast<float>(key) : tracked_pitch;
    const float velocity = key >= 0 ? key_velocity[key] : tracked_velocity;
    for (Voice& v : voices) {
      if (retrigger || !v.gate) {
        Start(v, key, key < 0, pitch, velocity);
      } else {
        v.key = key;
        v.tracked = key < 0;
        v.target = pitch;
      }
    }
  }

  void ReleaseKey(int note) {
    if (p.unison) {
      EvaluateUnison(false);
      return;
    }
    for (Voice& v : voices) {
      if (v.gate && !v.tracked && v.key == note) Release(v);
    }
  }

  void ReleaseTracked() {
    tracked_on = false;
    if (p.unison) {
      EvaluateUnison(false);
      return;
    }
    for (Voice& v : voices) {
      if (v.tracked) Release(v);
    }
  }

  void ReleaseAll() {
    down.fill(false);
    pedalled.fill(false);
    tracked_on = false;
    for (Voice& v : voices) Release(v);
  }

  void Apply(const Event& e) {
    switch (e.type) {
      case Event::kOn:
        down[e.note] = true;
        pedalled[e.note] = false;
        pressed[e.note] = ++clock;
        key_velocity[e.note] = e.velocity;
        if (p.unison) {
          EvaluateUnison(true);
        } else {
          Start(Allocate(e.note), e.note, false, static_cast<float>(e.note), e.velocity);
        }
        return;
      case Event::kOff:
        if (!down[e.note]) return;
        down[e.note] = false;
        if (pedal) {
          pedalled[e.note] = true;
        } else {
          ReleaseKey(e.note);
        }
        return;
      case Event::kAllOff: ReleaseAll(); return;
      case Event::kBend: bend = std::clamp(e.value, -1.0f, 1.0f); return;
      case Event::kMod:
        wheel_set = true;
        wheel = std::clamp(e.value, 0.0f, 1.0f);
        return;
      case Event::kExpression: expression = std::clamp(e.value, 0.0f, 1.0f); return;
      case Event::kSustain:
        pedal = e.value > 0.0f;
        if (pedal) return;
        for (int n = 0; n < 128; ++n) {
          if (!pedalled[n]) continue;
          pedalled[n] = false;
          ReleaseKey(n);
        }
        return;
      case Event::kTrackOn:
        ReleaseTracked();
        tracked_on = true;
        tracked_pitch = e.value;
        tracked_velocity = e.velocity;
        if (p.unison) {
          EvaluateUnison(true);
        } else {
          Start(Allocate(-1), -1, true, e.value, e.velocity);
        }
        return;
      case Event::kTrackPitch:
        tracked_pitch = e.value;
        for (Voice& v : voices) {
          if (v.tracked) v.target = e.value;
        }
        return;
      case Event::kTrackOff: ReleaseTracked(); return;
    }
  }

  void Queue(const Event& e) {
    if (event_count >= kMaxEvents) {
      ++dropped;
      return;
    }
    // MIDI and the tracker queue separately: keep the list in time order,
    // events at the same offset as they came.
    int slot = event_count++;
    for (; slot > 0 && events[static_cast<size_t>(slot - 1)].offset > e.offset; --slot) {
      events[static_cast<size_t>(slot)] = events[static_cast<size_t>(slot - 1)];
    }
    events[static_cast<size_t>(slot)] = e;
  }

  // ── Control rate ────────────────────────────────────────────────────────

  void Tick() {
    lfo_phase += static_cast<float>(p.lfo_hz / control_hz);
    if (lfo_phase >= 1.0f) lfo_phase -= 1.0f;
    const float lfo = p.lfo_square ? (lfo_phase < 0.5f ? 1.0f : -1.0f) : 1.0f - 4.0f * std::fabs(lfo_phase - 0.5f);
    const float amount = wheel_set ? wheel : p.lfo_amount;
    const float lfo_semis = p.lfo_pitch ? lfo * amount * amount * kLfoSemitones : 0.0f;
    const float lfo_octaves = p.lfo_filter ? lfo * amount * kLfoOctaves : 0.0f;
    const float lfo_width = p.lfo_pw ? lfo * amount * 0.45f : 0.0f;
    for (int i = 0; i < 2; ++i) {
      const float width = std::clamp(p.pulse_width[i] + lfo_width, 0.05f, 0.95f);
      pw[i] += cv_coeff * (width - pw[i]);
    }

    const float per_tick = 1.0f / static_cast<float>(tick_period);
    const float shared = 12.0f * static_cast<float>(p.octave) + p.tune_cents * 0.01f + bend * p.bend_range;
    const float max_ratio = 0.45f;
    for (int i = 0; i < kVoices; ++i) {
      Voice& v = voices[static_cast<size_t>(i)];
      if (v.Silent()) continue;
      const bool fresh = v.aenv.value == 0.0f && v.amp < 1e-5f;  // starting from silence
      v.pitch += glide_coeff * (v.target - v.pitch);
      const float fenv = v.fenv.Tick(frates);
      const float aenv = v.aenv.Tick(arates);

      if (--v.drift_left <= 0) {
        v.drift_target = Uniform(v.seed);
        v.drift_left = static_cast<int>(control_hz * 0.7);
      }
      v.drift += static_cast<float>(2.0 / control_hz) * (v.drift_target - v.drift);
      const float detune = p.character * 0.01f * (kDriftCents * v.drift + kToleranceCents * v.tolerance_pitch) +
                           (p.unison ? p.unison_cents * 0.01f * (static_cast<float>(2 * i) / (kVoices - 1) - 1.0f) : 0.0f);
      const float key = v.pitch + shared + detune;

      const float base = key + lfo_semis;
      const float note_a = base + 12.0f * p.osc_octave[0] + pmod_env_semis * fenv;
      const float note_b = base + 12.0f * p.osc_octave[1] + p.osc_b_detune;
      const float a4 = static_cast<float>(440.0 / fs_hi);
      v.inc_a = std::min(a4 * std::exp2((note_a - 69.0f) / 12.0f), max_ratio);
      v.inc_b = std::min(a4 * std::exp2((note_b - 69.0f) / 12.0f), max_ratio);

      const float vel = 1.0f - p.velocity_amount * (1.0f - v.velocity);
      const float octaves = p.env_amount * kEnvOctaves * fenv * vel + p.kbd_track * (key - kTrackRefNote) / 12.0f +
                            lfo_octaves + (p.pmod_filter ? p.pmod_env * kPmodOctaves * fenv : 0.0f) +
                            p.character * kToleranceOctaves * v.tolerance_cutoff;
      v.octaves = fresh ? octaves : v.octaves + cv_coeff * (octaves - v.octaves);
      const float ratio = std::clamp(p.cutoff_hz * std::exp2(v.octaves) / static_cast<float>(fs_hi), 16.0f / static_cast<float>(fs_hi), max_ratio);
      const float g = std::tan(kPi * ratio);
      if (fresh) v.g = g;
      v.g_step = (g - v.g) * per_tick;

      v.amp_now = v.amp;
      v.amp += cv_coeff * (aenv * vel - v.amp);
      if (v.Silent()) {
        v.amp = 0.0f;
        v.filter.Clear();
      }
      v.amp_step = (v.amp - v.amp_now) * per_tick;
    }
  }

  // ── Audio rate ──────────────────────────────────────────────────────────

  // Adds one voice to `out`, for at most the rest of a tick.
  void RenderVoice(Voice& v, const float* noise, float* out, int n) {
    const float gain = p.unison ? kUnisonGain * kVoiceGain : kVoiceGain;
    const float k = kMaxResonance * std::clamp(p.resonance, 0.0f, 1.0f);
    const float drive = 1.0f + 3.0f * p.character;
    const float undrive = 1.0f / drive;
    const float la = 0.5f * p.osc_level[0], lb = 0.5f * p.osc_level[1], ln = 0.5f * p.noise_level;
    const float fm = pmod_b_semis / 12.0f;
    const float filter_fm = p.pmod_filter ? p.pmod_osc_b * kPmodOctaves * 0.5f : 0.0f;
    // B can be off in the mix and still modulate or sync; then it needs a shape.
    const bool modulates = fm > 0.0f || filter_fm > 0.0f;
    const bool need_b = lb > 0.0f || modulates || p.sync;
    const bool need_a = la > 0.0f;
    for (int i = 0; i < n; ++i) {
      const float b = need_b ? v.b.Next(v.inc_b, pw[1], p.osc_shape[1], shape_norm[1], -1.0f) : 0.0f;
      float a = 0.0f;
      if (need_a) {
        const float inc = fm > 0.0f ? std::min(v.inc_a * std::exp2(fm * b), 0.45f) : v.inc_a;
        a = v.a.Next(inc, pw[0], p.osc_shape[0], shape_norm[0], p.sync ? v.b.wrapped_at : -1.0f);
      }
      const float mix = Saturate(drive * (la * a + lb * b + ln * noise[i])) * undrive;
      v.g += v.g_step;
      const float g = filter_fm > 0.0f ? std::min(v.g * std::exp2(filter_fm * b), 6.3f) : v.g;
      v.amp_now += v.amp_step;
      out[i] += gain * v.amp_now * v.filter.Next(mix, g, k);
    }
  }

  void Render(const float* input, float* output, int n) {
    dspark::AudioBufferView<const float> in_view(&input, 1, n);
    float* h = os.upsample(in_view).getChannel(0);  // only for the buffer: the input itself isn't oversampled
    std::fill_n(h, n * kFactor, 0.0f);
    std::array<float, kChunk * kFactor> noise{};
    if (p.noise_level > 0.0f) {
      for (int i = 0; i < n * kFactor; ++i) noise[static_cast<size_t>(i)] = Uniform(noise_seed);
    }
    for (int pos = 0; pos < n * kFactor;) {
      if (tick_left == 0) {
        Tick();
        tick_left = tick_period;
      }
      const int run = std::min(tick_left, n * kFactor - pos);
      for (Voice& v : voices) {
        if (v.Silent() && v.amp_now == 0.0f) continue;
        RenderVoice(v, noise.data() + pos, h + pos, run);
      }
      tick_left -= run;
      if (tick_left == 0) {
        for (Voice& v : voices) v.amp_now = v.amp;  // drops the ramp's rounding
      }
      pos += run;
    }
    float* s = synth_out.data();
    dspark::AudioBufferView<float> out_view(&s, 1, n);
    os.downsample(out_view);

    const float blend = std::clamp(p.blend, 0.0f, 1.0f);
    for (int i = 0; i < n; ++i) {
      // AC-coupled output: the filter's saturation turns a lopsided wave into DC.
      dc += dc_coeff * (s[i] - dc);
      s[i] -= dc;
      dry_delay[dry_pos] = input[i];
      dry_pos = (dry_pos + 1) % dry_delay.size();  // now the oldest, `latency` frames ago
      expression_now += expression_coeff * (expression - expression_now);
      if (std::fabs(expression - expression_now) < 1e-5f) expression_now = expression;
      output[i] = (blend * s[i] + (1.0f - blend) * dry_delay[dry_pos]) * level * expression_now;
    }
  }
};

PolySynth::PolySynth() : impl_(std::make_unique<Impl>()) {}
PolySynth::~PolySynth() = default;

void PolySynth::Reset(double sample_rate) {
  Impl& m = *impl_;
  const double fs = sample_rate > 0.0 ? sample_rate : 48000.0;
  m.fs_hi = fs * kFactor;
  m.tick_period = std::max(1, static_cast<int>(std::lround(m.fs_hi / kControlHz)));
  m.control_hz = m.fs_hi / m.tick_period;
  m.tick_left = 0;
  m.expression_coeff = Coeff(0.005, fs);
  m.dc_coeff = static_cast<float>(1.0 - std::exp(-2.0 * 3.14159265358979 * 5.0 / fs));
  m.dc = 0.0f;

  dspark::AudioSpec spec;
  spec.sampleRate = fs;
  spec.maxBlockSize = kChunk;
  spec.numChannels = 1;
  m.os.prepare(spec);
  m.latency = m.os.getLatency();
  m.dry_delay.assign(static_cast<size_t>(m.latency) + 1, 0.0f);
  m.dry_pos = 0;
  m.synth_out.assign(kChunk, 0.0f);

  uint32_t seed = 0x9E3779B9u;
  for (Voice& v : m.voices) {
    v = Voice{};
    v.seed = XorShift(seed) | 1u;
    v.tolerance_pitch = Uniform(v.seed);
    v.tolerance_cutoff = Uniform(v.seed);
    // Free-running oscillators: no two voices start in phase.
    v.a.phase = 0.5f + 0.49f * Uniform(v.seed);
    v.b.phase = 0.5f + 0.49f * Uniform(v.seed);
  }
  m.clock = 0;
  m.down.fill(false);
  m.pedalled.fill(false);
  m.pedal = m.tracked_on = m.wheel_set = false;
  m.bend = 0.0f;
  m.expression = m.expression_now = 1.0f;
  m.event_count = 0;
  m.lfo_phase = 0.0f;
  m.pw[0] = m.p.pulse_width[0];
  m.pw[1] = m.p.pulse_width[1];
  m.Derive();
}

void PolySynth::SetParams(const PolySynthParams& params) {
  Impl& m = *impl_;
  if (params.lfo_amount != m.p.lfo_amount) m.wheel_set = false;  // the knob moved: it wins again
  if (params.unison != m.p.unison) m.ReleaseAll();
  m.p = params;
  m.Derive();
}

void PolySynth::NoteOn(int offset, int note, float velocity) {
  if (note < 0 || note > 127) return;
  if (velocity <= 0.0f) return NoteOff(offset, note);
  impl_->Queue({offset, Event::kOn, note, 0.0f, std::min(velocity, 1.0f)});
}
void PolySynth::NoteOff(int offset, int note) {
  if (note >= 0 && note <= 127) impl_->Queue({offset, Event::kOff, note});
}
void PolySynth::AllNotesOff(int offset) { impl_->Queue({offset, Event::kAllOff}); }
void PolySynth::PitchBend(int offset, float value) { impl_->Queue({offset, Event::kBend, 0, value}); }
void PolySynth::ModWheel(int offset, float value) { impl_->Queue({offset, Event::kMod, 0, value}); }
void PolySynth::Expression(int offset, float value) { impl_->Queue({offset, Event::kExpression, 0, value}); }
void PolySynth::Sustain(int offset, bool down) { impl_->Queue({offset, Event::kSustain, 0, down ? 1.0f : 0.0f}); }
void PolySynth::TrackedOn(int offset, float semitones, float velocity) {
  if (std::isfinite(semitones)) {
    impl_->Queue({offset, Event::kTrackOn, 0, semitones, std::clamp(velocity, 0.0f, 1.0f)});
  }
}
void PolySynth::TrackedPitch(int offset, float semitones) {
  if (std::isfinite(semitones)) impl_->Queue({offset, Event::kTrackPitch, 0, semitones});
}
void PolySynth::TrackedOff(int offset) { impl_->Queue({offset, Event::kTrackOff}); }
int PolySynth::DroppedEvents() const { return impl_->dropped; }

void PolySynth::Process(const float* input, float* output, int num_frames) {
  Impl& m = *impl_;
  dspark::DenormalGuard guard;
  int ev = 0;
  const auto at = [&](int i) { return m.events[static_cast<size_t>(i)].offset; };
  for (int pos = 0; pos < num_frames;) {
    while (ev < m.event_count && at(ev) <= pos) m.Apply(m.events[static_cast<size_t>(ev++)]);
    int end = std::min(num_frames, pos + kChunk);
    if (ev < m.event_count) end = std::min(end, at(ev));
    m.Render(input + pos, output + pos, end - pos);
    pos = end;
  }
  int kept = 0;
  for (; ev < m.event_count; ++ev) {
    Event later = m.events[static_cast<size_t>(ev)];
    later.offset -= num_frames;
    m.events[static_cast<size_t>(kept++)] = later;
  }
  m.event_count = kept;
}

int PolySynth::LatencySamples() const { return impl_->latency; }

int PolySynth::ActiveVoices() const {
  return static_cast<int>(std::count_if(impl_->voices.begin(), impl_->voices.end(), [](const Voice& v) { return !v.Silent(); }));
}
int PolySynth::GatedVoices() const {
  return static_cast<int>(std::count_if(impl_->voices.begin(), impl_->voices.end(), [](const Voice& v) { return v.gate; }));
}

}  // namespace openaxe::dsp
