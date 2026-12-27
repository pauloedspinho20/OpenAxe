// The limiter on the outputs of the Global Mixer (issue #723): off by default, and nothing
// that plays through the mixer gets past its ceiling, not even between the samples.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <limits>
#include <numbers>
#include <random>
#include <vector>

#include "openaxe/api.h"

namespace {

constexpr double kPi = std::numbers::pi;
constexpr int kPorts = 4;
constexpr float kCeiling = 0.8912509f;  // -1 dB
int g_failures = 0;

void Check(bool ok, const char* what, double got = 0.0) {
  if (ok) return;
  std::fprintf(stderr, "FAIL: %s (%g)\n", what, got);
  ++g_failures;
}

using Signal = std::vector<float>;
using Ports = std::array<Signal, kPorts>;

Signal Sine(double hz, float level, int frames, double rate) {
  Signal x(static_cast<size_t>(frames));
  for (int i = 0; i < frames; ++i) x[static_cast<size_t>(i)] = level * static_cast<float>(std::sin(2.0 * kPi * hz * i / rate));
  return x;
}

float Peak(const Signal& x, size_t from = 0) {
  float peak = 0.0f;
  for (size_t i = from; i < x.size(); ++i) peak = std::max(peak, std::fabs(x[i]));
  return peak;
}

// The peak of the wave between the samples, read at 8 points per sample.
double TruePeak(const Signal& x, size_t from) {
  constexpr int kReach = 48;
  constexpr int kPoints = 8;
  double peak = 0.0;
  for (int p = 0; p < kPoints; ++p) {
    std::array<double, 2 * kReach> taps{};
    for (int k = 0; k < 2 * kReach; ++k) {
      const double t = k - kReach + 1 - static_cast<double>(p) / kPoints;
      const double sinc = std::fabs(t) < 1e-9 ? 1.0 : std::sin(kPi * t) / (kPi * t);
      taps[static_cast<size_t>(k)] = sinc * (0.5 + 0.5 * std::cos(kPi * std::clamp(t / kReach, -1.0, 1.0)));
    }
    for (size_t n = std::max<size_t>(from, kReach); n + kReach < x.size(); ++n) {
      double sum = 0.0;
      for (int k = 0; k < 2 * kReach; ++k) sum += taps[static_cast<size_t>(k)] * x[n - kReach + 1 + static_cast<size_t>(k)];
      peak = std::max(peak, std::fabs(sum));
    }
  }
  return peak;
}

class Mixer {
 public:
  explicit Mixer(bool limit, double rate = 48000.0) : mix_(openaxe_global_mixer_create()) {
    openaxe_global_mixer_reset(mix_, rate);
    if (limit) Limit(true);
  }
  ~Mixer() { openaxe_global_mixer_destroy(mix_); }
  Mixer(const Mixer&) = delete;
  Mixer& operator=(const Mixer&) = delete;

  void Limit(bool on) { openaxe_global_mixer_set_limiter(mix_, on ? 1 : 0); }
  OpenAxeGlobalMixer* get() { return mix_; }

  // The rig on every output, and the same `other` as metronome, player and tabs.
  void Run(const Signal& left, const Signal& right, const Signal* other, Ports& l, Ports& r, int block) {
    const size_t start = l[0].size();
    for (int p = 0; p < kPorts; ++p) {
      l[static_cast<size_t>(p)].resize(start + left.size());
      r[static_cast<size_t>(p)].resize(start + left.size());
    }
    for (size_t at = 0; at < left.size(); at += static_cast<size_t>(block)) {
      const int n = static_cast<int>(std::min(left.size() - at, static_cast<size_t>(block)));
      const float* in_l[kPorts];
      const float* in_r[kPorts];
      float* out_l[kPorts];
      float* out_r[kPorts];
      for (int p = 0; p < kPorts; ++p) {
        in_l[p] = left.data() + at;
        in_r[p] = right.data() + at;
        out_l[p] = l[static_cast<size_t>(p)].data() + start + at;
        out_r[p] = r[static_cast<size_t>(p)].data() + start + at;
      }
      const float* o = other ? other->data() + at : nullptr;
      openaxe_global_mixer_process_multi(mix_, in_l, in_r, o, o, o, o, o, o, out_l, out_r, n);
    }
  }

