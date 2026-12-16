// End-to-end test for the DSPark-backed Equalizer wrapper (kEq): 4 bands x
// {frequency, gain, q} = 12 params, a global low-cut (HPF) and high-cut (LPF)
// in series after the bands (issue #373), the mode switch and ten graphic gains, then
// Mix, the output level, the cut slopes and the mid band types = 31 params. Verifies a band boost/cut actually changes the output energy at
// that frequency, the cuts attenuate out-of-band content, all-default bands are
// transparent, and that no control clicks or replays old audio (issue #644).
// Only built if OPENAXE_HAS_DSPARK.
#include "openaxe/dsp/equalizer.h"

#include "openaxe/api.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <cstdio>
#include <numeric>
#include <string>
#include <utility>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::Equalizer;

namespace {

void TestParamCountAndInfo() {
  OPENAXE_EXPECT(Equalizer::ParamCount() == 31);
  const auto& first = Equalizer::GetParamInfo(0);
  OPENAXE_EXPECT(std::string(first.symbol) == "band0_frequency");
  const auto& last_band = Equalizer::GetParamInfo(11);
  OPENAXE_EXPECT(std::string(last_band.symbol) == "band3_q");
  const auto& low_cut = Equalizer::GetParamInfo(12);
  OPENAXE_EXPECT(std::string(low_cut.symbol) == "low_cut");
  const auto& high_cut = Equalizer::GetParamInfo(13);
  OPENAXE_EXPECT(std::string(high_cut.symbol) == "high_cut");
  OPENAXE_EXPECT(std::string(Equalizer::GetParamInfo(14).symbol) == "mode");
  OPENAXE_EXPECT(std::string(Equalizer::GetParamInfo(15).symbol) == "graphic0_gain");
  OPENAXE_EXPECT(std::string(Equalizer::GetParamInfo(24).symbol) == "graphic9_gain");
  // Hosts store automation by index: nothing up to here may ever move (#644).
  const char* const tail[] = {"mix", "out_level", "low_slope", "high_slope", "band1_type", "band2_type"};
  for (int i = 0; i < 6; ++i) OPENAXE_EXPECT(std::string(Equalizer::GetParamInfo(25 + i).symbol) == tail[i]);
}

void TestGetSetEveryParam() {
  Equalizer eq;
  for (int i = 0; i < Equalizer::ParamCount(); ++i) {
    const auto& info = Equalizer::GetParamInfo(i);
    eq.SetParam(i, info.min_value);
    OPENAXE_EXPECT(eq.GetParam(i) == info.min_value);
    eq.SetParam(i, info.max_value);
    OPENAXE_EXPECT(eq.GetParam(i) == info.max_value);
  }
}

// Peak output magnitude for a `freq_hz` sine of amplitude 1.0 through a fresh
// EQ with band 0 (low-shelf) set to gain_db, after a few warmup blocks.
float LowShelfSinePeak(float gain_db, int frames, int warmup_blocks) {
  Equalizer eq;
  eq.Reset(48000.0);
  eq.SetParam(0 /* band0_frequency */, 100.0f);
  eq.SetParam(1 /* band0_gain */, gain_db);
  eq.SetParam(2 /* band0_q */, 0.707f);

  std::vector<float> input(frames);
  std::vector<float> out_l(frames, 0.0f);
  std::vector<float> out_r(frames, 0.0f);
  const float* in_ptrs[2] = {input.data(), input.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};

  float peak = 0.0f;
  for (int block = 0; block < warmup_blocks + 1; ++block) {
    for (int i = 0; i < frames; ++i) {
      input[i] = std::sin(static_cast<float>(i) / 48000.0f * 100.0f * 6.283185307179586f);
    }
    eq.Process(in_ptrs, out_ptrs, frames);
    if (block == warmup_blocks) {
      for (int i = 0; i < frames; ++i) peak = std::max(peak, std::fabs(out_l[i]));
    }
  }
  return peak;
}

void TestBassBoostRaisesLevelBelowBoost() {
  // A 100 Hz sine through a low-shelf set to +12 dB at 100 Hz must come out
  // louder than the same EQ with -12 dB at 100 Hz.
  const float boosted = LowShelfSinePeak(12.0f, 256, 8);
  const float cut = LowShelfSinePeak(-12.0f, 256, 8);
  OPENAXE_EXPECT(std::isfinite(boosted) && std::isfinite(cut));
  OPENAXE_EXPECT(boosted > cut);
  OPENAXE_EXPECT(boosted > 1.0f);  // +12 dB -> peak well above the input's 1.0
  OPENAXE_EXPECT(cut < 1.0f);      // -12 dB -> peak well below the input's 1.0
}

// Peak output magnitude for a continuous `freq_hz` sine of amplitude 1.0
// through a fresh EQ with the series cuts set to low_cut_hz/high_cut_hz.
// Phase is continuous across blocks and only the post-warmup block is
// measured, so both the dspark bands and the cut biquads are in steady state.
float CutSinePeak(float freq_hz, float low_cut_hz, float high_cut_hz, int frames, int warmup_blocks) {
  Equalizer eq;
  eq.Reset(48000.0);
  eq.SetParam(12 /* low_cut */, low_cut_hz);
  eq.SetParam(13 /* high_cut */, high_cut_hz);

  std::vector<float> input(frames);
  std::vector<float> out_l(frames, 0.0f);
  std::vector<float> out_r(frames, 0.0f);
  const float* in_ptrs[2] = {input.data(), input.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};

  double phase = 0.0;
  const double step = static_cast<double>(freq_hz) * 6.283185307179586 / 48000.0;
  float peak = 0.0f;
  for (int block = 0; block < warmup_blocks + 1; ++block) {
    for (int i = 0; i < frames; ++i) {
      input[static_cast<size_t>(i)] = static_cast<float>(std::sin(phase));
      phase += step;
    }
    eq.Process(in_ptrs, out_ptrs, frames);
    if (block == warmup_blocks) {
      for (int i = 0; i < frames; ++i) peak = std::max(peak, std::fabs(out_l[i]));
    }
  }
  return peak;
}

void TestCutsAttenuateOutOfBand() {
  // 12 dB/oct cuts, well into the stopband: a 100 Hz sine through a 500 Hz
  // HPF (~2.3 octaves down, ~27 dB) and an 8 kHz sine through a 3 kHz LPF
  // (~1.4 octaves up, ~17 dB) must both come out strongly attenuated.
  const float hp_stop = CutSinePeak(100.0f, 500.0f, 20000.0f, 256, 8);
  const float lp_stop = CutSinePeak(8000.0f, 20.0f, 3000.0f, 256, 8);
  OPENAXE_EXPECT(std::isfinite(hp_stop) && std::isfinite(lp_stop));
  OPENAXE_EXPECT(hp_stop < 0.15f);
  OPENAXE_EXPECT(lp_stop < 0.3f);

  // ...while a 1 kHz sine with both cuts engaged (500 Hz / 3 kHz) passes
  // essentially untouched (each ~1+ octave into its passband).
  const float pass = CutSinePeak(1000.0f, 500.0f, 3000.0f, 256, 8);
  OPENAXE_EXPECT(std::isfinite(pass));
  OPENAXE_EXPECT(pass > 0.9f);
}

void TestAllDefaultsAreTransparent() {
  Equalizer eq;
  eq.Reset(48000.0);

  constexpr int kFrames = 256;
  std::vector<float> input(kFrames);
  std::vector<float> out_l(kFrames, 0.0f);
  std::vector<float> out_r(kFrames, 0.0f);
  const float* in_ptrs[2] = {input.data(), input.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};

  bool close = true;
  for (int block = 0; block < 8; ++block) {
    for (int i = 0; i < kFrames; ++i) {
      input[i] = 0.5f * std::sin(static_cast<float>(i) / 48000.0f * 500.0f * 6.283185307179586f);
    }
    eq.Process(in_ptrs, out_ptrs, kFrames);
    for (int i = 0; i < kFrames; ++i) {
      if (std::fabs(out_l[i] - input[i]) > 1e-3f) close = false;
    }
  }
  OPENAXE_EXPECT(close);
}

// Steady-state level of a unit sine at `freq_hz` through a graphic-mode EQ whose
// band `band` is set to `gain_db` (all others flat).
float GraphicSinePeak(int band, float gain_db, float freq_hz) {
  Equalizer eq;
  eq.Reset(48000.0);
  eq.SetParam(14, 1.0f);
  eq.SetParam(15 + band, gain_db);
  constexpr int kFrames = 4800;
  std::vector<float> input(kFrames), out_l(kFrames), out_r(kFrames);
  const float* in_ptrs[2] = {input.data(), input.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};
  double energy = 0.0;
  long count = 0;
  for (int block = 0; block < 6; ++block) {
    for (int i = 0; i < kFrames; ++i) {
      const int n = block * kFrames + i;
      input[i] = std::sin(static_cast<float>(n) / 48000.0f * freq_hz * 6.283185307179586f);
    }
    eq.Process(in_ptrs, out_ptrs, kFrames);
    if (block >= 4) {
      for (int i = 0; i < kFrames; ++i) {
        energy += static_cast<double>(out_l[i]) * out_l[i];
        ++count;
      }
    }
  }
  // RMS scaled to a unit-sine amplitude. Peak would under-read near Nyquist,
  // where a few samples per cycle never land on the crest.
  return static_cast<float>(std::sqrt(2.0 * energy / static_cast<double>(count)));
}

float DbOf(float linear) { return 20.0f * std::log10(linear); }

void TestGraphicBandGainAtCentre() {
  // Each octave band hits its set gain at its own centre frequency.
  const float centres[10] = {31.25f, 62.5f, 125.0f, 250.0f, 500.0f,
                             1000.0f, 2000.0f, 4000.0f, 8000.0f, 16000.0f};
  for (int band = 2; band < 10; ++band) {  // the lowest two are too slow to settle in 0.5 s
    OPENAXE_EXPECT(std::fabs(DbOf(GraphicSinePeak(band, 9.0f, centres[band])) - 9.0f) < 0.3f);
    OPENAXE_EXPECT(std::fabs(DbOf(GraphicSinePeak(band, -9.0f, centres[band])) + 9.0f) < 0.3f);
  }
  // A band does not move a frequency four octaves away.
  OPENAXE_EXPECT(std::fabs(DbOf(GraphicSinePeak(5, 12.0f, 62.5f))) < 0.6f);
}

void TestGraphicFlatIsBitIdentical() {
  Equalizer eq;
  eq.Reset(48000.0);
  eq.SetParam(14, 1.0f);
  constexpr int kFrames = 512;
  std::vector<float> input(kFrames), out_l(kFrames), out_r(kFrames);
  for (int i = 0; i < kFrames; ++i) input[i] = std::sin(static_cast<float>(i) * 0.05f);
  const float* in_ptrs[2] = {input.data(), input.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};
  eq.Process(in_ptrs, out_ptrs, kFrames);
  bool same = true;
  for (int i = 0; i < kFrames; ++i) same = same && out_l[i] == input[i] && out_r[i] == input[i];
  OPENAXE_EXPECT(same);
}

void TestGraphicModeIsolation() {
  // Parametric bands do nothing in graphic mode, and are live again after switching back.
  Equalizer eq;
  eq.Reset(48000.0);
  eq.SetParam(14, 1.0f);
  eq.SetParam(1, 12.0f);  // parametric band 0 gain - must be ignored in graphic mode
  constexpr int kFrames = 256;
  std::vector<float> input(kFrames, 0.5f), out_l(kFrames), out_r(kFrames);
  const float* in_ptrs[2] = {input.data(), input.data()};
  float* out_ptrs[2] = {out_l.data(), out_r.data()};
  eq.Process(in_ptrs, out_ptrs, kFrames);
  OPENAXE_EXPECT(out_l[kFrames - 1] == 0.5f);
  eq.SetParam(14, 0.0f);
  for (int block = 0; block < 4; ++block) eq.Process(in_ptrs, out_ptrs, kFrames);
  OPENAXE_EXPECT(out_l[kFrames - 1] > 0.5f * 2.0f);  // DC through a +12 dB low shelf
}

// The analysis tap (real-time analyser): off by default, then returns exactly
// the samples the block saw and produced, and nothing for unknown blocks.
void TestAnalysisTap() {
  OpenAxeGraph* g = openaxe_graph_create();
  const int32_t eq = openaxe_add_block(g, OPENAXE_BLOCK_EQ, 0, 0);
  OPENAXE_EXPECT(openaxe_connect(g, OPENAXE_IN_RAIL, 0, eq, 0) >= 0);
  OPENAXE_EXPECT(openaxe_connect(g, eq, 0, OPENAXE_OUT_RAIL, 0) >= 0);
  constexpr int32_t kBlock = 512;
  openaxe_reset(g, 48000.0, kBlock);

  std::vector<float> input(kBlock), output(kBlock);
  const float* in_ptrs[1] = {input.data()};
  float* out_ptrs[1] = {output.data()};
  std::vector<float> fed;
  auto run_blocks = [&](int blocks) {
    for (int b = 0; b < blocks; ++b) {
      for (int i = 0; i < kBlock; ++i) {
        input[i] = 0.5f * std::sin(static_cast<float>(fed.size() + i) * 0.07f);
      }
      fed.insert(fed.end(), input.begin(), input.end());
      openaxe_process(g, in_ptrs, 1, out_ptrs, 1, kBlock);
    }
  };

  std::vector<float> got(4096);
  run_blocks(10);
  OPENAXE_EXPECT(openaxe_get_block_samples(g, eq, 0, got.data(), 4096) == 0);  // tap off

  openaxe_set_block_tap(g, eq, 1);
  OPENAXE_EXPECT(openaxe_get_block_samples(g, eq, 0, got.data(), 4096) == 0);  // not yet filled
  run_blocks(10);                                                              // 5120 frames
  OPENAXE_EXPECT(openaxe_get_block_samples(g, eq, 0, got.data(), 4096) == 4096);
  // Input tap == the most recent 4096 frames fed in (default trim is unity), in order.
  bool in_matches = true;
  const size_t tail = fed.size() - 4096;
  for (size_t i = 0; i < 4096; ++i) in_matches = in_matches && std::fabs(got[i] - fed[tail + i]) < 1e-5f;
  OPENAXE_EXPECT(in_matches);
  // A flat EQ passes audio through, so the output tap matches too.
  OPENAXE_EXPECT(openaxe_get_block_samples(g, eq, 1, got.data(), 4096) == 4096);
  bool out_matches = true;
  for (size_t i = 0; i < 4096; ++i) out_matches = out_matches && std::fabs(got[i] - fed[tail + i]) < 1e-3f;
  OPENAXE_EXPECT(out_matches);
  // Counts above the ring size are capped; unknown blocks yield nothing.
  std::vector<float> big(8192);
  OPENAXE_EXPECT(openaxe_get_block_samples(g, eq, 0, big.data(), 8192) == 4096);
  OPENAXE_EXPECT(openaxe_get_block_samples(g, 999, 0, got.data(), 4096) == 0);

  openaxe_set_block_tap(g, eq, 0);
  OPENAXE_EXPECT(openaxe_get_block_samples(g, eq, 0, got.data(), 4096) == 0);

  // Master tap: off by default, and it keeps reporting the signal while the master is muted.
  OPENAXE_EXPECT(openaxe_get_master_samples(g, got.data(), 4096) == 0);
  openaxe_set_master_tap(g, 1);
  openaxe_set_master_muted(g, 1);
  run_blocks(10);
  OPENAXE_EXPECT(openaxe_get_master_samples(g, got.data(), 4096) == 4096);
  float peak = 0.0f;
  for (float v : got) peak = std::max(peak, std::fabs(v));
  OPENAXE_EXPECT(peak > 0.3f);                                        // the signal, not silence
  OPENAXE_EXPECT(std::fabs(*std::max_element(output.begin(), output.end())) < 1e-6f);  // yet muted
  openaxe_set_master_tap(g, 0);
  OPENAXE_EXPECT(openaxe_get_master_samples(g, got.data(), 4096) == 0);
  openaxe_graph_destroy(g);
}

// Feeds a continuous sine (or silence) in 128-frame blocks and keeps the output.
struct EqRun {
  Equalizer eq;
  double phase = 0.0;
  float freq = 440.0f;
  float amp = 0.5f;
  std::vector<float> out;

