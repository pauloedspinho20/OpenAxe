#include "openaxe/dsp/mono_synth.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

#include "Core/AudioBuffer.h"
#include "Core/AudioSpec.h"
#include "Core/DenormalGuard.h"
#include "Core/EnvelopeGenerator.h"
#include "Core/LadderFilter.h"
#include "Core/Oscillator.h"
#include "Core/Oversampling.h"

namespace openaxe::dsp {

namespace {

// The voice runs at 2x: the oscillators are band-limited on their own
// (minBLEP), but the mixer saturation and the ladder's driven feedback are
// nonlinear and would fold their new harmonics back at the base rate. The
// polyphase IIR half-bands cost a couple of samples of latency, not the tens a
// linear-phase FIR would - this block sits in a guitarist's live path.
constexpr int kFactor = 2;
constexpr int kChunk = 256;  // base-rate frames per oversampler pass

constexpr int kStackSize = 16;  // keys one voice remembers (legato return)
constexpr float kMixerGain = 0.5f;
constexpr float kModOscSemitones = 3.0f;   // full wheel, mod -> pitch
constexpr float kModFilterOctaves = 2.0f;  // full wheel, mod -> cutoff
constexpr float kContourOctaves = 4.0f;    // full contour amount
constexpr float kShortReleaseMs = 8.0f;    // release with the decay switch off
constexpr float kDriftCents = 6.0f;        // at character 1
constexpr float kTrackRefNote = 60.0f;     // keyboard tracking pivot (C4)
constexpr float kDroneNote = 48.0f;        // OSC3 with key tracking off (C3)
constexpr float kInputVcaGain = 4.0f;      // input dynamics -> VCA, DI peaks ~0.25

float NoteToHz(float note) { return 440.0f * std::exp2((note - 69.0f) / 12.0f); }

float RangeOffset(OscRange r) {
  switch (r) {
    case OscRange::k32: return -24.0f;
    case OscRange::k16: return -12.0f;
    case OscRange::k8: return 0.0f;
    case OscRange::k4: return 12.0f;
    case OscRange::k2: return 24.0f;
    case OscRange::kLo: return 0.0f;
  }
  return 0.0f;
}

uint32_t XorShift(uint32_t& s) {
  s ^= s << 13;
  s ^= s >> 17;
  s ^= s << 5;
  return s;
}

float Uniform(uint32_t& s) {  // -1..1
  return static_cast<float>(XorShift(s) >> 8) * (2.0f / 16777216.0f) - 1.0f;
}

// One oscillator. kShark needs a second, phase-locked triangle core (the shape
// is the average of a triangle and a saw, both band-limited).
struct Vco {
  dspark::Oscillator<float> main;
  dspark::Oscillator<float> aux;
  SynthWave wave = SynthWave::kSaw;
  float sign = 1.0f;
  float last_hz = -1.0f;

  void Prepare(double fs) {
    main.prepare(fs);
    aux.prepare(fs);
    last_hz = -1.0f;
    SetWave(wave, true);
  }

  void SetWave(SynthWave w, bool force = false) {
    if (w == wave && !force) return;
    wave = w;
    using W = dspark::Oscillator<float>::Waveform;
    sign = 1.0f;
    main.setPulseWidth(0.5f);
    switch (w) {
      case SynthWave::kTriangle: main.setWaveform(W::Triangle); break;
      case SynthWave::kShark:
        main.setWaveform(W::Saw);
        aux.setWaveform(W::Triangle);
        aux.setPhase(0.0f);
        main.setPhase(0.0f);
        break;
      case SynthWave::kSaw: main.setWaveform(W::Saw); break;
      case SynthWave::kReverseSaw:
        main.setWaveform(W::Saw);
        sign = -1.0f;
        break;
      case SynthWave::kSquare: main.setWaveform(W::Square); break;
      case SynthWave::kWidePulse:
        main.setWaveform(W::Square);
        main.setPulseWidth(0.30f);
        break;
      case SynthWave::kNarrowPulse:
        main.setWaveform(W::Square);
        main.setPulseWidth(0.15f);
        break;
    }
  }