 private:
  OpenAxeGlobalMixer* mix_;
};

// OUT 1 of a mixer without the limiter. Its centre pan is not quite 1, so this and not the
// input is what to compare with.
Signal Plain(const Signal& x, double rate = 48000.0) {
  Mixer mixer(false, rate);
  Ports l, r;
  mixer.Run(x, x, nullptr, l, r, 128);
  return l[0];
}

void TestOffChangesNothing() {
  Mixer mixer(false);
  const Signal loud = Sine(220.0, 3.0f, 9600, 48000.0);
  Ports l, r;
  mixer.Run(loud, loud, nullptr, l, r, 128);
  for (int p = 0; p < kPorts; ++p) {
    double worst = 0.0;
    for (size_t i = 0; i < loud.size(); ++i) worst = std::max(worst, std::fabs(static_cast<double>(l[static_cast<size_t>(p)][i]) - loud[i]));
    Check(worst < 1e-6, "off by default, the mixer leaves the rig as it is", worst);
  }
}

void TestHoldsTheCeiling() {
  for (const double rate : {44100.0, 48000.0, 96000.0}) {
    const int frames = static_cast<int>(rate / 2);
    Mixer mixer(true, rate);
    // Below full scale one by one. Together on OUT 1 they reach about 4 times that.
    Signal rig = Sine(5000.0, 1.4f, frames, rate);
    for (float& s : rig) s = std::clamp(s, -0.9f, 0.9f);
    const Signal track = Sine(5013.0, 0.9f, frames, rate);
    Ports l, r;
    mixer.Run(rig, rig, &track, l, r, 128);
    const size_t settled = static_cast<size_t>(rate * 0.05);
    for (int p = 0; p < kPorts; ++p) {
      const double db = 20.0 * std::log10(TruePeak(l[static_cast<size_t>(p)], settled) / kCeiling);
      Check(db < 0.15, "no output passes the ceiling, between the samples either (dB over)", db);
      Check(Peak(l[static_cast<size_t>(p)], settled) <= kCeiling * 1.0001f, "no sample passes the ceiling");
    }
    Check(Peak(l[0], settled) > 0.6f, "and it is not simply turned down", Peak(l[0], settled));
    for (int side = 0; side < 2; ++side) {
      const float meter = openaxe_global_mixer_get_master_meter(mixer.get(), side);
      Check(meter <= kCeiling * 1.0001f, "the master meter shows what goes out", meter);
    }
  }
}

// Every output comes out as it went in, the same short time later.
void TestLeavesTheRestAlone() {
  for (const double rate : {44100.0, 48000.0, 96000.0}) {
    std::mt19937 rng(7);
    std::uniform_real_distribution<float> noise(-0.4f, 0.4f);
    Signal x(static_cast<size_t>(rate / 4));
    for (float& s : x) s = noise(rng);
    Mixer mixer(true, rate);
    Ports l, r;
    mixer.Run(x, x, nullptr, l, r, 128);

    const Signal plain = Plain(x, rate);
    const size_t from = static_cast<size_t>(rate * 0.05);
    int delay = -1;
    for (int d = 0; d < 1000 && delay < 0; ++d) {
      if (std::equal(l[0].begin() + static_cast<long>(from), l[0].end(), plain.begin() + static_cast<long>(from) - d)) delay = d;
    }
    Check(delay > 0 && delay <= rate * 0.0012, "below the ceiling it only delays, by about 1 ms", delay);
    for (int p = 1; p < kPorts; ++p) Check(l[static_cast<size_t>(p)] == l[0], "all outputs stay in time with each other");
    Check(r[0] == l[0], "and so do both sides");
  }
}

void TestKeepsTheStereoImage() {
  const Signal loud = Sine(220.0, 2.0f, 24000, 48000.0);
  const Signal quiet = Sine(220.0, 0.2f, 24000, 48000.0);
  Mixer mixer(true);
  Ports l, r;
  mixer.Run(loud, quiet, nullptr, l, r, 128);
  double worst = 0.0;
  for (size_t i = 4800; i < l[0].size(); ++i) worst = std::max(worst, std::fabs(l[0][i] * 0.1 - r[0][i]));
  Check(worst < 1e-4, "both sides are turned down together", worst);
}

void TestSwitchingDoesNotClick() {
  const double rate = 48000.0;
  const Signal x = Sine(110.0, 0.5f, 48000, rate);
  const Signal plain = Plain(x);
  const double own = 2.0 * kPi * 110.0 / rate * 0.5;  // the steepest step of the tone itself
  for (const int block : {1, 49, 128, 2048}) {
    Mixer mixer(false);
    Ports l, r;
    mixer.Run(x, x, nullptr, l, r, block);
    mixer.Limit(true);
    mixer.Run(x, x, nullptr, l, r, block);
    Check(!std::equal(l[0].end() - 24000, l[0].end(), plain.end() - 24000), "switched on, it comes on at any buffer size", block);
    mixer.Limit(false);
    mixer.Run(x, x, nullptr, l, r, block);
    double step = 0.0;
    for (size_t i = 1; i < l[0].size(); ++i) step = std::max(step, std::fabs(static_cast<double>(l[0][i]) - l[0][i - 1]));
    Check(step < own * 1.2, "switching it does not click (times the tone's own step)", step / own);
    Check(std::equal(l[0].end() - 24000, l[0].end(), plain.end() - 24000), "off again, nothing of it is left", block);

    // On and off again before it has begun to come in.
    mixer.Limit(true);
    mixer.Run(Signal(x.begin(), x.begin() + 20), Signal(x.begin(), x.begin() + 20), nullptr, l, r, 20);
    mixer.Limit(false);
    Ports back, unused;
    mixer.Run(x, x, nullptr, back, unused, block);
    Check(back[0] == plain, "a short press leaves nothing behind", block);
  }
}

// What it held when it was switched off must not play when it is switched on again.
void TestForgets() {
  const Signal loud = Sine(300.0, 0.8f, 4800, 48000.0);
  const Signal silence(9600, 0.0f);
  Mixer mixer(true);
  Ports l, r;
  mixer.Run(loud, loud, nullptr, l, r, 128);
  mixer.Limit(false);
  mixer.Run(loud, loud, nullptr, l, r, 128);
  mixer.Run(silence, silence, nullptr, l, r, 128);
  mixer.Limit(true);
  Ports after_l, after_r;
  mixer.Run(silence, silence, nullptr, after_l, after_r, 128);
  Check(Peak(after_l[0]) == 0.0f, "switched on in silence it is silent", Peak(after_l[0]));

  mixer.Run(loud, loud, nullptr, l, r, 128);
  openaxe_global_mixer_reset(mixer.get(), 44100.0);
  Ports reset_l, reset_r;
  mixer.Run(silence, silence, nullptr, reset_l, reset_r, 128);
  Check(Peak(reset_l[0]) == 0.0f, "a reset empties it", Peak(reset_l[0]));
  openaxe_global_mixer_reset(mixer.get(), 44100.0);
  mixer.Run(Sine(300.0, 3.0f, 9600, 44100.0), silence, nullptr, reset_l, reset_r, 128);
  Check(Peak(reset_l[0]) <= kCeiling * 1.0001f, "and leaves it on, from the first sample", Peak(reset_l[0]));
}

// It rests while an output is silent. The first note after that must be whole.
void TestWakesUp() {
  Signal x(9600, 0.0f);
  const Signal note = Sine(440.0, 0.5f, 4800, 48000.0);
  x.insert(x.end(), note.begin(), note.end());
  x.insert(x.end(), 9600, 0.0f);
  const Signal plain = Plain(x);
  for (const int block : {16, 100}) {  // the note ends with a buffer
    Mixer mixer(true);
    Ports l, r;
    mixer.Run(x, x, nullptr, l, r, block);
    Check(Peak(l[0]) == Peak(plain), "a note after a rest keeps its level", Peak(l[0]));
    double in = 0.0;
    double out = 0.0;
    for (const float s : plain) in += std::fabs(s);
    for (const float s : l[0]) out += std::fabs(s);
    Check(in == out, "and plays from its first sample to its last", out - in);
  }

  // Whatever it held back before the rest.
  Mixer pushed(true);
  const Signal loud = Sine(440.0, 4.0f, 9600, 48000.0);
  Ports before_l, before_r;
  pushed.Run(loud, loud, nullptr, before_l, before_r, 128);
  Ports after_l, after_r;
  pushed.Run(x, x, nullptr, after_l, after_r, 128);
  Check(Peak(after_l[0], 4800) == Peak(plain), "a loud part before the rest does not turn it down", Peak(after_l[0], 4800));
}

void TestAnyBufferSize() {
  const Signal x = Sine(220.0, 2.5f, 24000, 48000.0);
  Ports first, unused;
  Mixer reference(true);
  reference.Run(x, x, nullptr, first, unused, 128);
  for (const int block : {1, 48, 333, 2048}) {
    Mixer mixer(true);
    Ports l, r;
    mixer.Run(x, x, nullptr, l, r, block);
    double worst = 0.0;
    for (size_t i = 0; i < x.size(); ++i) worst = std::max(worst, std::fabs(static_cast<double>(l[0][i]) - first[0][i]));
    Check(worst < 1e-5, "the buffer size changes nothing", worst);
  }
}

void TestSurvivesBadSamples() {
  Signal x = Sine(220.0, 0.5f, 96000, 48000.0);
  x[4800] = std::numeric_limits<float>::quiet_NaN();
  x[5000] = std::numeric_limits<float>::infinity();
  Mixer mixer(true);
  Ports l, r;
  mixer.Run(x, x, nullptr, l, r, 128);
  for (int p = 0; p < kPorts; ++p) {
    const Signal& out = l[static_cast<size_t>(p)];
    Check(std::all_of(out.end() - 9600, out.end(), [](float s) { return std::isfinite(s); }), "one bad sample does not stay in it");
    Check(*std::max_element(out.end() - 9600, out.end()) > 0.49f, "and the level comes back");
  }
}

}  // namespace

int main() {
  TestOffChangesNothing();
  TestHoldsTheCeiling();
  TestLeavesTheRestAlone();
  TestKeepsTheStereoImage();
  TestSwitchingDoesNotClick();
  TestForgets();
  TestWakesUp();
  TestAnyBufferSize();
  TestSurvivesBadSamples();
  if (g_failures == 0) std::printf("output_limiter_test passed\n");
  return g_failures == 0 ? 0 : 1;
}
