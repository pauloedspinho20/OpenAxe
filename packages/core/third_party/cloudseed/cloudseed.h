/*
Copyright (c) 2024 Ghost Note Engineering Ltd

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/

// Adapted from CloudSeedCore (https://github.com/GhostNoteAudio/CloudSeedCore,
// commit deb21ded9eb7dad9b3ff94ce1ba96a963716594e) for OpenAxe. The algorithm,
// its topology and its random-seed scheme are upstream's; README.md in this
// directory lists every change. In short: delay storage is heap-allocated in
// Allocate() and sized for what the caller will actually use, instead of
// fixed 192 kHz arrays inside every object (about 67 MB per stereo instance);
// the seed tables are fixed-size arrays, so no setter allocates; std::rand()
// phases became caller-supplied deterministic ones; the multitap stage, shelf
// EQ, parameter scaling/formatting and MSVC-only calls were left out.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace cloudseed {

// Largest sub-block any process call below takes (upstream: BUFFER_SIZE).
// Each DelayLine's feedback is returned one chunk late (the CircularBuffer
// below), so the chunk size is also the loop's extra latency - 64 samples is
// ~1.3 ms against a 20 ms minimum line length.
inline constexpr int kChunk = 64;

inline constexpr double kPi = 3.14159265358979323846;

inline float Db2Gain(float db) { return std::pow(10.0f, db * 0.05f); }

// Upstream LcgRandom::NextUInt (a = 22695477, c = 1, mod 2^32).
class LcgRandom {
 public:
  explicit LcgRandom(uint64_t seed) : x_(seed) {}
  uint32_t NextUInt() {
    x_ = (22695477ull * x_ + 1ull) & 0xFFFFFFFFull;
    return static_cast<uint32_t>(x_);
  }

 private:
  uint64_t x_;
};

// Upstream RandomBuffer::Generate(seed, count, crossSeed): two LCG series
// (seed and ~seed) blended by crossSeed. Writes into caller storage instead of
// returning a std::vector, so seeding never allocates.
inline void GenerateCrossSeeded(uint64_t seed, float cross_seed, float* out, int count) {
  LcgRandom a(seed);
  LcgRandom b(~seed);
  constexpr float kInv = 1.0f / 4294967295.0f;
  for (int i = 0; i < count; ++i) {
    const float va = static_cast<float>(a.NextUInt()) * kInv;
    const float vb = static_cast<float>(b.NextUInt()) * kInv;
    out[i] = va * (1.0f - cross_seed) + vb * cross_seed;
  }
}

class Lp1 {
 public:
  float Output = 0.0f;

  void SetSamplerate(float fs) {
    fs_ = fs;
    Update();
  }
  void SetCutoffHz(float hz) {
    cutoff_hz_ = hz;
    Update();
  }
  void ClearBuffers() { Output = 0.0f; }

  float Process(float input) {
    if (input == 0.0f && Output < 0.0000001f) {
      Output = 0.0f;
    } else {
      Output = b0_ * input + a1_ * Output;
    }
    return Output;
  }
  void Process(const float* input, float* output, int len) {
    for (int i = 0; i < len; ++i) output[i] = Process(input[i]);
  }

 private:
  void Update() {
    const float hz = std::min(cutoff_hz_, fs_ * 0.499f);
    const float x = static_cast<float>(2.0 * kPi) * hz / fs_;
    const float nn = 2.0f - std::cos(x);
    const float alpha = nn - std::sqrt(nn * nn - 1.0f);
    a1_ = alpha;
    b0_ = 1.0f - alpha;
  }

  float fs_ = 48000.0f;
  float cutoff_hz_ = 1000.0f;
  float b0_ = 1.0f;
  float a1_ = 0.0f;
};

class Hp1 {
 public:
  void SetSamplerate(float fs) {
    fs_ = fs;
    Update();
  }
  void SetCutoffHz(float hz) {
    cutoff_hz_ = hz;
    Update();
  }
  void ClearBuffers() { lp_out_ = 0.0f; }

  float Process(float input) {
    if (input == 0.0f && lp_out_ < 0.000001f) return 0.0f;
    lp_out_ = b0_ * input + a1_ * lp_out_;
    return input - lp_out_;
  }
  void Process(const float* input, float* output, int len) {
    for (int i = 0; i < len; ++i) output[i] = Process(input[i]);
  }

 private:
  void Update() {
    const float hz = std::min(cutoff_hz_, fs_ * 0.499f);
    const float x = static_cast<float>(2.0 * kPi) * hz / fs_;
    const float nn = 2.0f - std::cos(x);
    const float alpha = nn - std::sqrt(nn * nn - 1.0f);
    a1_ = alpha;
    b0_ = 1.0f - alpha;
  }

  float fs_ = 48000.0f;
  float cutoff_hz_ = 100.0f;
  float b0_ = 1.0f;
  float a1_ = 0.0f;
  float lp_out_ = 0.0f;
};

// Low/high shelf biquad (upstream Biquad, LowShelf/HighShelf types only;
// coefficients from https://www.earlevel.com/main/2011/01/02/biquad-formulas/
// with upstream's boost/cut branch swap kept as is).
class ShelfBiquad {
 public:
  enum class Type { kLowShelf, kHighShelf };

  explicit ShelfBiquad(Type type = Type::kLowShelf) : type_(type) {}

  void SetSamplerate(float fs) {
    fs_ = fs;
    Update();
  }
  void Set(float frequency_hz, float gain_db) {
    frequency_ = frequency_hz;
    gain_db_ = std::clamp(gain_db, -60.0f, 60.0f);
    Update();
  }
  void ClearBuffers() { x1_ = x2_ = y1_ = y2_ = 0.0f; }

  void Process(const float* input, float* output, int len) {
    for (int i = 0; i < len; ++i) {
      const float x = input[i];
      const float y = b0_ * x + b1_ * x1_ + b2_ * x2_ - a1_ * y1_ - a2_ * y2_;
      x2_ = x1_;
      x1_ = x;
      y2_ = y1_;
      y1_ = y;
      output[i] = y;
    }
  }

 private:
  void Update() {
    const float fc = std::min(frequency_, fs_ * 0.49f);
    const float v = std::pow(10.0f, std::fabs(gain_db_) / 20.0f);
    const float k = std::tan(static_cast<float>(kPi) * fc / fs_);
    const float s2 = std::sqrt(2.0f);
    const float s2v = std::sqrt(2.0f * v);
    float norm = 1.0f;
    if (type_ == Type::kLowShelf) {
      if (gain_db_ >= 0.0f) {
        norm = 1.0f / (1.0f + s2 * k + k * k);
        b0_ = (1.0f + s2v * k + v * k * k) * norm;
        b1_ = 2.0f * (v * k * k - 1.0f) * norm;
        b2_ = (1.0f - s2v * k + v * k * k) * norm;
        a1_ = 2.0f * (k * k - 1.0f) * norm;
        a2_ = (1.0f - s2 * k + k * k) * norm;
      } else {
        norm = 1.0f / (1.0f + s2v * k + v * k * k);
        b0_ = (1.0f + s2 * k + k * k) * norm;
        b1_ = 2.0f * (k * k - 1.0f) * norm;
        b2_ = (1.0f - s2 * k + k * k) * norm;
        a1_ = 2.0f * (v * k * k - 1.0f) * norm;
        a2_ = (1.0f - s2v * k + v * k * k) * norm;
      }
    } else {
      if (gain_db_ >= 0.0f) {
        norm = 1.0f / (1.0f + s2 * k + k * k);
        b0_ = (v + s2v * k + k * k) * norm;
        b1_ = 2.0f * (k * k - v) * norm;
        b2_ = (v - s2v * k + k * k) * norm;
        a1_ = 2.0f * (k * k - 1.0f) * norm;
        a2_ = (1.0f - s2 * k + k * k) * norm;
      } else {
        norm = 1.0f / (v + s2v * k + k * k);
        b0_ = (1.0f + s2 * k + k * k) * norm;
        b1_ = 2.0f * (k * k - 1.0f) * norm;
        b2_ = (1.0f - s2 * k + k * k) * norm;
        a1_ = 2.0f * (k * k - v) * norm;
        a2_ = (v - s2v * k + k * k) * norm;
      }
    }
  }

  Type type_;
  float fs_ = 48000.0f;
  float frequency_ = 1000.0f;
  float gain_db_ = 0.0f;
  float b0_ = 1.0f, b1_ = 0.0f, b2_ = 0.0f, a1_ = 0.0f, a2_ = 0.0f;
  float x1_ = 0.0f, x2_ = 0.0f, y1_ = 0.0f, y2_ = 0.0f;
};

// Sinusoidally modulated, linearly interpolated delay (upstream
// ModulatedDelay). The modulation is recomputed every kModUpdateRate samples.
class ModulatedDelay {
 public:
  static constexpr int kModUpdateRate = 8;

  int SampleDelay = 100;
  float ModAmount = 0.0f;  // samples
  float ModRate = 0.0f;    // cycles per sample

  // Not RT-safe. The largest SampleDelay + ModAmount this line will be asked
  // for; reads beyond it are clamped rather than wrapping into stale data.
  void Allocate(int max_delay_samples, float initial_phase) {
    size_ = std::max(max_delay_samples, 1) + 4;
    buffer_.assign(static_cast<size_t>(size_), 0.0f);
    write_index_ = 0;
    samples_processed_ = 0;
    mod_phase_ = initial_phase;
    Update();
  }

  void ClearBuffers() { std::fill(buffer_.begin(), buffer_.end(), 0.0f); }

  void Process(const float* input, float* output, int len) {
    if (size_ == 0) {
      std::fill(output, output + len, 0.0f);
      return;
    }
    float* buf = buffer_.data();
    for (int i = 0; i < len; ++i) {
      if (samples_processed_ >= kModUpdateRate) {
        Update();
        samples_processed_ = 0;
      }
      buf[write_index_] = input[i];
      output[i] = buf[read_a_] * gain_a_ + buf[read_b_] * gain_b_;
      if (++write_index_ >= size_) write_index_ -= size_;
      if (++read_a_ >= size_) read_a_ -= size_;
      if (++read_b_ >= size_) read_b_ -= size_;
      ++samples_processed_;
    }
  }

 private:
  void Update() {
    mod_phase_ += ModRate * kModUpdateRate;
    if (mod_phase_ > 1.0f) mod_phase_ = std::fmod(mod_phase_, 1.0f);
    const float mod = std::sin(mod_phase_ * static_cast<float>(2.0 * kPi));
    const float max_delay = static_cast<float>(size_ - 2);
    const float total = std::clamp(SampleDelay + ModAmount * mod, 0.0f, max_delay);
    const int delay_a = static_cast<int>(total);
    const int delay_b = delay_a + 1;
    const float partial = total - static_cast<float>(delay_a);
    gain_a_ = 1.0f - partial;
    gain_b_ = partial;
    read_a_ = write_index_ - delay_a;
    read_b_ = write_index_ - delay_b;
    if (read_a_ < 0) read_a_ += size_;
    if (read_b_ < 0) read_b_ += size_;
  }

  std::vector<float> buffer_;
  int size_ = 0;
  int write_index_ = 0;
  int read_a_ = 0;
  int read_b_ = 0;
  int samples_processed_ = 0;
  float mod_phase_ = 0.5f;
  float gain_a_ = 1.0f;
  float gain_b_ = 0.0f;
};

// Modulated Schroeder allpass (upstream ModulatedAllpass).
class ModulatedAllpass {
 public:
  static constexpr int kModUpdateRate = 8;

  int SampleDelay = 100;
  float Feedback = 0.5f;
  float ModAmount = 0.0f;  // samples
  float ModRate = 0.0f;    // cycles per sample
  bool ModulationEnabled = true;

  void Allocate(int max_delay_samples, float initial_phase) {
    size_ = std::max(max_delay_samples, 1) + 4;
    buffer_.assign(static_cast<size_t>(size_), 0.0f);
    index_ = size_ - 1;
    samples_processed_ = 0;
    mod_phase_ = initial_phase;
    Update();
  }

  void ClearBuffers() { std::fill(buffer_.begin(), buffer_.end(), 0.0f); }

  void Process(const float* input, float* output, int len) {
    if (size_ == 0) {
      std::copy(input, input + len, output);
      return;
    }
    if (ModulationEnabled) {
      ProcessWithMod(input, output, len);
    } else {
      ProcessNoMod(input, output, len);
    }
  }

 private:
  void ProcessNoMod(const float* input, float* output, int len) {
    float* buf = buffer_.data();
    int delayed = index_ - std::clamp(SampleDelay, 1, size_ - 2);
    if (delayed < 0) delayed += size_;
    for (int i = 0; i < len; ++i) {
      const float buf_out = buf[delayed];
      const float in_val = input[i] + buf_out * Feedback;
      buf[index_] = in_val;
      output[i] = buf_out - in_val * Feedback;
      if (++index_ >= size_) index_ -= size_;
      if (++delayed >= size_) delayed -= size_;
      ++samples_processed_;
    }
  }

  void ProcessWithMod(const float* input, float* output, int len) {
    float* buf = buffer_.data();
    for (int i = 0; i < len; ++i) {
      if (samples_processed_ >= kModUpdateRate) {
        Update();
        samples_processed_ = 0;
      }
      int idx_a = index_ - delay_a_;
      int idx_b = index_ - delay_b_;
      idx_a += size_ * (idx_a < 0);
      idx_b += size_ * (idx_b < 0);
      const float buf_out = buf[idx_a] * gain_a_ + buf[idx_b] * gain_b_;
      const float in_val = input[i] + buf_out * Feedback;
      buf[index_] = in_val;
      output[i] = buf_out - in_val * Feedback;
      if (++index_ >= size_) index_ -= size_;
      ++samples_processed_;
    }
  }

  void Update() {
    mod_phase_ += ModRate * kModUpdateRate;
    if (mod_phase_ > 1.0f) mod_phase_ = std::fmod(mod_phase_, 1.0f);
    const float mod = std::sin(mod_phase_ * static_cast<float>(2.0 * kPi));
    // Upstream: never modulate to a negative delay.
    const float amount = std::min(ModAmount, static_cast<float>(SampleDelay - 1));
    const float max_delay = static_cast<float>(std::max(size_ - 3, 1));
    const float total = std::clamp(SampleDelay + amount * mod, 1.0f, max_delay);
    delay_a_ = static_cast<int>(total);
    delay_b_ = delay_a_ + 1;
    const float partial = total - static_cast<float>(delay_a_);
    gain_a_ = 1.0f - partial;
    gain_b_ = partial;
  }

  std::vector<float> buffer_;
  int size_ = 0;
  int index_ = 0;
  int samples_processed_ = 0;
  float mod_phase_ = 0.5f;
  int delay_a_ = 1;
  int delay_b_ = 2;
  float gain_a_ = 1.0f;
  float gain_b_ = 0.0f;
};

// A cascade of up to kMaxStages modulated allpasses with seeded, staggered
// delay times (upstream AllpassDiffuser).
class AllpassDiffuser {
 public:
  static constexpr int kMaxStages = 12;

  AllpassDiffuser() { UpdateSeeds(); }

  // Not RT-safe. Only the first `stages` filters get storage; Stages is
  // clamped to that count. `max_delay_samples` is the largest SetDelay value
  // and `max_mod_samples` the largest SetModAmount value the caller will use.
  void Allocate(int stages, int max_delay_samples, float max_mod_samples, uint64_t phase_seed) {
    allocated_ = std::clamp(stages, 1, kMaxStages);
    std::array<float, kMaxStages> phases{};
    GenerateCrossSeeded(phase_seed, 0.0f, phases.data(), kMaxStages);
    // Allpass delays are scaled by at most 1.0 (Update) and the mod amount by
    // at most 1.15 (SetModAmount).
    const int max_total = max_delay_samples + static_cast<int>(std::ceil(max_mod_samples * 1.15f));
    for (int i = 0; i < allocated_; ++i) {
      filters_[static_cast<size_t>(i)].Allocate(max_total, 0.01f + 0.98f * phases[static_cast<size_t>(i)]);
    }
    Stages = std::min(Stages, allocated_);
    Update();
  }

  int Stages = 1;

  void SetSamplerate(float fs) {
    samplerate_ = fs;
    SetModRate(mod_rate_);
  }
  void SetSeed(int seed) {
    seed_ = seed;
    UpdateSeeds();
  }
  void SetCrossSeed(float cross_seed) {
    cross_seed_ = cross_seed;
    UpdateSeeds();
  }
  void SetModulationEnabled(bool value) {
    for (auto& f : filters_) f.ModulationEnabled = value;
  }
  void SetDelay(int delay_samples) {
    delay_ = delay_samples;
    Update();
  }
  void SetFeedback(float feedback) {
    for (auto& f : filters_) f.Feedback = feedback;
  }
  void SetModAmount(float amount) {
    mod_amount_ = amount;
    for (int i = 0; i < kMaxStages; ++i) {
      filters_[static_cast<size_t>(i)].ModAmount =
          amount * (0.85f + 0.3f * seed_values_[static_cast<size_t>(kMaxStages + i)]);
    }
  }
  void SetModRate(float rate_hz) {
    mod_rate_ = rate_hz;
    for (int i = 0; i < kMaxStages; ++i) {
      filters_[static_cast<size_t>(i)].ModRate =
          rate_hz * (0.85f + 0.3f * seed_values_[static_cast<size_t>(kMaxStages * 2 + i)]) /
          samplerate_;
    }
  }

  void ClearBuffers() {
    for (auto& f : filters_) f.ClearBuffers();
  }

  // Sum of the active stages' nominal delays: at zero feedback an allpass is
  // a pure delay, so this is the time the cascade adds to a loop it sits in.
  int TotalDelaySamples() const {
    int total = 0;
    const int stages = std::clamp(Stages, 1, allocated_);
    for (int i = 0; i < stages; ++i) total += filters_[static_cast<size_t>(i)].SampleDelay;
    return total;
  }

  void Process(const float* input, float* output, int len) {
    float temp[kChunk];
    const int stages = std::clamp(Stages, 1, allocated_);
    filters_[0].Process(input, temp, len);
    for (int i = 1; i < stages; ++i) filters_[static_cast<size_t>(i)].Process(temp, temp, len);
    std::copy(temp, temp + len, output);
  }

 private:
  void Update() {
    for (int i = 0; i < kMaxStages; ++i) {
      const float r = seed_values_[static_cast<size_t>(i)];
      const float d = std::pow(10.0f, r) * 0.1f;  // 0.1 .. 1.0
      filters_[static_cast<size_t>(i)].SampleDelay = std::max(static_cast<int>(delay_ * d), 1);
    }
  }

  void UpdateSeeds() {
    GenerateCrossSeeded(static_cast<uint64_t>(seed_), cross_seed_, seed_values_.data(),
                        kMaxStages * 3);
    Update();
    SetModAmount(mod_amount_);
    SetModRate(mod_rate_);
  }

  std::array<ModulatedAllpass, kMaxStages> filters_{};
  std::array<float, kMaxStages * 3> seed_values_{};
  float samplerate_ = 48000.0f;
  int allocated_ = 1;
  int delay_ = 100;
  int seed_ = 23456;
  float cross_seed_ = 0.0f;
  float mod_amount_ = 0.0f;
  float mod_rate_ = 0.0f;
};

// Fixed-capacity FIFO carrying a DelayLine's feedback one chunk forward
// (upstream CircularBuffer<2 * BUFFER_SIZE>).
class FeedbackFifo {
 public:
  void Reset() {
    buffer_.fill(0.0f);
    read_ = write_ = count_ = 0;
  }
  void Push(const float* data, int len) {
    for (int i = 0; i < len && count_ < kCapacity; ++i) {
      buffer_[static_cast<size_t>(write_)] = data[i];
      write_ = (write_ + 1) % kCapacity;
      ++count_;
    }
  }
  void Pop(float* dest, int len) {
    for (int i = 0; i < len; ++i) {
      if (count_ > 0) {
        dest[i] = buffer_[static_cast<size_t>(read_)];
        read_ = (read_ + 1) % kCapacity;
        --count_;
      } else {
        dest[i] = 0.0f;
      }
    }
  }

 private:
  static constexpr int kCapacity = 2 * kChunk;
  std::array<float, kCapacity> buffer_{};
  int read_ = 0;
  int write_ = 0;
  int count_ = 0;
};

// One recirculating late-reverb line: modulated delay -> optional diffuser ->
// optional low shelf -> optional high shelf -> optional lowpass, fed back on
// itself (upstream DelayLine).
class DelayLine {
 public:
  bool DiffuserEnabled = true;
  bool LowShelfEnabled = false;
  bool HighShelfEnabled = false;
  bool CutoffEnabled = true;
  bool TapPostDiffuser = true;

  void Allocate(float fs, int max_delay_samples, float max_mod_samples, int diffuser_stages,
                int max_diffuser_delay_samples, float max_diffuser_mod_samples, uint64_t phase_seed) {
    std::array<float, 1> phase{};
    GenerateCrossSeeded(phase_seed, 0.0f, phase.data(), 1);
    delay_.Allocate(max_delay_samples + static_cast<int>(std::ceil(max_mod_samples)) + 2,
                    0.01f + 0.98f * phase[0]);
    diffuser_.SetSamplerate(fs);
    diffuser_.Allocate(diffuser_stages, max_diffuser_delay_samples, max_diffuser_mod_samples,
                       phase_seed * 7919ull + 13ull);
    low_pass_.SetSamplerate(fs);
    low_shelf_.SetSamplerate(fs);
    high_shelf_.SetSamplerate(fs);
    feedback_fifo_.Reset();
  }

  void SetLowShelf(float frequency_hz, float gain_db) { low_shelf_.Set(frequency_hz, gain_db); }
  void SetHighShelf(float frequency_hz, float gain_db) { high_shelf_.Set(frequency_hz, gain_db); }
  // A shelf switched back on restarts from silence, not from the filter state
  // it held when it was switched off.
  void SetShelvesEnabled(bool low_on, bool high_on) {
    if (low_on && !LowShelfEnabled) low_shelf_.ClearBuffers();
    if (high_on && !HighShelfEnabled) high_shelf_.ClearBuffers();
    LowShelfEnabled = low_on;
    HighShelfEnabled = high_on;
  }

  void SetDiffuserSeed(int seed, float cross_seed) {
    diffuser_.SetSeed(seed);
    diffuser_.SetCrossSeed(cross_seed);
  }
  void SetDelay(int delay_samples) { delay_.SampleDelay = delay_samples; }
  void SetFeedback(float feedback) { feedback_ = feedback; }
  void SetDiffuserDelay(int delay_samples) { diffuser_.SetDelay(delay_samples); }
  void SetDiffuserFeedback(float feedback) { diffuser_.SetFeedback(feedback); }
  void SetDiffuserStages(int stages) { diffuser_.Stages = stages; }
  void SetCutoffFrequency(float hz) { low_pass_.SetCutoffHz(hz); }
  void SetLineModAmount(float amount) { delay_.ModAmount = amount; }
  void SetLineModRate(float rate) { delay_.ModRate = rate; }
  void SetDiffuserModAmount(float amount) {
    diffuser_.SetModulationEnabled(amount > 0.0f);
    diffuser_.SetModAmount(amount);
  }
  void SetDiffuserModRate(float rate_hz) { diffuser_.SetModRate(rate_hz); }
  // Delay the in-loop diffuser adds to one trip round the loop.
  int DiffuserDelaySamples() const { return DiffuserEnabled ? diffuser_.TotalDelaySamples() : 0; }

  void Process(const float* input, float* output, int len) {
    float temp[kChunk];
    feedback_fifo_.Pop(temp, len);
    for (int i = 0; i < len; ++i) temp[i] = input[i] + temp[i] * feedback_;
    delay_.Process(temp, temp, len);
    if (!TapPostDiffuser) std::copy(temp, temp + len, output);
    if (DiffuserEnabled) diffuser_.Process(temp, temp, len);
    if (LowShelfEnabled) low_shelf_.Process(temp, temp, len);
    if (HighShelfEnabled) high_shelf_.Process(temp, temp, len);
    if (CutoffEnabled) low_pass_.Process(temp, temp, len);
    feedback_fifo_.Push(temp, len);
    if (TapPostDiffuser) std::copy(temp, temp + len, output);
  }

  void ClearBuffers() {
    delay_.ClearBuffers();
    diffuser_.ClearBuffers();
    low_pass_.ClearBuffers();
    low_shelf_.ClearBuffers();
    high_shelf_.ClearBuffers();
    feedback_fifo_.Reset();
  }

 private:
  ModulatedDelay delay_;
  AllpassDiffuser diffuser_;
  ShelfBiquad low_shelf_{ShelfBiquad::Type::kLowShelf};
  ShelfBiquad high_shelf_{ShelfBiquad::Type::kHighShelf};
  Lp1 low_pass_;
  FeedbackFifo feedback_fifo_;
  float feedback_ = 0.0f;
};

// One channel of the reverb (upstream ReverbChannel): input low cut ->
// pre-delay -> early allpass diffusion -> kMaxLines parallel recirculating
// lines. Process() returns the early (diffused) and late (line sum) signals
// separately; the caller mixes dry, early and late.
//
// Everything is set in already-scaled units (ms, Hz, seconds) rather than
// upstream's normalized 0..1 parameter indices.
class ReverbChannel {
 public:
  static constexpr int kMaxLines = 12;

  struct Limits {
    int line_count = kMaxLines;      // lines that get storage (<= kMaxLines)
    float max_predelay_ms = 500.0f;  // pre-delay line capacity
    float max_line_size_ms = 500.0f;
    float max_line_mod_ms = 2.5f;
    int early_stages = 4;
    float max_early_delay_ms = 100.0f;
    float max_early_mod_ms = 2.5f;
    int late_stages = 4;
    float max_late_delay_ms = 100.0f;
    float max_late_mod_ms = 2.5f;
  };

  // Not RT-safe: sizes every delay buffer for `fs` and `limits`, then
  // re-applies the current settings. `is_right` picks the channel's seed half
  // (upstream ChannelLR) and its modulation phases.
  void Prepare(float fs, const Limits& limits, bool is_right) {
    fs_ = fs;
    is_right_ = is_right;
    line_count_alloc_ = std::clamp(limits.line_count, 1, kMaxLines);
    line_count_ = std::min(line_count_, line_count_alloc_);
    max_line_delay_samples_ = Ms2Samples(limits.max_line_size_ms * 1.5f);
    const uint64_t channel_salt = is_right ? 0x9E3779B9ull : 0x85EBCA6Bull;

    high_pass_.SetSamplerate(fs);
    pre_delay_.Allocate(Ms2Samples(limits.max_predelay_ms), 0.5f);
    early_.SetSamplerate(fs);
    early_.Allocate(limits.early_stages, Ms2Samples(limits.max_early_delay_ms),
                    Ms2SamplesF(limits.max_early_mod_ms), channel_salt + 1ull);
    for (int i = 0; i < line_count_alloc_; ++i) {
      lines_[static_cast<size_t>(i)].Allocate(
          fs, max_line_delay_samples_, Ms2SamplesF(limits.max_line_mod_ms), limits.late_stages,
          Ms2Samples(limits.max_late_delay_ms), Ms2SamplesF(limits.max_late_mod_ms),
          channel_salt + 101ull * static_cast<uint64_t>(i + 2));
    }
    ApplyAll();
  }

  // --- settings (RT-safe: no allocation) ---
  void SetLowCut(float hz) { high_pass_.SetCutoffHz(hz); }
  void SetPredelayMs(float ms) { pre_delay_.SampleDelay = Ms2Samples(ms); }
  void SetEarlyDiffusion(int stages, float delay_ms, float feedback, float mod_ms, float mod_hz) {
    early_.Stages = stages;
    early_.SetDelay(Ms2Samples(delay_ms));
    early_.SetFeedback(feedback);
    early_.SetModulationEnabled(mod_ms > 0.0f);
    early_.SetModAmount(Ms2SamplesF(mod_ms));
    early_.SetModRate(mod_hz);
  }
  void SetLateDiffusion(int stages, float delay_ms, float feedback) {
    late_stages_ = stages;
    late_delay_ms_ = delay_ms;
    late_feedback_ = feedback;
    for (int i = 0; i < line_count_alloc_; ++i) {
      auto& line = lines_[static_cast<size_t>(i)];
      line.SetDiffuserStages(stages);
      line.SetDiffuserDelay(Ms2Samples(delay_ms));
      line.SetDiffuserFeedback(feedback);
    }
    UpdateLines();  // the loop time includes the diffuser's delay
  }
  // Lines switched back on are cleared first: they stopped being processed
  // when the count dropped, so they still hold that old tail. RT-safe (no
  // allocation), but zeroes each revived line's buffers.
  void SetLineCount(int count) {
    const int next = std::clamp(count, 1, line_count_alloc_);
    for (int i = line_count_; i < next; ++i) lines_[static_cast<size_t>(i)].ClearBuffers();
    line_count_ = next;
  }
  // In-loop tail EQ (upstream EqLowShelf/EqHighShelf). Gains are cuts
  // (<= 0 dB), which also keeps the loop gain below unity; a shelf at 0 dB is
  // bypassed rather than run as a unity filter.
  void SetTailEq(float low_hz, float low_db, float high_hz, float high_db) {
    const bool low_on = low_db < -0.01f;
    const bool high_on = high_db < -0.01f;
    for (int i = 0; i < kMaxLines; ++i) {
      auto& line = lines_[static_cast<size_t>(i)];
      line.SetLowShelf(low_hz, low_db);
      line.SetHighShelf(high_hz, high_db);
      line.SetShelvesEnabled(low_on, high_on);
    }
  }
  void SetLines(float size_ms, float decay_s, float mod_ms, float mod_hz, float late_mod_ms,
                float late_mod_hz) {
    line_size_ms_ = size_ms;
    line_decay_s_ = decay_s;
    line_mod_ms_ = mod_ms;
    line_mod_hz_ = mod_hz;
    late_mod_ms_ = late_mod_ms;
    late_mod_hz_ = late_mod_hz;
    UpdateLines();
  }
  void SetDamping(float cutoff_hz) {
    damping_hz_ = cutoff_hz;
    for (auto& line : lines_) line.SetCutoffFrequency(cutoff_hz);
  }
  void SetSeeds(int delay_seed, int diffusion_seed, int post_diffusion_seed, float cross_seed) {
    delay_seed_ = delay_seed;
    diffusion_seed_ = diffusion_seed;
    post_diffusion_seed_ = post_diffusion_seed;
    raw_cross_seed_ = cross_seed;
    cross_seed_ = is_right_ ? 0.5f * cross_seed : 1.0f - 0.5f * cross_seed;
    early_.SetSeed(diffusion_seed);
    early_.SetCrossSeed(cross_seed_);
    for (int i = 0; i < kMaxLines; ++i) {
      lines_[static_cast<size_t>(i)].SetDiffuserSeed(post_diffusion_seed * (i + 1), cross_seed_);
    }
    UpdateLines();
  }

  void ClearBuffers() {
    high_pass_.ClearBuffers();
    pre_delay_.ClearBuffers();
    early_.ClearBuffers();
    for (auto& line : lines_) line.ClearBuffers();
  }

  // len <= kChunk.
  void Process(const float* input, float* early_out, float* late_out, int len) {
    float temp[kChunk];
    float line_out[kChunk];
    high_pass_.Process(input, temp, len);
    // Upstream: flush near-silence to exact zero (it caused CPU spikes).
    for (int i = 0; i < len; ++i) {
      if (temp[i] * temp[i] < 0.000000001f) temp[i] = 0.0f;
    }
    pre_delay_.Process(temp, temp, len);
    early_.Process(temp, temp, len);
    std::copy(temp, temp + len, early_out);
    std::fill(late_out, late_out + len, 0.0f);
    for (int l = 0; l < line_count_; ++l) {
      lines_[static_cast<size_t>(l)].Process(temp, line_out, len);
      for (int i = 0; i < len; ++i) late_out[i] += line_out[i];
    }
    const float per_line_gain = 1.0f / std::sqrt(static_cast<float>(line_count_));
    for (int i = 0; i < len; ++i) late_out[i] *= per_line_gain;
  }

 private:
  int Ms2Samples(float ms) const { return static_cast<int>(ms / 1000.0f * fs_); }
  float Ms2SamplesF(float ms) const { return ms / 1000.0f * fs_; }

  void ApplyAll() {
    SetSeeds(delay_seed_, diffusion_seed_, post_diffusion_seed_, raw_cross_seed_);
    SetLateDiffusion(late_stages_, late_delay_ms_, late_feedback_);
    SetDamping(damping_hz_);
  }

  // Upstream ReverbChannel::UpdateLines: per-line delay, feedback (from the
  // RT60), and modulation, all spread by the delay seed.
  void UpdateLines() {
    std::array<float, kMaxLines * 3> seeds{};
    GenerateCrossSeeded(static_cast<uint64_t>(delay_seed_), cross_seed_, seeds.data(),
                        kMaxLines * 3);
    const float line_delay = Ms2SamplesF(line_size_ms_);
    const float decay_samples = Ms2SamplesF(line_decay_s_ * 1000.0f);
    const float line_mod = Ms2SamplesF(line_mod_ms_);
    const float late_mod = Ms2SamplesF(late_mod_ms_);
    for (int i = 0; i < line_count_alloc_; ++i) {
      const float mod_amount = line_mod * (0.7f + 0.3f * seeds[static_cast<size_t>(i)]);
      const float mod_rate =
          line_mod_hz_ * (0.7f + 0.3f * seeds[static_cast<size_t>(kMaxLines + i)]) / fs_;
      float delay = (0.5f + seeds[static_cast<size_t>(kMaxLines * 2 + i)]) * line_delay;
      // A very short line with deep modulation could swing negative.
      delay = std::max(delay, mod_amount + 2.0f);
      delay = std::min(delay, static_cast<float>(max_line_delay_samples_));
      auto& line = lines_[static_cast<size_t>(i)];
      // Change from upstream, which used the line delay alone: one trip round
      // the loop also passes the in-loop diffuser (a pure delay at zero
      // feedback) and the one-chunk feedback FIFO, and leaving them out made
      // the measured RT60 run 25-35% longer than `decay`.
      const float loop_samples =
          delay + static_cast<float>(line.DiffuserDelaySamples() + kChunk);
      const float db_per_pass = loop_samples / std::max(decay_samples, 1.0f) * -60.0f;
      line.SetDelay(static_cast<int>(delay));
      line.SetFeedback(Db2Gain(db_per_pass));
      line.SetLineModAmount(mod_amount);
      line.SetLineModRate(mod_rate);
      line.SetDiffuserModAmount(late_mod);
      line.SetDiffuserModRate(late_mod_hz_);
    }
  }

  float fs_ = 48000.0f;
  bool is_right_ = false;
  int line_count_alloc_ = 1;
  int line_count_ = 8;
  int max_line_delay_samples_ = 1;

  Hp1 high_pass_;
  ModulatedDelay pre_delay_;
  AllpassDiffuser early_;
  std::array<DelayLine, kMaxLines> lines_{};

  int delay_seed_ = 0;
  int diffusion_seed_ = 0;
  int post_diffusion_seed_ = 0;
  float raw_cross_seed_ = 0.0f;
  float cross_seed_ = 1.0f;
  int late_stages_ = 4;
  float late_delay_ms_ = 30.0f;
  float late_feedback_ = 0.7f;
  float damping_hz_ = 8000.0f;
  float line_size_ms_ = 100.0f;
  float line_decay_s_ = 2.0f;
  float line_mod_ms_ = 0.5f;
  float line_mod_hz_ = 0.1f;
  float late_mod_ms_ = 0.3f;
  float late_mod_hz_ = 0.1f;
};

}  // namespace cloudseed
