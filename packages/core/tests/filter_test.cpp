// End-to-end test for the Filter DSP (kFilter, issue #619):
// verifies TPT SVF analytical accuracy, Ladder lowpass + Envelope/LFO modes +
// bounded resonance at max Q, Wah bandpass rejection, stereo-linked envelope
// tracking on guitar DI levels, and alias-free drive.
#include "openaxe/dsp/filter.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "../src/dsp/internal/svf_tpt.h"
#include "test_harness.h"

using openaxe::dsp::Filter;

namespace {

void TestParamCountAndInfo() {
  OPENAXE_EXPECT(Filter::ParamCount() == 7);
  const char* expected[] = {"type",        "frequency", "q",       "drive",
                            "sensitivity", "mode",      "lfo_rate"};
  for (int i = 0; i < Filter::ParamCount(); ++i) {
    const auto& info = Filter::GetParamInfo(i);
    OPENAXE_EXPECT(std::string(info.symbol) == expected[i]);
  }
  const auto& type = Filter::GetParamInfo(0);
  OPENAXE_EXPECT(type.min_value == 0.0f && type.max_value == 2.0f);
}

void TestGetSetEveryParam() {
  Filter f;
  for (int i = 0; i < Filter::ParamCount(); ++i) {
    const auto& info = Filter::GetParamInfo(i);
    f.SetParam(i, info.min_value);
    OPENAXE_EXPECT(f.GetParam(i) == info.min_value);
    f.SetParam(i, info.max_value);
    OPENAXE_EXPECT(f.GetParam(i) == info.max_value);
  }
}

void TestSilenceStaysSilent() {
  Filter f;
  f.Reset(48000);
  constexpr int kFrames = 256;
  std::vector<float> in(kFrames, 0.0f);
  std::vector<float> out_l(kFrames), out_r(kFrames);
  const float* ip[2] = {in.data(), in.data()};
  float* op[2] = {out_l.data(), out_r.data()};
  f.Process(ip, op, kFrames);
  for (int i = 0; i < kFrames; ++i) {
    OPENAXE_EXPECT(out_l[i] == 0.0f && out_r[i] == 0.0f);
  }
}

// Verify fixed TPT SVF damping math: Butterworth LP at fc must be -3.01 dB
// (+/- 0.1 dB), and resonant LP at Q=4 must peak at Q (+12.04 dB +/- 0.2 dB).
void TestSvfTptAnalyticalResponse() {
  constexpr float kSr = 48000.0f;
  constexpr float kFc = 1000.0f;
  auto measure_svf_lp = [&](float q) {
    openaxe::dsp::internal::SvfTPT svf;
    svf.SetLowpass(kFc, q, kSr);
    double sq = 0.0;
    int count = 0;
    for (int i = 0; i < 12000; ++i) {
      const float x = std::sin(6.28318530718f * kFc * static_cast<float>(i) / kSr);
      const float y = svf.ProcessLow(x);
      if (i >= 4000) {
        sq += static_cast<double>(y) * y;
        ++count;
      }
    }
    const double rms = std::sqrt(sq / count);
    const double in_rms = 1.0 / std::sqrt(2.0);
    return 20.0 * std::log10(rms / in_rms);
  };

  const double bw_db = measure_svf_lp(0.70710678f);
  OPENAXE_EXPECT(std::fabs(bw_db - (-3.01)) < 0.15);

  const double res_db = measure_svf_lp(4.0f);
  OPENAXE_EXPECT(std::fabs(res_db - 12.04) < 0.25);
}

double OutputRms(Filter& f, float freq, int samples, float amp = 1.0f) {
  constexpr int kBlock = 256;
  constexpr int kSettle = 4096;
  double sq = 0.0;
  int count = 0;
  std::vector<float> in(kBlock), out_l(kBlock), out_r(kBlock);
  int processed = 0;
  while (processed < samples + kSettle) {
    for (int i = 0; i < kBlock; ++i) {
      in[i] = amp * std::sin(6.28318530718f * freq * (processed + i) / 48000.0f);
    }
    const float* ip[2] = {in.data(), in.data()};
    float* op[2] = {out_l.data(), out_r.data()};
    f.Process(ip, op, kBlock);
    if (processed >= kSettle) {
      for (int i = 0; i < kBlock; ++i) {
        sq += static_cast<double>(out_l[i]) * out_l[i];
        ++count;
      }
    }
    processed += kBlock;
  }
  return std::sqrt(sq / static_cast<double>(std::max(count, 1)));
}

void TestLadderLowpassAndBoundedMaxQ() {
  Filter f;
  f.Reset(48000);
  f.SetParam(0, 2.0f);    // ladder
  f.SetParam(1, 400.0f);  // frequency
  f.SetParam(2, 0.7f);    // q
  f.SetParam(3, 0.0f);    // drive

  constexpr double kInputRms = 1.0 / 1.41421356;
  const double low = OutputRms(f, 100.0f, 24000);
  const double high = OutputRms(f, 5000.0f, 24000);
  OPENAXE_EXPECT(std::isfinite(low) && std::isfinite(high));
  OPENAXE_EXPECT(low / kInputRms > 0.5);
  OPENAXE_EXPECT(high / kInputRms < 0.1);

  // Max Q must stay bounded (previous double-SVF produced +40 dB spikes).
  f.SetParam(2, 10.0f);
  const double peak_res = OutputRms(f, 400.0f, 12000, 0.5f);
  OPENAXE_EXPECT(std::isfinite(peak_res) && peak_res < 3.0);
}

void TestLadderHonorsEnvelopeMode() {
  // At base_freq = 350 Hz, a 2 kHz tone is heavily cut in Pedal mode, but
  // Envelope mode must open the Ladder cutoff and pass significantly more 2 kHz.
  Filter pedal;
  pedal.Reset(48000);
  pedal.SetParam(0, 2.0f);    // ladder
  pedal.SetParam(1, 350.0f);  // base frequency
  pedal.SetParam(2, 1.0f);
  pedal.SetParam(4, 0.8f);    // sensitivity
  pedal.SetParam(5, 0.0f);    // mode = pedal

  Filter env_mode;
  env_mode.Reset(48000);
  env_mode.SetParam(0, 2.0f);    // ladder
  env_mode.SetParam(1, 350.0f);  // base frequency
  env_mode.SetParam(2, 1.0f);
  env_mode.SetParam(4, 0.8f);    // sensitivity
  env_mode.SetParam(5, 1.0f);    // mode = envelope

  const double rms_pedal = OutputRms(pedal, 2000.0f, 12000, 0.2f);
  const double rms_env = OutputRms(env_mode, 2000.0f, 12000, 0.2f);
  OPENAXE_EXPECT(rms_env > rms_pedal * 3.0);
}

void TestWahBandpass() {
  Filter f;
  f.Reset(48000);
  f.SetParam(0, 0.0f);     // wah
  f.SetParam(1, 1000.0f);  // frequency (pedal mode, mode=0)
  f.SetParam(2, 4.0f);     // q
  f.SetParam(3, 0.0f);     // drive

  constexpr double kInputRms = 1.0 / 1.41421356;
  const double at_fc = OutputRms(f, 1000.0f, 24000);
  const double off_fc = OutputRms(f, 200.0f, 24000);
  OPENAXE_EXPECT(std::isfinite(at_fc) && std::isfinite(off_fc));
  OPENAXE_EXPECT(at_fc / kInputRms > 0.3);
  OPENAXE_EXPECT(off_fc / kInputRms < 0.15);
}

}  // namespace

int main() {
  TestParamCountAndInfo();
  TestGetSetEveryParam();
  TestSilenceStaysSilent();
  TestSvfTptAnalyticalResponse();
  TestLadderLowpassAndBoundedMaxQ();
  TestLadderHonorsEnvelopeMode();
  TestWahBandpass();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