  float Next(float hz) {
    if (hz != last_hz) {
      main.setFrequency(hz);
      if (wave == SynthWave::kShark) aux.setFrequency(hz);
      last_hz = hz;
    }
    if (wave == SynthWave::kShark) {
      return 0.5f * (main.getNextSample() + aux.getNextSample());
    }
    return sign * main.getNextSample();
  }
};

// Slow random pitch wander for one oscillator, in cents at character 1.
struct Drift {
  uint32_t seed = 1;
  float value = 0.0f;
  float target = 0.0f;
  int countdown = 0;

  float Next(int period, float coeff) {
    if (--countdown <= 0) {
      target = Uniform(seed);
      countdown = period;
    }
    value += coeff * (target - value);
    return value;
  }
};

struct HeldKey {
  uint8_t note = 0;
  float velocity = 1.0f;
  bool released = false;  // key up while the sustain pedal holds it
};

struct Voice {
  Vco osc[3];
  Drift drift[3];
  dspark::LadderFilter<float> filter;
  dspark::ADSREnvelope<float> fenv;
  dspark::ADSREnvelope<float> aenv;

  std::array<HeldKey, kStackSize> stack{};
  int stack_count = 0;

  bool gate = false;
  bool tracked = false;  // pitch comes from TrackedPitch, not the stack
  float target = 60.0f;
  float pitch = 60.0f;
  float velocity = 1.0f;
  float osc3_out = 0.0f;  // last OSC3 sample, the modulation source
  float last_cutoff = -1.0f;
  float osc_note[3] = {-1e9f, -1e9f, -1e9f};
  float osc_hz[3] = {440.0f, 440.0f, 440.0f};

  uint32_t noise_seed = 1;
  float pink[7] = {};

  bool Silent() const { return !gate && aenv.getState() == dspark::ADSREnvelope<float>::State::Idle; }
};

struct Event {
  enum Type : uint8_t { kOn, kOff, kAllOff, kBend, kMod, kSustain, kTracked };
  int offset = 0;
  Type type = kOn;
  int voice = 0;
  int note = 0;
  float value = 0.0f;
  bool gate = false;
};

}  // namespace

struct MonoSynth::Impl {
  MonoSynthParams p;
  double fs = 48000.0;        // base rate
  double fs_hi = 96000.0;     // voice rate
  int voice_count = 1;
  std::array<Voice, kMaxVoices> voices;

  std::array<Event, kMaxEventsPerBlock> events{};
  int event_count = 0;
  int dropped = 0;

  float bend = 0.0f;          // -1..1
  bool wheel_set = false;     // ModWheel overrides params.mod_amount
  float wheel = 0.0f;
  bool sustain = false;

  float in_env = 0.0f;        // input follower for AmpSource::kInput
  float in_env_attack = 0.0f;
  float in_env_release = 0.0f;
  float drift_coeff = 0.0f;
  // How far the volume follows the input (AmpSource::kInput), and how much of the
  // note-free external path is heard. Both ease, so a scene can change them.
  float input_amp = 0.0f;
  float free_gain = 0.0f;
  float ease_step = 1.0f;

  static float Ease(float now, bool on, float step) {
    return on ? std::min(now + step, 1.0f) : std::max(now - step, 0.0f);
  }
  int drift_period = 1;
  float glide_coeff = 0.0f;   // 0 = no glide
  float level = 1.0f;

  dspark::Oversampling<float> os{kFactor, dspark::Oversampling<float>::Quality::High,
                                 dspark::Oversampling<float>::Mode::PolyphaseIir};
  int latency = 0;
  std::vector<float> dry_delay;  // ring buffer, latency + 1 long
  int dry_pos = 0;
  std::vector<float> synth_out;  // one chunk, base rate

  void ApplyVoiceParams(Voice& v) {
    for (int i = 0; i < 3; ++i) v.osc[i].SetWave(p.osc_wave[i]);
    v.fenv.setParameters(std::max(1.0f, p.f_attack_ms), std::max(1.0f, p.f_decay_ms),
                         std::clamp(p.f_sustain, 0.0f, 1.0f),
                         p.release_on_decay ? std::max(1.0f, p.f_decay_ms) : kShortReleaseMs);
    v.aenv.setParameters(std::max(1.0f, p.a_attack_ms), std::max(1.0f, p.a_decay_ms),
                         std::clamp(p.a_sustain, 0.0f, 1.0f),
                         p.release_on_decay ? std::max(1.0f, p.a_decay_ms) : kShortReleaseMs);
    v.filter.setResonance(std::clamp(p.emphasis, 0.0f, 1.0f));
    // Above 1 the feedback saturates, which keeps self-oscillation bounded
    // (see LadderFilter's notes); character pushes it further.
    v.filter.setDrive(1.1f + 2.0f * std::clamp(p.character, 0.0f, 1.0f));
  }

