// End-to-end test for the native Chorus (kChorus, issue #622). These tests pin
// the contract the engine depends on: the 5-DSP-param surface, wet-only output
// (the engine owns the dry/wet mix), unity tap level, and the mono/stereo
// behaviour of the `stereo` toggle.
#include "openaxe/dsp/chorus.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::Chorus;

namespace {

constexpr double kSr = 48000.0;
constexpr int kFrames = 512;

void TestParamCountAndInfo() {
  OPENAXE_EXPECT(Chorus::ParamCount() == 5);
  const auto& rate = Chorus::GetParamInfo(0);
  OPENAXE_EXPECT(std::string(rate.symbol) == "rate");
  const auto& depth = Chorus::GetParamInfo(1);
  OPENAXE_EXPECT(std::string(depth.symbol) == "depth");
  OPENAXE_EXPECT(depth.unit != nullptr && std::string(depth.unit) == "ms");
  const auto& delay = Chorus::GetParamInfo(2);
  OPENAXE_EXPECT(std::string(delay.symbol) == "delay");
  const auto& feedback = Chorus::GetParamInfo(3);
  OPENAXE_EXPECT(std::string(feedback.symbol) == "feedback");
  const auto& stereo = Chorus::GetParamInfo(4);
  OPENAXE_EXPECT(std::string(stereo.symbol) == "stereo");
}

void TestGetSetEveryParam() {
  Chorus chorus;
  for (int i = 0; i < Chorus::ParamCount(); ++i) {
    const auto& info = Chorus::GetParamInfo(i);
    chorus.SetParam(i, info.min_value);
    OPENAXE_EXPECT(chorus.GetParam(i) == info.min_value);
    chorus.SetParam(i, info.max_value);
    OPENAXE_EXPECT(chorus.GetParam(i) == info.max_value);
  }
}

// Processes `frames` of input through a fresh chorus configured with the
// given params; returns the left and right output buffers.
void RunChorus(Chorus& chorus, const std::vector<float>& in_l,
               const std::vector<float>& in_r, std::vector<float>& out_l,
               std::vector<float>& out_r) {
  const int frames = static_cast<int>(in_l.size());
  out_l.assign(static_cast<size_t>(frames), 0.0f);
  out_r.assign(static_cast<size_t>(frames), 0.0f);
  const float* in_ptrs[2] = {in_l.data(), in_r.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};
  chorus.Process(in_ptrs, out_ptrs, frames);
}

// The chorus must be wet-only: it must not leak the dry input through, or the
// engine's own `mix` knob (which blends dry + wet post-DSP) would double the
// dry. Discriminator: a unit impulse at sample 0 must NOT appear in the output
// until the delay line has delivered its tap (~delay_ms later), and that tap
// must come back at roughly unity level.
void TestWetOnlyAndUnityTap() {
  Chorus chorus;
  chorus.Reset(kSr);
  chorus.SetParam(0 /* rate */, 0.2f);
  chorus.SetParam(1 /* depth */, 2.0f);
  chorus.SetParam(2 /* delay */, 10.0f);
  chorus.SetParam(3 /* feedback */, 0.0f);
  chorus.SetParam(4 /* stereo */, 0.0f);  // mono: both channels identical

  std::vector<float> in(static_cast<size_t>(kFrames), 0.0f);
  in[0] = 1.0f;
  std::vector<float> out_l, out_r;
  RunChorus(chorus, in, in, out_l, out_r);

  // No dry passthrough: sample 0 (where the impulse landed) must be silent,
  // and nothing may arrive before the delay line can have delivered its tap.
  // With depth 2 ms the tap never reads earlier than delay - depth = 8 ms =
  // 384 samples, and the LFO starts at zero so the first reads sit near the
  // full 10 ms.
  OPENAXE_EXPECT(out_l[0] == 0.0f);
  for (int i = 1; i < 300; ++i) {
    OPENAXE_EXPECT(out_l[static_cast<size_t>(i)] == 0.0f);
  }

  // The tap must arrive near the configured 10 ms delay (480 samples) and at
  // unity level. The interpolated read smears a single-sample impulse across
  // several samples, so the peak is not the right probe; interpolation
  // preserves the signal's sum, so the summed wet output is 1.0 at unity gain.
  float peak = 0.0f;
  int peak_at = 0;
  double sum = 0.0;
  for (int i = 0; i < kFrames; ++i) {
    sum += out_l[static_cast<size_t>(i)];
    if (out_l[static_cast<size_t>(i)] > peak) {
      peak = out_l[static_cast<size_t>(i)];
      peak_at = i;
    }
  }
  OPENAXE_EXPECT(std::isfinite(peak));
  OPENAXE_EXPECT(sum > 0.9 && sum < 1.1);
  OPENAXE_EXPECT(peak > 0.0f && peak < 1.05f);
  OPENAXE_EXPECT(peak_at > 400 && peak_at < 560);
}

// `stereo` off must collapse to a mono chorus: both channels run identical
// taps on identical inputs, so their outputs are bit-identical. `stereo` on
// offsets the right channel's LFO, so the two channels differ.
void TestStereoToggle() {
  constexpr int kLong = 4096;
  // Common rig for both halves of this test.
  std::vector<float> in(static_cast<size_t>(kLong), 0.0f);
  for (int i = 0; i < kLong; ++i) {
    in[static_cast<size_t>(i)] =
        0.5f * static_cast<float>(std::sin(6.283185307 * 220.0 * i / kSr));
  }
  std::vector<float> out_l, out_r;

  Chorus mono;
  mono.Reset(kSr);
  mono.SetParam(0 /* rate */, 4.0f);
  mono.SetParam(1 /* depth */, 3.0f);
  mono.SetParam(2 /* delay */, 12.0f);
  mono.SetParam(3 /* feedback */, 0.3f);
  mono.SetParam(4 /* stereo */, 0.0f);
  RunChorus(mono, in, in, out_l, out_r);
  OPENAXE_EXPECT(out_l == out_r);

  Chorus wide;
  wide.Reset(kSr);
  wide.SetParam(0 /* rate */, 4.0f);
  wide.SetParam(1 /* depth */, 3.0f);
  wide.SetParam(2 /* delay */, 12.0f);
  wide.SetParam(3 /* feedback */, 0.3f);
  wide.SetParam(4 /* stereo */, 1.0f);
  RunChorus(wide, in, in, out_l, out_r);
  float max_diff = 0.0f;
  for (int i = 0; i < kLong; ++i) {
    max_diff = std::max(max_diff, std::fabs(out_l[static_cast<size_t>(i)] -
                                            out_r[static_cast<size_t>(i)]));
  }
  OPENAXE_EXPECT(max_diff > 0.005f);
}

// Smoke: a longer render across the full param ranges must stay finite and
// bounded (no runaway feedback, no NaNs), and must actually produce sound.
void TestSmokeFullRange() {
  Chorus chorus;
  chorus.Reset(kSr);
  for (float rate : {0.1f, 0.5f, 2.0f, 10.0f}) {
    for (float depth : {0.2f, 5.0f, 10.0f}) {
      for (float delay : {5.0f, 20.0f, 30.0f}) {
        for (float feedback : {0.0f, 0.5f}) {
          chorus.SetParam(0, rate);
          chorus.SetParam(1, depth);
          chorus.SetParam(2, delay);
          chorus.SetParam(3, feedback);
          chorus.SetParam(4, 1.0f);
          std::vector<float> in(static_cast<size_t>(kFrames), 0.0f);
          for (int i = 0; i < kFrames; ++i) {
            in[static_cast<size_t>(i)] = 0.5f * std::sin(static_cast<float>(i) * 0.1f);
          }
          std::vector<float> out_l, out_r;
          RunChorus(chorus, in, in, out_l, out_r);
          float max_abs = 0.0f;
          for (int i = 0; i < kFrames; ++i) {
            OPENAXE_EXPECT(std::isfinite(out_l[static_cast<size_t>(i)]));
            OPENAXE_EXPECT(std::isfinite(out_r[static_cast<size_t>(i)]));
            max_abs = std::max(max_abs, std::fabs(out_l[static_cast<size_t>(i)]));
          }
          // Feedback 0.5 into a delay line cannot grow unboundedly, but guard
          // against any sign/clamp regression blowing the level out.
          OPENAXE_EXPECT(max_abs < 4.0f);
        }
      }
    }
  }
}

// Reset must be repeatable and keep every param - a chorus used on a
// rig whose sample rate changed must not silently revert to defaults.
void TestResetReappliesParams() {
  Chorus chorus;
  chorus.Reset(44100.0);
  chorus.SetParam(0, 0.8f);
  chorus.SetParam(1, 4.0f);
  chorus.SetParam(2, 15.0f);
  chorus.SetParam(3, 0.25f);
  chorus.SetParam(4, 0.0f);
  chorus.Reset(96000.0);
  OPENAXE_EXPECT(chorus.GetParam(0) == 0.8f);
  OPENAXE_EXPECT(chorus.GetParam(1) == 4.0f);
  OPENAXE_EXPECT(chorus.GetParam(2) == 15.0f);
  OPENAXE_EXPECT(chorus.GetParam(3) == 0.25f);
  OPENAXE_EXPECT(chorus.GetParam(4) == 0.0f);

  // And a second Reset at the original rate stays deterministic.
  chorus.Reset(48000.0);
  OPENAXE_EXPECT(chorus.GetParam(2) == 15.0f);
}

// Issue #622: at the default slow rate (0.2 Hz) with stereo on, L and R must
// produce immediate stereo width within the first 85 ms (previously took ~10 min).
void TestImmediateStereoAtDefaultSlowRate() {
  constexpr int kLong = 4096;
  std::vector<float> in(static_cast<size_t>(kLong), 0.0f);
  for (int i = 0; i < kLong; ++i) {
    in[static_cast<size_t>(i)] =
        0.5f * static_cast<float>(std::sin(6.283185307 * 440.0 * i / kSr));
  }
  Chorus chorus;
  chorus.Reset(kSr);
  chorus.SetParam(0 /* rate */, 0.2f);
  chorus.SetParam(1 /* depth */, 2.0f);
  chorus.SetParam(2 /* delay */, 10.0f);
  chorus.SetParam(3 /* feedback */, 0.15f);
  chorus.SetParam(4 /* stereo */, 1.0f);

  std::vector<float> out_l, out_r;
  RunChorus(chorus, in, in, out_l, out_r);
  float max_diff = 0.0f;
  for (int i = 1024; i < kLong; ++i) {
    max_diff = std::max(max_diff, std::fabs(out_l[static_cast<size_t>(i)] -
                                            out_r[static_cast<size_t>(i)]));
  }
  OPENAXE_EXPECT(max_diff > 0.1f);
}

// Issue #622: 96 kHz at max delay (30 ms) + max depth (10 ms) must work cleanly
// without overflowing a 2400-sample buffer cap.
void TestHighSampleRate96kHzMaxDelay() {
  Chorus chorus;
  chorus.Reset(96000.0);
  chorus.SetParam(0, 0.5f);
  chorus.SetParam(1, 10.0f);
  chorus.SetParam(2, 30.0f);
  chorus.SetParam(3, 0.0f);
  chorus.SetParam(4, 0.0f);

  constexpr int kN = 4096;
  std::vector<float> in(static_cast<size_t>(kN), 0.0f);
  in[0] = 1.0f;
  std::vector<float> out_l, out_r;
  RunChorus(chorus, in, in, out_l, out_r);
  // Impulse at 30 ms * 96 kHz = 2880 samples (must not wrap earlier than 2000).
  for (int i = 0; i < 1800; ++i) {
    OPENAXE_EXPECT(out_l[static_cast<size_t>(i)] == 0.0f);
  }
  float peak = 0.0f;
  for (int i = 1800; i < kN; ++i) peak = std::max(peak, std::fabs(out_l[static_cast<size_t>(i)]));
  OPENAXE_EXPECT(std::isfinite(peak) && peak > 0.5f);
}

// The stereo image must hold its width: an L/R rate spread would walk the LFO
// offset through zero and collapse the image to mono every few seconds. Compares
// side/mid energy over whole LFO cycles across 20 s.
void TestStereoWidthHoldsOverTime() {
  constexpr int kCycle = 12000;  // one 4 Hz LFO cycle at 48 kHz
  Chorus chorus;
  chorus.Reset(kSr);
  chorus.SetParam(0 /* rate */, 4.0f);
  chorus.SetParam(1 /* depth */, 2.0f);
  chorus.SetParam(2 /* delay */, 10.0f);
  chorus.SetParam(3 /* feedback */, 0.0f);
  chorus.SetParam(4 /* stereo */, 1.0f);

  std::vector<float> in(static_cast<size_t>(kCycle)), out_l, out_r;
  // 440 Hz completes whole periods in kCycle samples, so the block repeats.
  for (int i = 0; i < kCycle; ++i) {
    in[static_cast<size_t>(i)] =
        0.5f * static_cast<float>(std::sin(6.283185307179586 * 440.0 * i / kSr));
  }
  double first = 0.0;
  for (int cycle = 0; cycle < 80; ++cycle) {
    RunChorus(chorus, in, in, out_l, out_r);
    double side = 0.0, mid = 0.0;
    for (size_t i = 0; i < out_l.size(); ++i) {
      side += std::pow(out_l[i] - out_r[i], 2.0);
      mid += std::pow(out_l[i] + out_r[i], 2.0);
    }
    const double width = std::sqrt(side / mid);
    if (cycle == 1) first = width;  // cycle 0 includes the delay filling up
    if (cycle > 1) OPENAXE_EXPECT(std::fabs(width - first) < 0.05 * first);
  }
  OPENAXE_EXPECT(first > 0.3);
}

// Toggling `stereo` mid-signal must not click: no sample-to-sample step may
// stand out from the sine's own slope, and the change must still take effect.
void TestStereoToggleDoesNotClick() {
  constexpr int kBlock = 128;
  for (float from : {0.0f, 1.0f}) {
    Chorus chorus;
    chorus.Reset(kSr);
    chorus.SetParam(0 /* rate */, 0.2f);
    chorus.SetParam(1 /* depth */, 3.0f);
    chorus.SetParam(2 /* delay */, 10.0f);
    chorus.SetParam(3 /* feedback */, 0.0f);
    chorus.SetParam(4 /* stereo */, from);

    std::vector<float> in(static_cast<size_t>(kBlock)), out_l, out_r;
    float prev = 0.0f, max_step = 0.0f, tail_diff = 0.0f;
    int n = 0;
    for (int block = 0; block < 200; ++block) {
      if (block == 100) chorus.SetParam(4, 1.0f - from);
      for (float& x : in) {
        x = 0.5f * static_cast<float>(std::sin(6.283185307179586 * 220.0 * n++ / kSr));
      }
      RunChorus(chorus, in, in, out_l, out_r);
      for (size_t i = 0; i < out_r.size(); ++i) {
        if (block > 10) max_step = std::max(max_step, std::fabs(out_r[i] - prev));
        prev = out_r[i];
        if (block > 150) tail_diff = std::max(tail_diff, std::fabs(out_l[i] - out_r[i]));
      }
    }
    OPENAXE_EXPECT(max_step < 0.03f);
    OPENAXE_EXPECT(from == 1.0f ? tail_diff < 1e-5f : tail_diff > 0.1f);
  }
}

}  // namespace

int main() {
  TestParamCountAndInfo();
  TestGetSetEveryParam();
  TestWetOnlyAndUnityTap();
  TestStereoToggle();
  TestSmokeFullRange();
  TestResetReappliesParams();
  TestImmediateStereoAtDefaultSlowRate();
  TestHighSampleRate96kHzMaxDelay();
  TestStereoWidthHoldsOverTime();
  TestStereoToggleDoesNotClick();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}