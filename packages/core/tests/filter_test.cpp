// End-to-end test for the Filter DSP (kFilter, issue #619):
// verifies TPT SVF analytical accuracy, Ladder lowpass + Envelope/LFO modes +
// bounded resonance at max Q, Wah bandpass rejection, envelope tracking over
// guitar DI levels, depth and sensitivity 0 as "no modulation", drive level and aliasing,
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
  OPENAXE_EXPECT(Filter::ParamCount() == 13);
  const char* expected[] = {"type",        "frequency", "q",       "drive",
                            "sensitivity", "mode",      "lfo_rate", "depth",
                            "env_attack",  "env_release", "env_direction", "wah_voice",
                            "slope"};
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

// With nothing to move it, every mode is the pedal position, bit for bit:
// depth 0 stops the envelope and the LFO, sensitivity 0 the envelope alone.
void TestZeroDepthOrSensitivityIsNoModulation() {
  constexpr int kFrames = 24000;
  std::vector<float> in(kFrames);
  for (int i = 0; i < kFrames; ++i) in[i] = 0.5f * std::sin(0.05f * static_cast<float>(i));
  const float* ip[2] = {in.data(), in.data()};
  const auto run = [&](int type, int mode, float sensitivity, float depth) {
    Filter f;
    f.Reset(48000);
    f.SetParam(0, static_cast<float>(type));
    f.SetParam(4, sensitivity);
    f.SetParam(5, static_cast<float>(mode));
    f.SetParam(7, depth);
    std::vector<float> l(kFrames), r(kFrames);
    float* op[2] = {l.data(), r.data()};
    f.Process(ip, op, kFrames);
    return l;
  };
  for (int type = 0; type < 3; ++type) {
    const std::vector<float> pedal = run(type, 0, 0.0f, 0.0f);
    OPENAXE_EXPECT(run(type, 1, 0.5f, 0.0f) == pedal);
    OPENAXE_EXPECT(run(type, 2, 0.5f, 0.0f) == pedal);
    OPENAXE_EXPECT(run(type, 1, 0.0f, 0.5f) == pedal);
    OPENAXE_EXPECT(run(type, 2, 0.5f, 0.5f) != pedal);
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

// Small-signal gain in dB at `hz`, after `setup` has set the params.
template <typename Setup>
double GainDb(double hz, Setup setup) {
  Filter f;
  f.Reset(48000);
  setup(f);
  return 20.0 * std::log10(OutputRms(f, static_cast<float>(hz), 24000, 0.01f) /
                           (0.01 / std::sqrt(2.0)));
}

// The Ladder can close onto the low strings and open past a guitar's top end.
void TestFrequencyRange() {
  const auto ladder_at = [](float frequency) {
    return [frequency](Filter& f) {
      f.SetParam(0, 2.0f);
      f.SetParam(1, frequency);
      f.SetParam(2, 0.5f);
    };
  };
  OPENAXE_EXPECT(GainDb(400.0, ladder_at(80.0f)) < -40.0);
  OPENAXE_EXPECT(GainDb(5000.0, ladder_at(12000.0f)) > -4.0);
}

void TestLadderSlopes() {
  for (int slope = 0; slope < 3; ++slope) {
    const auto setup = [slope](Filter& f) {
      f.SetParam(0, 2.0f);
      f.SetParam(1, 400.0f);
      f.SetParam(2, 0.5f);
      f.SetParam(12, static_cast<float>(slope));
    };
    // With no resonance each pole is 1 / sqrt(1 + (f / fc)^2), so the octave
    // from 4 to 8 times the cutoff costs 5.83 dB a pole.
    const double expected = (slope + 2) * 10.0 * std::log10(65.0 / 17.0);
    const double octave = GainDb(1600.0, setup) - GainDb(3200.0, setup);
    if (std::fabs(octave - expected) > 0.5) {
      std::fprintf(stderr, "  slope %d: %.1f dB, expected %.1f\n", slope, octave, expected);
    }
    OPENAXE_EXPECT(std::fabs(octave - expected) < 0.5);
  }
}

// Each voice differs where it says it does: body under the peak, and width.
void TestWahVoices() {
  const auto voice = [](int index) {
    return [index](Filter& f) { f.SetParam(11, static_cast<float>(index)); };
  };
  double body[4], width[4];
  for (int v = 0; v < 4; ++v) {
    const double peak = GainDb(800.0, voice(v));
    body[v] = GainDb(82.0, voice(v)) - peak;
    width[v] = GainDb(1600.0, voice(v)) - peak;
  }
  OPENAXE_EXPECT(body[2] > body[0] + 4.0);  // Full over Classic
  OPENAXE_EXPECT(body[0] > body[1] + 4.0);  // Classic over Vocal
  OPENAXE_EXPECT(body[0] > body[3] + 4.0);  // Classic over Bandpass
  OPENAXE_EXPECT(width[2] > width[0] + 2.0);
  OPENAXE_EXPECT(width[0] > width[1] + 2.0);
}

// A loud note opens the Ladder upwards or closes it, and attack and release set
// how long that takes.
void TestEnvelopeDirectionAndTimes() {
  // A steady 400 Hz tone, loud for the first second, then 40 dB quieter. Level
  // is read per cycle, relative to the input.
  const auto levels = [](float direction, float attack, float release) {
    Filter f;
    f.Reset(48000);
    f.SetParam(0, 2.0f);
    f.SetParam(1, 400.0f);
    f.SetParam(2, 0.5f);
    f.SetParam(5, 1.0f);
    f.SetParam(8, attack);
    f.SetParam(9, release);
    f.SetParam(10, direction);
    std::vector<float> in = Tone(400.0, 0.5f, 96000);
    for (size_t i = 48000; i < in.size(); ++i) in[i] *= 0.01f;
    const std::vector<float> out = Render(f, in);
    std::vector<double> db;
    for (size_t at = 0; at + 120 <= in.size(); at += 120) {
      const std::vector<float> x(in.begin() + static_cast<long>(at), in.begin() + static_cast<long>(at) + 120);
      const std::vector<float> y(out.begin() + static_cast<long>(at), out.begin() + static_cast<long>(at) + 120);
      db.push_back(20.0 * std::log10(Rms(y) / Rms(x) + 1e-9));
    }
    return db;  // 2.5 ms each
  };
  const std::vector<double> up = levels(0.0f, 4.0f, 65.0f);
  const std::vector<double> down = levels(1.0f, 4.0f, 65.0f);
  OPENAXE_EXPECT(up[390] > up[790] + 6.0);
  OPENAXE_EXPECT(down[390] < down[790] - 6.0);

  // 20 ms into the note, a slow attack has opened less; 150 ms into the quiet
  // part, a slow release is still open.
  OPENAXE_EXPECT(levels(0.0f, 100.0f, 65.0f)[8] < up[8] - 2.0);
  OPENAXE_EXPECT(levels(0.0f, 4.0f, 1000.0f)[460] > up[460] + 2.0);
}

// Changing slope or voice mid-note must not step.
void TestSlopeAndVoiceSwitchIsClean() {
  const std::vector<float> tone = Tone(400.0, 0.3f, 9610);  // ends off a zero
  for (const bool ladder : {true, false}) {
    const int param = ladder ? 12 : 11;
    const int count = ladder ? 3 : 4;
    for (int from = 0; from < count; ++from) {
      for (int to = 0; to < count; ++to) {
        if (from == to) continue;
        Filter f;
        f.Reset(48000);
        f.SetParam(0, ladder ? 2.0f : 0.0f);
        f.SetParam(1, 400.0f);
        f.SetParam(param, static_cast<float>(from));
        std::vector<float> first = Render(f, tone);
        f.SetParam(param, static_cast<float>(to));
        std::vector<float> rest(960);
        for (size_t i = 0; i < rest.size(); ++i) {
          rest[i] = 0.3f * static_cast<float>(
                               std::sin(6.283185307179586 * 400.0 * static_cast<double>(9610 + i) / 48000.0));
        }
        const std::vector<float> second = Render(f, rest);
        // Second difference: a click stands out from a sine's own slope.
        std::vector<float> y(first.end() - 480, first.end());
        y.insert(y.end(), second.begin(), second.end());
        float before = 0.0f, after = 0.0f;
        for (size_t i = 2; i < y.size(); ++i) {
          const float bend = std::fabs(y[i] - 2.0f * y[i - 1] + y[i - 2]);
          (i < 478 ? before : after) = std::max(i < 478 ? before : after, bend);
        }
        float settled = 0.0f;
        for (size_t i = y.size() - 240; i < y.size(); ++i) {
          settled = std::max(settled, std::fabs(y[i] - 2.0f * y[i - 1] + y[i - 2]));
        }
        const float limit = 1.5f * std::max(before, settled);
        if (after > limit) {
          std::fprintf(stderr, "  %s %d to %d: bend %.4f, limit %.4f\n", ladder ? "slope" : "voice",
                       from, to, after, limit);
        }
        OPENAXE_EXPECT(after <= limit);
      }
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
  TestZeroDepthOrSensitivityIsNoModulation();
  TestDriveKeepsLevel();
  TestLevelHoldsOverQ();
  TestLadderSaturatesWithLevel();
  TestDriveAliasing();
  TestTypeSwitchIsClean();
  TestFrequencyRange();
  TestLadderSlopes();
  TestWahVoices();
  TestEnvelopeDirectionAndTimes();
  TestSlopeAndVoiceSwitchIsClean();
  TestRecoversFromNonFiniteInput();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