  void Derive() {
    glide_coeff = p.glide_s > 0.0005f
                      ? static_cast<float>(1.0 - std::exp(-1.0 / (p.glide_s * fs_hi)))
                      : 0.0f;
    level = p.level_db <= -60.0f ? 0.0f : std::pow(10.0f, std::min(p.level_db, 12.0f) / 20.0f);
    for (auto& v : voices) ApplyVoiceParams(v);
  }

  // Picks the key the voice should sound from its stack and moves the gate.
  void Evaluate(Voice& v, bool new_key) {
    if (v.stack_count == 0) {
      if (v.gate) {
        v.gate = false;
        v.fenv.noteOff();
        v.aenv.noteOff();
      }
      return;
    }
    int pick = v.stack_count - 1;  // kLast
    if (p.key_priority != KeyPriority::kLast) {
      for (int i = 0; i < v.stack_count; ++i) {
        const bool better = p.key_priority == KeyPriority::kLow ? v.stack[i].note < v.stack[pick].note
                                                                : v.stack[i].note > v.stack[pick].note;
        if (better) pick = i;
      }
    }
    const HeldKey& k = v.stack[pick];
    const bool was_gated = v.gate;
    v.target = static_cast<float>(k.note);
    if (!was_gated) {
      // Glide from the last pitch only while the voice is still sounding
      // (a release tail); a note out of silence starts in place.
      if (glide_coeff == 0.0f || v.Silent()) v.pitch = v.target;
      v.gate = true;
      v.velocity = k.velocity;
      v.fenv.noteOn();
      v.aenv.noteOn();
    } else if (new_key && p.multi_trigger) {
      v.velocity = k.velocity;
      v.fenv.noteOn();
      v.aenv.noteOn();
    }
  }

  void RemoveKey(Voice& v, int note) {
    for (int i = 0; i < v.stack_count; ++i) {
      if (v.stack[i].note == note) {
        for (int j = i + 1; j < v.stack_count; ++j) v.stack[j - 1] = v.stack[j];
        --v.stack_count;
        return;
      }
    }
  }

  void Apply(const Event& e) {
    switch (e.type) {
      case Event::kOn: {
        if (e.voice >= voice_count) return;
        Voice& v = voices[e.voice];
        v.tracked = false;
        RemoveKey(v, e.note);  // a repeated key moves to the top
        if (v.stack_count == kStackSize) {
          for (int j = 1; j < kStackSize; ++j) v.stack[j - 1] = v.stack[j];  // forget the oldest
          --v.stack_count;
        }
        v.stack[v.stack_count++] = {static_cast<uint8_t>(e.note), std::clamp(e.value, 0.0f, 1.0f), false};
        Evaluate(v, true);
        return;
      }
      case Event::kOff: {
        if (e.voice >= voice_count) return;
        Voice& v = voices[e.voice];
        if (sustain) {
          for (int i = 0; i < v.stack_count; ++i)
            if (v.stack[i].note == e.note) v.stack[i].released = true;
          return;
        }
        RemoveKey(v, e.note);
        Evaluate(v, false);
        return;
      }
      case Event::kAllOff:
        for (auto& v : voices) {
          v.stack_count = 0;
          v.tracked = false;
          Evaluate(v, false);
        }
        return;
      case Event::kBend: bend = std::clamp(e.value, -1.0f, 1.0f); return;
      case Event::kMod:
        wheel_set = true;
        wheel = std::clamp(e.value, 0.0f, 1.0f);
        return;
      case Event::kSustain:
        sustain = e.gate;
        if (!sustain) {
          for (int vi = 0; vi < voice_count; ++vi) {
            Voice& v = voices[vi];
            int kept = 0;
            for (int i = 0; i < v.stack_count; ++i)
              if (!v.stack[i].released) v.stack[kept++] = v.stack[i];
            v.stack_count = kept;
            Evaluate(v, false);
          }
        }
        return;
      case Event::kTracked: {
        if (e.voice >= voice_count) return;
        Voice& v = voices[e.voice];
        v.tracked = true;
        v.stack_count = 0;
        v.target = e.value;
        if (e.gate && !v.gate) {
          if (glide_coeff == 0.0f || v.Silent()) v.pitch = v.target;
          v.gate = true;
          v.velocity = std::clamp(static_cast<float>(e.note) / 127.0f, 0.0f, 1.0f);
          v.fenv.noteOn();
          v.aenv.noteOn();
        } else if (!e.gate && v.gate) {
          v.gate = false;
          v.fenv.noteOff();
          v.aenv.noteOff();
        }
        return;
      }
    }
  }

