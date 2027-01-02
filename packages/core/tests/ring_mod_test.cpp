// RingMod DSP (kRingMod): a clean multiply, Drive that holds its level at any
// playing level, the reported latency, and controls that move without clicks.
// See docs/plans/granular-delay-and-ring-mod.md.
#include "openaxe/dsp/ring_mod.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <cstdio>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::RingMod;

namespace {

constexpr double kTwoPi = 6.283185307179586;
constexpr double kRates[] = {44100.0, 48000.0, 96000.0};
constexpr int kBlock = 128;

enum Param { kFrequency, kDrive, kTone, kWidth };

struct Stereo {
  std::vector<float> l, r;
};

// Mono in, in `block`-sized pieces. `before` runs ahead of each one.
template <typename Fn>
Stereo Run(RingMod& rm, const std::vector<float>& in, Fn&& before, int block = kBlock) {
  Stereo out{std::vector<float>(in.size()), std::vector<float>(in.size())};
  for (size_t pos = 0; pos < in.size(); pos += static_cast<size_t>(block)) {
    const int n = static_cast<int>(std::min<size_t>(static_cast<size_t>(block), in.size() - pos));
    before(pos);
    const float* ip[2] = {&in[pos], &in[pos]};
    float* op[2] = {&out.l[pos], &out.r[pos]};
    rm.Process(ip, op, n);
  }
  return out;
}
Stereo Run(RingMod& rm, const std::vector<float>& in, int block = kBlock) {
  return Run(rm, in, [](size_t) {}, block);
}

std::vector<float> Sine(double hz, double amp, double sr, int frames) {
  std::vector<float> x(static_cast<size_t>(frames));
  for (int i = 0; i < frames; ++i)
    x[static_cast<size_t>(i)] = static_cast<float>(amp * std::sin(kTwoPi * hz * i / sr));
  return x;
}

double Rms(const std::vector<float>& x, size_t from) {
  double e = 0.0;
  for (size_t i = from; i < x.size(); ++i) e += static_cast<double>(x[i]) * x[i];
  return std::sqrt(e / static_cast<double>(x.size() - from));
}

double Db(double gain) { return 20.0 * std::log10(std::max(gain, 1e-12)); }

// Amplitude at `hz` over the last `n` samples (Blackman-Harris).
double AmpAt(const std::vector<float>& x, int n, double hz, double sr) {
  const size_t from = x.size() - static_cast<size_t>(n);
  std::complex<double> sum = 0.0;
  double weight = 0.0;
  for (int i = 0; i < n; ++i) {
    const double t = kTwoPi * i / n;
    const double w = 0.35875 - 0.48829 * std::cos(t) + 0.14128 * std::cos(2 * t) - 0.01168 * std::cos(3 * t);
    sum += static_cast<double>(x[from + static_cast<size_t>(i)]) * w * std::polar(1.0, -kTwoPi * hz * i / sr);
    weight += w;
  }
  return 2.0 * std::abs(sum) / weight;
}

double PeakCurvature(const std::vector<float>& x, size_t from) {
  double peak = 0.0;
  for (size_t i = std::max<size_t>(from, 2); i < x.size(); ++i)
    peak = std::max(peak, std::fabs(static_cast<double>(x[i]) - 2.0 * x[i - 1] + x[i - 2]));
  return peak;
}

void TestParamTable() {
  struct Want {
    const char* symbol;
    float min, max;
  };
  const Want want[] = {{"frequency", 1, 4000}, {"drive", 0, 1}, {"tone", 500, 20000}, {"width", 0, 1}};
  OPENAXE_EXPECT(RingMod::ParamCount() == 4);
  RingMod rm;
  for (int i = 0; i < std::min(RingMod::ParamCount(), 4); ++i) {
    const auto& info = RingMod::GetParamInfo(i);
    OPENAXE_EXPECT(std::string(info.symbol) == want[i].symbol);
    OPENAXE_EXPECT(info.min_value == want[i].min && info.max_value == want[i].max);
    // Out of range is clamped: the C ABI does not do it, and a host can send anything.
    rm.SetParam(i, want[i].max * 10.0f);
    OPENAXE_EXPECT(rm.GetParam(i) == want[i].max);
    rm.SetParam(i, want[i].min - 10.0f);
    OPENAXE_EXPECT(rm.GetParam(i) == want[i].min);
  }
}

void TestSilenceStaysSilent() {
  RingMod rm;
  rm.Reset(48000);
  rm.SetParam(kDrive, 1.0f);
  const auto out = Run(rm, std::vector<float>(4096, 0.0f));
  const std::vector<float> zero(4096, 0.0f);
  OPENAXE_EXPECT(out.l == zero && out.r == zero);
}

// DC times a sine carrier is that sine: full level, and no DC left.
void TestCarrierIsUnitSine() {
  RingMod rm;
  rm.Reset(48000);
  rm.SetParam(kFrequency, 1000.0f);
  rm.SetParam(kDrive, 0.0f);
  const auto out = Run(rm, std::vector<float>(96000, 1.0f));
  double sum = 0.0, peak = 0.0;
  for (size_t i = 48000; i < 96000; ++i) {
    sum += out.l[i];
    peak = std::max(peak, std::fabs(static_cast<double>(out.l[i])));
  }
  OPENAXE_EXPECT(std::fabs(sum / 48000.0) < 1e-4);
  OPENAXE_EXPECT(peak > 0.98 && peak < 1.02);
}

// The reported latency is what the engine delays the dry side and parallel
// paths by, so it must be where an impulse comes out.
void TestLatencyIsReported() {
  for (const double sr : kRates) {
    RingMod rm;
    rm.Reset(sr);
    rm.SetParam(kFrequency, 1.0f);  // slow enough to read its own peak as flat
    rm.SetParam(kDrive, 0.0f);
    rm.SetParam(kWidth, 0.0f);
    std::vector<float> in(static_cast<size_t>(sr), 0.0f);
    const size_t at = static_cast<size_t>(sr / 4);  // the carrier's crest
    in[at] = 1.0f;
    const auto out = Run(rm, in);
    size_t peak = 0;
    for (size_t i = 0; i < out.l.size(); ++i)
      if (std::fabs(out.l[i]) > std::fabs(out.l[peak])) peak = i;
    const int measured = static_cast<int>(peak) - static_cast<int>(at);
    std::printf("latency at %.0f Hz: reported %d, measured %d\n", sr, rm.LatencySamples(), measured);
    OPENAXE_EXPECT(rm.LatencySamples() > 0);
    OPENAXE_EXPECT(measured == rm.LatencySamples());
  }
}

// Undriven, the two sidebands are all there is, at half the input each.
void TestCleanSidebands() {
  for (const double sr : kRates) {
    constexpr double kCarrier = 437.0;
    for (const double tone : {330.0, 5003.0, 12007.0}) {
      RingMod rm;
      rm.Reset(sr);
      rm.SetParam(kFrequency, static_cast<float>(kCarrier));
      rm.SetParam(kDrive, 0.0f);
      const int n = static_cast<int>(sr / 2);
      const auto out = Run(rm, Sine(tone, 0.5, sr, 2 * n));
      const double lo = AmpAt(out.l, n, std::fabs(tone - kCarrier), sr);
      const double hi = AmpAt(out.l, n, tone + kCarrier, sr);
      OPENAXE_EXPECT(std::fabs(Db(lo / 0.25)) < 0.1);
      OPENAXE_EXPECT(std::fabs(Db(hi / 0.25)) < 0.1);
      // Everything else: what is left of the total power.
      const double rest = AmpAt(out.l, n, tone, sr);
      OPENAXE_EXPECT(Db(rest / 0.25) < -90.0);
    }
  }
}

// Drive changes the character, not the level, however hard you play. The old
// stage was 14 dB louder at full drive on quiet playing, and its test only used
// an input of 3.0, where that did not show.
void TestDriveHoldsLevel() {
  for (const double sr : kRates) {
    for (const double amp : {0.003, 0.03, 0.1, 0.3, 1.0}) {
      const auto level = [&](float drive) {
        RingMod rm;
        rm.Reset(sr);
        rm.SetParam(kFrequency, 440.0f);
        rm.SetParam(kDrive, drive);
        return Rms(Run(rm, Sine(196.0, amp, sr, static_cast<int>(sr))).l, static_cast<size_t>(sr / 2));
      };
      const double clean = level(0.0f);
      for (const float drive : {0.01f, 0.3f, 1.0f}) {
        const double db = Db(level(drive) / clean);
        if (std::fabs(db) >= 2.0) std::fprintf(stderr, "  in %.3f drive %.2f: %+.2f dB\n", amp, drive, db);
        OPENAXE_EXPECT(std::fabs(db) < 2.0);
      }
    }
  }
}

// A note's attack must not jump out while the level match catches up.
void TestDriveKeepsAttack() {
  RingMod clean, driven;
  for (RingMod* rm : {&clean, &driven}) {
    rm->Reset(48000);
    rm->SetParam(kFrequency, 440.0f);
  }
  clean.SetParam(kDrive, 0.0f);
  driven.SetParam(kDrive, 1.0f);
  std::vector<float> in = Sine(196.0, 0.01, 48000, 48000);
  const auto loud = Sine(196.0, 0.8, 48000, 24000);
  in.insert(in.end(), loud.begin(), loud.end());
  // Cut short like a tight palm mute: 60 dB down in 140 ms.
  auto muted = Sine(196.0, 0.8, 48000, 12000);
  for (size_t i = 0; i < muted.size(); ++i)
    muted[i] *= static_cast<float>(std::exp(-static_cast<double>(i) / (0.020 * 48000)));
  in.insert(in.end(), muted.begin(), muted.end());
  const auto a = Run(clean, in).l, b = Run(driven, in).l;
  // In 10 ms windows, from just before the attack to after the release.
  double worst_up = -99.0;
  double attack = 0.0;
  for (size_t from = 47520; from + 480 < in.size(); from += 480) {
    double ea = 1e-12, eb = 1e-12;
    for (size_t i = from; i < from + 480; ++i) {
      ea += static_cast<double>(a[i]) * a[i];
      eb += static_cast<double>(b[i]) * b[i];
    }
    const double db = 10.0 * std::log10(eb / ea);
    worst_up = std::max(worst_up, db);
    if (from == 48000) attack = db;
  }
  std::printf("driven against clean: attack %+.1f dB, loudest window %+.1f dB\n", attack, worst_up);
  OPENAXE_EXPECT(attack > -4.0);
  OPENAXE_EXPECT(worst_up < 4.0);
}

void TestDriveAddsHarmonics() {
  const auto third = [](float drive) {
    RingMod rm;
    rm.Reset(48000);
    rm.SetParam(kFrequency, 50.0f);
    rm.SetParam(kDrive, drive);
    const auto out = Run(rm, Sine(200.0, 0.5, 48000, 96000)).l;
    // Three times the tone plus the carrier, against the sideband itself.
    return AmpAt(out, 48000, 650.0, 48000) / AmpAt(out, 48000, 250.0, 48000);
  };
  OPENAXE_EXPECT(Db(third(0.0f)) < -80.0);
  OPENAXE_EXPECT(Db(third(0.3f)) > -45.0);
  OPENAXE_EXPECT(Db(third(1.0f)) > -25.0);
}

// Every frequency the multiply and the saturator make above the base rate's
// Nyquist would fold back if the oversampling let it. Look where each would land.
void TestAliasing() {
  constexpr double kSr = 48000.0;
  constexpr double kCarrier = 1987.0;
  constexpr int kFrames = 24000;
  struct Case {
    double tone, amp;
    float drive;
    double limit;
  };
  for (const Case& c : {Case{14983, 0.5, 0.0f, -90}, Case{5171, 0.5, 1.0f, -70}, Case{9973, 0.5, 1.0f, -70},
                        Case{14983, 0.5, 1.0f, -70}, Case{9973, 1.0, 1.0f, -60}}) {
    RingMod rm;
    rm.Reset(kSr);
    rm.SetParam(kFrequency, static_cast<float>(kCarrier));
    rm.SetParam(kDrive, c.drive);
    const auto out = Run(rm, Sine(c.tone, c.amp, kSr, 2 * kFrames)).l;
    std::vector<double> real, folded;
    for (int a = 1; a <= 15; a += 2) {
      for (int b = -15; b <= 15; b += 2) {
        const double f = std::fabs(a * c.tone + b * kCarrier);
        if (f < kSr / 2) {
          real.push_back(f);
          continue;
        }
        const double wrapped = std::fmod(f, kSr);
        folded.push_back(std::min(wrapped, kSr - wrapped));
      }
    }
    double worst = 0.0;
    int checked = 0;
    for (const double f : folded) {
      // Above 20 kHz is the filters' slope, and inaudible.
      if (f < 20.0 || f > 20000.0) continue;
      if (std::any_of(real.begin(), real.end(), [&](double r) { return std::fabs(r - f) < 12.0; })) continue;
      worst = std::max(worst, AmpAt(out, kFrames, f, kSr));
      ++checked;
    }
    const double wanted = AmpAt(out, kFrames, c.tone - kCarrier, kSr);
    std::printf("aliasing, tone %.0f at %.1f, drive %.0f: %.1f dB (%d places)\n", c.tone, c.amp, c.drive,
                Db(worst / wanted), checked);
    OPENAXE_EXPECT(checked > 20);
    OPENAXE_EXPECT(Db(worst / wanted) < c.limit);
  }
}

void TestTone() {
  const auto level = [](float tone, double sr) {
    RingMod rm;
    rm.Reset(sr);
    rm.SetParam(kFrequency, 100.0f);
    rm.SetParam(kDrive, 0.0f);
    rm.SetParam(kTone, tone);
    const int n = static_cast<int>(sr / 2);
    return Db(AmpAt(Run(rm, Sine(7900.0, 0.5, sr, 2 * n)).l, n, 8000.0, sr) / 0.25);
  };
  for (const double sr : kRates) {
    OPENAXE_EXPECT(std::fabs(level(20000.0f, sr)) < 0.1);  // fully open is off
    const double octave_up = level(4000.0f, sr);           // 12 dB/oct
    OPENAXE_EXPECT(octave_up < -10.0 && octave_up > -15.0);
    OPENAXE_EXPECT(level(500.0f, sr) < -40.0);
  }
}

void TestWidth() {
  const auto run = [](float width) {
    RingMod rm;
    rm.Reset(48000);
    rm.SetParam(kDrive, 0.0f);
    rm.SetParam(kWidth, width);
    return Run(rm, Sine(196.0, 0.5, 48000, 96000));
  };
  const auto mono = run(0.0f);
  OPENAXE_EXPECT(mono.l == mono.r);
  const auto wide = run(1.0f);
  double lr = 0.0, ll = 0.0, rr = 0.0, sum = 0.0;
  for (size_t i = 48000; i < wide.l.size(); ++i) {
    const double l = wide.l[i], r = wide.r[i];
    lr += l * r;
    ll += l * l;
    rr += r * r;
    sum += 0.25 * (l + r) * (l + r);
  }
  OPENAXE_EXPECT(std::fabs(lr / std::sqrt(ll * rr)) < 0.05);       // as wide as it gets
  OPENAXE_EXPECT(std::fabs(10.0 * std::log10(rr / ll)) < 0.1);     // and centred
  OPENAXE_EXPECT(10.0 * std::log10(sum / ll) > -3.5);              // mono keeps it
}

// Every control jumping from end to end while a low note plays.
void TestControlsDoNotClick() {
  struct Move {
    Param param;
    float a, b;
  };
  for (const Move& m : {Move{kFrequency, 20.0f, 60.0f}, Move{kDrive, 0.0f, 1.0f}, Move{kTone, 500.0f, 20000.0f},
                        Move{kWidth, 0.0f, 1.0f}}) {
    const auto bend = [&](bool moving) {
      RingMod rm;
      rm.Reset(48000);
      rm.SetParam(kFrequency, 60.0f);
      rm.SetParam(kDrive, 1.0f);
      const auto in = Sine(110.0, 0.3, 48000, 96000);
      const auto out = Run(rm, in, [&](size_t pos) {
        // Settled at either end is the yardstick: the moving run may not bend more.
        const bool second = moving ? (pos / 3840) % 2 == 1 : pos >= 48000;
        rm.SetParam(m.param, second ? m.b : m.a);
      });
      if (moving) return std::max(PeakCurvature(out.l, 9600), PeakCurvature(out.r, 9600));
      std::vector<float> first(out.l.begin(), out.l.begin() + 48000), last(out.l.begin() + 52800, out.l.end());
      std::vector<float> first_r(out.r.begin(), out.r.begin() + 48000), last_r(out.r.begin() + 52800, out.r.end());
      return std::max({PeakCurvature(first, 9600), PeakCurvature(last, 0), PeakCurvature(first_r, 9600),
                       PeakCurvature(last_r, 0)});
    };
    const double ratio = bend(true) / bend(false);
    std::printf("param %d moved: bend x%.2f\n", static_cast<int>(m.param), ratio);
    OPENAXE_EXPECT(ratio < 3.0);  // as dsp_quality_test's stage switch
  }
}

// The same sound whatever buffer size the host uses.
void TestBlockSizeDoesNotMatter() {
  const auto in = Sine(196.0, 0.3, 48000, 24000);
  std::vector<std::vector<float>> runs;
  for (const int block : {64, 128, 2048}) {
    RingMod rm;
    rm.Reset(48000);
    rm.SetParam(kDrive, 0.7f);
    rm.SetParam(kTone, 3000.0f);
    runs.push_back(Run(rm, in, block).l);
  }
  for (size_t k = 1; k < runs.size(); ++k) {
    double worst = 0.0;
    for (size_t i = 0; i < in.size(); ++i)
      worst = std::max(worst, std::fabs(static_cast<double>(runs[k][i]) - runs[0][i]));
    OPENAXE_EXPECT(worst < 1e-4);
  }
}

}  // namespace

int main() {
  TestParamTable();
  TestSilenceStaysSilent();
  TestCarrierIsUnitSine();
  TestLatencyIsReported();
  TestCleanSidebands();
  TestDriveHoldsLevel();
  TestDriveKeepsAttack();
  TestDriveAddsHarmonics();
  TestAliasing();
  TestTone();
  TestWidth();
  TestControlsDoNotClick();
  TestBlockSizeDoesNotMatter();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
