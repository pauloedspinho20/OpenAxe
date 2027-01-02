// GranularDelay DSP (kGranularDelay): every control does what its label says, no
// setting runs away, clicks or jumps in level.
// See docs/plans/granular-delay-and-ring-mod.md, P0.1.
#include "openaxe/dsp/granular_delay.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <cstdio>
#include <string>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::GranularDelay;

namespace {

constexpr double kTwoPi = 6.283185307179586;
constexpr double kRates[] = {44100.0, 48000.0, 96000.0};
constexpr int kSr = 48000;

enum Param { kTime, kGrain, kDensity, kPitch, kJitter, kFeedback, kSpread, kCharacter, kFreeze };

struct Stereo {
  std::vector<float> l, r;
};

// A plain delay line: one clean repeat, in the middle.
void Plain(GranularDelay& gd, double sr) {
  gd.Reset(sr);
  const float values[] = {400, 80, 25, 0, 0, 0, 0, 0, 0};
  for (int i = 0; i < 9; ++i) gd.SetParam(i, values[i]);
}

template <typename Fn>
Stereo Run(GranularDelay& gd, const std::vector<float>& in, Fn&& before, int block = 128) {
  Stereo out{std::vector<float>(in.size()), std::vector<float>(in.size())};
  for (size_t pos = 0; pos < in.size(); pos += static_cast<size_t>(block)) {
    const int n = static_cast<int>(std::min<size_t>(static_cast<size_t>(block), in.size() - pos));
    before(pos);
    const float* ip[2] = {&in[pos], &in[pos]};
    float* op[2] = {&out.l[pos], &out.r[pos]};
    gd.Process(ip, op, n);
  }
  return out;
}
Stereo Run(GranularDelay& gd, const std::vector<float>& in) {
  return Run(gd, in, [](size_t) {});
}

// A plucked-string-like tone: six harmonics, all in phase at 0.
std::vector<float> Note(double hz, double amp, double sr, size_t frames) {
  std::vector<float> x(frames);
  for (size_t i = 0; i < frames; ++i)
    for (int h = 1; h <= 6; ++h)
      x[i] += static_cast<float>(amp / h * std::sin(kTwoPi * hz * h * static_cast<double>(i) / sr));
  return x;
}

std::vector<float> Sine(double hz, double amp, double sr, size_t frames) {
  std::vector<float> x(frames);
  for (size_t i = 0; i < frames; ++i)
    x[i] = static_cast<float>(amp * std::sin(kTwoPi * hz * static_cast<double>(i) / sr));
  return x;
}

std::vector<float> Noise(double amp, size_t frames) {
  std::vector<float> x(frames);
  uint32_t s = 12345;
  for (auto& v : x) {
    s = s * 1664525u + 1013904223u;
    v = static_cast<float>(amp * (static_cast<double>(s >> 8) / 8388608.0 - 1.0));
  }
  return x;
}

double Rms(const std::vector<float>& x, size_t from, size_t to) {
  double sq = 0.0;
  for (size_t i = from; i < to; ++i) sq += static_cast<double>(x[i]) * x[i];
  return std::sqrt(sq / static_cast<double>(to - from));
}
double Db(double ratio) { return 20.0 * std::log10(std::max(ratio, 1e-12)); }

// How much of `hz` is in x[from, from + n), Hann-windowed.
double ToneAt(const std::vector<float>& x, size_t from, size_t n, double hz, double sr) {
  std::complex<double> sum = 0.0;
  for (size_t i = 0; i < n; ++i) {
    const double t = static_cast<double>(i);
    const double w = 1.0 - std::cos(kTwoPi * t / static_cast<double>(n));
    sum += w * x[from + i] * std::polar(1.0, -kTwoPi * hz * t / sr);
  }
  return 2.0 * std::abs(sum) / static_cast<double>(n);
}

// The strongest tone within 150 cents, in cents from `hz`.
double CentsOff(const std::vector<float>& x, size_t from, size_t n, double hz, double sr) {
  double best = 0.0, at = 0.0;
  const auto scan = [&](double lo, double hi, double step) {
    for (double c = lo; c <= hi; c += step) {
      const double a = ToneAt(x, from, n, hz * std::exp2(c / 1200.0), sr);
      if (a > best) best = a, at = c;
    }
  };
  scan(-150.0, 150.0, 8.0);
  scan(at - 7.0, at + 7.0, 1.0);
  return at;
}

void TestTable() {
  struct Want {
    const char* symbol;
    float min, max;
  };
  const Want want[] = {{"time", 10, 2000},  {"grain_size", 10, 500}, {"density", 1, 50},
                       {"pitch", -12, 12},  {"jitter", 0, 1},        {"feedback", 0, 0.9f},
                       {"spread", 0, 1},    {"character", 0, 1},     {"freeze", 0, 1}};
  OPENAXE_EXPECT(GranularDelay::ParamCount() == 9);
  GranularDelay gd;
  for (int i = 0; i < 9; ++i) {
    const auto& info = GranularDelay::GetParamInfo(i);
    OPENAXE_EXPECT(std::string(info.symbol) == want[i].symbol);
    OPENAXE_EXPECT(info.min_value == want[i].min && info.max_value == want[i].max);
    gd.SetParam(i, want[i].max + 1.0f);
    OPENAXE_EXPECT(gd.GetParam(i) == want[i].max);
    gd.SetParam(i, want[i].min - 1.0f);
    OPENAXE_EXPECT(gd.GetParam(i) == want[i].min);
  }
  gd.SetParam(kFreeze, 0.7f);
  OPENAXE_EXPECT(gd.GetParam(kFreeze) == 1.0f && gd.IsFrozen());
  gd.SetParam(kFreeze, 0.2f);
  OPENAXE_EXPECT(gd.GetParam(kFreeze) == 0.0f && !gd.IsFrozen());
}

void TestSilenceStaysSilent() {
  GranularDelay gd;
  gd.Reset(kSr);
  gd.SetParam(kFeedback, 0.9f);
  const auto out = Run(gd, std::vector<float>(kSr));
  OPENAXE_EXPECT(Rms(out.l, 0, out.l.size()) == 0.0 && Rms(out.r, 0, out.r.size()) == 0.0);
}

// A click comes out `time` later, whatever the grains.
void TestTimeIsExact() {
  for (double sr : kRates) {
    double worst = 0.0;
    for (float time : {10.0f, 400.0f, 2000.0f})
      for (float grain : {10.0f, 80.0f, 200.0f, 500.0f}) {
        GranularDelay gd;
        Plain(gd, sr);
        gd.SetParam(kTime, time);
        gd.SetParam(kGrain, grain);
        gd.SetParam(kDensity, std::min(50.0f, 2000.0f / grain));
        // A few, as the shortest grains leave gaps that one could fall into.
        std::vector<float> in(static_cast<size_t>(sr * 2.7));
        const size_t gap = static_cast<size_t>(0.0151 * sr);
        for (int k = 0; k < 4; ++k) in[static_cast<size_t>(sr * 0.5) + gap * static_cast<size_t>(k)] = 1.0f;
        const auto out = Run(gd, in).l;
        double seen = 0.0;
        for (size_t i = 0; i < out.size(); ++i) {
          if (std::fabs(out[i]) < 0.1f) continue;
          const double from = static_cast<double>(i) - sr * 0.5;
          const double late = from / sr * 1000.0 - time;
          double off = 1e9;
          for (int k = 0; k < 4; ++k)
            off = std::min(off, std::fabs(late - static_cast<double>(gap) * k / sr * 1000.0));
          worst = std::max(worst, off);
          ++seen;
        }
        OPENAXE_EXPECT(seen >= 1);
      }
    std::printf("time at %.0f Hz: at most %.3f ms off\n", sr, worst);
    OPENAXE_EXPECT(worst < 2.0);
  }
}

// Single notes across the neck land in tune and at their own level.
void TestPitchIsInTuneAndLevel() {
  double worst_cents = 0.0, worst_db = 0.0;
  for (double sr : kRates)
    for (double note : {82.41, 110.0, 146.83, 196.0, 220.0, 246.94, 329.63})
      for (float pitch : {-12.0f, 7.0f, 12.0f})
        for (float grain : {80.0f, 200.0f}) {
          if (sr != kSr && note != 82.41 && note != 196.0) continue;
          GranularDelay gd;
          Plain(gd, sr);
          gd.SetParam(kGrain, grain);
          gd.SetParam(kPitch, pitch);
          const auto frames = static_cast<size_t>(sr * 2.5);
          const auto in = Note(note, 0.3, sr, frames);
          const auto out = Run(gd, in).l;
          const auto from = static_cast<size_t>(sr);
          const double cents =
              CentsOff(out, from, static_cast<size_t>(sr * 1.2), note * std::exp2(pitch / 12.0), sr);
          const double db = Db(Rms(out, from, frames) / Rms(in, from, frames));
          if (std::fabs(cents) > 5.0 || std::fabs(db) > 3.0)
            std::printf("  %.0f Hz %+.0f st, %.0f ms grains at %.0f: %+.0f cents, %+.1f dB\n", note,
                        pitch, grain, sr, cents, db);
          worst_cents = std::max(worst_cents, std::fabs(cents));
          worst_db = std::max(worst_db, std::fabs(db));
        }
  std::printf("pitch: at most %.0f cents and %.1f dB off\n", worst_cents, worst_db);
  OPENAXE_EXPECT(worst_cents <= 5.0);
  OPENAXE_EXPECT(worst_db <= 3.0);
}

// Grains cannot line up with every note of a chord at once, but none may vanish.
void TestChordsKeepTheirNotes() {
  double low = 0.0, high = 0.0;
  const double chord[] = {82.41, 123.47, 164.81, 207.65, 246.94};
  for (float pitch : {-12.0f, 7.0f, 12.0f})
    for (float jitter : {0.0f, 0.1f}) {
      GranularDelay gd;
      Plain(gd, kSr);
      gd.SetParam(kPitch, pitch);
      gd.SetParam(kJitter, jitter);
      std::vector<float> in(kSr * 4);
      for (double hz : chord) {
        const auto tone = Sine(hz, 0.1, kSr, in.size());
        for (size_t i = 0; i < in.size(); ++i) in[i] += tone[i];
      }
      const auto out = Run(gd, in).l;
      for (double hz : chord) {
        // Within 6 Hz it is the same note, wavering.
        double sq = 0.0;
        for (double off = -6.0; off <= 6.0; off += 0.5) {
          const double a = ToneAt(out, kSr, kSr * 2, hz * std::exp2(pitch / 12.0) + off, kSr);
          sq += a * a / 1.5;
        }
        const double db = Db(std::sqrt(sq) / 0.1);
        low = std::min(low, db);
        high = std::max(high, db);
      }
    }
  std::printf("chord: notes at %+.1f to %+.1f dB\n", low, high);
  OPENAXE_EXPECT(low > -6.0 && high < 4.0);
}

// Each repeat is shifted again.
void TestRepeatsClimb() {
  GranularDelay gd;
  Plain(gd, kSr);
  gd.SetParam(kTime, 500.0f);
  gd.SetParam(kPitch, 12.0f);
  gd.SetParam(kFeedback, 0.8f);
  auto in = Sine(220.0, 0.5, kSr, kSr * 3);
  for (size_t i = 0; i < in.size(); ++i)
    in[i] *= static_cast<float>(i < 14400 ? std::pow(std::sin(kTwoPi * 0.5 * static_cast<double>(i) / 14400), 2) : 0.0);
  const auto out = Run(gd, in).l;
  for (int repeat = 1; repeat <= 3; ++repeat) {
    const size_t from = static_cast<size_t>(repeat) * 24000;
    const double right = ToneAt(out, from, 14400, 220.0 * std::exp2(repeat), kSr);
    double other = 0.0;
    for (int o = 0; o <= 4; ++o)
      if (o != repeat) other = std::max(other, ToneAt(out, from, 14400, 220.0 * std::exp2(o), kSr));
    std::printf("repeat %d: %+.1f dB over any other octave, level %.1f dB\n", repeat, Db(right / other), Db(right));
    OPENAXE_EXPECT(Db(right / other) > 20.0);
  }
}

// Most feedback, any pitch and character: every repeat is quieter than the last.
void TestNoRunaway() {
  double worst = -100.0;
  for (float character : {0.0f, 0.5f, 1.0f})
    for (float pitch : {-12.0f, -5.0f, 0.0f, 7.0f, 12.0f})
      for (float jitter : {0.0f, 0.1f, 1.0f}) {
        GranularDelay gd;
        Plain(gd, kSr);
        gd.SetParam(kTime, 250.0f);
        gd.SetParam(kPitch, pitch);
        gd.SetParam(kJitter, jitter);
        gd.SetParam(kFeedback, 0.9f);
        gd.SetParam(kSpread, 0.5f);
        gd.SetParam(kCharacter, character);
        auto in = Note(196.0, 0.3, kSr, kSr * 9);
        std::fill(in.begin() + kSr, in.end(), 0.0f);
        const auto out = Run(gd, in);
        // Per repeat, averaged over 3 s: grains scatter, so one pair is noisy.
        for (int s = 2; s + 4 < 9; ++s) {
          const auto level = [&](int at) {
            return std::hypot(Rms(out.l, static_cast<size_t>(at) * kSr, static_cast<size_t>(at + 1) * kSr),
                              Rms(out.r, static_cast<size_t>(at) * kSr, static_cast<size_t>(at + 1) * kSr));
          };
          if (level(s) < 1e-6) break;
          const double per_repeat = Db(level(s + 3) / level(s)) / 12.0;
          if (per_repeat > -0.9)
            std::printf("  character %.1f pitch %+.0f jitter %.1f: %+.2f dB a repeat\n", character, pitch, jitter, per_repeat);
          worst = std::max(worst, per_repeat);
        }
      }
  std::printf("feedback 90%%: at worst %+.2f dB a repeat\n", worst);
  // 90% is -0.915 dB.
  OPENAXE_EXPECT(worst <= -0.9);
}

// From one grain at a time up, the cloud is as loud as its input.
void TestLevel() {
  double low = 0.0, high = 0.0;
  const auto in = Noise(0.3, kSr * 4);
  for (float grain : {20.0f, 80.0f, 200.0f, 500.0f})
    for (float density : {2.0f, 5.0f, 12.5f, 25.0f, 50.0f})
      for (float jitter : {0.0f, 0.1f, 0.5f, 1.0f})
        for (float pitch : {0.0f, 12.0f}) {
          if (grain * density < 1000.0f) continue;
          GranularDelay gd;
          Plain(gd, kSr);
          gd.SetParam(kTime, 600.0f);
          gd.SetParam(kGrain, grain);
          gd.SetParam(kDensity, density);
          gd.SetParam(kJitter, jitter);
          gd.SetParam(kPitch, pitch);
          const auto out = Run(gd, in).l;
          // An octave up moves the top half of the noise out of range: -3 dB.
          const double db = Db(Rms(out, kSr * 2, kSr * 4) / Rms(in, 0, kSr)) + (pitch > 0 ? 3.7 : 0.0);
          if (std::fabs(db) > 3.0)
            std::printf("  grain %.0f density %.1f jitter %.1f pitch %.0f: %+.1f dB\n", grain, density, jitter, pitch, db);
          low = std::min(low, db);
          high = std::max(high, db);
        }
  std::printf("level on noise: %+.1f to %+.1f dB\n", low, high);
  OPENAXE_EXPECT(low > -3.0 && high < 3.0);
}

// The largest bend between neighbouring samples.
double Bend(const std::vector<float>& x, size_t from, size_t to) {
  double most = 0.0;
  for (size_t i = from + 2; i < to; ++i)
    most = std::max(most, std::fabs(static_cast<double>(x[i]) - 2.0 * x[i - 1] + x[i - 2]));
  return most;
}

void TestMovingControlsDoesNotClick() {
  struct Move {
    int param;
    float from, to;
  };
  const Move moves[] = {{kTime, 400, 90},  {kTime, 50, 1500}, {kGrain, 80, 400}, {kGrain, 300, 15},
                        {kDensity, 15, 50}, {kDensity, 50, 2}, {kPitch, 0, 12},   {kPitch, 12, -12},
                        {kJitter, 0, 1},    {kSpread, 0, 1},   {kFreeze, 0, 1}};
  for (const Move& m : moves) {
    GranularDelay gd;
    Plain(gd, kSr);
    gd.SetParam(m.param, m.from);
    // Low, so that a step stands out from the tone's own curve.
    const auto in = Sine(150.0, 0.5, kSr, kSr * 5);
    const auto out = Run(gd, in, [&](size_t pos) {
                       if (pos >= kSr * 2 && pos < kSr * 2 + 128) gd.SetParam(m.param, m.to);
                       if (pos >= kSr * 7 / 2 && pos < kSr * 7 / 2 + 128) gd.SetParam(m.param, m.from);
                     }, 125).l;
    const double ratio = Bend(out, kSr * 2 - 100, kSr * 5) / Bend(in, 0, kSr);
    std::printf("param %d %g to %g and back: bend x%.2f\n", m.param, m.from, m.to, ratio);
    // An octave up bends 4 times as much by itself.
    OPENAXE_EXPECT(ratio < (m.param == kPitch ? 6.0 : 3.0));
  }
}

void TestFreezeHolds() {
  for (float jitter : {0.0f, 0.1f}) {
    GranularDelay gd;
    Plain(gd, kSr);
    gd.SetParam(kJitter, jitter);
    auto in = Note(196.0, 0.3, kSr, kSr * 64);
    std::fill(in.begin() + kSr * 2, in.end(), 0.0f);
    const auto out = Run(gd, in, [&](size_t pos) {
                       if (pos >= kSr * 19 / 10) gd.SetParam(kFreeze, 1.0f);
                     }).l;
    const double before = Rms(out, kSr, kSr * 19 / 10);
    double worst = 0.0;
    for (size_t s = 3; s < 63; ++s) worst = std::max(worst, std::fabs(Db(Rms(out, s * kSr, (s + 1) * kSr) / before)));
    std::printf("freeze, jitter %.1f: within %.2f dB for 60 s\n", jitter, worst);
    OPENAXE_EXPECT(worst < 1.0);
  }

  // On noise nothing repeats by itself, so a repeat would be the grains'.
  GranularDelay gd;
  Plain(gd, kSr);
  auto in = Noise(0.3, kSr * 8);
  const auto out = Run(gd, in, [&](size_t pos) {
                     if (pos >= kSr * 2) gd.SetParam(kFreeze, 1.0f);
                   }).l;
  const size_t from = kSr * 5, n = kSr;
  double most = 0.0;
  const double energy = Rms(out, from, from + n);
  for (int lag = 1920 - 4; lag <= 1920 + 4; ++lag) {
    double dot = 0.0;
    for (size_t i = 0; i < n; ++i) dot += static_cast<double>(out[from + i]) * out[from + i + static_cast<size_t>(lag)];
    most = std::max(most, std::fabs(dot) / static_cast<double>(n) / (energy * energy));
  }
  std::printf("freeze on noise: %.2f alike one grain later\n", most);
  OPENAXE_EXPECT(most < 0.5);
}

// A preset saved frozen has nothing to hold: it takes the first sound it gets.
void TestFrozenFromTheStart() {
  GranularDelay gd;
  Plain(gd, kSr);
  gd.SetParam(kFreeze, 1.0f);
  auto in = Note(196.0, 0.3, kSr, kSr * 6);
  std::fill(in.begin(), in.begin() + kSr, 0.0f);
  std::fill(in.begin() + kSr * 2, in.end(), 0.0f);
  const auto out = Run(gd, in).l;
  OPENAXE_EXPECT(Db(Rms(out, kSr * 4, kSr * 6) / Rms(in, kSr, kSr * 2)) > -3.0);
  // And lets go: what it held is gone within a grain.
  gd.SetParam(kFreeze, 0.0f);
  const auto after = Run(gd, std::vector<float>(kSr * 2)).l;
  OPENAXE_EXPECT(Rms(after, kSr, kSr * 2) < 1e-4);
}

void TestJitterStaysNearTime() {
  GranularDelay gd;
  Plain(gd, kSr);
  gd.SetParam(kTime, 300.0f);
  gd.SetParam(kJitter, 1.0f);
  std::vector<float> in = Noise(0.5, kSr * 3);
  std::fill(in.begin(), in.begin() + kSr, 0.0f);
  std::fill(in.begin() + kSr + 2400, in.end(), 0.0f);
  const auto out = Run(gd, in).l;
  // At most twice Time, plus the 50 ms burst.
  OPENAXE_EXPECT(Rms(out, kSr, kSr + 31200) > 1e-3);
  OPENAXE_EXPECT(Rms(out, kSr + 31300, kSr * 3) < 1e-6);
}

void TestBlockSizeAndRepeatability() {
  const auto in = Note(110.0, 0.3, kSr, kSr * 2);
  std::vector<float> first;
  for (int block : {1, 64, 509, 4096}) {
    GranularDelay gd;
    gd.Reset(kSr);
    gd.SetParam(kPitch, 7.0f);
    gd.SetParam(kJitter, 0.5f);
    gd.SetParam(kFeedback, 0.7f);
    const auto out = Run(gd, in, [](size_t) {}, block).r;
    if (first.empty()) first = out;
    OPENAXE_EXPECT(out == first);
  }
}

void TestExtremesStayFinite() {
  for (double sr : {8000.0, 44100.0, 192000.0})
    for (int mask = 0; mask < 512; mask += 3) {
      GranularDelay gd;
      gd.Reset(sr);
      for (int i = 0; i < 9; ++i) {
        const auto& info = GranularDelay::GetParamInfo(i);
        gd.SetParam(i, (mask >> i) & 1 ? info.max_value : info.min_value);
      }
      const auto out = Run(gd, Noise(1.0, static_cast<size_t>(sr / 4)));
      for (float v : out.l) OPENAXE_EXPECT(std::isfinite(v) && std::fabs(v) < 20.0f);
    }
}

}  // namespace

int main() {
  TestTable();
  TestSilenceStaysSilent();
  TestTimeIsExact();
  TestPitchIsInTuneAndLevel();
  TestChordsKeepTheirNotes();
  TestRepeatsClimb();
  TestNoRunaway();
  TestLevel();
  TestMovingControlsDoesNotClick();
  TestFreezeHolds();
  TestFrozenFromTheStart();
  TestJitterStaysNearTime();
  TestBlockSizeAndRepeatability();
  TestExtremesStayFinite();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
