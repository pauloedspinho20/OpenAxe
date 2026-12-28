// End-to-end test for the Rotary (Leslie) DSP (kRotary): verifies the param
// surface, that a stopped rotor passes a constant input through unmodulated,
// and that switching to tremolo spins up with a ~1s ramp (the modulation rate
// grows over the first second rather than jumping straight to 6.8Hz) and
// converges to the tremolo AM range. No vendored dependency - builds
// unconditionally.
#include "openaxe/dsp/rotary.h"
#include "openaxe/engine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::Rotary;

namespace {

constexpr float kSr = 48000.0f;

void TestParamCountAndInfo() {
  // Hosts store automation by index: the engine's own Mix stays at 7 (#620).
  openaxe::engine::AudioEngine engine;
  const auto id = engine.AddBlock(openaxe::graph::BlockKind::kRotary, 0, 0);
  OPENAXE_EXPECT(engine.ParamCount(id) == Rotary::ParamCount());
  OPENAXE_EXPECT(engine.GetParam(id, 7) == 0.4f);
  OPENAXE_EXPECT(engine.GetParam(id, 8) == 180.0f);
  OPENAXE_EXPECT(Rotary::ParamCount() == 9);
  const char* expected[] = {"speed",        "drive",     "horn_level", "drum_level",
                            "mic_distance", "crossover", "velocity",   "mix",
                            "spread"};
  for (int i = 0; i < Rotary::ParamCount(); ++i) {
    const auto& info = Rotary::GetParamInfo(i);
    OPENAXE_EXPECT(std::string(info.symbol) == expected[i]);
  }
  const auto& speed = Rotary::GetParamInfo(0);
  OPENAXE_EXPECT(speed.min_value == 0.0f && speed.max_value == 2.0f);
}

void TestGetSetEveryParam() {
  Rotary r;
  for (int i = 0; i < Rotary::ParamCount(); ++i) {
    const auto& info = Rotary::GetParamInfo(i);
    r.SetParam(i, info.min_value);
    OPENAXE_EXPECT(r.GetParam(i) == info.min_value);
    r.SetParam(i, info.max_value);
    OPENAXE_EXPECT(r.GetParam(i) == info.max_value);
  }
}

// velocity is an octave trim about unity on the selected mode's rotor rate.
// Two properties worth pinning: it changes the sound at a fixed speed, and it
// cannot start the rotors when speed is Stop.
void TestVelocityTrimsRateButNotStop() {
  constexpr int kFrames = 48000 * 2;
  std::vector<float> in(kFrames);
  for (int i = 0; i < kFrames; ++i)
    in[i] = std::sin(6.28318530718f * 440.0f * static_cast<float>(i) / kSr) * 0.5f;

  const auto render = [&](float speed, float velocity) {
    Rotary r;
    r.Reset(kSr);
    r.SetParam(0, speed);
    r.SetParam(6, velocity);
    std::vector<float> l(kFrames), rr(kFrames);
    const float* ip[2] = {in.data(), in.data()};
    float* op[2] = {l.data(), rr.data()};
    r.Process(ip, op, kFrames);
    return l;
  };

  const auto slow = render(1.0f, 0.0f);
  const auto fast = render(1.0f, 1.0f);
  float moved = 0.0f;
  for (int i = 0; i < kFrames; ++i)
    moved = std::max(moved, std::fabs(slow[static_cast<size_t>(i)] - fast[static_cast<size_t>(i)]));
  OPENAXE_EXPECT(moved > 0.01f);

  // Stop: the rotors are braked, so velocity has nothing to scale.
  const auto stopped_min = render(0.0f, 0.0f);
  const auto stopped_max = render(0.0f, 1.0f);
  float stop_diff = 0.0f;
  for (int i = 0; i < kFrames; ++i)
    stop_diff = std::max(stop_diff, std::fabs(stopped_min[static_cast<size_t>(i)] -
                                              stopped_max[static_cast<size_t>(i)]));
  OPENAXE_EXPECT(stop_diff < 1e-6f);
}

void TestSilenceStaysSilent() {
  Rotary r;
  r.Reset(kSr);
  constexpr int kFrames = 256;
  std::vector<float> in(kFrames, 0.0f);
  std::vector<float> out_l(kFrames), out_r(kFrames);
  const float* ip[2] = {in.data(), in.data()};
  float* op[2] = {out_l.data(), out_r.data()};
  r.Process(ip, op, kFrames);
  for (int i = 0; i < kFrames; ++i) {
    OPENAXE_EXPECT(out_l[i] == 0.0f && out_r[i] == 0.0f);
  }
}

// Run `samples` of constant 1.0 DC input, returning channel 0 output.
std::vector<float> RunDc(Rotary& r, int samples) {
  constexpr int kBlock = 512;
  std::vector<float> out(static_cast<size_t>(samples));
  for (int off = 0; off < samples; off += kBlock) {
    const int n = std::min(kBlock, samples - off);
    std::vector<float> in(static_cast<size_t>(n), 1.0f);
    const float* ip[2] = {in.data(), in.data()};
    float* op[2] = {out.data() + off, out.data() + off};
    r.Process(ip, op, n);
  }
  return out;
}

// Run `samples` of a tone starting at phase 0, returning channel 0 output. Whole
// seconds and half seconds hold whole periods here, so runs join up.
std::vector<float> RunTone(Rotary& r, float freq, int samples) {
  std::vector<float> in(static_cast<size_t>(samples)), left(in.size()), right(in.size());
  for (size_t i = 0; i < in.size(); ++i)
    in[i] = 0.3f * static_cast<float>(std::sin(6.283185307 * freq * static_cast<double>(i) / kSr));
  for (int off = 0; off < samples; off += 128) {
    const float* ip[2] = {in.data() + off, in.data() + off};
    float* op[2] = {left.data() + off, right.data() + off};
    r.Process(ip, op, std::min(128, samples - off));
  }
  return left;
}

// Zero-crossing rate of the AC part (signal minus its mean) over [begin, end).
// With DC input the low (drum) rotor carries the AM at the drum speed.
double AcZeroCrossingHz(const std::vector<float>& x, size_t begin, size_t end) {
  double mean = 0.0;
  for (size_t i = begin; i < end; ++i) mean += x[i];
  mean /= static_cast<double>(end - begin);
  int crossings = 0;
  for (size_t i = begin + 1; i < end; ++i) {
    const double a = x[i - 1] - mean;
    const double b = x[i] - mean;
    if ((a < 0.0 && b >= 0.0) || (a > 0.0 && b <= 0.0)) ++crossings;
  }
  return crossings * kSr / (2.0 * static_cast<double>(end - begin));
}

void TestStoppedRotorIsUnmodulated() {
  Rotary r;
  r.Reset(kSr);
  r.SetParam(0, 0.0f); // speed 0 = stop
  const int total = 2 * 48000;
  const auto out = RunDc(r, total);
  // Skip the drive/crossover/mic settle; the tail must be near-constant.
  double mn = 1e30, mx = -1e30;
  for (int i = total - 48000; i < total; ++i) {
    mn = std::min(mn, static_cast<double>(out[static_cast<size_t>(i)]));
    mx = std::max(mx, static_cast<double>(out[static_cast<size_t>(i)]));
  }
  OPENAXE_EXPECT(mx - mn < 0.05); // no rotor modulation when stopped
}

void TestTremoloSpinsUpGradually() {
  // Stop for 0.5s (so the rotor is settled), then switch to tremolo and watch
  // the AM rate ramp up over ~1s rather than appearing instantly.
  Rotary r;
  r.Reset(kSr);
  r.SetParam(0, 0.0f);
  const int pre = 24000;
  const int total = 3 * 48000; // 2.5s after the switch
  std::vector<float> out(static_cast<size_t>(pre + total));
  for (int off = 0; off < pre; off += 512) {
    std::vector<float> in(512, 1.0f);
    const float* ip[2] = {in.data(), in.data()};
    float ol[512] = {0}, orr[512] = {0};
    float* op[2] = {ol, orr};
    r.Process(ip, op, 512);
  }
  r.SetParam(0, 2.0f); // tremolo
  const auto tail = RunDc(r, total);

  const double early = AcZeroCrossingHz(tail, 0, 24000);              // first 0.5s
  const double late = AcZeroCrossingHz(tail, 24000, 48000);           // next 0.5s
  const double settled = AcZeroCrossingHz(tail, total - 24000, total); // last 0.5s
  OPENAXE_EXPECT(std::isfinite(early) && std::isfinite(late) && std::isfinite(settled));
  // Gradual spin-up: the rate later in the ramp is higher than early on...
  OPENAXE_EXPECT(late > early);
  // ...and it converges to the drum rotor's tremolo range (5.4Hz, ±1Hz).
  OPENAXE_EXPECT(settled > 4.0 && settled < 7.0);
}

// With the rotors stopped the two bands add up flat around the crossover, both on
// a fresh block and after a spin: the rotors come to rest anywhere, and what is
// left of their Doppler would put a notch there (#620).
void TestStoppedCrossoverIsFlat() {
  for (const int spin : {0, 48000, 50200, 52400, 54600}) {
    double lo = 1e9, hi = 0.0;
    for (const float freq : {400.0f, 600.0f, 800.0f, 1000.0f, 1600.0f}) {
      Rotary r;
      r.Reset(kSr);
      r.SetParam(1, 0.0f);  // drive off
      r.SetParam(4, 0.0f);  // close mic
      r.SetParam(5, 800.0f);
      r.SetParam(0, 2.0f);
      RunTone(r, freq, spin);
      r.SetParam(0, 0.0f);
      RunTone(r, freq, spin > 0 ? 48000 * 10 : 24000);
      double energy = 0.0;
      for (const float v : RunTone(r, freq, 24000)) energy += static_cast<double>(v) * v;
      lo = std::min(lo, energy);
      hi = std::max(hi, energy);
    }
    const double spread_db = 10.0 * std::log10(hi / lo);
    if (spread_db >= 1.0) std::printf("  spun %d frames: %.2f dB spread\n", spin, spread_db);
    OPENAXE_EXPECT(spread_db < 1.0);
  }
}

// The furthest a steady tone is bent at Fast, in cents, from the phase of the
// output against the input over 10 ms windows.
double PitchSwingCents(float horn_level, float drum_level, float freq) {
  Rotary r;
  r.Reset(kSr);
  r.SetParam(0, 2.0f);
  r.SetParam(1, 0.0f);
  r.SetParam(2, horn_level);
  r.SetParam(3, drum_level);
  r.SetParam(4, 0.0f);
  RunTone(r, freq, 48000 * 6);
  const auto out = RunTone(r, freq, 48000);
  constexpr size_t kWindow = 480, kHop = 48;
  double swing = 0.0, previous = 0.0;
  for (size_t at = 0; at + kWindow < out.size(); at += kHop) {
    double re = 0.0, im = 0.0;
    for (size_t i = 0; i < kWindow; ++i) {
      const double w = 0.5 - 0.5 * std::cos(6.283185307 * static_cast<double>(i) / kWindow);
      const double t = 6.283185307 * freq * static_cast<double>(at + i) / kSr;
      re += w * out[at + i] * std::cos(t);
      im += w * out[at + i] * std::sin(t);
    }
    const double phase = std::atan2(im, re);
    if (at > 0) {
      const double bend = std::remainder(phase - previous, 6.283185307) / 6.283185307 * kSr / kHop / freq;
      swing = std::max(swing, std::fabs(1200.0 * std::log2(1.0 + bend)));
    }
    previous = phase;
  }
  return swing;
}

// #620 asks for less than 35 cents. It used to be about 95 and 127.
void TestPitchSwingIsRealistic() {
  const double horn = PitchSwingCents(1.0f, 0.0f, 1500.0f);
  const double drum = PitchSwingCents(0.0f, 1.0f, 200.0f);
  std::printf("pitch swing at Fast: horn %.1f, drum %.1f cents\n", horn, drum);
  OPENAXE_EXPECT(horn > 15.0 && horn < 35.0);
  OPENAXE_EXPECT(drum > 15.0 && drum < 35.0);
}

// Mono input at Fast speed must produce genuine opposite-phase stereo difference.
void TestStereoDopplerProducesWideImage() {
  Rotary r;
  r.Reset(kSr);
  r.SetParam(0, 2.0f);  // fast
  r.SetParam(1, 0.0f);
  r.SetParam(4, 0.0f);  // close mic (max stereo width)
  constexpr int kFrames = 48000;
  std::vector<float> in(kFrames), out_l(kFrames), out_r(kFrames);
  for (int i = 0; i < kFrames; ++i)
    in[i] = 0.5f * std::sin(6.28318530718f * 1500.0f * static_cast<float>(i) / kSr);
  const float* ip[2] = {in.data(), in.data()};
  float* op[2] = {out_l.data(), out_r.data()};
  r.Process(ip, op, kFrames);

  double side_sq = 0.0, mid_sq = 0.0;
  for (int i = 24000; i < kFrames; ++i) {
    const double m = 0.5 * (out_l[i] + out_r[i]);
    const double s = 0.5 * (out_l[i] - out_r[i]);
    mid_sq += m * m;
    side_sq += s * s;
  }
  OPENAXE_EXPECT(side_sq > mid_sq * 0.05);
}

// Mic Spread is the angle between the mics (#620). The right one hears each beat
// of the rotor that much later or earlier than the left, and at 0 they are one mic.
void TestSpreadIsTheAngleBetweenTheMics() {
  const auto shift = [](float spread) {
    constexpr int kFrames = 48000 * 8;
    Rotary r;
    r.SetParam(0, 2.0f);  // Tremolo: the horn turns 6.8 times a second
    r.SetParam(1, 0.0f);
    r.SetParam(3, 0.0f);  // horn only
    r.SetParam(4, 0.0f);
    r.SetParam(8, spread);
    r.Reset(kSr);
    std::vector<float> in(kFrames), l(kFrames), rr(kFrames);
    for (int i = 0; i < kFrames; ++i) in[static_cast<size_t>(i)] = 0.3f * std::sin(6.28318530718f * 3000.0f * static_cast<float>(i % 48000) / kSr);
    const float* ip[2] = {in.data(), in.data()};
    float* op[2] = {l.data(), rr.data()};
    r.Process(ip, op, kFrames);
    // Phase of the level swing at the horn's rate, over whole turns once it is up to speed.
    const auto phase = [&](const std::vector<float>& x) {
      double re = 0.0, im = 0.0;
      const int from = kFrames - 5 * 48000;  // 34 turns
      for (int i = from; i < kFrames; ++i) {
        const double level = std::fabs(static_cast<double>(x[static_cast<size_t>(i)]));
        const double w = 6.283185307179586 * 6.8 * i / 48000.0;
        re += level * std::cos(w);
        im += level * std::sin(w);
      }
      return std::atan2(im, re) * 180.0 / 3.14159265358979;
    };
    double apart = std::fabs(phase(l) - phase(rr));
    if (apart > 180.0) apart = 360.0 - apart;
    if (spread == 0.0f) OPENAXE_EXPECT(l == rr);
    return apart;
  };
  for (const float spread : {0.0f, 45.0f, 90.0f, 135.0f, 180.0f}) {
    const double apart = shift(spread);
    std::printf("mic spread %.0f: the swings are %.1f degrees apart\n", static_cast<double>(spread), apart);
    OPENAXE_EXPECT(std::fabs(apart - static_cast<double>(spread)) < 5.0);
  }
}

// Turning Mic Spread end to end under a held note must not click.
void TestSpreadTurnsSmoothly() {
  constexpr int kBlock = 128, kFrames = 48000 * 4 / kBlock * kBlock, kAt = kFrames - 24000 / kBlock * kBlock;
  const auto roughest = [&](float from, float to) {
    openaxe::engine::AudioEngine engine;
    const auto id = engine.AddBlock(openaxe::graph::BlockKind::kRotary, 0, 0);
    engine.Connect(openaxe::engine::kInRailId, 0, id, 0);
    engine.Connect(id, 0, openaxe::engine::kOutRailId, 0);
    engine.SetParam(id, 0, 2.0f);
    engine.SetParam(id, 1, 0.0f);
    engine.SetParam(id, 7, 1.0f);
    engine.SetParam(id, 8, from);
    engine.Reset(kSr, kBlock);
    std::vector<float> in(kFrames), l(kFrames), r(kFrames);
    for (int i = 0; i < kFrames; ++i) in[static_cast<size_t>(i)] = 0.3f * std::sin(6.28318530718f * 220.0f * static_cast<float>(i % 48000) / 48000.0f);
    for (int at = 0; at < kFrames; at += kBlock) {
      if (at == kAt) engine.SetParam(id, 8, to);
      const float* ip[2] = {in.data() + at, in.data() + at};
      float* op[2] = {l.data() + at, r.data() + at};
      engine.Process(ip, 2, op, 2, kBlock);
    }
    float peak = 0.0f;
    for (size_t i = static_cast<size_t>(kAt); i < r.size(); ++i) {
      peak = std::max(peak, std::fabs(r[i] - 2.0f * r[i - 1] + r[i - 2]));
    }
    return peak;
  };
  const float steady = std::max(roughest(0.0f, 0.0f), roughest(180.0f, 180.0f));
  for (const float from : {0.0f, 180.0f}) {
    const float ratio = roughest(from, 180.0f - from) / steady;
    std::printf("mic spread %.0f to %.0f at once: %.2fx the steady curvature\n", static_cast<double>(from),
                static_cast<double>(180.0f - from), static_cast<double>(ratio));
    OPENAXE_EXPECT(ratio < 2.0f);
  }
}

}  // namespace

int main() {
  TestSpreadTurnsSmoothly();
  TestSpreadIsTheAngleBetweenTheMics();
  TestParamCountAndInfo();
  TestGetSetEveryParam();
  TestVelocityTrimsRateButNotStop();
  TestSilenceStaysSilent();
  TestStoppedRotorIsUnmodulated();
  TestTremoloSpinsUpGradually();
  TestStoppedCrossoverIsFlat();
  TestPitchSwingIsRealistic();
  TestStereoDopplerProducesWideImage();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
