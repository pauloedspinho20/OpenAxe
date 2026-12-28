// Delay DSP tests (issue #623): the claims behind the studio-grade rework.
#include "openaxe/dsp/delay.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::Delay;

namespace {

constexpr double kSr = 48000.0;

struct Out {
  std::vector<float> l, r;
};

Out Run(Delay& d, const std::vector<float>& in_l, const std::vector<float>& in_r) {
  const int n = static_cast<int>(in_l.size());
  Out o{std::vector<float>(static_cast<size_t>(n)), std::vector<float>(static_cast<size_t>(n))};
  const float* in[2] = {in_l.data(), in_r.data()};
  float* out[2] = {o.l.data(), o.r.data()};
  d.Process(in, out, n);
  return o;
}

void Configure(Delay& d, Delay::Model m, float time, float fb) {
  d.Reset(kSr);
  d.SetModel(m);
  d.SetParam(0, time);
  d.SetParam(1, fb);
}

// Param setters clamp to the schema ranges (kParamInfo is the source of truth).
void TestParamClamps() {
  Delay d;
  for (int i = 0; i < Delay::ParamCount(); ++i) {
    const auto& info = Delay::GetParamInfo(i);
    d.SetParam(i, info.min_value - 1000.0f);
    OPENAXE_EXPECT(d.GetParam(i) >= info.min_value);
    d.SetParam(i, info.max_value + 1000.0f);
    OPENAXE_EXPECT(d.GetParam(i) <= info.max_value);
  }
}

// Self-oscillation (max feedback, hot input) stays finite for every model and
// both stereo modes, and Digital's wet output stays bounded by the safety clip.
void TestHotFeedbackStaysFinite() {
  for (int model = 0; model < 3; ++model) {
    for (int pp = 0; pp < 2; ++pp) {
      Delay d;
      Configure(d, static_cast<Delay::Model>(model), 10.0f, 0.9f);
      d.SetParam(6, static_cast<float>(pp));
      std::vector<float> in(48000);
      for (size_t i = 0; i < in.size(); ++i) in[i] = 1.5f * std::sin(static_cast<float>(i) * 0.05f);
      Out o = Run(d, in, in);
      for (size_t i = 0; i < in.size(); ++i) {
        OPENAXE_EXPECT(std::isfinite(o.l[i]) && std::isfinite(o.r[i]));
        if (model == 0) OPENAXE_EXPECT(std::fabs(o.l[i]) <= 2.0f);
      }
    }
  }
}

// Saturating models must not accumulate DC in the feedback loop.
void TestNoDcAccumulation() {
  for (int model = 1; model < 3; ++model) {
    Delay d;
    Configure(d, static_cast<Delay::Model>(model), 50.0f, 0.9f);
    std::vector<float> in(96000, 0.0f);
    for (size_t i = 0; i < 2400; ++i) in[i] = 0.9f * std::sin(static_cast<float>(i) * 0.03f);
    Out o = Run(d, in, in);
    double sum = 0.0;
    for (size_t i = 72000; i < 96000; ++i) sum += o.l[i];
    OPENAXE_EXPECT(std::fabs(sum / 24000.0) < 0.01);
  }
}

// First block after Reset is sample-exact: an impulse lands at time*sr/1000.
void TestStaticOnsetSampleExact() {
  Delay d;
  Configure(d, Delay::Model::kDigital, 100.0f, 0.0f);
  std::vector<float> in(9600, 0.0f);
  in[0] = 1.0f;
  Out o = Run(d, in, in);
  OPENAXE_EXPECT(std::fabs(o.l[4800] - 1.0f) < 1e-3f);
}

// Digital jumps to a new time (transparent); Analog glides.
void TestTimeSlewOnlyAnalogTape() {
  for (int model = 0; model < 2; ++model) {
    Delay d;
    Configure(d, static_cast<Delay::Model>(model), 100.0f, 0.0f);
    std::vector<float> z(480, 0.0f);
    Run(d, z, z);
    d.SetParam(0, 200.0f);
    std::vector<float> in(24000, 0.0f);
    in[0] = 1.0f;
    Out o = Run(d, in, in);
    const size_t exact = 9600;  // 200 ms
    if (model == 0) {
      OPENAXE_EXPECT(std::fabs(o.l[exact] - 1.0f) < 1e-3f);
    } else {
      OPENAXE_EXPECT(std::fabs(o.l[exact]) < 0.5f);
    }
  }
}

// Switching model then moving tone must still change the repeats (tone filter
// coefficients are re-applied after a model switch).
void TestToneAppliesAfterModelSwitch() {
  auto energy_hf = [](float tone) {
    Delay d;
    Configure(d, Delay::Model::kDigital, 10.0f, 0.0f);
    d.SetParam(2, tone);
    d.SetModel(Delay::Model::kAnalog);
    d.SetParam(1, 0.5f);
    std::vector<float> in(24000);
    // 10 ms of Nyquist burst; the first echo is unfiltered, so measure the
    // second repeat (after one trip through the feedback tone filter).
    for (size_t i = 0; i < 480; ++i) in[i] = (i % 2 == 0) ? 0.5f : -0.5f;
    Out o = Run(d, in, in);
    double e = 0;
    for (size_t i = 960; i < 1440; ++i) e += o.l[i] * o.l[i];
    return e;
  };
  OPENAXE_EXPECT(energy_hf(200.0f) < energy_hf(12000.0f) * 0.5);
}

// ── Tape's Machine type (issue #322) ────────────────────────────────────

constexpr int kTone = 2, kWowDepth = 4, kStereoMode = 6, kTapeType = 10;

std::vector<float> Sine(double hz, float level, int n) {
  std::vector<float> x(static_cast<size_t>(n));
  for (int i = 0; i < n; ++i) {
    x[static_cast<size_t>(i)] = level * static_cast<float>(std::sin(2.0 * M_PI * hz * i / kSr));
  }
  return x;
}

// Amplitude of one frequency over [from, to).
double Tone(const std::vector<float>& x, double hz, int from, int to) {
  double re = 0.0, im = 0.0;
  for (int i = from; i < to; ++i) {
    const double w = 0.5 - 0.5 * std::cos(2.0 * M_PI * (i - from) / (to - from));
    const double p = 2.0 * M_PI * hz * i / kSr;
    re += w * x[static_cast<size_t>(i)] * std::cos(p);
    im += w * x[static_cast<size_t>(i)] * std::sin(p);
  }
  return 4.0 * std::sqrt(re * re + im * im) / (to - from);
}

double Db(double x) { return 20.0 * std::log10(std::max(x, 1e-12)); }

void ConfigureTape(Delay& d, bool machine, float time, float fb) {
  d.SetParam(kTapeType, machine ? 1.0f : 0.0f);
  d.SetParam(kWowDepth, 0.0f);
  Configure(d, Delay::Model::kTape, time, fb);
}

// A click comes back when Time says, whatever the machine costs in latency.
void TestMachineRepeatsOnTime() {
  for (const float time : {10.0f, 100.0f}) {
    Delay d;
    ConfigureTape(d, true, time, 0.0f);
    std::vector<float> in(24000, 0.0f);
    in[12000] = 0.5f;
    const Out o = Run(d, in, in);
    const auto peak = std::max_element(o.l.begin(), o.l.end(), [](float a, float b) {
      return std::fabs(a) < std::fabs(b);
    });
    const double late = static_cast<double>(peak - o.l.begin()) - 12000.0 - time * kSr / 1000.0;
    std::printf("machine at %.0f ms: peak %+.0f samples from Time\n", static_cast<double>(time), late);
    OPENAXE_EXPECT(std::fabs(late) <= 4.0);
  }
}

// A burst shorter than Time, so that each repeat is on its own.
Out RunBurst(double hz, float level) {
  Delay d;
  ConfigureTape(d, true, 200.0f, 0.9f);
  d.SetParam(kTone, 12000.0f);
  std::vector<float> in = Sine(hz, level, 48000);
  std::fill(in.begin() + 7200, in.end(), 0.0f);
  return Run(d, in, in);
}

double RepeatDb(const Out& o, double hz, int repeat) {
  const int from = 9600 * repeat + 1200;
  return Db(Tone(o.l, hz, from, from + 4800));
}

// Every repeat is one more pass over the tape: the highs drop a little more each
// time, while the mids fall by what Feedback says.
void TestMachineWearsEachRepeat() {
  const Out mid = RunBurst(1000.0, 0.05f);
  const Out high = RunBurst(8000.0, 0.05f);
  for (int k = 1; k <= 4; ++k) {
    std::printf("machine repeat %d: 1 kHz %.1f dB, 8 kHz %.1f dB\n", k,
                RepeatDb(mid, 1000.0, k) - Db(0.05), RepeatDb(high, 8000.0, k) - Db(0.05));
    if (k == 1) continue;
    const double mid_step = RepeatDb(mid, 1000.0, k) - RepeatDb(mid, 1000.0, k - 1);
    const double high_step = RepeatDb(high, 8000.0, k) - RepeatDb(high, 8000.0, k - 1);
    OPENAXE_EXPECT(std::fabs(mid_step - Db(0.9)) < 0.5);
    OPENAXE_EXPECT(high_step < mid_step - 1.0);
  }
}

// Tape is clean when quiet and bends as it gets louder.
void TestMachineSaturatesWithLevel() {
  const auto third = [](float level) {
    const Out o = RunBurst(300.0, level);
    return RepeatDb(o, 900.0, 1) - RepeatDb(o, 300.0, 1);
  };
  const double quiet = third(0.03f), loud = third(0.7f);
  std::printf("machine third harmonic of 300 Hz: %.1f dB quiet, %.1f dB loud\n", quiet, loud);
  OPENAXE_EXPECT(quiet < -55.0);
  OPENAXE_EXPECT(loud > -40.0 && loud < -25.0);
}

// Classic is what a preset from before tape_type gets.
void TestClassicIsTheDefault() {
  const Delay d;
  OPENAXE_EXPECT(d.GetParam(kTapeType) == 0.0f);
}

// At the most feedback the loop dies away instead of building up, from quiet
// (where the machine has its most gain) to hot, at any rate.
void TestMachineLoopDecays() {
  for (const double sr : {44100.0, 192000.0}) {
    for (const float level : {0.003f, 1.0f}) {
      for (const float mode : {0.0f, 1.0f}) {
        Delay d;
        ConfigureTape(d, true, 10.0f, 0.9f);
        d.Reset(sr);
        d.SetParam(kTone, 12000.0f);
        d.SetParam(kStereoMode, mode);
        const int n = static_cast<int>(sr / 2);
        std::vector<float> in(static_cast<size_t>(3 * n), 0.0f);
        uint32_t seed = 1;
        for (int i = 0; i < n; ++i) {
          seed = seed * 1664525u + 1013904223u;
          in[static_cast<size_t>(i)] = level * (static_cast<float>(seed >> 8) / 8388608.0f - 1.0f);
        }
        const Out o = Run(d, in, in);
        double early = 0.0, late = 0.0;
        for (int i = 0; i < n / 4; ++i) {
          early += std::pow(o.l[static_cast<size_t>(n + i)], 2);
          late += std::pow(o.l[static_cast<size_t>(3 * n - 1 - i)], 2);
        }
        OPENAXE_EXPECT(std::isfinite(late));
        OPENAXE_EXPECT(late < early * 1e-3);
      }
    }
  }
}

// The host's block size must not matter: the machine works in pieces of its own.
void TestMachineBlockSizes() {
  const auto in = Sine(220.0, 0.4f, 24000);
  Delay a, b;
  ConfigureTape(a, true, 60.0f, 0.6f);
  ConfigureTape(b, true, 60.0f, 0.6f);
  const Out whole = Run(a, in, in);
  std::vector<float> l(in.size()), r(in.size());
  size_t at = 0;
  for (int k = 0; at < in.size(); ++k) {
    const size_t n = std::min<size_t>(k % 2 ? 128 : 37, in.size() - at);
    const float* src[2] = {in.data() + at, in.data() + at};
    float* dst[2] = {l.data() + at, r.data() + at};
    b.Process(src, dst, static_cast<int>(n));
    at += n;
  }
  float worst = 0.0f;
  for (size_t i = 0; i < in.size(); ++i) worst = std::max(worst, std::fabs(whole.l[i] - l[i]));
  std::printf("machine: block size moves the output by up to %.1f dB\n", Db(worst));
  OPENAXE_EXPECT(worst < 1e-3f);
}

// Changing the tape under a held note must not click: no step between samples
// much larger than the steady sound has.
void TestSwitchingTapeDoesNotClick() {
  Delay d;
  ConfigureTape(d, false, 100.0f, 0.5f);
  float steady = 0.0f, worst = 0.0f, last = 0.0f;
  for (int block = 0; block < 110; ++block) {
    // On, off, and on again before the machine has filled.
    if (block == 60 || block == 101) d.SetParam(kTapeType, 1.0f);
    if (block == 90 || block == 102) d.SetParam(kTapeType, 0.0f);
    std::vector<float> x(480), l(480), r(480);
    for (int i = 0; i < 480; ++i) {
      x[static_cast<size_t>(i)] =
          0.4f * static_cast<float>(std::sin(2.0 * M_PI * 220.0 * (block * 480 + i) / kSr));
    }
    const float* src[2] = {x.data(), x.data()};
    float* dst[2] = {l.data(), r.data()};
    d.Process(src, dst, 480);
    for (const float v : l) {
      const float step = std::fabs(v - last);
      last = v;
      // Steady is each tape on its own, once the repeats have built up.
      const bool settled = (block >= 40 && block < 60) || (block >= 80 && block < 90);
      if (settled) steady = std::max(steady, step);
      if (block >= 60 && !settled) worst = std::max(worst, step);
    }
  }
  std::printf("tape switch: largest step %.2fx the steady one\n", static_cast<double>(worst / steady));
  OPENAXE_EXPECT(worst < 1.2f * steady);
}

}  // namespace

int main() {
  TestMachineRepeatsOnTime();
  TestMachineWearsEachRepeat();
  TestMachineSaturatesWithLevel();
  TestClassicIsTheDefault();
  TestMachineLoopDecays();
  TestMachineBlockSizes();
  TestSwitchingTapeDoesNotClick();
  TestParamClamps();
  TestHotFeedbackStaysFinite();
  TestNoDcAccumulation();
  TestStaticOnsetSampleExact();
  TestTimeSlewOnlyAnalogTape();
  TestToneAppliesAfterModelSwitch();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
