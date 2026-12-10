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

// A filtering "amp" with a fixed delay and no drift: the head of the sweep
// is broadband bursts + chirp, the tail low plucks, so a filter's phase
// delay differs between them. Drift must still read ~0 (the demo pair
// used to report -6 here).
void TestNoFalseDriftThroughFilteringAmp() {
  constexpr double kRate = 48000.0;
  const auto ref = GenerateReferenceSweep(kRate, 18.0);
  std::vector<float> wet(ref.size(), 0.0f);
  double lp = 0.0, hp_in = 0.0, hp_out = 0.0;
  for (size_t i = 0; i < ref.size(); ++i) {
    const double x = ref[i];
    const double hp = 0.995 * (hp_out + x - hp_in);
    hp_in = x;
    hp_out = hp;
    const double driven = 0.68 * std::tanh(2.4 * hp + 0.08) - 0.68 * std::tanh(0.08);
    lp = 0.72 * lp + 0.28 * driven;
    wet[i] = static_cast<float>(lp);
  }
  const auto out = ShiftSignal(wet, 96);
  const auto a = AnalyzeCapturePair(ref.data(), static_cast<int32_t>(ref.size()), out.data(),
                                    static_cast<int32_t>(out.size()), kRate);
  OPENAXE_EXPECT(a.valid);
  OPENAXE_EXPECT(a.delay_samples >= 96 && a.delay_samples <= 98);
  OPENAXE_EXPECT(std::abs(a.clock_drift_samples) <= 1);
  OPENAXE_EXPECT(a.end_delay_samples == a.delay_samples + a.clock_drift_samples);
}

// A take recorded for exactly the sweep's length, through 0.45 s of latency:
// the end bursts must still be in the recording so drift is measured on them.
void TestEndBurstsSurviveLongLatency() {
  constexpr double kRate = 48000.0;
  const auto ref = GenerateReferenceSweep(kRate, 6.0);
  const int32_t lag = static_cast<int32_t>(0.45 * kRate);
  const auto out = ShiftSignal(ref, lag);  // same length: the tail is cut off
  const int32_t n = static_cast<int32_t>(ref.size());
  const auto a = AnalyzeCapturePair(ref.data(), n, out.data(), n, kRate);
  OPENAXE_EXPECT(a.delay_samples == lag);
  OPENAXE_EXPECT(a.clock_drift_samples == 0);
  // Measured between the burst trains (the span is most of the sweep).
  OPENAXE_EXPECT(a.drift_span_samples > n / 2);
  int32_t last_content = 0;
  for (int32_t i = 0; i < n; ++i) {
    if (ref[static_cast<size_t>(i)] != 0.0f) last_content = i;
  }
  OPENAXE_EXPECT(last_content + lag < n);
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
  OPENAXE_EXPECT(c_res.reference_detected == 1);

  const float esr = openaxe_capture_compute_esr(buf.data(), buf.data(), needed);
  OPENAXE_EXPECT(esr < 1e-7f);
}

// A song-like DI through heavy distortion plus a long, dense "cab", with no
// drift: the correlation is low, so the tail check must not report drift,
// and the input is not our reference.
void TestNoDriftClaimOnLowCorrelationSong() {
  constexpr double kRate = 48000.0;
  const int32_t n = static_cast<int32_t>(kRate * 20.0);
  std::vector<float> di(static_cast<size_t>(n), 0.0f);
  uint32_t seed = 12345u;
  double env = 0.0;
  for (int32_t i = 0; i < n; ++i) {
    if (i % 12000 == 0) env = 1.0;  // a new pick attack every 0.25 s
    env *= 0.99985;
    seed = seed * 1664525u + 1013904223u;
    const double noise = (static_cast<double>(seed >> 8) / 16777216.0) - 0.5;
    const double tone = std::sin(2.0 * 3.141592653589793 * (82.4 * (1 + (i / 48000) % 5)) * i / kRate);
    di[static_cast<size_t>(i)] = static_cast<float>(0.15 * env * (tone + 0.3 * noise));
  }
  std::vector<float> dist(di.size());
  for (size_t i = 0; i < di.size(); ++i) dist[i] = std::tanh(40.0f * di[i]);
  // Dense pseudo-random decaying IR, 30 ms long.
  std::vector<float> ir(1440);
  for (size_t k = 0; k < ir.size(); ++k) {
    seed = seed * 1664525u + 1013904223u;
    ir[k] = static_cast<float>(((seed >> 8) / 16777216.0 - 0.5) * std::exp(-double(k) / 300.0));
  }
  std::vector<float> wet(di.size(), 0.0f);
  for (size_t i = 0; i < wet.size(); ++i) {
    double acc = 0.0;
    for (size_t k = 0; k < ir.size() && k <= i; ++k) acc += ir[k] * dist[i - k];
    wet[i] = static_cast<float>(0.1 * acc);
  }
  const auto a = AnalyzeCapturePair(di.data(), n, wet.data(), n, kRate);
  OPENAXE_EXPECT(a.valid);
  OPENAXE_EXPECT(a.peak_correlation < 0.9f);
  OPENAXE_EXPECT(a.reference_detected == 0);
  OPENAXE_EXPECT(a.clock_drift_samples == 0);
  OPENAXE_EXPECT(a.drift_span_samples == 0);
}

}  // namespace

int main() {
  TestNoDriftClaimOnLowCorrelationSong();
  TestDelayRecoveryAndPolarity();
  TestClockDriftDetection();
  TestNoFalseDriftThroughFilteringAmp();
  TestEndBurstsSurviveLongLatency();
  TestDiagnosticsAndEsr();
  TestProbeTone();
  TestCAbi();
  return ::openaxe::test::g_failures == 0 ? 0 : 1;
}
