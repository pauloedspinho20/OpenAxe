// Delay DSP tests (issue #623): the claims behind the studio-grade rework.
#include "openaxe/dsp/delay.h"

#include <algorithm>
#include <cmath>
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

}  // namespace

int main() {
  TestParamClamps();
  TestHotFeedbackStaysFinite();
  TestNoDcAccumulation();
  TestStaticOnsetSampleExact();
  TestTimeSlewOnlyAnalogTape();
  TestToneAppliesAfterModelSwitch();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
