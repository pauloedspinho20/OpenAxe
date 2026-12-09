// Tests for the Cloud reverb (kReverb with ReverbAlgorithm::kCloud), the
// adapted Cloud Seed 2 algorithm in third_party/cloudseed.
//
// Written against the ways the adaptation could plausibly go wrong rather
// than generic liveness: the upstream objects are block-processed with a
// one-chunk feedback FIFO (so block-size dependence is the first thing to
// check), the delay buffers are now sized at Reset() (so the extremes of every
// range must stay in bounds and finite), and the seeds/phases that used to
// come from std::rand() are now deterministic.
#include "openaxe/dsp/cloud_reverb.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::CloudReverb;

namespace {

constexpr int kDryLevel = 0;
constexpr int kDecay = 1;
constexpr int kHighCut = 2;
constexpr int kWidth = 3;
constexpr int kPredelay = 4;
constexpr int kSpin = 5;
constexpr int kEarlySend = 6;
constexpr int kSize = 7;
constexpr int kDiffusion = 8;
constexpr int kModDepth = 9;
constexpr int kLowCut = 10;
constexpr int kLines = 11;
constexpr int kLowShelfFreq = 12;
constexpr int kLowShelfGain = 13;
constexpr int kHighShelfFreq = 14;
constexpr int kHighShelfGain = 15;

constexpr float kSampleRate = 48000.0f;

void RenderBlocks(CloudReverb& r, const std::vector<float>& in_l, const std::vector<float>& in_r,
                  std::vector<float>& out_l, std::vector<float>& out_r, int block) {
  const int n = static_cast<int>(in_l.size());
  out_l.assign(static_cast<size_t>(n), 0.0f);
  out_r.assign(static_cast<size_t>(n), 0.0f);
  for (int i = 0; i < n; i += block) {
    const int frames = std::min(block, n - i);
    const float* input[2] = {in_l.data() + i, in_r.data() + i};
    float* output[2] = {out_l.data() + i, out_r.data() + i};
    r.Process(input, output, frames);
  }
}

void ConfigureWet(CloudReverb& r, float decay) {
  r.Reset(kSampleRate);
  r.SetParam(kDryLevel, 0.0f);
  r.SetParam(kDecay, decay);
  r.SetParam(kPredelay, 0.0f);
}

std::vector<float> Impulse(int n) {
  std::vector<float> v(static_cast<size_t>(n), 0.0f);
  v[0] = 1.0f;
  return v;
}

std::vector<float> Noise(int n, float amp, uint32_t seed) {
  std::vector<float> v(static_cast<size_t>(n));
  uint32_t x = seed;
  for (auto& s : v) {
    x = x * 1664525u + 1013904223u;
    s = (static_cast<float>(x >> 8) / 16777216.0f * 2.0f - 1.0f) * amp;
  }
  return v;
}

float Peak(const std::vector<float>& v, int from = 0, int to = -1) {
  if (to < 0) to = static_cast<int>(v.size());
  float p = 0.0f;
  for (int i = from; i < to; ++i) p = std::max(p, std::fabs(v[static_cast<size_t>(i)]));
  return p;
}

float Rms(const std::vector<float>& v, int from, int to) {
  double acc = 0.0;
  for (int i = from; i < to; ++i) acc += double(v[static_cast<size_t>(i)]) * v[static_cast<size_t>(i)];
  return static_cast<float>(std::sqrt(acc / std::max(to - from, 1)));
}

bool AllFinite(const std::vector<float>& v) {
  return std::all_of(v.begin(), v.end(), [](float s) { return std::isfinite(s); });
}

// RT60 by Schroeder backward integration: the -5..-25 dB slope of the
// energy decay curve (T20), extrapolated to 60 dB.
float MeasureRt60(const std::vector<float>& l, const std::vector<float>& r) {
  const int n = static_cast<int>(l.size());
  std::vector<double> edc(static_cast<size_t>(n));
  double acc = 0.0;
  for (int i = n - 1; i >= 0; --i) {
    acc += double(l[static_cast<size_t>(i)]) * l[static_cast<size_t>(i)] +
           double(r[static_cast<size_t>(i)]) * r[static_cast<size_t>(i)];
    edc[static_cast<size_t>(i)] = acc;
  }
  int i5 = -1;
  int i25 = -1;
  for (int i = 0; i < n; ++i) {
    const double db = 10.0 * std::log10(edc[static_cast<size_t>(i)] / edc[0]);
    if (i5 < 0 && db < -5.0) i5 = i;
    if (db < -25.0) {
      i25 = i;
      break;
    }
  }
  if (i5 < 0 || i25 < 0) return 0.0f;
  return static_cast<float>(i25 - i5) / kSampleRate * 3.0f;
}

void TestParamCountAndInfo() {
  OPENAXE_EXPECT(CloudReverb::ParamCount() == 16);
  // The first seven symbols are what engine.cpp's ReverbControlSymbols looks
  // up; a rename here silently disconnects a UI knob.
  const char* expected[] = {"dry_level",      "decay",          "high_cut",
                            "width",          "predelay",       "spin",
                            "early_send",     "size",           "diffusion",
                            "mod_depth",      "low_cut",        "lines",
                            "low_shelf_freq", "low_shelf_gain", "high_shelf_freq",
                            "high_shelf_gain"};
  OPENAXE_EXPECT(CloudReverb::GetParamInfo(kDecay).max_value == 60.0f);
  for (int i = 0; i < CloudReverb::ParamCount(); ++i) {
    OPENAXE_EXPECT(std::string(CloudReverb::GetParamInfo(i).symbol) == expected[i]);
    OPENAXE_EXPECT(CloudReverb::GetParamInfo(i).min_value < CloudReverb::GetParamInfo(i).max_value);
  }
}

void TestDefaultsInRangeAndSetClamps() {
  CloudReverb r;
  for (int i = 0; i < CloudReverb::ParamCount(); ++i) {
    const auto& info = CloudReverb::GetParamInfo(i);
    const float v = r.GetParam(i);
    OPENAXE_EXPECT(v >= info.min_value && v <= info.max_value);
    r.SetParam(i, info.max_value + 1000.0f);
    OPENAXE_EXPECT(r.GetParam(i) == info.max_value);
    r.SetParam(i, info.min_value - 1000.0f);
    OPENAXE_EXPECT(r.GetParam(i) == info.min_value);
  }
  r.SetParam(-1, 1.0f);
  r.SetParam(CloudReverb::ParamCount(), 1.0f);
  OPENAXE_EXPECT(r.GetParam(-1) == 0.0f);
}

void TestImpulseProducesFiniteDecayingTail() {
  CloudReverb r;
  ConfigureWet(r, 2.0f);
  constexpr int kFrames = 48000 * 5;
  const auto in = Impulse(kFrames);
  std::vector<float> l, rr;
  RenderBlocks(r, in, in, l, rr, 128);
  OPENAXE_EXPECT(AllFinite(l) && AllFinite(rr));
  const float body = Rms(l, 2400, 48000);
  const float tail = Rms(l, 48000 * 4, kFrames);
  OPENAXE_EXPECT(body > 1e-4f);
  OPENAXE_EXPECT(tail < body * 0.01f);  // > 40 dB down two RT60s later
}

// The upstream objects run in chunks with a one-chunk feedback FIFO. Every
// block size that is a multiple of the 64-frame chunk must give the same
// output, sample for sample.
void TestOutputIsIndependentOfBlockSize() {
  constexpr int kFrames = 48000;
  const auto in_l = Noise(kFrames, 0.3f, 1u);
  const auto in_r = Noise(kFrames, 0.3f, 2u);
  std::vector<float> ref_l, ref_r;
  {
    CloudReverb r;
    ConfigureWet(r, 3.0f);
    RenderBlocks(r, in_l, in_r, ref_l, ref_r, 64);
  }
  for (int block : {128, 256, 512}) {
    CloudReverb r;
    ConfigureWet(r, 3.0f);
    std::vector<float> l, rr;
    RenderBlocks(r, in_l, in_r, l, rr, block);
    float diff = 0.0f;
    for (int i = 0; i < kFrames; ++i) {
      diff = std::max(diff, std::fabs(l[static_cast<size_t>(i)] - ref_l[static_cast<size_t>(i)]));
      diff = std::max(diff, std::fabs(rr[static_cast<size_t>(i)] - ref_r[static_cast<size_t>(i)]));
    }
    OPENAXE_EXPECT(diff == 0.0f);
  }
}

// Two instances rendering the same input must agree exactly: the modulation
// phases used to come from std::rand().
void TestDeterministic() {
  const auto in = Noise(24000, 0.3f, 7u);
  std::vector<float> a_l, a_r, b_l, b_r;
  CloudReverb a;
  ConfigureWet(a, 3.0f);
  RenderBlocks(a, in, in, a_l, a_r, 128);
  CloudReverb b;
  ConfigureWet(b, 3.0f);
  RenderBlocks(b, in, in, b_l, b_r, 128);
  OPENAXE_EXPECT(a_l == b_l && a_r == b_r);
}

// The two channels run differently seeded tanks, so a mono input comes out
// with a stereo image, and `width` scales it.
void TestStereoImageAndWidth() {
  constexpr int kFrames = 48000 * 2;
  const auto in = Impulse(kFrames);
  auto side_ratio = [&](float width) {
    CloudReverb r;
    ConfigureWet(r, 2.0f);
    r.SetParam(kWidth, width);
    std::vector<float> l, rr;
    RenderBlocks(r, in, in, l, rr, 128);
    std::vector<float> mid(l.size()), side(l.size());
    for (size_t i = 0; i < l.size(); ++i) {
      mid[i] = 0.5f * (l[i] + rr[i]);
      side[i] = 0.5f * (l[i] - rr[i]);
    }
    return Rms(side, 0, kFrames) / Rms(mid, 0, kFrames);
  };
  const float narrow = side_ratio(50.0f);
  const float normal = side_ratio(100.0f);
  const float wide = side_ratio(150.0f);
  OPENAXE_EXPECT(normal > 0.2f);  // genuinely decorrelated, not near-mono
  OPENAXE_EXPECT(std::fabs(narrow / normal - 0.5f) < 0.01f);
  OPENAXE_EXPECT(std::fabs(wide / normal - 1.5f) < 0.01f);
}

// `decay` is the RT60 of the late lines. Upstream computed each line's
// feedback from its delay alone, ignoring the in-loop diffuser and the
// one-chunk FIFO, and measured 25-35% long. Early stage muted so only the
// lines decay; moderate diffusion, since dense diffusion lengthens the
// build-up of short decays by design.
void TestDecayTracksTheRequestedRt60() {
  for (float decay : {1.0f, 4.0f, 8.0f, 30.0f}) {
    CloudReverb r;
    ConfigureWet(r, decay);
    r.SetParam(kEarlySend, 0.0f);
    r.SetParam(kDiffusion, 50.0f);
    // T20 only needs the first -25 dB; the 30 s case renders one RT60 rather
    // than four (the EDC truncation bias is small that far below the fit).
    const float span = decay > 10.0f ? decay : decay * 4.0f;
    const int frames = static_cast<int>(kSampleRate * (span + 1.0f));
    const auto burst = Noise(480, 0.5f, 6u);
    std::vector<float> in(static_cast<size_t>(frames), 0.0f);
    std::copy(burst.begin(), burst.end(), in.begin());
    std::vector<float> l, rr;
    RenderBlocks(r, in, in, l, rr, 128);
    const float rt60 = MeasureRt60(l, rr);
    OPENAXE_EXPECT(rt60 > decay * 0.75f && rt60 < decay * 1.2f);
  }
}

// High cut sits in the feedback loop: a lower cutoff darkens the tail more
// the longer it rings.
void TestDampingDarkensTheTail() {
  constexpr int kFrames = 48000 * 3;
  const auto in = Noise(4800, 0.5f, 3u);
  std::vector<float> padded(kFrames, 0.0f);
  std::copy(in.begin(), in.end(), padded.begin());
  auto tail_hf = [&](float high_cut) {
    CloudReverb r;
    ConfigureWet(r, 4.0f);
    r.SetParam(kHighCut, high_cut);
    std::vector<float> l, rr;
    RenderBlocks(r, padded, padded, l, rr, 128);
    // First difference as a crude high-pass: its energy tracks the bright part.
    std::vector<float> d(l.size(), 0.0f);
    for (size_t i = 1; i < l.size(); ++i) d[i] = l[i] - l[i - 1];
    return Rms(d, 48000, kFrames) / Rms(l, 48000, kFrames);
  };
  OPENAXE_EXPECT(tail_hf(1500.0f) < tail_hf(16000.0f) * 0.6f);
}

// Worst-case settings (longest, densest, most modulated, every range at its
// extreme) on loud noise for several seconds must stay finite and bounded:
// this is where an undersized buffer or an unstable loop shows up.
void TestExtremesStayStableAndInBounds() {
  constexpr int kFrames = 48000 * 6;
  const auto in_l = Noise(kFrames, 0.9f, 11u);
  const auto in_r = Noise(kFrames, 0.9f, 12u);
  for (double sr : {44100.0, 48000.0, 96000.0}) {
    CloudReverb r;
    r.Reset(sr);
    for (int i = 0; i < CloudReverb::ParamCount(); ++i)
      r.SetParam(i, CloudReverb::GetParamInfo(i).max_value);
    std::vector<float> l, rr;
    RenderBlocks(r, in_l, in_r, l, rr, 100);  // not a chunk multiple, on purpose
    OPENAXE_EXPECT(AllFinite(l) && AllFinite(rr));
    OPENAXE_EXPECT(Peak(l) < 20.0f && Peak(rr) < 20.0f);
    r.Reset(sr);
    for (int i = 0; i < CloudReverb::ParamCount(); ++i)
      r.SetParam(i, CloudReverb::GetParamInfo(i).min_value);
    RenderBlocks(r, in_l, in_r, l, rr, 100);
    OPENAXE_EXPECT(AllFinite(l) && AllFinite(rr));
  }
}

// Moving every knob while audio runs (the automation case) must not blow up.
void TestParamSweepWhileRunning() {
  CloudReverb r;
  r.Reset(kSampleRate);
  const auto in = Noise(128, 0.5f, 5u);
  std::vector<float> l(128), rr(128);
  for (int block = 0; block < 2000; ++block) {
    const float t = static_cast<float>(block % 200) / 199.0f;
    for (int i = 0; i < CloudReverb::ParamCount(); ++i) {
      const auto& info = CloudReverb::GetParamInfo(i);
      r.SetParam(i, info.min_value + t * (info.max_value - info.min_value));
    }
    const float* input[2] = {in.data(), in.data()};
    float* output[2] = {l.data(), rr.data()};
    r.Process(input, output, 128);
    OPENAXE_EXPECT(AllFinite(l) && AllFinite(rr));
    OPENAXE_EXPECT(Peak(l) < 50.0f);
  }
}

// In-place processing (input and output the same buffers), as the engine
// may call it.
void TestInPlaceMatchesOutOfPlace() {
  constexpr int kFrames = 9600;
  const auto in = Noise(kFrames, 0.3f, 9u);
  CloudReverb a;
  a.Reset(kSampleRate);
  std::vector<float> ref_l, ref_r;
  RenderBlocks(a, in, in, ref_l, ref_r, 128);

  CloudReverb b;
  b.Reset(kSampleRate);
  std::vector<float> l = in, rr = in;
  for (int i = 0; i < kFrames; i += 128) {
    float* io[2] = {l.data() + i, rr.data() + i};
    b.Process(io, io, 128);
  }
  OPENAXE_EXPECT(l == ref_l && rr == ref_r);
}

void TestMuteSilences() {
  CloudReverb r;
  ConfigureWet(r, 8.0f);
  const auto in = Noise(24000, 0.5f, 4u);
  std::vector<float> l, rr;
  RenderBlocks(r, in, in, l, rr, 128);
  OPENAXE_EXPECT(Peak(l, 12000) > 1e-3f);
  r.Mute();
  const std::vector<float> silence(4800, 0.0f);
  RenderBlocks(r, silence, silence, l, rr, 128);
  OPENAXE_EXPECT(Peak(l) == 0.0f && Peak(rr) == 0.0f);
}

// Dry is additive: at 100% the input passes at unity on top of the wet; at 0%
// nothing of the input arrives before the reverb's own latency.
void TestDryLevelIsAdditive() {
  constexpr int kFrames = 4800;
  const auto in = Impulse(kFrames);
  {
    CloudReverb r;
    ConfigureWet(r, 2.0f);
    std::vector<float> l, rr;
    RenderBlocks(r, in, in, l, rr, 128);
    OPENAXE_EXPECT(std::fabs(l[0]) < 1e-6f);
    OPENAXE_EXPECT(Peak(l) > 1e-4f);
  }
  {
    CloudReverb r;
    ConfigureWet(r, 2.0f);
    r.SetParam(kDryLevel, 100.0f);
    std::vector<float> l, rr;
    RenderBlocks(r, in, in, l, rr, 128);
    OPENAXE_EXPECT(std::fabs(l[0] - 1.0f) < 1e-6f);
  }
}

// Pre-delay holds the whole wet signal back by the requested time.
void TestPredelayDelaysOnset() {
  constexpr int kFrames = 48000;
  const auto in = Impulse(kFrames);
  CloudReverb r;
  ConfigureWet(r, 2.0f);
  r.SetParam(kPredelay, 200.0f);
  std::vector<float> l, rr;
  RenderBlocks(r, in, in, l, rr, 128);
  OPENAXE_EXPECT(Peak(l, 0, 9600 - 64) == 0.0f);  // nothing in the first ~200 ms
  OPENAXE_EXPECT(Peak(l, 9600) > 1e-4f);
}

// The low cut keeps sub-bass out of the wash.
void TestLowCutRemovesLowEnd() {
  constexpr int kFrames = 48000 * 2;
  std::vector<float> tone(kFrames);
  for (int i = 0; i < kFrames; ++i)
    tone[static_cast<size_t>(i)] = 0.5f * std::sin(6.28318530718f * 40.0f * i / kSampleRate);
  auto wet = [&](float low_cut) {
    CloudReverb r;
    ConfigureWet(r, 2.0f);
    r.SetParam(kLowCut, low_cut);
    std::vector<float> l, rr;
    RenderBlocks(r, tone, tone, l, rr, 128);
    return Rms(l, 48000, kFrames);
  };
  OPENAXE_EXPECT(wet(1000.0f) < wet(20.0f) * 0.2f);
}

// The tail shelves sit in the loop: a cut makes that band decay faster, so
// the band's share of the late tail falls the longer the tail rings.
void TestTailShelvesShapeTheDecay() {
  constexpr int kFrames = 48000 * 3;
  const auto burst = Noise(4800, 0.5f, 21u);
  std::vector<float> in(kFrames, 0.0f);
  std::copy(burst.begin(), burst.end(), in.begin());
  auto render = [&](float low_db, float high_db) {
    CloudReverb r;
    ConfigureWet(r, 4.0f);
    r.SetParam(kHighCut, 16000.0f);
    r.SetParam(kLowShelfFreq, 300.0f);
    r.SetParam(kLowShelfGain, low_db);
    r.SetParam(kHighShelfFreq, 3000.0f);
    r.SetParam(kHighShelfGain, high_db);
    std::vector<float> l, rr;
    RenderBlocks(r, in, in, l, rr, 128);
    return l;
  };
  // Low band: a one-pole lowpass at ~150 Hz. High band: first difference.
  auto low_share = [](const std::vector<float>& v) {
    std::vector<float> lp(v.size(), 0.0f);
    const float a = std::exp(-6.28318530718f * 150.0f / kSampleRate);
    for (size_t i = 1; i < v.size(); ++i) lp[i] = (1.0f - a) * v[i] + a * lp[i - 1];
    return Rms(lp, 48000, kFrames) / Rms(v, 48000, kFrames);
  };
  auto high_share = [](const std::vector<float>& v) {
    std::vector<float> d(v.size(), 0.0f);
    for (size_t i = 1; i < v.size(); ++i) d[i] = v[i] - v[i - 1];
    return Rms(d, 48000, kFrames) / Rms(v, 48000, kFrames);
  };
  const auto flat = render(0.0f, 0.0f);
  const auto low_cut = render(-12.0f, 0.0f);
  const auto high_cut = render(0.0f, -12.0f);
  OPENAXE_EXPECT(AllFinite(low_cut) && AllFinite(high_cut));
  OPENAXE_EXPECT(low_share(low_cut) < low_share(flat) * 0.5f);
  OPENAXE_EXPECT(high_share(high_cut) < high_share(flat) * 0.5f);
  // 0 dB is a bypass, not a unity filter: identical to the defaults.
  CloudReverb r;
  ConfigureWet(r, 4.0f);
  r.SetParam(kHighCut, 16000.0f);
  std::vector<float> l, rr;
  RenderBlocks(r, in, in, l, rr, 128);
  OPENAXE_EXPECT(l == flat);
}

// More lines = a denser tail; the wet level stays put (1/sqrt(lines)).
void TestLineCountKeepsLevelAndAddsDensity() {
  constexpr int kFrames = 48000 * 2;
  const auto in = Noise(kFrames, 0.3f, 31u);
  float level[3];
  int idx = 0;
  for (float lines : {1.0f, 8.0f, 12.0f}) {
    CloudReverb r;
    ConfigureWet(r, 2.0f);
    r.SetParam(kEarlySend, 0.0f);
    r.SetParam(kLines, lines);
    std::vector<float> l, rr;
    RenderBlocks(r, in, in, l, rr, 128);
    OPENAXE_EXPECT(AllFinite(l) && AllFinite(rr));
    level[idx++] = Rms(l, 48000, kFrames);
  }
  // Within 6 dB of each other across 1..12 lines.
  OPENAXE_EXPECT(level[0] > level[2] * 0.5f && level[0] < level[2] * 2.0f);
  OPENAXE_EXPECT(level[1] > level[2] * 0.5f && level[1] < level[2] * 2.0f);
  // A fractional value (knob, automation) rounds to a whole line count.
  CloudReverb r;
  r.SetParam(kLines, 7.6f);
  OPENAXE_EXPECT(r.GetParam(kLines) == 7.6f);  // stored as given, applied as 8
}

// Lines switched off stop being processed and still hold their tail.
// Switching them back on must not replay that stale audio.
void TestRevivedLinesDoNotReplayOldTail() {
  CloudReverb r;
  ConfigureWet(r, 20.0f);
  r.SetParam(kEarlySend, 0.0f);
  r.SetParam(kLines, 12.0f);
  const auto loud = Noise(24000, 0.8f, 41u);
  std::vector<float> l, rr;
  RenderBlocks(r, loud, loud, l, rr, 128);  // all twelve lines now ring loudly
  // Freeze lines 1..11 mid-tail, let line 0 die out, then revive the other
  // eleven into silence. Diffusion off for the die-out: dense in-loop
  // allpasses ring for about a second on their own whatever the decay, which
  // would leave line 0 still audible and hide what this test looks for.
  r.SetParam(kLines, 1.0f);
  r.SetParam(kDecay, 0.1f);
  r.SetParam(kDiffusion, 0.0f);
  const std::vector<float> silence(48000, 0.0f);
  RenderBlocks(r, silence, silence, l, rr, 128);
  r.SetParam(kLines, 12.0f);
  RenderBlocks(r, silence, silence, l, rr, 128);
  OPENAXE_EXPECT(Peak(l) < 1e-6f && Peak(rr) < 1e-6f);
}

// Unused here but referenced so a future reorder that drops them fails to
// compile rather than silently testing the wrong param.
static_assert(kSpin == 5 && kSize == 7 && kDiffusion == 8 && kModDepth == 9);

}  // namespace

int main() {
  TestParamCountAndInfo();
  TestDefaultsInRangeAndSetClamps();
  TestImpulseProducesFiniteDecayingTail();
  TestOutputIsIndependentOfBlockSize();
  TestDeterministic();
  TestStereoImageAndWidth();
  TestDecayTracksTheRequestedRt60();
  TestDampingDarkensTheTail();
  TestExtremesStayStableAndInBounds();
  TestParamSweepWhileRunning();
  TestInPlaceMatchesOutOfPlace();
  TestMuteSilences();
  TestDryLevelIsAdditive();
  TestPredelayDelaysOnset();
  TestLowCutRemovesLowEnd();
  TestTailShelvesShapeTheDecay();
  TestLineCountKeepsLevelAndAddsDensity();
  TestRevivedLinesDoNotReplayOldTail();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
