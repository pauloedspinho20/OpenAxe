// The DC blocker on each output (issue #573): it takes out the offset that amp models and
// drives leave, and nothing one can hear.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <functional>
#include <sstream>
#include <string>
#include <vector>

#include "openaxe/engine.h"
#include "test_harness.h"

namespace {

using openaxe::engine::AudioEngine;
using openaxe::engine::BlockId;
using openaxe::engine::kInRailId;
using openaxe::engine::kOutRailId;
using openaxe::graph::BlockKind;

constexpr double kPi = 3.14159265358979323846;

struct Rig {
  AudioEngine engine;
  BlockId block;
  double rate;
  int frames;
  long n = 0;
  std::vector<float> l, r;

  explicit Rig(BlockKind kind = BlockKind::kMixer, double rate = 48000.0, int frames = 64) : rate(rate), frames(frames) {
    block = engine.AddBlock(kind, 0, 0);
    OPENAXE_EXPECT(engine.Connect(kInRailId, 0, block, 0).ok);
    OPENAXE_EXPECT(engine.Connect(block, 0, kOutRailId, 0).ok);
    engine.Reset(rate, frames);
  }
  void Run(double seconds, const std::function<std::array<float, 2>(double)>& input) {
    std::vector<float> in_l(static_cast<size_t>(frames)), in_r(in_l), out_l(in_l), out_r(in_l);
    const float* in[2] = {in_l.data(), in_r.data()};
    float* out[2] = {out_l.data(), out_r.data()};
    l.clear();
    r.clear();
    for (long left = std::lround(seconds * rate / frames); left > 0; --left) {
      for (size_t i = 0; i < in_l.size(); ++i) {
        const auto v = input(static_cast<double>(n++) / rate);
        in_l[i] = v[0];
        in_r[i] = v[1];
      }
      engine.Process(in, 2, out, 2, frames);
      l.insert(l.end(), out_l.begin(), out_l.end());
      r.insert(r.end(), out_r.begin(), out_r.end());
    }
  }
};

const auto kSilence = [](double) { return std::array{0.0f, 0.0f}; };

double Mean(const std::vector<float>& x) {
  double sum = 0.0;
  for (const float v : x) sum += v;
  return sum / static_cast<double>(x.size());
}

float Peak(const std::vector<float>& x) {
  float peak = 0.0f;
  for (const float v : x) peak = std::max(peak, std::fabs(v));
  return peak;
}

void TestModelsLeaveNoOffset() {
  for (const char* name : {"wavenet.nam", "lstm.nam", "wavenet_a1_standard.nam", "wavenet_condition_dsp.nam"}) {
    std::ifstream file(std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/" + name);
    std::stringstream text;
    text << file.rdbuf();
    Rig rig(BlockKind::kAmp);
    OPENAXE_EXPECT(!rig.engine.LoadNamModelJson(rig.block, text.str()));
    rig.Run(2.0, kSilence);
    rig.Run(0.2, kSilence);
    const float rest = Peak(rig.l);
    const auto tone = [](double t) {
      const float v = 0.3f * static_cast<float>(std::sin(2.0 * kPi * 100.0 * t));
      return std::array{v, v};
    };
    rig.Run(1.0, tone);
    rig.Run(1.0, tone);
    const double playing = std::fabs(Mean(rig.l));
    if (rest > 1e-5f || playing > 1e-5) std::printf("  %s: %g at rest, %g playing\n", name, rest, playing);
    OPENAXE_EXPECT(rest < 1e-5f);     // -100 dB
    OPENAXE_EXPECT(playing < 1e-5);
    OPENAXE_EXPECT(Peak(rig.l) > 0.01f);
  }
}

// Each side of each output by itself.
void TestEveryOutput() {
  Rig rig;
  for (int port = 1; port < openaxe::graph::kMaxRailOutputs; ++port) {
    OPENAXE_EXPECT(rig.engine.Connect(rig.block, 0, kOutRailId, port).ok);
  }
  rig.engine.SetRailAuxHwBypass(true);
  rig.Run(1.0, [](double) { return std::array{0.5f, -0.25f}; });
  std::vector<float> l(64), r(64);
  for (int port = 0; port < openaxe::graph::kMaxRailOutputs; ++port) {
    rig.engine.CopyRailOutput(port, l.data(), r.data(), 64);
    OPENAXE_EXPECT(Peak(l) < 1e-5f);
    OPENAXE_EXPECT(Peak(r) < 1e-5f);
  }
}

// Loss in dB of a sine through an otherwise empty rig.
double Loss(double rate, double hz) {
  Rig rig(BlockKind::kMixer, rate);
  const auto tone = [hz](double t) {
    const float v = 0.5f * static_cast<float>(std::sin(2.0 * kPi * hz * t));
    return std::array{v, v};
  };
  rig.Run(0.5, tone);
  const double start = static_cast<double>(rig.n) / rate;
  rig.Run(1.0, tone);
  double re = 0.0, im = 0.0, in = 0.0;
  // Whole periods only.
  const size_t length = static_cast<size_t>(std::floor(static_cast<double>(rig.l.size()) * hz / rate) * rate / hz);
  for (size_t i = 0; i < length; ++i) {
    const double at = 2.0 * kPi * hz * (start + static_cast<double>(i) / rate);
    re += rig.l[i] * std::cos(at);
    im += rig.l[i] * std::sin(at);
    in += 0.5 * std::sin(at) * std::sin(at);
  }
  return -20.0 * std::log10(std::hypot(re, im) / in);
}

void TestNothingAudibleGoes() {
  for (const double rate : {44100.0, 48000.0, 96000.0, 192000.0}) {
    const double corner = Loss(rate, 5.0), low_b = Loss(rate, 30.87), low_e = Loss(rate, 82.41);
    std::printf("  %.0f Hz: 5 Hz -%.2f dB, bass low B -%.3f dB, guitar low E -%.3f dB\n", rate, corner, low_b, low_e);
    OPENAXE_EXPECT(corner > 2.5 && corner < 3.5);
    OPENAXE_EXPECT(low_b < 0.13);
    OPENAXE_EXPECT(low_e < 0.03);
    for (const double hz : {1000.0, 10000.0, 20000.0}) OPENAXE_EXPECT(std::fabs(Loss(rate, hz)) < 0.01);
  }
}

void TestNoDelay() {
  Rig rig;
  rig.Run(0.1, [](double t) { return t == 0.0 ? std::array{1.0f, 1.0f} : std::array{0.0f, 0.0f}; });
  OPENAXE_EXPECT(rig.l[0] == 1.0f);
  OPENAXE_EXPECT(rig.engine.LatencySamples() == 0);
}

// An offset used to jump to 0 with every mute.
void TestMuteDoesNotThump() {
  Rig rig;
  const auto offset = [](double) { return std::array{0.1f, 0.1f}; };
  rig.Run(1.0, offset);
  for (const bool muted : {true, false}) {
    rig.engine.SetRailOutputConfig(0, 0, 1.0f, muted);
    rig.Run(0.2, offset);
    OPENAXE_EXPECT(Peak(rig.l) < 1e-5f);
  }
}

// Not a tail that goes on forever: some processors are slow at almost nothing.
void TestSilenceIsSilence() {
  Rig rig;
  rig.Run(0.5, [](double) { return std::array{0.9f, -0.9f}; });
  rig.Run(2.0, kSilence);
  rig.Run(0.1, kSilence);
  OPENAXE_EXPECT(Peak(rig.l) == 0.0f);
  OPENAXE_EXPECT(Peak(rig.r) == 0.0f);
}

void TestBufferSizeDoesNotMatter() {
  const auto input = [](double t) {
    const float v = 0.2f + 0.5f * static_cast<float>(std::sin(2.0 * kPi * 41.0 * t));
    return std::array{v, -v};
  };
  Rig small(BlockKind::kMixer, 48000.0, 32), large(BlockKind::kMixer, 48000.0, 1024);
  small.Run(1.024, input);
  large.Run(1.024, input);
  OPENAXE_EXPECT(small.l == large.l);
  OPENAXE_EXPECT(small.r == large.r);
}

void TestResetForgets() {
  Rig rig;
  rig.Run(0.5, [](double) { return std::array{0.9f, 0.9f}; });
  rig.engine.Reset(48000.0, 64);
  rig.Run(0.1, kSilence);
  OPENAXE_EXPECT(Peak(rig.l) == 0.0f);
}

}  // namespace

int main() {
  TestModelsLeaveNoOffset();
  TestEveryOutput();
  TestNothingAudibleGoes();
  TestNoDelay();
  TestMuteDoesNotThump();
  TestSilenceIsSilence();
  TestBufferSizeDoesNotMatter();
  TestResetForgets();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