  void Queue(const Event& e) {
    if (event_count >= kMaxEventsPerBlock) {
      ++dropped;
      return;
    }
    events[event_count++] = e;
  }

  bool IsExtFree() const {
    return p.amp_source == AmpSource::kInput && p.ext_level > 0.0f && p.osc_level[0] == 0.0f &&
           p.osc_level[1] == 0.0f && p.osc_level[2] == 0.0f && p.noise_level == 0.0f;
  }

  // One voice sample at the high rate. `ext` is the upsampled input.
  // When `ext_free` is true, all internal oscillators/noise are off and the
  // voice processes the external instrument directly through the mixer drive
  // and 24 dB ladder filter (envelope auto-wah / LFO filter, no note gate or
  // pitch tracking needed).
  float VoiceSample(Voice& v, float ext, float mod_amount, bool ext_free = false) {
    if (!ext_free) {
      if (glide_coeff == 0.0f)
        v.pitch = v.target;
      else
        v.pitch += glide_coeff * (v.target - v.pitch);
    }

    const bool mod_active = mod_amount > 0.0f && (p.mod_osc || p.mod_filter);
    const bool need_noise = p.noise_level > 0.0f || (mod_active && p.mod_mix > 0.0f);

    // Noise: white, optionally Kellet-filtered to pink.
    float noise = 0.0f;
    if (need_noise) {
      const float white = Uniform(v.noise_seed);
      noise = white;
      if (p.pink_noise) {
        float* b = v.pink;
        b[0] = 0.99886f * b[0] + white * 0.0555179f;
        b[1] = 0.99332f * b[1] + white * 0.0750759f;
        b[2] = 0.96900f * b[2] + white * 0.1538520f;
        b[3] = 0.86650f * b[3] + white * 0.3104856f;
        b[4] = 0.55000f * b[4] + white * 0.5329522f;
        b[5] = -0.7616f * b[5] - white * 0.0168980f;
        noise = (b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + white * 0.5362f) * 0.11f;
        b[6] = white * 0.115926f;
      }
    }

    const float mod = mod_active ? ((1.0f - p.mod_mix) * v.osc3_out + p.mod_mix * noise) * mod_amount : 0.0f;
    const float character = std::clamp(p.character, 0.0f, 1.0f);

    if (ext_free) {
      if (p.mod_filter && mod_amount > 0.0f && p.mod_mix < 1.0f) {
        const float hz = p.osc_range[2] == OscRange::kLo
                             ? p.lfo_hz * std::exp2(p.osc3_detune / 12.0f)
                             : NoteToHz(kDroneNote + RangeOffset(p.osc_range[2]) + p.osc3_detune);
        v.osc3_out = v.osc[2].Next(hz);
      }
      float mix = p.ext_level * ext * kMixerGain;
      if (character > 0.0f) {
        const float g = 1.0f + 3.0f * character;
        mix = std::tanh(g * mix) / g;
      }
      const float env = std::min(1.0f, in_env * kInputVcaGain);
      const float octaves = p.contour_amount * kContourOctaves * env +
                            (p.mod_filter ? mod * kModFilterOctaves : 0.0f);
      const float cutoff =
          std::clamp(p.cutoff_hz * std::exp2(octaves), 20.0f, static_cast<float>(fs_hi * 0.45));
      if (std::fabs(cutoff - v.last_cutoff) > 1e-4f * v.last_cutoff) {
        v.filter.setCutoff(cutoff);
        v.last_cutoff = cutoff;
      }
      const float filtered = v.filter.processSample(mix, 0);
      return filtered * std::min(1.0f, env * 4.0f);
    }

    const float key = v.pitch + 12.0f * static_cast<float>(p.octave) + p.tune_cents * 0.01f +
                      bend * p.bend_range + (p.mod_osc ? mod * kModOscSemitones : 0.0f);
    const float detune[3] = {0.0f, p.osc2_detune, p.osc3_detune};
    const bool need_osc3 = p.osc_level[2] > 0.0f || (mod_active && p.mod_mix < 1.0f);

    float osc_out[3] = {0.0f, 0.0f, 0.0f};
    for (int i = 0; i < 3; ++i) {
      if (i < 2 ? p.osc_level[i] <= 0.0f : !need_osc3) continue;
      const float drift =
          character > 0.0f ? character * kDriftCents * 0.01f * v.drift[i].Next(drift_period, drift_coeff) : 0.0f;
      float hz;
      if (p.osc_range[i] == OscRange::kLo) {
        const float tag = -1000.0f - p.lfo_hz * 100.0f - detune[i];
        if (std::fabs(tag - v.osc_note[i]) > 1e-5f) {
          v.osc_note[i] = tag;
          v.osc_hz[i] = p.lfo_hz * std::exp2(detune[i] / 12.0f);
        }
        hz = v.osc_hz[i];
      } else {
        const float base = (i == 2 && !p.osc3_key_track) ? kDroneNote : key;
        const float note = base + RangeOffset(p.osc_range[i]) + detune[i] + drift;
        if (std::fabs(note - v.osc_note[i]) > 5e-4f) {
          v.osc_note[i] = note;
          v.osc_hz[i] = NoteToHz(note);
        }
        hz = v.osc_hz[i];
      }
      osc_out[i] = v.osc[i].Next(hz);
    }
    v.osc3_out = osc_out[2];

    float mix = p.osc_level[0] * osc_out[0] + p.osc_level[1] * osc_out[1] + p.osc_level[2] * osc_out[2] +
                p.noise_level * noise + p.ext_level * ext;
    mix *= kMixerGain;
    if (character > 0.0f) {
      // The Model D's mixer overloads into the filter; normalised to unity
      // small-signal gain so character changes colour, not level.
      const float g = 1.0f + 3.0f * character;
      mix = std::tanh(g * mix) / g;
    }

    const float vel_scale = 1.0f - std::clamp(p.velocity_amount, 0.0f, 1.0f) * (1.0f - v.velocity);
    const float fenv = v.fenv.getNextValue();
    const float octaves = p.contour_amount * kContourOctaves * fenv * vel_scale +
                          p.kbd_track * (key - kTrackRefNote) / 12.0f +
                          (p.mod_filter ? mod * kModFilterOctaves : 0.0f);
    const float cutoff = std::clamp(p.cutoff_hz * std::exp2(octaves), 20.0f, static_cast<float>(fs_hi * 0.45));
    if (std::fabs(cutoff - v.last_cutoff) > 1e-4f * v.last_cutoff) {
      v.filter.setCutoff(cutoff);
      v.last_cutoff = cutoff;
    }
    const float filtered = v.filter.processSample(mix, 0);

    float amp = v.aenv.getNextValue();
    if (input_amp > 0.0f) {
      const float follow = std::min(1.0f, in_env * kInputVcaGain);
      amp *= input_amp < 1.0f ? 1.0f + input_amp * (follow - 1.0f) : follow;
    }
    return filtered * amp * vel_scale;
  }

