// End-to-end test for the Filter DSP (kFilter, issue #619):
// verifies TPT SVF analytical accuracy, Ladder lowpass + Envelope/LFO modes +
// bounded resonance at max Q, Wah bandpass rejection, envelope tracking over
// guitar DI levels, sensitivity 0 as "no modulation", drive level and aliasing,
// level over Q, click-free type switching, and recovery from a NaN.
#include "openaxe/dsp/filter.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <limits>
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
  // Relative to the peak: the wah keeps a low body under it on purpose.
  OPENAXE_EXPECT(at_fc / off_fc > 8.0);
}

// Cutoff the modulation settles at for a steady 100 Hz tone, read from how much
// of a tiny 12 kHz tone the Ladder lets through: more means further open.
double OpennessAt(float amp, float sensitivity, int mode) {
  constexpr int kTotal = 48000;
  constexpr int kSettle = 24000;
  constexpr float kProbeHz = 12000.0f;
  Filter f;
  f.Reset(48000);
  f.SetParam(0, 2.0f);
  f.SetParam(1, 800.0f);
  f.SetParam(2, 0.5f);
  f.SetParam(4, sensitivity);
  f.SetParam(5, static_cast<float>(mode));
  std::vector<float> in(kTotal), l(kTotal), r(kTotal);
  for (int i = 0; i < kTotal; ++i) {
    in[i] = amp * std::sin(6.28318530718f * 100.0f * static_cast<float>(i % 480) / 48000.0f) +
            1e-3f * std::sin(6.28318530718f * kProbeHz * static_cast<float>(i % 480) / 48000.0f);
  }
  const float* ip[2] = {in.data(), in.data()};
  float* op[2] = {l.data(), r.data()};
  f.Process(ip, op, kTotal);
  double re = 0.0, im = 0.0;
  for (int i = kSettle; i < kTotal; ++i) {
    const double a = 6.283185307179586 * kProbeHz * (i % 480) / 48000.0;
    re += l[i] * std::cos(a);
    im += l[i] * std::sin(a);
  }
  return 20.0 * std::log10(std::sqrt(re * re + im * im) * 2.0 / (kTotal - kSettle) / 1e-3 + 1e-12);
}

// Picking dynamics must keep moving the filter from -30 dBFS to 0 dBFS at the
// default sensitivity, rather than pinning it open partway up.
void TestEnvelopeTracksGuitarLevels() {
  const float levels[] = {0.03f, 0.1f, 0.25f, 0.5f, 1.0f};
  double previous = OpennessAt(0.0f, 0.5f, 1);
  for (const float level : levels) {
    const double open = OpennessAt(level, 0.5f, 1);
    if (open < previous + 3.0) {
      std::fprintf(stderr, "  level %.2f: %.1f dB, previous %.1f dB\n", level, open, previous);
    }
    OPENAXE_EXPECT(open > previous + 3.0);
    previous = open;
  }
}

// Sensitivity 0 is the pedal position, bit for bit, whatever the modulation.
void TestZeroSensitivityIsNoModulation() {
  constexpr int kFrames = 24000;
  std::vector<float> in(kFrames);
  for (int i = 0; i < kFrames; ++i) in[i] = 0.5f * std::sin(0.05f * static_cast<float>(i));
  const float* ip[2] = {in.data(), in.data()};
  const auto run = [&](int type, int mode) {
    Filter f;
    f.Reset(48000);
    f.SetParam(0, static_cast<float>(type));
    f.SetParam(4, 0.0f);
    f.SetParam(5, static_cast<float>(mode));
    std::vector<float> l(kFrames), r(kFrames);
    float* op[2] = {l.data(), r.data()};
    f.Process(ip, op, kFrames);
    return l;
  };
  for (int type = 0; type < 3; ++type) {
    const std::vector<float> pedal = run(type, 0);
    OPENAXE_EXPECT(run(type, 1) == pedal);
    OPENAXE_EXPECT(run(type, 2) == pedal);
  }
}

