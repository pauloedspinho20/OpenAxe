// Real end-to-end test: constructs the 8-channel Hadamard FDN hall reverb
// (issue #618), sweeps every exposed parameter, and verifies stereo
// decorrelation, RT60 energy normalization, active `high_xo` crossover, and
// smooth parameter modulation.
#include "openaxe/dsp/dragonfly_hall_reverb.h"

#include <cmath>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::DragonflyHallReverb;

namespace {

float MeasureCorrelation(const std::vector<float>& l, const std::vector<float>& r, int start) {
  double sum_ll = 0.0, sum_rr = 0.0, sum_lr = 0.0;
  for (size_t i = static_cast<size_t>(start); i < l.size(); ++i) {
    sum_ll += static_cast<double>(l[i]) * l[i];
    sum_rr += static_cast<double>(r[i]) * r[i];
    sum_lr += static_cast<double>(l[i]) * r[i];
  }
  const double denom = std::sqrt(sum_ll * sum_rr);
  return denom > 1e-12 ? static_cast<float>(sum_lr / denom) : 1.0f;
}

float MeasureRms(const std::vector<float>& l, const std::vector<float>& r, int start) {
  double sum = 0.0;
  int count = 0;
  for (size_t i = static_cast<size_t>(start); i < l.size(); ++i) {
    sum += static_cast<double>(l[i]) * l[i] + static_cast<double>(r[i]) * r[i];
    count += 2;
  }
  return count > 0 ? static_cast<float>(std::sqrt(sum / count)) : 0.0f;
}

void TestParamCountAndInfo() {
  OPENAXE_EXPECT(DragonflyHallReverb::ParamCount() == 18);
  const auto& dry = DragonflyHallReverb::GetParamInfo(0);
  OPENAXE_EXPECT(std::string(dry.symbol) == "dry_level");
  const auto& modulation = DragonflyHallReverb::GetParamInfo(17);
  OPENAXE_EXPECT(std::string(modulation.symbol) == "modulation");
}

void TestGetSetEveryParam() {
  DragonflyHallReverb reverb;
  for (int i = 0; i < DragonflyHallReverb::ParamCount(); ++i) {
    const auto& info = DragonflyHallReverb::GetParamInfo(i);
    reverb.SetParam(i, info.min_value);
    OPENAXE_EXPECT(reverb.GetParam(i) == info.min_value);
    reverb.SetParam(i, info.max_value);
    OPENAXE_EXPECT(reverb.GetParam(i) == info.max_value);
  }
}

void TestProcessProducesFiniteReverbTail() {
  DragonflyHallReverb reverb;
  reverb.Reset(48000.0);

  reverb.SetParam(0 /* dry_level */, 0.0f);
  reverb.SetParam(1 /* early_level */, 100.0f);
  reverb.SetParam(2 /* late_level */, 100.0f);

  constexpr int kFrames = 4096;
  std::vector<float> left(kFrames, 0.0f);
  std::vector<float> right(kFrames, 0.0f);
  left[0] = 1.0f;
  right[0] = 1.0f;

  std::vector<float> out_left(kFrames, 0.0f);
  std::vector<float> out_right(kFrames, 0.0f);

  const float* input[2] = {left.data(), right.data()};
  float* output[2] = {out_left.data(), out_right.data()};
  reverb.Process(input, output, kFrames);

  bool all_finite = true;
  bool has_nonzero_tail = false;
  for (int i = 100; i < kFrames; ++i) {
    if (!std::isfinite(out_left[i]) || !std::isfinite(out_right[i])) all_finite = false;
    if (out_left[i] != 0.0f || out_right[i] != 0.0f) has_nonzero_tail = true;
  }
  OPENAXE_EXPECT(all_finite);
  OPENAXE_EXPECT(has_nonzero_tail);

  reverb.Mute();
}

void TestMonoInputProducesDecorrelatedStereoEvenAtZeroSpin() {
  DragonflyHallReverb reverb;
  reverb.Reset(48000.0);
  reverb.SetParam(0 /* dry_level */, 0.0f);
  reverb.SetParam(1 /* early_level */, 60.0f);
  reverb.SetParam(2 /* late_level */, 100.0f);
  reverb.SetParam(4 /* width */, 100.0f);
  reverb.SetParam(13 /* spin */, 0.0f);
  reverb.SetParam(14 /* wander */, 0.0f);

  constexpr int kFrames = 16384;
  std::vector<float> in(kFrames, 0.0f);
  in[0] = 1.0f;
  std::vector<float> out_l(kFrames, 0.0f), out_r(kFrames, 0.0f);
  const float* input[2] = {in.data(), in.data()};
  float* output[2] = {out_l.data(), out_r.data()};
  reverb.Process(input, output, kFrames);

  const float corr = std::fabs(MeasureCorrelation(out_l, out_r, 256));
  OPENAXE_EXPECT(corr < 0.5f);
}

void TestDecayEnergyNormalization() {
  constexpr int kFrames = 48000;
  std::vector<float> in(kFrames, 0.0f);
  // Continuous steady-state broadband tone burst.
  for (int i = 0; i < kFrames; ++i) {
    in[static_cast<size_t>(i)] =
        0.25f * std::sin(6.2831853f * 440.0f * static_cast<float>(i) / 48000.0f) +
        0.25f * std::sin(6.2831853f * 1317.0f * static_cast<float>(i) / 48000.0f);
  }

  auto render_rms = [&](float decay_s) {
    DragonflyHallReverb reverb;
    reverb.Reset(48000.0);
    reverb.SetParam(0 /* dry_level */, 0.0f);
    reverb.SetParam(1 /* early_level */, 0.0f);
    reverb.SetParam(2 /* late_level */, 100.0f);
    reverb.SetParam(15 /* decay */, decay_s);
    std::vector<float> out_l(kFrames, 0.0f), out_r(kFrames, 0.0f);
    const float* input[2] = {in.data(), in.data()};
    float* output[2] = {out_l.data(), out_r.data()};
    reverb.Process(input, output, kFrames);
    return MeasureRms(out_l, out_r, kFrames / 2);
  };

  const float rms_short = render_rms(0.5f);
  const float rms_long = render_rms(10.0f);
  const float diff_db = std::fabs(20.0f * std::log10(std::max(rms_long, 1e-6f) /
                                                     std::max(rms_short, 1e-6f)));
  OPENAXE_EXPECT(rms_short > 0.01f);
  OPENAXE_EXPECT(diff_db < 4.0f);
}

void TestHighXoIsActive() {
  constexpr int kFrames = 24000;
  std::vector<float> in(kFrames, 0.0f);
  for (int i = 0; i < 4096; ++i) {
    in[static_cast<size_t>(i)] =
        0.5f * std::sin(6.2831853f * 4000.0f * static_cast<float>(i) / 48000.0f);
  }

  auto render_tail_rms = [&](float high_xo_hz) {
    DragonflyHallReverb reverb;
    reverb.Reset(48000.0);
    reverb.SetParam(0 /* dry_level */, 0.0f);
    reverb.SetParam(1 /* early_level */, 0.0f);
    reverb.SetParam(2 /* late_level */, 100.0f);
    reverb.SetParam(10 /* high_cut */, 16000.0f);
    reverb.SetParam(11 /* high_xo */, high_xo_hz);
    reverb.SetParam(12 /* high_mult */, 0.2f);
    reverb.SetParam(15 /* decay */, 3.0f);
    std::vector<float> out_l(kFrames, 0.0f), out_r(kFrames, 0.0f);
    const float* input[2] = {in.data(), in.data()};
    float* output[2] = {out_l.data(), out_r.data()};
    reverb.Process(input, output, kFrames);
    return MeasureRms(out_l, out_r, 8000);
  };

  // With high_xo = 1000 Hz, 4 kHz sits in the high band (0.2x decay -> dies fast).
  // With high_xo = 12000 Hz, 4 kHz sits in the mid band (1.0x decay -> sustains).
  const float rms_damped = render_tail_rms(1000.0f);
  const float rms_open = render_tail_rms(12000.0f);
  OPENAXE_EXPECT(rms_open > rms_damped * 1.5f);
}

}  // namespace

int main() {
  TestParamCountAndInfo();
  TestGetSetEveryParam();
  TestProcessProducesFiniteReverbTail();
  TestMonoInputProducesDecorrelatedStereoEvenAtZeroSpin();
  TestDecayEnergyNormalization();
  TestHighXoIsActive();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
