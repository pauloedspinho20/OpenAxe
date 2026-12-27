// The multiband compressor block (issue #796), through AudioEngine so that the
// engine's own handling of its params and Mix is part of the test.
#include "openaxe/dsp/multiband_compressor.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <cstdio>
#include <string>
#include <vector>

#include "dsp_quality.h"
#include "openaxe/api.h"
#include "test_harness.h"

using openaxe::dsp::MultibandCompressor;
using openaxe::engine::AudioEngine;
using openaxe::graph::BlockKind;
using namespace openaxe::test;

namespace {

constexpr BlockKind kKind = BlockKind::kMultibandCompressor;

int IndexOf(const std::string& symbol) {
  for (int i = 0; i < MultibandCompressor::ParamCount(); ++i) {
    if (MultibandCompressor::GetParamInfo(i).symbol == symbol) return i;
  }
  return -1;
}

void Set(MultibandCompressor& comp, const std::string& symbol, float value) {
  const int index = IndexOf(symbol);
  OPENAXE_EXPECT(index >= 0);
  if (index >= 0) comp.SetParam(index, value);
}

// Mono in, left out.
std::vector<float> Run(MultibandCompressor& comp, const std::vector<float>& input, int block = 128) {
  std::vector<float> left(input.size()), right(input.size());
  for (size_t pos = 0; pos < input.size(); pos += static_cast<size_t>(block)) {
    const int n = static_cast<int>(std::min<size_t>(static_cast<size_t>(block), input.size() - pos));
    const float* in[2] = {&input[pos], &input[pos]};
    float* out[2] = {&left[pos], &right[pos]};
    comp.Process(in, out, n);
  }
  return left;
}

double LevelAt(const std::vector<float>& x, double freq, double rate) {
  const std::complex<double> step = std::polar(1.0, -2.0 * M_PI * freq / rate);
  std::complex<double> phase = 1.0, sum = 0.0;
  for (float v : x) {
    sum += static_cast<double>(v) * phase;
    phase *= step;
  }
  return std::abs(sum);
}

void ParamTable() {
  OPENAXE_EXPECT(MultibandCompressor::ParamCount() == 23);
  MultibandCompressor comp;
  for (int i = 0; i < MultibandCompressor::ParamCount(); ++i) {
    const auto& info = MultibandCompressor::GetParamInfo(i);
    OPENAXE_EXPECT(comp.GetParam(i) >= info.min_value && comp.GetParam(i) <= info.max_value);
    comp.SetParam(i, info.min_value);
    OPENAXE_EXPECT(comp.GetParam(i) == info.min_value);
    comp.SetParam(i, info.max_value);
    OPENAXE_EXPECT(comp.GetParam(i) == info.max_value);
  }
  // Splits that could cross would swap what the two knobs do.
  OPENAXE_EXPECT(MultibandCompressor::GetParamInfo(IndexOf("low_split")).max_value <
                 MultibandCompressor::GetParamInfo(IndexOf("high_split")).min_value);
}

// With nothing to compress the block must not colour the sound, at any Mix.
void FlatWhenIdle() {
  for (const double rate : {44100.0, 48000.0, 96000.0}) {
    for (const float mix : {0.0f, 0.5f, 1.0f}) {
      MultibandCompressor comp;
      for (const char* band : {"low", "mid", "high"}) Set(comp, std::string(band) + "_ratio", 1.0f);
      Set(comp, "mix", mix);
      comp.Reset(rate);
      Run(comp, std::vector<float>(static_cast<size_t>(rate / 2), 0.0f));
      std::vector<float> impulse(static_cast<size_t>(rate / 2), 0.0f);
      impulse[0] = 0.25f;
      const auto out = Run(comp, impulse);
      double lo = 1e9, hi = -1e9;
      for (double f = 25.0; f <= 20000.0; f *= 1.05) {
        const double db = ToDb(LevelAt(out, f, rate) / 0.25);
        lo = std::min(lo, db);
        hi = std::max(hi, db);
      }
      std::printf("flat %.0f Hz mix %.1f: %.4f to %.4f dB\n", rate, mix, lo, hi);
      OPENAXE_EXPECT(lo > -0.1 && hi < 0.1);
      // No latency: the first sample out already carries the impulse.
      OPENAXE_EXPECT(std::fabs(out[0]) > 1e-4f);
    }
  }
}

// The reason the block exists: a loud low note leaves the highs alone.
void BandsAreIndependent() {
  MultibandCompressor comp;
  comp.Reset(48000.0);
  const auto quiet = QualitySine(4000.0, 0.02, 48000);
  auto both = QualitySine(60.0, 0.7, 48000);
  for (size_t i = 0; i < both.size(); ++i) both[i] += quiet[i];
  auto tail = [](std::vector<float> x) { return std::vector<float>(x.end() - 24000, x.end()); };
  const double before = LevelAt(tail(Run(comp, quiet)), 4000.0, 48000.0);
  const double after = LevelAt(tail(Run(comp, both)), 4000.0, 48000.0);
  std::printf("4 kHz moves %.3f dB, low band reduction %.2f dB\n", ToDb(after / before),
              comp.GetBandGainReductionDb(0));
  OPENAXE_EXPECT(std::fabs(ToDb(after / before)) < 0.5);
  OPENAXE_EXPECT(comp.GetBandGainReductionDb(0) < -6.0f);
  OPENAXE_EXPECT(comp.GetBandGainReductionDb(1) > -0.5f);
  OPENAXE_EXPECT(comp.GetBandGainReductionDb(2) > -0.5f);
  OPENAXE_EXPECT(comp.GetGainReductionDb() == comp.GetBandGainReductionDb(0));

  // Off: no reduction, no reading, and the band still plays at full level.
  Set(comp, "low_on", 0.0f);
  Run(comp, both);  // the release is 200 ms
  const auto off = tail(Run(comp, both));
  OPENAXE_EXPECT(comp.GetBandGainReductionDb(0) == 0.0f);
  OPENAXE_EXPECT(std::fabs(ToDb(LevelAt(off, 60.0, 48000.0) / LevelAt(tail(both), 60.0, 48000.0))) < 0.1);
  // Its ratio is still there when it comes back.
  Set(comp, "low_on", 1.0f);
  Run(comp, both);
  OPENAXE_EXPECT(comp.GetBandGainReductionDb(0) < -6.0f);
}

void GainMovesOnlyItsBand() {
  MultibandCompressor comp;
  for (const char* band : {"low", "mid", "high"}) Set(comp, std::string(band) + "_on", 0.0f);
  Set(comp, "mid_gain", 6.0f);
  comp.Reset(48000.0);
  for (const auto& [freq, expected] : {std::pair{40.0, 0.0}, {630.0, 6.0}, {12000.0, 0.0}}) {
    Run(comp, std::vector<float>(24000, 0.0f));
    const auto tone = QualitySine(freq, 0.1, 48000);
    const auto out = Run(comp, tone);
    const std::vector<float> in_tail(tone.end() - 24000, tone.end()), out_tail(out.end() - 24000, out.end());
    const double db = ToDb(RmsOf(out_tail) / RmsOf(in_tail));
    std::printf("mid gain +6: %.0f Hz %.2f dB\n", freq, db);
    OPENAXE_EXPECT(std::fabs(db - expected) < 0.3);
  }
}

// Moving a control while a note rings must not click.
void NoClicks() {
  struct Move {
    const char* symbol;
    float from, to;
    float character = 0.0f;
  };
  for (const Move& m : {Move{"low_split", 100, 800}, {"high_split", 1000, 8000}, {"low_gain", 0, 12},
                        {"low_on", 1, 0}, {"low_on", 0, 1}, {"low_on", 1, 0, 1}, {"low_on", 0, 1, 1},
                        {"low_on", 1, 0, 2}, {"low_on", 0, 1, 2}, {"low_on", 1, 0, 3}, {"low_on", 0, 1, 3},
                        {"mix", 1, 0}, {"low_threshold", 0, -60},
                        {"knee", 0, 20}, {"character", 0, 1}, {"character", 0, 2}, {"character", 0, 3}}) {
    BlockRig rig(kKind, {{"character", m.character}, {m.symbol, m.from}});
    OPENAXE_EXPECT(rig.ok());
    const auto tone = QualitySine(150.0, 0.3, 96000);  // whole periods: runs join up
    rig.Run(tone);
    auto across = rig.Run(tone);
    double steady = PeakCurvature(across);
    rig.Set(m.symbol, m.to);
    const auto after = rig.Run(tone);
    across.insert(across.end(), after.begin(), after.end());
    // Against the louder of the two settled sounds, as a gain change bends more by itself.
    steady = std::max(steady, PeakCurvature(rig.Run(tone)));
    const double ratio = PeakCurvature(across) / steady;
    std::printf("%s %.0f to %.0f (character %.0f): %.2f\n", m.symbol, m.from, m.to, m.character, ratio);
    OPENAXE_EXPECT(ratio < 3.0);
  }
}

// Block size is the host's choice and must not change the sound.
void BlockSizeDoesNotMatter() {
  auto render = [](int block) {
    MultibandCompressor comp;
    comp.Reset(48000.0);
    auto x = QualitySine(110.0, 0.6, 24000);
    const auto high = QualitySine(3000.0, 0.3, 24000);
    for (size_t i = 0; i < x.size(); ++i) x[i] += high[i];
    return Run(comp, x, block);
  };
  const auto small = render(32), large = render(1024);
  float worst = 0.0f;
  for (size_t i = 0; i < small.size(); ++i) worst = std::max(worst, std::fabs(small[i] - large[i]));
  std::printf("block size difference %.7f\n", worst);
  OPENAXE_EXPECT(worst < 1e-4f);
}

void AbiReadings() {
  OpenAxeGraph* g = openaxe_graph_create();
  const int32_t multi = openaxe_add_block(g, OPENAXE_BLOCK_MULTIBAND_COMPRESSOR, 0, 0);
  const int32_t single = openaxe_add_block(g, OPENAXE_BLOCK_COMPRESSOR, 0, 1);
  openaxe_connect(g, OPENAXE_IN_RAIL, 0, multi, 0);
  openaxe_connect(g, multi, 0, OPENAXE_OUT_RAIL, 0);
  openaxe_reset(g, 48000.0, 128);
  const auto tone = QualitySine(60.0, 0.7, 128 * 400);
  std::vector<float> l(128), r(128);
  for (size_t pos = 0; pos < tone.size(); pos += 128) {
    const float* in[1] = {&tone[pos]};
    float* out[2] = {l.data(), r.data()};
    openaxe_process(g, in, 1, out, 2, 128);
  }
  OPENAXE_EXPECT(openaxe_get_band_gain_reduction(g, multi, 0) < -6.0f);
  OPENAXE_EXPECT(openaxe_get_band_gain_reduction(g, multi, 2) <= 0.0f);
  OPENAXE_EXPECT(openaxe_get_gain_reduction(g, multi) == openaxe_get_band_gain_reduction(g, multi, 0));
  // "No such band" is positive, so a caller can count the bands.
  OPENAXE_EXPECT(openaxe_get_band_gain_reduction(g, multi, 3) > 0.0f);
  OPENAXE_EXPECT(openaxe_get_band_gain_reduction(g, multi, -1) > 0.0f);
  OPENAXE_EXPECT(openaxe_get_band_gain_reduction(g, single, 0) > 0.0f);
  OPENAXE_EXPECT(openaxe_get_band_gain_reduction(g, 999, 0) > 0.0f);
  OPENAXE_EXPECT(openaxe_get_block_latency(g, multi) == 0);
  openaxe_graph_destroy(g);
}

}  // namespace

int main() {
  ParamTable();
  FlatWhenIdle();
  BandsAreIndependent();
  GainMovesOnlyItsBand();
  NoClicks();
  BlockSizeDoesNotMatter();
  AbiReadings();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