// Drive holds the level of ordinary playing, and a full-scale signal is
// compressed by it rather than dropped out of the mix.
void TestDriveKeepsLevel() {
  const auto change_db = [](float amp, float drive) {
    Filter clean, driven;
    for (Filter* f : {&clean, &driven}) {
      f->Reset(48000);
      f->SetParam(1, 800.0f);
      f->SetParam(2, 0.5f);
    }
    driven.SetParam(3, drive);
    return 20.0 * std::log10(OutputRms(driven, 800.0f, 12000, amp) /
                             OutputRms(clean, 800.0f, 12000, amp));
  };
  for (const float drive : {0.01f, 0.25f, 0.5f, 1.0f}) {
    OPENAXE_EXPECT(std::fabs(change_db(0.3f, drive)) < 2.0);
  }
  OPENAXE_EXPECT(change_db(1.0f, 1.0f) > -8.0);
  OPENAXE_EXPECT(change_db(0.05f, 1.0f) < 6.0);
  // The knob starts from the clean sound, with no step.
  OPENAXE_EXPECT(std::fabs(change_db(1.0f, 0.01f)) < 0.1);
}

std::vector<float> Render(Filter& f, const std::vector<float>& in) {
  std::vector<float> l(in.size()), r(in.size());
  const float* ip[2] = {in.data(), in.data()};
  float* op[2] = {l.data(), r.data()};
  f.Process(ip, op, static_cast<int>(in.size()));
  return l;
}

double Rms(const std::vector<float>& x, size_t from = 0) {
  double sum = 0.0;
  for (size_t i = from; i < x.size(); ++i) sum += static_cast<double>(x[i]) * x[i];
  return std::sqrt(sum / static_cast<double>(x.size() - from));
}

std::vector<float> Tone(double hz, float amp, int frames) {
  std::vector<float> x(static_cast<size_t>(frames));
  for (int i = 0; i < frames; ++i) {
    x[static_cast<size_t>(i)] = amp * static_cast<float>(std::sin(6.283185307179586 * hz * i / 48000.0));
  }
  return x;
}

// Broadband level must not fall away as Q narrows the filter, and the wah must
// keep some low end under its peak.
void TestLevelHoldsOverQ() {
  // White noise through a one-pole at 400 Hz: roughly a guitar's balance.
  std::vector<float> noise(96000);
  uint32_t seed = 1;
  float low = 0.0f;
  for (float& x : noise) {
    seed = seed * 1664525u + 1013904223u;
    low += 0.051f * (static_cast<float>(seed) / 2147483648.0f - 1.0f - low);
    x = 0.5f * low;
  }
  for (const int type : {0, 1, 2}) {
    for (const float q : {0.5f, 2.0f, 5.0f, 10.0f}) {
      Filter f;
      f.Reset(48000);
      f.SetParam(0, static_cast<float>(type));
      f.SetParam(2, q);
      f.SetParam(4, 0.0f);
      const double db = 20.0 * std::log10(Rms(Render(f, noise)) / Rms(noise));
      if (db < -9.0 || db > 3.0) std::fprintf(stderr, "  type %d Q %.1f: %.1f dB\n", type, q, db);
      OPENAXE_EXPECT(db > -9.0 && db < 3.0);
    }
  }
  Filter wah;
  wah.Reset(48000);
  wah.SetParam(2, 5.0f);
  const double body = 20.0 * std::log10(OutputRms(wah, 82.0f, 24000, 0.1f) / (0.1 / std::sqrt(2.0)));
  OPENAXE_EXPECT(body > -14.0 && body < -9.0);
}

// With no drive, the ladder still colours a hot signal and leaves a quiet one
// alone.
void TestLadderSaturatesWithLevel() {
  const auto third_harmonic_db = [](float amp) {
    Filter f;
    f.Reset(48000);
    f.SetParam(0, 2.0f);
    f.SetParam(1, 2200.0f);
    const std::vector<float> y = Render(f, Tone(200.0, amp, 48000));
    const auto level = [&](double hz) {
      double re = 0.0, im = 0.0;
      for (int i = 24000; i < 48000; ++i) {
        re += y[static_cast<size_t>(i)] * std::cos(6.283185307179586 * hz * i / 48000.0);
        im += y[static_cast<size_t>(i)] * std::sin(6.283185307179586 * hz * i / 48000.0);
      }
      return std::hypot(re, im);
    };
    return 20.0 * std::log10(level(600.0) / level(200.0));
  };
  OPENAXE_EXPECT(third_harmonic_db(1.0f) > -40.0);
  OPENAXE_EXPECT(third_harmonic_db(0.05f) < -60.0);
}

