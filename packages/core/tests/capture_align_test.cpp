#include "openaxe/dsp/capture_align.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

#include "openaxe/api.h"
#include "test_harness.h"

using openaxe::dsp::AnalyzeCapturePair;
using openaxe::dsp::ApplyCaptureAlignment;
using openaxe::dsp::ComputeEsr;
using openaxe::dsp::GenerateReferenceSweep;

namespace {

std::vector<float> ApplyNonlinearAmp(const std::vector<float>& input, float gain,
                                     bool invert = false) {
  std::vector<float> out(input.size(), 0.0f);
  const float sign = invert ? -1.0f : 1.0f;
  for (size_t i = 0; i < input.size(); ++i) {
    out[i] = sign * 0.72f * std::tanh(gain * input[i]);
  }
  return out;
}

std::vector<float> ShiftSignal(const std::vector<float>& signal, int32_t delay_samples) {
  std::vector<float> shifted(signal.size(), 0.0f);
  for (size_t i = 0; i < signal.size(); ++i) {
    const int64_t src = static_cast<int64_t>(i) - static_cast<int64_t>(delay_samples);
    if (src >= 0 && src < static_cast<int64_t>(signal.size())) {
      shifted[i] = signal[static_cast<size_t>(src)];
    }
  }
  return shifted;
}

void TestDelayRecoveryAndPolarity() {
  constexpr double kRate = 48000.0;
  const auto ref = GenerateReferenceSweep(kRate, 2.0);
  OPENAXE_EXPECT(ref.size() == 96000);

  // Positive lag (+137 samples) with nonlinear waveshaper.
  const auto wet_pos = ShiftSignal(ApplyNonlinearAmp(ref, 2.5f), 137);
  const auto a_pos = AnalyzeCapturePair(ref.data(), static_cast<int32_t>(ref.size()),
                                        wet_pos.data(), static_cast<int32_t>(wet_pos.size()),
                                        kRate);
  OPENAXE_EXPECT(a_pos.valid);
  OPENAXE_EXPECT(a_pos.delay_samples == 137);
  OPENAXE_EXPECT(!a_pos.polarity_inverted);
  OPENAXE_EXPECT(a_pos.peak_correlation > 0.7f);
  OPENAXE_EXPECT(a_pos.aligned_length == static_cast<int32_t>(ref.size()) - 137);
  OPENAXE_EXPECT(std::fabs(a_pos.delay_ms - (137.0f * 1000.0f / 48000.0f)) < 0.02f);

  // Negative lag (-42 samples) + inverted polarity.
  const auto wet_neg = ShiftSignal(ApplyNonlinearAmp(ref, 2.0f, true), -42);
  const auto a_neg = AnalyzeCapturePair(ref.data(), static_cast<int32_t>(ref.size()),
                                        wet_neg.data(), static_cast<int32_t>(wet_neg.size()),
                                        kRate);
  OPENAXE_EXPECT(a_neg.valid);
  OPENAXE_EXPECT(a_neg.delay_samples == -42);
  OPENAXE_EXPECT(a_neg.polarity_inverted);
  OPENAXE_EXPECT(a_neg.aligned_length == static_cast<int32_t>(ref.size()) - 42);

  // Applying alignment + polarity flip yields positive match.
  std::vector<float> aligned_in;
  std::vector<float> aligned_out;
  ApplyCaptureAlignment(ref.data(), static_cast<int32_t>(ref.size()),
                        wet_neg.data(), static_cast<int32_t>(wet_neg.size()),
                        a_neg.delay_samples, a_neg.polarity_inverted,
                        aligned_in, aligned_out);
  OPENAXE_EXPECT(static_cast<int32_t>(aligned_in.size()) == a_neg.aligned_length);
  const auto post = AnalyzeCapturePair(aligned_in.data(), static_cast<int32_t>(aligned_in.size()),
                                       aligned_out.data(), static_cast<int32_t>(aligned_out.size()),
                                       kRate);
  OPENAXE_EXPECT(post.delay_samples == 0);
  OPENAXE_EXPECT(!post.polarity_inverted);
}

void TestClockDriftDetection() {
  constexpr double kRate = 48000.0;
  const auto ref = GenerateReferenceSweep(kRate, 4.0);
  // Resample slightly (1.00004x) so tail drifts by ~7.7 samples relative to head.
  std::vector<float> drifted(ref.size(), 0.0f);
  for (size_t i = 0; i < ref.size(); ++i) {
    const double pos = static_cast<double>(i) * 0.99995 - 50.0;
    if (pos >= 0.0 && pos + 1.0 < static_cast<double>(ref.size())) {
      const size_t i0 = static_cast<size_t>(pos);
      const float frac = static_cast<float>(pos - static_cast<double>(i0));
      drifted[i] = ref[i0] * (1.0f - frac) + ref[i0 + 1] * frac;
    }
  }
  const auto a = AnalyzeCapturePair(ref.data(), static_cast<int32_t>(ref.size()),
                                    drifted.data(), static_cast<int32_t>(drifted.size()),
                                    kRate);
  OPENAXE_EXPECT(a.valid);
  OPENAXE_EXPECT(std::abs(a.clock_drift_samples) >= 4);
}

void TestDiagnosticsAndEsr() {
  constexpr double kRate = 48000.0;
  const auto ref = GenerateReferenceSweep(kRate, 1.5);
  auto wet = ref;
  // Inject 3 clipped samples and confirm detection.
  wet[100] = 1.0f;
  wet[101] = -1.0f;
  wet[102] = 0.9995f;

  const auto a = AnalyzeCapturePair(ref.data(), static_cast<int32_t>(ref.size()),
                                    wet.data(), static_cast<int32_t>(wet.size()),
                                    kRate);
  OPENAXE_EXPECT(a.valid);
  OPENAXE_EXPECT(a.input_clipped_samples == 0);
  OPENAXE_EXPECT(a.output_clipped_samples == 3);
  OPENAXE_EXPECT(a.output_peak_db >= -0.02f);
  OPENAXE_EXPECT(a.snr_db > 15.0f);
  OPENAXE_EXPECT(a.loudness_db > -45.0f && a.loudness_db < 0.0f);

  OPENAXE_EXPECT(ComputeEsr(ref.data(), ref.data(), static_cast<int32_t>(ref.size())) < 1e-7f);
  std::vector<float> zeros(ref.size(), 0.0f);
  const float zero_esr = ComputeEsr(ref.data(), zeros.data(), static_cast<int32_t>(ref.size()));
  OPENAXE_EXPECT(std::fabs(zero_esr - 1.0f) < 1e-3f);
}

void TestProbeTone() {
  constexpr double kRate = 48000.0;
  const int32_t needed = openaxe_capture_generate_probe(kRate, 0.7f, nullptr, 0);
  OPENAXE_EXPECT(needed == 33600);
  std::vector<float> p(static_cast<size_t>(needed));
  OPENAXE_EXPECT(openaxe_capture_generate_probe(kRate, 0.7f, p.data(), needed) == needed);
  float peak = 0.0f;
  for (float v : p) peak = std::max(peak, std::fabs(v));
  OPENAXE_EXPECT(std::fabs(peak - 0.9f) < 1e-4f);
  // 50 ms lead and 200 ms tail are silent.
  for (int i = 0; i < 2400; ++i) OPENAXE_EXPECT(p[static_cast<size_t>(i)] == 0.0f);
  for (size_t i = p.size() - 9600; i < p.size(); ++i) OPENAXE_EXPECT(p[i] == 0.0f);
  OPENAXE_EXPECT(openaxe::dsp::GenerateProbeTone(0.0, 1.0).empty());
}

void TestCAbi() {
  constexpr double kRate = 48000.0;
  const int32_t needed = openaxe_capture_generate_reference(kRate, 2.0f, nullptr, 0);
  OPENAXE_EXPECT(needed == 96000);
  std::vector<float> buf(static_cast<size_t>(needed));
  const int32_t written = openaxe_capture_generate_reference(kRate, 2.0f, buf.data(), needed);
  OPENAXE_EXPECT(written == needed);

  const auto wet = ShiftSignal(buf, 85);
  OpenAxeCaptureAnalysis c_res{};
  const int32_t ok = openaxe_capture_analyze(
      buf.data(), needed, wet.data(), needed, kRate, 0, &c_res);
  OPENAXE_EXPECT(ok == 1);
  OPENAXE_EXPECT(c_res.valid == 1);
  OPENAXE_EXPECT(c_res.delay_samples == 85);
  OPENAXE_EXPECT(c_res.polarity_inverted == 0);

  const float esr = openaxe_capture_compute_esr(buf.data(), buf.data(), needed);
  OPENAXE_EXPECT(esr < 1e-7f);
}

}  // namespace

int main() {
  TestDelayRecoveryAndPolarity();
  TestClockDriftDetection();
  TestDiagnosticsAndEsr();
  TestProbeTone();
  TestCAbi();
  return ::openaxe::test::g_failures == 0 ? 0 : 1;
}
