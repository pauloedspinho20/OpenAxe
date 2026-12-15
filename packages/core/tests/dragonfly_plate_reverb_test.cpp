// Real end-to-end test: constructs the Dattorro Figure-8 stereo plate reverb
// (issue #618), sweeps every exposed parameter, and verifies stereo
// decorrelation and decoupled `high_cut` vs `early_damp`. Decay time, loudness
// and click checks for every algorithm live in reverb_quality_test.cpp.
#include "openaxe/dsp/dragonfly_plate_reverb.h"

#include <cmath>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::DragonflyPlateReverb;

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
  OPENAXE_EXPECT(DragonflyPlateReverb::ParamCount() == 10);
  const auto& dry = DragonflyPlateReverb::GetParamInfo(0);
  OPENAXE_EXPECT(std::string(dry.symbol) == "dry_level");
  const auto& damp = DragonflyPlateReverb::GetParamInfo(8);
  OPENAXE_EXPECT(std::string(damp.symbol) == "early_damp");
}

void TestGetSetEveryParam() {
  DragonflyPlateReverb reverb;
  for (int i = 0; i < DragonflyPlateReverb::ParamCount(); ++i) {
    const auto& info = DragonflyPlateReverb::GetParamInfo(i);
    reverb.SetParam(i, info.min_value);
    OPENAXE_EXPECT(reverb.GetParam(i) == info.min_value);
    reverb.SetParam(i, info.max_value);
    OPENAXE_EXPECT(reverb.GetParam(i) == info.max_value);
  }
}

void TestProcessProducesFiniteReverbTail() {
  DragonflyPlateReverb reverb;
  reverb.Reset(48000.0);

  reverb.SetParam(0 /* dry_level */, 0.0f);
  reverb.SetParam(1 /* wet_level */, 100.0f);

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

void TestMonoInputProducesDecorrelatedStereo() {
  DragonflyPlateReverb reverb;
  reverb.Reset(48000.0);
  reverb.SetParam(0 /* dry_level */, 0.0f);
  reverb.SetParam(1 /* wet_level */, 100.0f);
  reverb.SetParam(3 /* width */, 100.0f);
  reverb.SetParam(4 /* predelay */, 0.0f);

  constexpr int kFrames = 16384;
  std::vector<float> in(kFrames, 0.0f);
  in[0] = 1.0f;
  std::vector<float> out_l(kFrames, 0.0f), out_r(kFrames, 0.0f);
  const float* input[2] = {in.data(), in.data()};
  float* output[2] = {out_l.data(), out_r.data()};
  reverb.Process(input, output, kFrames);

  const float corr = std::fabs(MeasureCorrelation(out_l, out_r, 512));
  OPENAXE_EXPECT(corr < 0.5f);
}

void TestHighCutAndEarlyDampAreDecoupled() {
  constexpr int kFrames = 24000;
  std::vector<float> in(kFrames, 0.0f);
  for (int i = 0; i < 4096; ++i) {
    in[static_cast<size_t>(i)] =
        0.5f * std::sin(6.2831853f * 6000.0f * static_cast<float>(i) / 48000.0f);
  }

  auto render = [&](float high_cut, float early_damp) {
    DragonflyPlateReverb reverb;
    reverb.Reset(48000.0);
    reverb.SetParam(0 /* dry_level */, 0.0f);
    reverb.SetParam(1 /* wet_level */, 100.0f);
    reverb.SetParam(4 /* predelay */, 0.0f);
    reverb.SetParam(5 /* decay */, 3.0f);
    reverb.SetParam(7 /* high_cut */, high_cut);
    reverb.SetParam(8 /* early_damp */, early_damp);
    std::vector<float> out_l(kFrames, 0.0f), out_r(kFrames, 0.0f);
    const float* input[2] = {in.data(), in.data()};
    float* output[2] = {out_l.data(), out_r.data()};
    reverb.Process(input, output, kFrames);
    return MeasureRms(out_l, out_r, 512);
  };

  // Even when early_damp is held low (2000 Hz), raising high_cut from 2000 Hz
  // to 16000 Hz must still change the output (previously min(hc, damp) made it a no-op).
  const float rms_low_hc = render(2000.0f, 2000.0f);
  const float rms_high_hc = render(16000.0f, 2000.0f);
  OPENAXE_EXPECT(rms_high_hc > rms_low_hc * 1.15f);
}

}  // namespace

int main() {
  TestParamCountAndInfo();
  TestGetSetEveryParam();
  TestProcessProducesFiniteReverbTail();
  TestMonoInputProducesDecorrelatedStereo();
  TestHighCutAndEarlyDampAreDecoupled();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