  // Renders `n` base-rate frames (n <= kChunk) of synth + dry into output.
  void Render(const float* input, float* out_l, float* out_r, int n) {
    dspark::AudioBufferView<const float> in_view(&input, 1, n);
    dspark::AudioBufferView<float> hi = os.upsample(in_view);
    float* h = hi.getChannel(0);
    const float mod_amount = wheel_set ? wheel : std::clamp(p.mod_amount, 0.0f, 1.0f);
    const bool ext_free = IsExtFree();
    const bool from_input = p.amp_source == AmpSource::kInput;
    // Nothing sounding: no need to ease.
    if (std::all_of(voices.begin(), voices.begin() + voice_count, [](const Voice& v) { return v.Silent(); })) {
      input_amp = from_input ? 1.0f : 0.0f;
    }
    if (in_env == 0.0f) free_gain = ext_free ? 1.0f : 0.0f;
    for (int i = 0; i < n * kFactor; ++i) {
      const float ext = h[i];
      const float a = std::fabs(ext);
      in_env += (a > in_env ? in_env_attack : in_env_release) * (a - in_env);
      if (in_env < 1e-8f && a == 0.0f) in_env = 0.0f;
      input_amp = Ease(input_amp, from_input, ease_step);
      free_gain = Ease(free_gain, ext_free, ease_step);
      float sum = 0.0f;
      for (int vi = 0; vi < voice_count; ++vi) {
        Voice& v = voices[vi];
        if (v.Silent()) {
          if (vi == 0 && free_gain > 0.0f && (in_env > 0.0f || a > 0.0f)) {
            sum += free_gain * VoiceSample(v, ext, mod_amount, true);
          }
          continue;
        }
        sum += VoiceSample(v, ext, mod_amount, false);
      }
      h[i] = sum;
    }
    float* s = synth_out.data();
    dspark::AudioBufferView<float> out_view(&s, 1, n);
    os.downsample(out_view);

    const float blend = std::clamp(p.blend, 0.0f, 1.0f);
    const int size = static_cast<int>(dry_delay.size());
    for (int i = 0; i < n; ++i) {
      dry_delay[dry_pos] = input[i];
      const int read = (dry_pos + 1) % size;  // oldest = `latency` frames ago
      dry_pos = read;
      const float y = (blend * s[i] + (1.0f - blend) * dry_delay[read]) * level;
      out_l[i] = y;
      if (out_r) out_r[i] = y;
    }
  }
};

MonoSynth::MonoSynth() : impl_(std::make_unique<Impl>()) {}
MonoSynth::~MonoSynth() = default;

void MonoSynth::Reset(double sample_rate, int max_block_size) {
  Impl& m = *impl_;
  (void)max_block_size;
  m.fs = sample_rate > 0.0 ? sample_rate : 48000.0;
  m.fs_hi = m.fs * kFactor;

  dspark::AudioSpec spec;
  spec.sampleRate = m.fs;
  spec.maxBlockSize = kChunk;
  spec.numChannels = 1;
  m.os.prepare(spec);
  m.latency = m.os.getLatency();
  m.dry_delay.assign(static_cast<size_t>(m.latency) + 1, 0.0f);
  m.dry_pos = 0;
  m.synth_out.assign(kChunk, 0.0f);

  dspark::AudioSpec hi;
  hi.sampleRate = m.fs_hi;
  hi.maxBlockSize = kChunk * kFactor;
  hi.numChannels = 1;
  uint32_t seed = 0x9E3779B9u;
  for (auto& v : m.voices) {
    for (int i = 0; i < 3; ++i) {
      v.osc[i].Prepare(m.fs_hi);
      v.drift[i] = Drift{};
      v.drift[i].seed = XorShift(seed) | 1u;
    }
    v.filter.prepare(hi);
    v.filter.setMode(dspark::LadderFilter<float>::Mode::LP24);
    v.fenv.prepare(m.fs_hi);
    v.aenv.prepare(m.fs_hi);
    v.fenv.reset();
    v.aenv.reset();
    v.stack_count = 0;
    v.gate = false;
    v.tracked = false;
    v.osc3_out = 0.0f;
    v.last_cutoff = -1.0f;
    std::fill(std::begin(v.osc_note), std::end(v.osc_note), -1e9f);
    v.noise_seed = XorShift(seed) | 1u;
    std::fill(std::begin(v.pink), std::end(v.pink), 0.0f);
  }
  m.in_env = 0.0f;
  m.ease_step = static_cast<float>(1.0 / (0.010 * m.fs_hi));
  m.in_env_attack = static_cast<float>(1.0 - std::exp(-1.0 / (0.001 * m.fs_hi)));
  m.in_env_release = static_cast<float>(1.0 - std::exp(-1.0 / (0.060 * m.fs_hi)));
  m.drift_period = static_cast<int>(m.fs_hi * 0.7);
  m.drift_coeff = static_cast<float>(1.0 - std::exp(-1.0 / (0.5 * m.fs_hi)));
  m.event_count = 0;
  m.bend = 0.0f;
  m.wheel_set = false;
  m.sustain = false;
  m.Derive();
}

void MonoSynth::SetParams(const MonoSynthParams& params) {
  Impl& m = *impl_;
  if (params.mod_amount != m.p.mod_amount) m.wheel_set = false;  // the knob moved: it wins again
  m.p = params;
  m.p.octave = std::clamp(m.p.octave, -2, 2);
  m.Derive();
}

const MonoSynthParams& MonoSynth::Params() const { return impl_->p; }

void MonoSynth::SetVoiceCount(int count) {
  Impl& m = *impl_;
  count = std::clamp(count, 1, kMaxVoices);
  for (int i = count; i < kMaxVoices; ++i) {
    Voice& v = m.voices[i];
    v.stack_count = 0;
    v.tracked = false;
    m.Evaluate(v, false);
  }
  m.voice_count = count;
}

int MonoSynth::VoiceCount() const { return impl_->voice_count; }

void MonoSynth::NoteOn(int offset, int note, float velocity, int voice) {
  if (note < 0 || note > 127 || voice < 0 || voice >= kMaxVoices) return;
  if (velocity <= 0.0f) return NoteOff(offset, note, voice);  // MIDI running-status convention
  impl_->Queue({offset, Event::kOn, voice, note, velocity, true});
}

void MonoSynth::NoteOff(int offset, int note, int voice) {
  if (note < 0 || note > 127 || voice < 0 || voice >= kMaxVoices) return;
  impl_->Queue({offset, Event::kOff, voice, note, 0.0f, false});
}

void MonoSynth::AllNotesOff(int offset) { impl_->Queue({offset, Event::kAllOff, 0, 0, 0.0f, false}); }

void MonoSynth::PitchBend(int offset, float value) {
  impl_->Queue({offset, Event::kBend, 0, 0, value, false});
}

void MonoSynth::ModWheel(int offset, float value) {
  impl_->Queue({offset, Event::kMod, 0, 0, value, false});
}

void MonoSynth::Sustain(int offset, bool down) { impl_->Queue({offset, Event::kSustain, 0, 0, 0.0f, down}); }

void MonoSynth::TrackedPitch(int offset, float semitones, bool gate, float velocity, int voice) {
  if (voice < 0 || voice >= kMaxVoices || !std::isfinite(semitones)) return;
  const int vel = static_cast<int>(std::lround(std::clamp(velocity, 0.0f, 1.0f) * 127.0f));
  impl_->Queue({offset, Event::kTracked, voice, vel, semitones, gate});
}

int MonoSynth::DroppedEvents() const { return impl_->dropped; }

void MonoSynth::Process(const float* input, float* const* output, int num_frames) {
  Impl& m = *impl_;
  dspark::DenormalGuard guard;
  float* out_l = output[0];
  float* out_r = output[1];
  int ev = 0;
  int pos = 0;
  while (pos < num_frames) {
    while (ev < m.event_count && std::clamp(m.events[ev].offset, 0, num_frames - 1) <= pos)
      m.Apply(m.events[ev++]);
    int end = num_frames;
    if (ev < m.event_count) end = std::clamp(m.events[ev].offset, pos + 1, num_frames);
    end = std::min(end, pos + kChunk);
    m.Render(input + pos, out_l + pos, out_r ? out_r + pos : nullptr, end - pos);
    pos = end;
  }
  while (ev < m.event_count) m.Apply(m.events[ev++]);  // num_frames == 0
  m.event_count = 0;
}

int MonoSynth::LatencySamples() const { return impl_->latency; }

float MonoSynth::VoicePitch(int voice) const {
  if (voice < 0 || voice >= kMaxVoices) return 0.0f;
  return impl_->voices[voice].pitch;
}

bool MonoSynth::VoiceGate(int voice) const {
  if (voice < 0 || voice >= kMaxVoices) return false;
  return impl_->voices[voice].gate;
}

}  // namespace openaxe::dsp
