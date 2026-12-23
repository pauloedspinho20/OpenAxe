// The Mono Synth block wrapper (issue #592): params, config sanitizing, MIDI
// and tracked-pitch note sources, tracking readout, realtime safety.

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <vector>

#include "openaxe/dsp/synth_block.h"
#include "test_harness.h"

namespace {
std::atomic<bool> g_count_allocs{false};
std::atomic<int> g_allocs{0};
}  // namespace

void* operator new(std::size_t size) {
  if (g_count_allocs.load(std::memory_order_relaxed)) g_allocs.fetch_add(1, std::memory_order_relaxed);
  if (void* p = std::malloc(size == 0 ? 1 : size)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

namespace {

using openaxe::dsp::OscRange;
using openaxe::dsp::SynthBlock;
using openaxe::dsp::SynthConfig;
using openaxe::dsp::SynthInputMode;
using openaxe::dsp::SynthSource;
using openaxe::dsp::SynthWave;
using openaxe::dsp::TrackerProfile;

constexpr double kFs = 48000.0;
constexpr int kBlock = 128;

int ParamIndex(const char* symbol) {
  for (int i = 0; i < SynthBlock::ParamCount(); ++i)
    if (std::strcmp(SynthBlock::GetParamInfo(i).symbol, symbol) == 0) return i;
  return -1;
}

// Runs `seconds` of `input` (mono, duplicated to both channels) and returns
// the left output.
std::vector<float> Run(SynthBlock& block, const std::vector<float>& input) {
  std::vector<float> out(input.size(), 0.0f), right(input.size(), 0.0f);
  for (size_t pos = 0; pos < input.size(); pos += kBlock) {
    const int n = static_cast<int>(std::min<size_t>(kBlock, input.size() - pos));
    const float* in[2] = {input.data() + pos, input.data() + pos};
    float* o[2] = {out.data() + pos, right.data() + pos};
    block.Process(in, o, n);
  }
  return out;
}

double Rms(const std::vector<float>& x, size_t from, size_t to) {
  double s = 0.0;
  for (size_t i = from; i < to; ++i) s += static_cast<double>(x[i]) * x[i];
  return std::sqrt(s / static_cast<double>(std::max<size_t>(1, to - from)));
}

// Fundamental by normalized autocorrelation: the first lag whose peak is
// within 90% of the best (60 Hz..2 kHz).
double Frequency(const std::vector<float>& x, size_t from, size_t to) {
  const int lo = static_cast<int>(kFs / 2000.0), hi = static_cast<int>(kFs / 60.0);
  const size_t len = to - from - static_cast<size_t>(hi);
  std::vector<double> r(static_cast<size_t>(hi + 2), 0.0);
  for (int lag = lo; lag <= hi + 1; ++lag) {
    double num = 0.0, den = 0.0;
    for (size_t i = from; i < from + len; ++i) {
      num += static_cast<double>(x[i]) * x[i + static_cast<size_t>(lag)];
      den += static_cast<double>(x[i]) * x[i] + static_cast<double>(x[i + static_cast<size_t>(lag)]) * x[i + static_cast<size_t>(lag)];
    }
    r[static_cast<size_t>(lag)] = den > 0.0 ? 2.0 * num / den : 0.0;
  }
  double best = 0.0;
  for (int lag = lo + 1; lag <= hi; ++lag) best = std::max(best, r[static_cast<size_t>(lag)]);
  for (int lag = lo + 1; lag <= hi; ++lag) {
    const size_t k = static_cast<size_t>(lag);
    if (r[k] >= 0.9 * best && r[k] >= r[k - 1] && r[k] >= r[k + 1]) {
      const double d = r[k - 1] - 2.0 * r[k] + r[k + 1];
      const double off = d < 0.0 ? 0.5 * (r[k - 1] - r[k + 1]) / d : 0.0;
      return kFs / (lag + off);
    }
  }
  return 0.0;
}

// A plucked string (Karplus-Strong) at `midi`, from 0.1 s.
std::vector<float> Pluck(double midi, double seconds, double amp) {
  const double hz = 440.0 * std::pow(2.0, (midi - 69.0) / 12.0);
  const int n = static_cast<int>(std::lround(kFs / hz));
  std::vector<float> line(static_cast<size_t>(n));
  uint32_t r = 12345;
  for (auto& v : line) {
    r = r * 1664525u + 1013904223u;
    v = static_cast<float>(amp * ((r >> 8) / 8388608.0 - 1.0));
  }
  std::vector<float> out(static_cast<size_t>(seconds * kFs), 0.0f);
  size_t k = 0;
  float prev = 0.0f;
  for (size_t i = static_cast<size_t>(0.1 * kFs); i < out.size(); ++i) {
    const float v = line[k];
    line[k] = 0.998f * 0.5f * (v + prev);
    prev = v;
    out[i] = v;
    k = (k + 1) % line.size();
  }
  return out;
}

void TestParams() {
  OPENAXE_EXPECT(SynthBlock::ParamCount() == 31);
  OPENAXE_EXPECT(SynthBlock::ParamCount() <= 32);  // the automation stride
  SynthBlock block;
  for (int i = 0; i < SynthBlock::ParamCount(); ++i) {
    const auto& info = SynthBlock::GetParamInfo(i);
    const float v = block.GetParam(i);
    OPENAXE_EXPECT(v >= info.min_value && v <= info.max_value);
  }
  const int cutoff = ParamIndex("cutoff");
  OPENAXE_EXPECT(cutoff == 7);
  block.SetParam(cutoff, 1e9f);
  OPENAXE_EXPECT(block.GetParam(cutoff) == 20000.0f);
  block.SetParam(cutoff, std::nanf(""));
  OPENAXE_EXPECT(block.GetParam(cutoff) == 20000.0f);
  OPENAXE_EXPECT(ParamIndex("level") == 30);
}

void TestConfigSanitize() {
  SynthConfig c;
  c.osc_wave[2] = SynthWave::kShark;  // OSC3 has reverse saw instead
  c.osc_wave[0] = SynthWave::kReverseSaw;  // OSC1/2 don't
  c.osc_range[1] = static_cast<OscRange>(42);
  c.octave = 7;
  c.midi_channel = 99;
  c.input_mode = SynthInputMode::kHex;  // not implemented yet
  OPENAXE_EXPECT(!openaxe::dsp::SanitizeSynthConfig(c));
  OPENAXE_EXPECT(c.osc_wave[2] == SynthWave::kReverseSaw);
  OPENAXE_EXPECT(c.osc_wave[0] == SynthWave::kNarrowPulse);
  OPENAXE_EXPECT(c.osc_range[1] == OscRange::k2);
  OPENAXE_EXPECT(c.octave == 2 && c.midi_channel == 16);
  OPENAXE_EXPECT(c.input_mode == SynthInputMode::kRig);
  SynthConfig ok;
  OPENAXE_EXPECT(openaxe::dsp::SanitizeSynthConfig(ok));
}

void TestMidiSource() {
  SynthBlock block;
  block.Reset(kFs, kBlock);
  SynthConfig c;
  c.source = SynthSource::kMidi;
  c.midi_channel = 2;
  block.SetConfig(c);
  block.SetParam(ParamIndex("blend"), 1.0f);
  std::vector<float> silence(static_cast<size_t>(0.3 * kFs), 0.0f);
  // Wrong channel: nothing.
  block.Midi(0, 0x90, 57, 100);
  OPENAXE_EXPECT(Rms(Run(block, silence), 0, silence.size()) < 1e-4);
  // Channel 2 (status nibble 1): A3 sounds.
  block.Midi(0, 0x91, 57, 100);
  const auto out = Run(block, silence);
  OPENAXE_EXPECT(Rms(out, 4800, out.size()) > 0.01);
  const double f = Frequency(out, 4800, out.size());
  OPENAXE_EXPECT(std::fabs(12.0 * std::log2(f / 220.0)) < 0.5);
}

// A key, pedal or bend held while a scene moves the block to another MIDI channel
// or source must not stay on for ever.
void TestNothingSticksWhenTheConfigChanges() {
  const std::vector<float> silence(kFs / 2, 0.0f);
  const auto sounds = [&](SynthBlock& block) {
    std::vector<float> l(kBlock), r(kBlock);
    const float* in[2] = {silence.data(), silence.data()};
    float* out[2] = {l.data(), r.data()};
    float peak = 0.0f;
    for (int i = 0; i < 400; ++i) {
      block.Process(in, out, kBlock);
      if (i < 380) continue;
      for (const float v : l) peak = std::max(peak, std::fabs(v));
    }
    return peak > 1e-4f;
  };
  for (const bool pedal : {false, true}) {
    for (const bool change_source : {false, true}) {
      SynthBlock block;
      block.Reset(kFs, kBlock);
      SynthConfig one;
      one.source = SynthSource::kMidi;
      one.midi_channel = 1;
      SynthConfig two = one;
      if (change_source) two.source = SynthSource::kPitch;
      else two.midi_channel = 2;
      block.SetConfig(one);
      block.Midi(0, 0x90, 60, 100);
      if (pedal) block.Midi(0, 0xB0, 64, 127);
      OPENAXE_EXPECT(sounds(block));
      block.SetConfig(two);
      OPENAXE_EXPECT(sounds(block) == !change_source);  // a held key plays on
      block.Midi(0, 0x82, 60, 0);  // another channel's key-up is not ours
      OPENAXE_EXPECT(sounds(block) == !change_source);
      block.Midi(0, 0x80, 60, 0);
      OPENAXE_EXPECT(!sounds(block));
      block.SetConfig(one);
      OPENAXE_EXPECT(!sounds(block));
      block.Midi(0, 0x90, 62, 100);
      block.Midi(0, 0x80, 62, 0);
      OPENAXE_EXPECT(!sounds(block));  // the pedal is up
    }
  }
}

void TestTrackedSource() {
  SynthBlock block;
  block.Reset(kFs, kBlock);
  SynthConfig c;
  c.source = SynthSource::kPitch;
  c.track_profile = TrackerProfile::kGuitar;
  block.SetConfig(c);
  const auto input = Pluck(52.0, 0.8, 0.3);  // E3
  const auto out = Run(block, input);
  // The synth sounds at the plucked note (blend 1: synth only).
  OPENAXE_EXPECT(Rms(out, static_cast<size_t>(0.3 * kFs), static_cast<size_t>(0.6 * kFs)) > 0.01);
  const double f = Frequency(out, static_cast<size_t>(0.3 * kFs), static_cast<size_t>(0.6 * kFs));
  OPENAXE_EXPECT(std::fabs(12.0 * std::log2(f / 164.81)) < 0.5);
  const auto t = block.Tracking();
  OPENAXE_EXPECT(t.gate);
  OPENAXE_EXPECT(std::fabs(12.0 * std::log2(t.hz / 164.81)) < 0.5);
  OPENAXE_EXPECT(t.confidence > 0.8f);
  // MIDI is ignored in pitch-only mode.
  SynthBlock quiet;
  quiet.Reset(kFs, kBlock);
  quiet.SetConfig(c);
  quiet.Midi(0, 0x90, 60, 100);
  OPENAXE_EXPECT(Rms(Run(quiet, std::vector<float>(9600, 0.0f)), 0, 9600) < 1e-4);
}

void TestNoAllocation() {
  SynthBlock block;
  block.Reset(kFs, kBlock);
  const auto input = Pluck(45.0, 1.0, 0.3);
  std::vector<float> l(kBlock), r(kBlock);
  float* o[2] = {l.data(), r.data()};
  SynthConfig c;
  g_allocs.store(0);
  g_count_allocs.store(true);
  for (size_t pos = 0; pos + kBlock <= input.size(); pos += kBlock) {
    if (pos == 48 * kBlock) {  // config and params mid-stream, profile switch included
      c.track_profile = TrackerProfile::kBass;
      c.source = SynthSource::kBoth;
      block.SetConfig(c);
      block.SetParam(7, 800.0f);
      block.Midi(0, 0x90, 40, 90);
    }
    const float* in[2] = {input.data() + pos, input.data() + pos};
    block.Process(in, o, kBlock);
  }
  g_count_allocs.store(false);
  OPENAXE_EXPECT(g_allocs.load() == 0);
}

void TestCpuBudget() {
  // Full voice (3 oscillators + noise + ladder drive + pitch tracker) over 10 s
  // of audio at 48 kHz / 128-frame blocks. In optimised builds the budget is
  // < 2% of one core (#588 D8); unoptimised Debug builds get headroom so CTest
  // in Debug stays deterministic.
  SynthBlock block;
  block.Reset(kFs, kBlock);
  SynthConfig c;
  c.source = SynthSource::kPitch;
  c.track_profile = TrackerProfile::kGuitar;
  block.SetConfig(c);
  block.SetParam(ParamIndex("osc3_level"), 0.5f);
  block.SetParam(ParamIndex("noise_level"), 0.1f);
  block.SetParam(ParamIndex("character"), 0.5f);

  const auto input = Pluck(52.0, 2.0, 0.3);
  std::vector<float> l(kBlock), r(kBlock);
  float* o[2] = {l.data(), r.data()};

  constexpr int kPasses = 5;  // 10 s of 48 kHz audio
  const auto t0 = std::chrono::steady_clock::now();
  for (int pass = 0; pass < kPasses; ++pass) {
    for (size_t pos = 0; pos + kBlock <= input.size(); pos += kBlock) {
      const float* in[2] = {input.data() + pos, input.data() + pos};
      block.Process(in, o, kBlock);
    }
  }
  const auto t1 = std::chrono::steady_clock::now();
  const double elapsed = std::chrono::duration<double>(t1 - t0).count();
  const double audio_secs = kPasses * (static_cast<double>(input.size()) / kFs);
  const double pct = 100.0 * elapsed / audio_secs;
  bool finite = true;
  for (int i = 0; i < kBlock; ++i) finite = finite && std::isfinite(l[i]) && std::isfinite(r[i]);
  OPENAXE_EXPECT(finite);
  if (std::getenv("SYNTH_BENCH_VERBOSE")) {
    std::printf("  SynthBlock CPU (pitch + 3 osc): %.3f%% of one core (48 kHz, 128 frames)\n", pct);
  }
  // Wall-clock timing under parallel `ctest -j` or shared CI VMs measures OS
  // scheduler contention; gate the strict < 2% assertion behind an opt-in env
  // var (matching pitch_tracker_test's PITCH_TRACKER_VERBOSE benchmark).
  if (std::getenv("SYNTH_BENCH_STRICT")) {
    OPENAXE_EXPECT(pct < 2.0);
  }
}

}  // namespace

int main() {
  TestParams();
  TestConfigSanitize();
  TestMidiSource();
  TestNothingSticksWhenTheConfigChanges();
  TestTrackedSource();
  TestNoAllocation();
  TestCpuBudget();
  if (openaxe::test::g_failures == 0) std::printf("synth_block_test: all passed\n");
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