// Full drive on a full-scale 5010 Hz tone: every alias at least 60 dB down.
void TestDriveAliasing() {
  constexpr double kHz = 5010.0;
  for (const int type : {0, 2}) {
    Filter f;
    f.Reset(48000);
    f.SetParam(0, static_cast<float>(type));
    f.SetParam(1, 2200.0f);
    f.SetParam(2, 0.5f);
    f.SetParam(3, 1.0f);
    // The last second holds whole cycles of every 10 Hz multiple.
    const std::vector<float> y = Render(f, Tone(kHz, 1.0f, 96000));
    const auto level = [&](double hz) {
      double re = 0.0, im = 0.0;
      for (int i = 48000; i < 96000; ++i) {
        re += y[static_cast<size_t>(i)] * std::cos(6.283185307179586 * hz * i / 48000.0);
        im += y[static_cast<size_t>(i)] * std::sin(6.283185307179586 * hz * i / 48000.0);
      }
      return std::hypot(re, im);
    };
    const double fundamental = level(kHz);
    for (int k = 5; k < 60; k += 2) {  // odd: tanh is symmetric
      double alias = std::fmod(k * kHz, 48000.0);
      if (alias > 24000.0) alias = 48000.0 - alias;
      const double db = 20.0 * std::log10(level(alias) / fundamental);
      if (db > -60.0) std::fprintf(stderr, "  type %d alias %.0f Hz: %.1f dBc\n", type, alias, db);
      OPENAXE_EXPECT(db < -60.0);
    }
  }
}

// Coming back to a filter that was left ringing must not replay it, and a switch
// under signal must not step.
void TestTypeSwitchIsClean() {
  for (const int from : {0, 1, 2}) {
    for (const int to : {0, 1, 2}) {
      if (from == to) continue;
      Filter f;
      f.Reset(48000);
      f.SetParam(0, static_cast<float>(from));
      f.SetParam(2, 10.0f);
      f.SetParam(4, 0.0f);
      const std::vector<float> tone = Tone(100.0, 0.5f, 9600);
      std::vector<float> y = Render(f, tone);
      const float last = y.back();
      f.SetParam(0, static_cast<float>(to));
      y = Render(f, tone);
      float step = std::fabs(y[0] - last);
      for (size_t i = 1; i < y.size(); ++i) step = std::max(step, std::fabs(y[i] - y[i - 1]));
      if (step > 0.05f) std::fprintf(stderr, "  type %d to %d: step %.3f\n", from, to, step);
      OPENAXE_EXPECT(step < 0.05f);

      const std::vector<float> silence(48000, 0.0f);
      Render(f, silence);
      f.SetParam(0, static_cast<float>(from));
      float peak = 0.0f;
      for (const float v : Render(f, silence)) peak = std::max(peak, std::fabs(v));
      OPENAXE_EXPECT(peak < 1e-4f);
    }
  }
}

void TestRecoversFromNonFiniteInput() {
  for (const int type : {0, 1, 2}) {
    Filter f;
    f.Reset(48000);
    f.SetParam(0, static_cast<float>(type));
    std::vector<float> x = Tone(800.0, 0.1f, 9600);
    x[100] = std::numeric_limits<float>::quiet_NaN();
    x[200] = std::numeric_limits<float>::infinity();
    bool finite = true;
    const std::vector<float> y = Render(f, x);
    for (const float v : y) finite = finite && std::isfinite(v);
    OPENAXE_EXPECT(finite);
    OPENAXE_EXPECT(Rms(y, 4800) > 0.005);
  }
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
  TestEnvelopeTracksGuitarLevels();
  TestZeroSensitivityIsNoModulation();
  TestDriveKeepsLevel();
  TestLevelHoldsOverQ();
  TestLadderSaturatesWithLevel();
  TestDriveAliasing();
  TestTypeSwitchIsClean();
  TestRecoversFromNonFiniteInput();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