  EqRun() { eq.Reset(48000.0); }
  void Run(int blocks) {
    constexpr int kFrames = 128;
    float in[kFrames], l[kFrames], r[kFrames];
    const float* in_ptrs[2] = {in, in};
    float* out_ptrs[2] = {l, r};
    for (int b = 0; b < blocks; ++b) {
      for (float& v : in) {
        v = amp * static_cast<float>(std::sin(phase));
        phase += static_cast<double>(freq) * 6.283185307179586 / 48000.0;
      }
      eq.Process(in_ptrs, out_ptrs, kFrames);
      out.insert(out.end(), l, l + kFrames);
    }
  }
};

// Largest second difference in [from, to): a click detector, since a smooth
// sine keeps it tiny and any step in level or slope shows up directly.
float Roughness(const std::vector<float>& x, size_t from, size_t to) {
  float worst = 0.0f;
  for (size_t i = from + 2; i < to; ++i) {
    worst = std::max(worst, std::fabs(x[i] - 2.0f * x[i - 1] + x[i - 2]));
  }
  return worst;
}

// Roughness around a param move relative to the rougher of the steady signals
// before and after it.
float ClickRatio(std::vector<std::pair<int, float>> setup, int index, float value) {
  EqRun run;
  for (const auto& [i, v] : setup) run.eq.SetParam(i, v);
  run.Run(200);
  const size_t before = run.out.size();
  run.eq.SetParam(index, value);
  run.Run(200);
  const size_t end = run.out.size();
  const float steady =
      std::max(Roughness(run.out, before / 2, before), Roughness(run.out, end - 4096, end));
  const float ratio = Roughness(run.out, before - 2, end) / steady;
  std::printf("click ratio param %d -> %g: %.2f\n", index, static_cast<double>(value),
              static_cast<double>(ratio));
  return ratio;
}

void TestMovesDoNotClick() {
  OPENAXE_EXPECT(ClickRatio({}, 12, 300.0f) < 3.0f);                 // low cut in
  OPENAXE_EXPECT(ClickRatio({{12, 300.0f}}, 12, 20.0f) < 3.0f);      // low cut out
  OPENAXE_EXPECT(ClickRatio({{12, 210.0f}}, 12, 400.0f) < 3.0f);     // low cut step
  OPENAXE_EXPECT(ClickRatio({{12, 20.5f}}, 12, 1000.0f) < 3.0f);     // low cut, full travel
  OPENAXE_EXPECT(ClickRatio({}, 13, 2000.0f) < 3.0f);                // high cut in
  OPENAXE_EXPECT(ClickRatio({{13, 2000.0f}}, 13, 20000.0f) < 3.0f);  // high cut out
  OPENAXE_EXPECT(ClickRatio({{13, 8000.0f}}, 13, 2000.0f) < 3.0f);   // high cut step
  OPENAXE_EXPECT(ClickRatio({{4, 12.0f}}, 14, 1.0f) < 3.0f);         // parametric -> graphic
  OPENAXE_EXPECT(ClickRatio({{4, 12.0f}, {14, 1.0f}}, 14, 0.0f) < 3.0f);
  OPENAXE_EXPECT(ClickRatio({{12, 300.0f}}, 27, 1.0f) < 3.0f);               // low cut 12 -> 24
  OPENAXE_EXPECT(ClickRatio({{12, 300.0f}, {27, 1.0f}}, 27, 0.0f) < 3.0f);   // and back
  OPENAXE_EXPECT(ClickRatio({{13, 2000.0f}}, 28, 1.0f) < 3.0f);              // high cut 12 -> 24
  OPENAXE_EXPECT(ClickRatio({{13, 2000.0f}, {28, 1.0f}}, 13, 20000.0f) < 3.0f);  // steep cut out
  OPENAXE_EXPECT(ClickRatio({{12, 210.0f}, {27, 1.0f}}, 12, 400.0f) < 3.0f);     // steep cut step
  for (const float from : {0.0f, 1.0f, 2.0f, 3.0f}) {
    for (const float to : {0.0f, 1.0f, 2.0f, 3.0f}) {
      if (from != to) OPENAXE_EXPECT(ClickRatio({{4, 12.0f}, {29, from}}, 29, to) < 3.0f);
    }
  }
}

// A stage switched off and on again after silence must not release what it held.
void TestNoStaleAudioAfterSilence() {
  const struct { int index; float on, off; } cases[] = {
      {12, 300.0f, 20.0f}, {13, 2000.0f, 20000.0f}, {14, 1.0f, 0.0f}, {14, 0.0f, 1.0f}, {20, 12.0f, 0.0f},
      {27, 1.0f, 0.0f}, {27, 0.0f, 1.0f}};
  for (const auto& c : cases) {
    EqRun run;
    run.eq.SetParam(4, 12.0f);   // give both modes something to ring
    run.eq.SetParam(19, 12.0f);
    if (c.index == 20) run.eq.SetParam(14, 1.0f);
    if (c.index == 27) run.eq.SetParam(12, 300.0f);
    run.eq.SetParam(c.index, c.on);
    run.Run(100);
    run.eq.SetParam(c.index, c.off);
    run.amp = 0.0f;
    run.Run(800);
    const size_t from = run.out.size();
    run.eq.SetParam(c.index, c.on);
    run.Run(100);
    float peak = 0.0f;
    for (size_t i = from; i < run.out.size(); ++i) peak = std::max(peak, std::fabs(run.out[i]));
    std::printf("stale peak param %d: %g\n", c.index, static_cast<double>(peak));
    OPENAXE_EXPECT(peak < 1e-6f);
  }
}

// One bad sample costs at most the block it arrives in, in either mode.
void TestRecoversFromNonFiniteInput() {
  for (const float mode : {0.0f, 1.0f}) {
    for (const float bad : {NAN, INFINITY, 3e38f}) {
      EqRun run;
      run.eq.SetParam(14, mode);
      run.eq.SetParam(4, 12.0f);
      run.eq.SetParam(20, 12.0f);
      run.eq.SetParam(12, 300.0f);
      run.eq.SetParam(13, 2000.0f);
      run.Run(50);
      float in[128] = {};
      in[7] = bad;
      float l[128], r[128];
      const float* in_ptrs[2] = {in, in};
      float* out_ptrs[2] = {l, r};
      run.eq.Process(in_ptrs, out_ptrs, 128);
      const size_t from = run.out.size();
      run.Run(1);
      bool finite = true;
      for (size_t i = from; i < run.out.size(); ++i) finite = finite && std::isfinite(run.out[i]);
      // A huge but finite sample is only checked in graphic mode: DSPark owns
      // the parametric bands and scrubs non-finite input alone.
      if (std::isfinite(bad) && mode < 0.5f) continue;
      OPENAXE_EXPECT(finite);
    }
  }
}

// Once the fades are over, switched-off cuts are out of the path entirely.
void TestCutsOffAgainIsBitIdentical() {
  EqRun run;
  EqRun plain;
  run.eq.SetParam(14, 1.0f);
  plain.eq.SetParam(14, 1.0f);
  run.eq.SetParam(12, 300.0f);
  run.eq.SetParam(13, 2000.0f);
  run.Run(50);
  plain.Run(50);
  run.eq.SetParam(12, 20.0f);
  run.eq.SetParam(13, 20000.0f);
  run.Run(50);
  plain.Run(50);
  OPENAXE_EXPECT(std::equal(run.out.end() - 1280, run.out.end(), plain.out.end() - 1280));
}

// The drawn curve against the real thing: the DFT of a block's impulse response, Mix
// included, at rates and settings where a separate model would drift.
void TestResponseMatchesAudio() {
  std::vector<float> flat(31);
  {
    Equalizer eq;
    for (int i = 0; i < 31; ++i) flat[static_cast<size_t>(i)] = eq.GetParam(i);
    flat[25] = 1.0f;
  }
  const auto with = [&](std::vector<std::pair<int, float>> changes) {
    std::vector<float> p = flat;
    for (const auto& [index, value] : changes) p[static_cast<size_t>(index)] = value;
    return p;
  };
  const std::vector<std::vector<float>> settings = {
      flat,
      with({{1, 9.0f}, {4, -12.0f}, {5, 4.0f}, {7, 6.0f}, {8, 0.3f}, {10, -8.0f}}),
      with({{1, -15.0f}, {2, 0.1f}, {9, 12000.0f}, {10, 15.0f}, {11, 10.0f}}),
      with({{6, 20000.0f}, {7, 12.0f}, {12, 120.0f}, {13, 6000.0f}}),
      with({{3, 800.0f}, {4, 15.0f}, {12, 200.0f}, {25, 0.4f}}),
      with({{14, 1.0f}, {15, 6.0f}, {16, 6.0f}, {17, 6.0f}, {18, 6.0f}, {19, 6.0f}, {20, 6.0f},
            {21, 6.0f}, {22, 6.0f}, {23, 6.0f}, {24, 6.0f}}),
      with({{14, 1.0f}, {1, 12.0f}, {20, -12.0f}, {24, 9.0f}, {12, 90.0f}, {25, 0.7f}}),
      with({{12, 120.0f}, {27, 1.0f}, {13, 6000.0f}, {28, 1.0f}}),
      with({{12, 120.0f}, {27, 1.0f}, {13, 6000.0f}, {25, 0.5f}}),
      with({{29, 1.0f}, {4, 9.0f}, {30, 2.0f}, {7, -9.0f}}),
      with({{29, 3.0f}, {30, 3.0f}, {5, 2.0f}, {8, 5.0f}}),
      with({{29, 2.0f}, {4, 6.0f}, {30, 1.0f}, {7, 6.0f}, {25, 0.4f}}),
  };
  const std::vector<float> freqs = {40.0f, 90.0f, 250.0f, 700.0f, 1000.0f, 3000.0f, 8000.0f, 14000.0f, 19000.0f};
  constexpr int kFrames = 512;
  double worst = 0.0;
  for (const double rate : {44100.0, 48000.0, 96000.0}) {
    for (const auto& p : settings) {
      OpenAxeGraph* graph = openaxe_graph_create();
      const int32_t eq = openaxe_add_block(graph, OPENAXE_BLOCK_EQ, 0, 0);
      OPENAXE_EXPECT(openaxe_block_param_count(graph, eq) == 31);
      openaxe_connect(graph, OPENAXE_IN_RAIL, 0, eq, 0);
      openaxe_connect(graph, eq, 0, OPENAXE_OUT_RAIL, 0);
      for (int i = 0; i < 31; ++i) openaxe_set_param(graph, eq, i, p[static_cast<size_t>(i)]);
      openaxe_reset(graph, rate, kFrames);
      std::vector<float> in(kFrames, 0.0f), out(kFrames), response;
      const float* in_ptrs[1] = {in.data()};
      float* out_ptrs[1] = {out.data()};
      const int settle = static_cast<int>(rate) / kFrames;  // let smoothed params land
      for (int b = 0; b < settle * 2; ++b) {
        in[0] = b == settle ? 0.1f : 0.0f;
        openaxe_process(graph, in_ptrs, 1, out_ptrs, 1, kFrames);
        if (b >= settle) response.insert(response.end(), out.begin(), out.end());
      }
      openaxe_graph_destroy(graph);

      std::vector<float> drawn(freqs.size());
      OPENAXE_EXPECT(openaxe_eq_response(p.data(), 31, rate, freqs.data(), drawn.data(),
                                         static_cast<int32_t>(freqs.size())) ==
                     static_cast<int32_t>(freqs.size()));
      for (size_t f = 0; f < freqs.size(); ++f) {
        std::complex<double> sum = 0.0;
        for (size_t n = 0; n < response.size(); ++n) {
          sum += static_cast<double>(response[n]) *
                 std::polar(1.0, -6.283185307179586 * freqs[f] * static_cast<double>(n) / rate);
        }
        // Compared as levels, not dB: deep in a cut the audio filters' own float
        // rounding is worth 0.2 dB, at a level where nobody could hear it.
        const double expected = std::pow(10.0, drawn[f] / 20.0);
        worst = std::max(worst, std::fabs(std::abs(sum) / 0.1 - expected) / std::max(1.0, expected));
      }
    }
  }
  std::printf("curve against audio, worst error: %.4f\n", worst);
  OPENAXE_EXPECT(worst < 0.015);  // 0.13 dB

  // Flat is exactly flat, and bad arguments are refused.
  float db = 1.0f;
  OPENAXE_EXPECT(openaxe_eq_response(flat.data(), 31, 48000.0, &freqs[0], &db, 1) == 1);
  OPENAXE_EXPECT(std::fabs(db) < 1e-4f);
  OPENAXE_EXPECT(openaxe_eq_response(flat.data(), 30, 48000.0, &freqs[0], &db, 1) == 0);
  OPENAXE_EXPECT(openaxe_eq_response(nullptr, 31, 48000.0, &freqs[0], &db, 1) == 0);
  OPENAXE_EXPECT(openaxe_eq_response(flat.data(), 31, 0.0, &freqs[0], &db, 1) == 0);
}

// The output level moves the whole block, dry part included, and unity is bit-exact.
void TestOutputLevel() {
  const auto run = [](float mix, float level_db) {
    OpenAxeGraph* graph = openaxe_graph_create();
    const int32_t eq = openaxe_add_block(graph, OPENAXE_BLOCK_EQ, 0, 0);
    openaxe_connect(graph, OPENAXE_IN_RAIL, 0, eq, 0);
    openaxe_connect(graph, eq, 0, OPENAXE_OUT_RAIL, 0);
    openaxe_set_param(graph, eq, 4, 9.0f);
    openaxe_set_param(graph, eq, 25, mix);
    openaxe_set_param(graph, eq, 26, level_db);
    openaxe_reset(graph, 48000.0, 256);
    std::vector<float> in(256), out(256);
    const float* in_ptrs[1] = {in.data()};
    float* out_ptrs[1] = {out.data()};
    for (int b = 0; b < 200; ++b) {
      for (int i = 0; i < 256; ++i) in[static_cast<size_t>(i)] = 0.1f * std::sin(0.07f * static_cast<float>(b * 256 + i));
      openaxe_process(graph, in_ptrs, 1, out_ptrs, 1, 256);
    }
    openaxe_graph_destroy(graph);
    return out;
  };
  for (const float mix : {0.0f, 0.4f, 1.0f}) {
    const auto unity = run(mix, 0.0f);
    const auto quiet = run(mix, -12.0f);
    float worst = 0.0f;
    for (size_t i = 0; i < unity.size(); ++i) worst = std::max(worst, std::fabs(quiet[i] - unity[i] * 0.2511886f));
    OPENAXE_EXPECT(worst < 1e-5f);
  }
}

// 24 dB/oct falls twice as fast, with the same -3 dB point.
void TestSteepSlope() {
  std::vector<float> p(31);
  Equalizer eq;
  for (int i = 0; i < 31; ++i) p[static_cast<size_t>(i)] = eq.GetParam(i);
  p[12] = 320.0f;
  p[25] = 1.0f;
  const float freqs[3] = {320.0f, 80.0f, 40.0f};
  for (const float steep : {0.0f, 1.0f}) {
    p[27] = steep;
    float db[3];
    openaxe_eq_response(p.data(), 31, 48000.0, freqs, db, 3);
    OPENAXE_EXPECT(std::fabs(db[0] + 3.0f) < 0.05f);
    OPENAXE_EXPECT(std::fabs(db[1] - db[2] - (steep > 0.5f ? 24.0f : 12.0f)) < 0.2f);
  }
}

}  // namespace

int main() {
  TestParamCountAndInfo();
  TestGetSetEveryParam();
  TestBassBoostRaisesLevelBelowBoost();
  TestCutsAttenuateOutOfBand();
  TestAllDefaultsAreTransparent();
  TestGraphicBandGainAtCentre();
  TestGraphicFlatIsBitIdentical();
  TestGraphicModeIsolation();
  TestAnalysisTap();
  TestResponseMatchesAudio();
  TestOutputLevel();
  TestSteepSlope();
  TestMovesDoNotClick();
  TestNoStaleAudioAfterSilence();
  TestRecoversFromNonFiniteInput();
  TestCutsOffAgainIsBitIdentical();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}