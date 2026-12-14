// Real end-to-end test: constructs the 8-channel compact Hadamard FDN room
// reverb (issue #618), sweeps every exposed parameter, and verifies stereo
// decorrelation and RT60 energy normalization.
#include "openaxe/dsp/dragonfly_room_reverb.h"

#include <cmath>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::DragonflyRoomReverb;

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
  OPENAXE_EXPECT(DragonflyRoomReverb::ParamCount() == 17);
  const auto& dry = DragonflyRoomReverb::GetParamInfo(0);
  OPENAXE_EXPECT(std::string(dry.symbol) == "dry_level");
  const auto& low_cut = DragonflyRoomReverb::GetParamInfo(16);
  OPENAXE_EXPECT(std::string(low_cut.symbol) == "in_low_cut");
}

void TestGetSetEveryParam() {
  DragonflyRoomReverb reverb;
  for (int i = 0; i < DragonflyRoomReverb::ParamCount(); ++i) {
    const auto& info = DragonflyRoomReverb::GetParamInfo(i);
    reverb.SetParam(i, info.min_value);
    OPENAXE_EXPECT(reverb.GetParam(i) == info.min_value);
    reverb.SetParam(i, info.max_value);
    OPENAXE_EXPECT(reverb.GetParam(i) == info.max_value);
  }
}

void TestProcessProducesFiniteReverbTail() {
  DragonflyRoomReverb reverb;
  reverb.Reset(48000.0);

  reverb.SetParam(0 /* dry_level */, 0.0f);
  reverb.SetParam(1 /* early_level */, 100.0f);
  reverb.SetParam(3 /* late_level */, 100.0f);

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
  DragonflyRoomReverb reverb;
  reverb.Reset(48000.0);
  reverb.SetParam(0 /* dry_level */, 0.0f);
  reverb.SetParam(1 /* early_level */, 60.0f);
  reverb.SetParam(3 /* late_level */, 100.0f);
  reverb.SetParam(5 /* width */, 100.0f);
  reverb.SetParam(9 /* spin */, 0.0f);
  reverb.SetParam(10 /* wander */, 0.0f);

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
  for (int i = 0; i < kFrames; ++i) {
    in[static_cast<size_t>(i)] =
        0.25f * std::sin(6.2831853f * 440.0f * static_cast<float>(i) / 48000.0f) +
        0.25f * std::sin(6.2831853f * 1317.0f * static_cast<float>(i) / 48000.0f);
  }

  auto render_rms = [&](float decay_s) {
    DragonflyRoomReverb reverb;
    reverb.Reset(48000.0);
    reverb.SetParam(0 /* dry_level */, 0.0f);
    reverb.SetParam(1 /* early_level */, 0.0f);
    reverb.SetParam(3 /* late_level */, 100.0f);
    reverb.SetParam(7 /* decay */, decay_s);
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

}  // namespace

int main() {
  TestParamCountAndInfo();
  TestGetSetEveryParam();
  TestProcessProducesFiniteReverbTail();
  TestMonoInputProducesDecorrelatedStereoEvenAtZeroSpin();
  TestDecayEnergyNormalization();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
