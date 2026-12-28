// End-to-end test for the DSPark-backed Compressor wrapper (kCompressor):
// constructs the real DSP, sweeps every parameter, and verifies it actually
// compresses a loud signal and leaves a quiet one alone. Only built if
// OPENAXE_HAS_DSPARK (see tests/CMakeLists.txt).
#include "openaxe/dsp/compressor.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <random>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::Compressor;

namespace {

constexpr int kCharacter = 6;
constexpr int kSidechainHpf = 8;
constexpr double kRate = 48000.0;
const char* const kCharacterNames[] = {"clean", "opto", "fet", "varimu"};

struct Tone {
  double hz;
  double amplitude;
};

struct Rendered {
  std::vector<float> out;  // left channel
  double reduction_db;     // average over the last half
};

// One second of the tones through the default 4:1 setup.
Rendered Render(Compressor& comp, const std::vector<Tone>& tones) {
  constexpr int kBlock = 128;
  constexpr int kBlocks = 375;
  Rendered r{std::vector<float>(static_cast<size_t>(kBlock * kBlocks)), 0.0};
  std::vector<float> in(kBlock), right(kBlock);
  for (int b = 0; b < kBlocks; ++b) {
    for (int i = 0; i < kBlock; ++i) {
      double x = 0.0;
      for (const Tone& t : tones) {
        x += t.amplitude * std::sin(2.0 * M_PI * t.hz * (b * kBlock + i) / kRate);
      }
      in[static_cast<size_t>(i)] = static_cast<float>(x);
    }
    const float* in_ptrs[2] = {in.data(), in.data()};
    float* out_ptrs[2] = {&r.out[static_cast<size_t>(b * kBlock)], right.data()};
    comp.Process(in_ptrs, out_ptrs, kBlock);
    if (b >= kBlocks / 2) r.reduction_db -= comp.GetGainReductionDb() / (kBlocks - kBlocks / 2);
  }
  return r;
}

Rendered Render(int character, float sidechain_hz, const std::vector<Tone>& tones) {
  Compressor comp;
  comp.Reset(kRate);
  comp.SetParam(kCharacter, static_cast<float>(character));
  comp.SetParam(kSidechainHpf, sidechain_hz);
  return Render(comp, tones);
}

// A bass low E (41 Hz) drives the gain reduction on its own. With the detector's
// high-pass on it hardly does, and a note well above the cutoff still compresses.
void TestSidechainHpfIgnoresLowNotes() {
  const std::vector<Tone> low = {{41.2, 0.25}};
  const std::vector<Tone> high = {{1000.0, 0.25}};
  for (int c = 0; c < 4; ++c) {
    const double low_off = Render(c, 20.0f, low).reduction_db;
    const double low_on = Render(c, 200.0f, low).reduction_db;
    const double high_off = Render(c, 20.0f, high).reduction_db;
    const double high_on = Render(c, 200.0f, high).reduction_db;
    std::printf("%-7s low E: %.2f -> %.2f dB of reduction, 1 kHz: %.2f -> %.2f dB\n", kCharacterNames[c],
                low_off, low_on, high_off, high_on);
    OPENAXE_EXPECT(low_off > 1.0);
    OPENAXE_EXPECT(low_on < 0.1);
    OPENAXE_EXPECT(high_off > 1.0);
    OPENAXE_EXPECT(std::fabs(high_on - high_off) < 0.3);
  }
}

// The filter is in the detector only: below the threshold the low note itself
// comes out exactly as it went in.
void TestSidechainHpfLeavesTheSoundAlone() {
  const std::vector<Tone> quiet = {{41.2, 0.01}};
  for (int c = 0; c < 4; ++c) {
    OPENAXE_EXPECT(Render(c, 200.0f, quiet).out == Render(c, 20.0f, quiet).out);
  }
}

// At the bottom of its range it is out of the path, bit for bit.
void TestSidechainHpfOffIsBitIdentical() {
  const std::vector<Tone> chord = {{41.2, 0.4}, {196.0, 0.2}, {1000.0, 0.1}};
  for (int c = 0; c < 4; ++c) {
    Compressor untouched;
    untouched.Reset(kRate);
    untouched.SetParam(kCharacter, static_cast<float>(c));
    Compressor off;
    off.Reset(kRate);
    off.SetParam(kCharacter, static_cast<float>(c));
    off.SetParam(kSidechainHpf, 200.0f);
    off.SetParam(kSidechainHpf, 20.0f);
    OPENAXE_EXPECT(Render(untouched, chord).out == Render(off, chord).out);
  }
}

// Changing Character under a held note, as a scene does, must not click. Each
// character keeps its gain differently, so the gain used to jump in one sample, but
// only with some settings: hence many random ones.
void TestCharacterSwitchIsSmooth() {
  constexpr int kBlock = 64;
  std::mt19937 rng(3);
  const auto pick = [&](float low, float high) {
    return low + (high - low) * static_cast<float>(rng() % 10001) / 10000.0f;
  };
  float worst[4][4] = {};
  for (int setup = 0; setup < 60; ++setup) {
    const float values[] = {pick(-50.0f, -6.0f), pick(1.5f, 20.0f), pick(0.1f, 100.0f),
                            pick(5.0f, 1500.0f), pick(0.0f, 20.0f), pick(0.0f, 12.0f)};
    const float amplitude = pick(0.05f, 0.8f);
    struct Player {
      Compressor comp;
      float amplitude, last = 0.0f, before = 0.0f;
      int n = 0;
      // Plays on and returns the peak curvature.
      float Run(int character, int blocks) {
        comp.SetParam(kCharacter, static_cast<float>(character));
        float in[kBlock], left[kBlock], right[kBlock], peak = 0.0f;
        const float* ip[2] = {in, in};
        float* op[2] = {left, right};
        for (int b = 0; b < blocks; ++b) {
          for (float& x : in) x = amplitude * static_cast<float>(std::sin(2.0 * M_PI * 220.0 * n++ / kRate));
          comp.Process(ip, op, kBlock);
          for (const float y : left) {
            peak = std::max(peak, std::fabs(y - 2.0f * last + before));
            before = last;
            last = y;
          }
        }
        return peak;
      }
      Player(const float* settings, float level) : amplitude(level) {
        comp.Reset(kRate);
        for (int i = 0; i < 6; ++i) comp.SetParam(i, settings[i]);
      }
    };
    float steady[4];
    for (int c = 0; c < 4; ++c) {
      Player p(values, amplitude);
      p.Run(c, 1300);
      steady[c] = p.Run(c, 150);
    }
    Player p(values, amplitude);
    int from = static_cast<int>(rng() % 4);
    p.Run(from, 400);
    for (int i = 0; i < 24; ++i) {
      const int to = (from + 1 + static_cast<int>(rng() % 3)) % 4;
      const float peak = p.Run(to, 30 + static_cast<int>(rng() % 200));
      worst[from][to] = std::max(worst[from][to], peak / std::max(steady[from], steady[to]));
      from = to;
    }
  }
  for (int from = 0; from < 4; ++from) {
    for (int to = 0; to < 4; ++to) {
      if (from == to) continue;
      std::printf("%s to %s: %.2fx the steady curvature\n", kCharacterNames[from], kCharacterNames[to],
                  static_cast<double>(worst[from][to]));
      OPENAXE_EXPECT(worst[from][to] < 2.0f);
    }
  }
}

void TestParamCountAndInfo() {
  OPENAXE_EXPECT(Compressor::ParamCount() == 9);
  const auto& threshold = Compressor::GetParamInfo(0);
  OPENAXE_EXPECT(std::string(threshold.symbol) == "threshold");
  const auto& character = Compressor::GetParamInfo(6);
  OPENAXE_EXPECT(std::string(character.symbol) == "character");
  OPENAXE_EXPECT(character.min_value == 0.0f && character.max_value == 3.0f);
  // Mix (dry/wet) is the native DSPark control added at index 7.
  const auto& mix = Compressor::GetParamInfo(7);
  OPENAXE_EXPECT(std::string(mix.symbol) == "mix");
  OPENAXE_EXPECT(mix.min_value == 0.0f && mix.max_value == 1.0f);
  // Last, so automation recorded against the older params keeps its index.
  const auto& sidechain = Compressor::GetParamInfo(kSidechainHpf);
  OPENAXE_EXPECT(std::string(sidechain.symbol) == "sidechain_hpf");
  OPENAXE_EXPECT(Compressor().GetParam(kSidechainHpf) == sidechain.min_value);
}

void TestGetSetEveryParam() {
  Compressor comp;
  for (int i = 0; i < Compressor::ParamCount(); ++i) {
    const auto& info = Compressor::GetParamInfo(i);
    comp.SetParam(i, info.min_value);
    OPENAXE_EXPECT(comp.GetParam(i) == info.min_value);
    comp.SetParam(i, info.max_value);
    OPENAXE_EXPECT(comp.GetParam(i) == info.max_value);
  }
}

void TestLoudSineIsCompressed() {
  // Aggressive settings: everything above -60 dB gets slammed at 20:1, fast
  // attack so the envelope settles within the warmup.
  Compressor comp;
  comp.Reset(48000.0);
  comp.SetParam(0 /* threshold */, -60.0f);
  comp.SetParam(1 /* ratio */, 20.0f);
  comp.SetParam(2 /* attack */, 0.1f);
  comp.SetParam(3 /* release */, 20.0f);

  constexpr int kFrames = 256;
  std::vector<float> input(kFrames);
  std::vector<float> out_l(kFrames, 0.0f);
  std::vector<float> out_r(kFrames, 0.0f);
  const float* in_ptrs[2] = {input.data(), input.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};

  float max_abs_out = 0.0f;
  bool all_finite = true;
  for (int block = 0; block < 16; ++block) {  // 16 * 256 = ~85 ms warmup
    for (int i = 0; i < kFrames; ++i) {
      input[i] = 1.0f * std::sin(static_cast<float>(i) / 48000.0f * 200.0f * 6.283185307179586f);
    }
    comp.Process(in_ptrs, out_ptrs, kFrames);
    for (int i = 0; i < kFrames; ++i) {
      if (!std::isfinite(out_l[i])) all_finite = false;
      max_abs_out = std::max(max_abs_out, std::fabs(out_l[i]));
    }
  }
  OPENAXE_EXPECT(all_finite);
  OPENAXE_EXPECT(max_abs_out > 0.0f);
  // 1.0 (= 0 dBFS) at threshold -60 dB with 20:1 -> output pinned well below
  // the input peak. A wide margin keeps the assertion robust to model/engine
  // details.
  OPENAXE_EXPECT(max_abs_out < 0.5f);
}

void TestQuietSignalIsNotCompressed() {
  // Default threshold is 0 dB; a -40 dB signal sits far below it, so the
  // compressor passes it through essentially untouched (no makeup gain).
  Compressor comp;
  comp.Reset(48000.0);
  comp.SetParam(1 /* ratio */, 20.0f);

  constexpr int kFrames = 256;
  std::vector<float> input(kFrames);
  std::vector<float> out_l(kFrames, 0.0f);
  std::vector<float> out_r(kFrames, 0.0f);
  const float* in_ptrs[2] = {input.data(), input.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};

  constexpr float kAmplitude = 0.01f;  // -40 dB
  float max_abs_out = 0.0f;
  for (int block = 0; block < 8; ++block) {
    for (int i = 0; i < kFrames; ++i) {
      input[i] = kAmplitude * std::sin(static_cast<float>(i) / 48000.0f * 200.0f * 6.283185307179586f);
    }
    comp.Process(in_ptrs, out_ptrs, kFrames);
    if (block >= 4) {
      for (int i = 0; i < kFrames; ++i) max_abs_out = std::max(max_abs_out, std::fabs(out_l[i]));
    }
  }
  OPENAXE_EXPECT(max_abs_out > 0.8f * kAmplitude);
}

}  // namespace

int main() {
  TestCharacterSwitchIsSmooth();
  TestParamCountAndInfo();
  TestGetSetEveryParam();
  TestLoudSineIsCompressed();
  TestQuietSignalIsNotCompressed();
  TestSidechainHpfIgnoresLowNotes();
  TestSidechainHpfLeavesTheSoundAlone();
  TestSidechainHpfOffIsBitIdentical();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}