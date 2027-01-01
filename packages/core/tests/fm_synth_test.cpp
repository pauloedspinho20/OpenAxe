// The FM Synth: the voice engine (FmSynth) and its grid block (FmSynthBlock).
// Tuning, the 32 algorithms, envelopes, feedback, waves, voices, patch changes,
// the guitar as a modulator, MIDI, pitch tracking and real-time safety.

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <complex>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <random>
#include <utility>
#include <vector>

#include "openaxe/dsp/fm_synth.h"
#include "openaxe/dsp/fm_synth_block.h"
#include "openaxe/dsp/poly_synth.h"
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

using namespace openaxe::dsp;

constexpr double kFs = 48000.0;
constexpr double kTau = 6.283185307179586;

double Hz(double note) { return 440.0 * std::pow(2.0, (note - 69.0) / 12.0); }
double Db(double v) { return 20.0 * std::log10(std::max(v, 1e-12)); }

// A partial that is plainly there. One carrier of six gets about 0.09.
constexpr double kHeard = 0.05;

struct Patch {
  FmFields f{};
  FmSynthParams p;
  int32_t& Op(int op, int field) { return f[static_cast<size_t>(FmOp(op - 1, field))]; }
  int32_t& operator[](int field) { return f[static_cast<size_t>(field)]; }
};

// Organ-like: full level at once, nothing keyboard- or velocity-dependent, only
// operator 1 on.
Patch Plain(int algorithm = 32) {
  Patch patch;
  for (int i = 0; i < kFmFieldCount; ++i) patch[i] = FmRange(i).fallback;
  for (int op = 1; op <= kFmOperators; ++op) {
    patch.Op(op, kFmVelSens) = 0;
    patch.Op(op, kFmRate4) = 99;
  }
  patch[kFmAlgorithm] = algorithm;
  return patch;
}

struct Stereo {
  std::vector<float> l, r;
};

Stereo RunStereo(FmSynth& synth, double seconds, int block = 128, const std::vector<float>* input = nullptr) {
  const size_t n = static_cast<size_t>(seconds * kFs);
  Stereo out{std::vector<float>(n), std::vector<float>(n)};
  const std::vector<float> silence(n, 0.0f);
  const std::vector<float>& in = input ? *input : silence;
  for (size_t pos = 0; pos < n; pos += static_cast<size_t>(block)) {
    const int k = static_cast<int>(std::min(n - pos, static_cast<size_t>(block)));
    synth.Process(in.data() + pos, out.l.data() + pos, out.r.data() + pos, k);
  }
  return out;
}
std::vector<float> Run(FmSynth& synth, double seconds, int block = 128) { return RunStereo(synth, seconds, block).l; }

std::vector<float> Render(const Patch& patch, int note, double seconds, float velocity = 1.0f) {
  FmSynth synth;
  synth.Reset(kFs);
  synth.SetPatch(patch.f, patch.p, true);
  synth.NoteOn(0, note, velocity);
  return Run(synth, seconds);
}

double Rms(const std::vector<float>& x, double from = 0.0, double to = 1e9) {
  double sum = 0.0;
  size_t n = 0;
  for (size_t i = static_cast<size_t>(from * kFs); i < x.size() && i < to * kFs; ++i, ++n) sum += x[i] * x[i];
  return n ? std::sqrt(sum / static_cast<double>(n)) : 0.0;
}

// Amplitude at one frequency, Blackman-Harris windowed.
double Level(const std::vector<float>& x, double hz, size_t from = 9600, size_t n = 16384, double fs = kFs) {
  std::complex<double> sum;
  double window = 0.0;
  for (size_t i = 0; i < n; ++i) {
    const double t = static_cast<double>(i) / static_cast<double>(n);
    const double w = 0.35875 - 0.48829 * std::cos(kTau * t) + 0.14128 * std::cos(2 * kTau * t) - 0.01168 * std::cos(3 * kTau * t);
    sum += w * static_cast<double>(x[from + i]) * std::polar(1.0, -kTau * hz * static_cast<double>(i) / fs);
    window += w;
  }
  return 2.0 * std::abs(sum) / window;
}

// The biggest jump of the signal's second difference, which a click makes stand out.
double Click(const std::vector<float>& x, double from, double to) {
  double worst = 0.0;
  for (size_t i = static_cast<size_t>(from * kFs) + 2; i < x.size() && i < to * kFs; ++i) {
    worst = std::max(worst, std::fabs(static_cast<double>(x[i]) - 2.0 * x[i - 1] + x[i - 2]));
  }
  return worst;
}

// Within a cent over the piano, at each rate: measured from the phase the note
// gains between two windows a tenth of a second apart.
void TestTuning() {
  double worst = 0.0;
  for (const double fs : {44100.0, 48000.0, 96000.0}) {
    for (const int note : {21, 33, 45, 57, 69, 81, 93, 108}) {
      FmSynth synth;
      synth.Reset(fs);
      const Patch patch = Plain();
      synth.SetPatch(patch.f, patch.p, true);
      synth.NoteOn(0, note, 1.0f);
      const size_t n = static_cast<size_t>(fs * 0.8);
      std::vector<float> in(n, 0.0f), l(n), r(n);
      synth.Process(in.data(), l.data(), r.data(), static_cast<int>(n));
      const auto phase = [&](size_t from) {
        std::complex<double> sum;
        const size_t window = static_cast<size_t>(fs * 0.3);
        for (size_t i = 0; i < window; ++i) {
          const double w = 0.5 - 0.5 * std::cos(kTau * static_cast<double>(i) / static_cast<double>(window));
          sum += w * static_cast<double>(l[from + i]) * std::polar(1.0, -kTau * Hz(note) * static_cast<double>(from + i) / fs);
        }
        return std::arg(sum);
      };
      const size_t start = static_cast<size_t>(fs * 0.2), step = static_cast<size_t>(fs * 0.1);
      const double turned = std::remainder(phase(start + step) - phase(start), kTau) / kTau;
      const double hz = Hz(note) + turned / (static_cast<double>(step) / fs);
      worst = std::max(worst, std::fabs(1200.0 * std::log2(hz / Hz(note))));
    }
  }
  std::printf("  tuning: at most %.3f cents off\n", worst);
  OPENAXE_EXPECT(worst < 1.0);
}

// The DX7's chart, written out again as text: the carriers, then who modulates
// whom, then the feedback. Each is also checked by ear, as it were: an operator
// heard at its own pitch is a carrier, and one that changes the sound of another
// reaches it.
void TestAlgorithms() {
  const char* const kChart[32] = {
      "13 2>1 4>3 5>4 6>5 f66",     "13 2>1 4>3 5>4 6>5 f22",     "14 2>1 3>2 5>4 6>5 f66",     "14 2>1 3>2 5>4 6>5 f46",
      "135 2>1 4>3 6>5 f66",        "135 2>1 4>3 6>5 f56",        "13 2>1 4>3 5>3 6>5 f66",     "13 2>1 4>3 5>3 6>5 f44",
      "13 2>1 4>3 5>3 6>5 f22",     "14 2>1 3>2 5>4 6>4 f33",     "14 2>1 3>2 5>4 6>4 f66",     "13 2>1 4>3 5>3 6>3 f22",
      "13 2>1 4>3 5>3 6>3 f66",     "13 2>1 4>3 5>4 6>4 f66",     "13 2>1 4>3 5>4 6>4 f22",     "1 2>1 3>1 5>1 4>3 6>5 f66",
      "1 2>1 3>1 5>1 4>3 6>5 f22",  "1 2>1 3>1 4>1 5>4 6>5 f33",  "145 2>1 3>2 6>4 6>5 f66",    "124 3>1 3>2 5>4 6>4 f33",
      "1245 3>1 3>2 6>4 6>5 f33",   "1345 2>1 6>3 6>4 6>5 f66",   "1245 3>2 6>4 6>5 f66",       "12345 6>3 6>4 6>5 f66",
      "12345 6>4 6>5 f66",          "124 3>2 5>4 6>4 f66",        "124 3>2 5>4 6>4 f33",        "136 2>1 4>3 5>4 f55",
      "1235 4>3 6>5 f66",           "1236 4>3 5>4 f55",           "12345 6>5 f66",              "123456 f66",
  };
  for (int number = 1; number <= 32; ++number) {
    FmAlgorithm want{};
    const char* c = kChart[number - 1];
    for (; *c != ' '; ++c) want.carriers = static_cast<uint8_t>(want.carriers | 1 << (*c - '1'));
    for (++c; *c != 'f'; c += 4) want.modulators[c[2] - '1'] = static_cast<uint8_t>(want.modulators[c[2] - '1'] | 1 << (*c - '1'));
    want.feedback_from = static_cast<uint8_t>(c[1] - '1');
    want.feedback_to = static_cast<uint8_t>(c[2] - '1');
    const FmAlgorithm& got = GetFmAlgorithm(number);
    OPENAXE_EXPECT(got.carriers == want.carriers);
    OPENAXE_EXPECT(std::memcmp(got.modulators, want.modulators, sizeof want.modulators) == 0);
    OPENAXE_EXPECT(got.feedback_from == want.feedback_from && got.feedback_to == want.feedback_to);

    for (int op = 1; op <= kFmOperators; ++op) {
      Patch alone = Plain(number);
      for (float& level : alone.p.op_level) level = 0.0f;
      alone.p.op_level[op - 1] = 99.0f;
      const double heard = Rms(Render(alone, 57, 0.1), 0.05);
      OPENAXE_EXPECT((heard > 0.05) == ((want.carriers >> (op - 1) & 1) != 0));
      if (heard <= 0.05) OPENAXE_EXPECT(heard < 1e-4);
      for (int from = 1; from <= kFmOperators; ++from) {
        if (from == op || !(want.carriers >> (op - 1) & 1)) continue;
        Patch pair = alone;
        pair.p.op_level[from - 1] = 90.0f;
        pair.Op(from, kFmCoarse) = 3;
        const auto out = Render(pair, 57, 0.35);
        // Three times up: a modulator puts energy at twice the note, where the
        // sum of two sines has none.
        const bool modulates = Level(out, 440.0, 4800, 8192) > 1e-3;
        OPENAXE_EXPECT(modulates == ((want.modulators[op - 1] >> (from - 1) & 1) != 0));
      }
    }
  }
}

// Two operators: partials follow the Bessel functions of the modulation index.
void TestModulationIndex() {
  for (const float level : {60.0f, 75.0f, 90.0f}) {
    Patch patch = Plain(5);
    patch.p.op_level[1] = level;
    const auto out = Render(patch, 69, 0.8);
    // Level 99 is 127 steps of 1/8 octave, two cycles of phase.
    const double beta = kTau * 2.0 * std::exp2((level - 99.0) / 8.0);
    const auto bessel = [&](int n, double b) {
      double sum = 0.0;
      for (int i = 0; i < 2000; ++i) {
        const double t = (i + 0.5) * kTau / 4000.0;
        sum += std::cos(n * t - b * std::sin(t));
      }
      return sum / 2000.0;
    };
    // In sin(wt + b sin wt), harmonic h is J[h-1](b) - J[-h-1](b).
    double best = 1e9, at = 0.0;
    double got[6];
    for (int h = 1; h <= 6; ++h) got[h - 1] = Level(out, 440.0 * h);
    for (double b = 0.05; b < 14.0; b += 0.01) {
      double err = 0.0, norm_a = 0.0, norm_b = 0.0, want[6];
      for (int h = 1; h <= 6; ++h) {
        want[h - 1] = std::fabs(bessel(h - 1, b) - bessel(-(h + 1), b));
        norm_a += want[h - 1] * want[h - 1];
        norm_b += got[h - 1] * got[h - 1];
      }
      for (int h = 0; h < 6; ++h) {
        const double d = want[h] / std::sqrt(norm_a) - got[h] / std::sqrt(norm_b);
        err += d * d;
      }
      if (err < best) best = err, at = b;
    }
    std::printf("  index at level %.0f: %.2f rad (spectrum off by %.4f)\n", static_cast<double>(level), at, std::sqrt(best));
    OPENAXE_EXPECT(std::sqrt(best) < 0.02);
    OPENAXE_EXPECT(std::fabs(std::log2(at / beta)) < 0.1);
  }
}

// A level of 99 on the way down to 0 falls at the rate's octaves per second, and
// twice as fast eight rates on, near enough.
void TestEnvelopes() {
  const auto fall = [](int rate) {
    Patch patch = Plain();
    patch.Op(1, kFmRate2) = rate;
    patch.Op(1, kFmLevel2) = patch.Op(1, kFmLevel3) = 0;
    const auto out = Render(patch, 69, 3.0);
    for (double t = 0.0; t < 2.9; t += 0.01) {
      if (Db(Rms(out, t, t + 0.01) / Rms(out, 0.0, 0.01)) < -24.0) return t;
    }
    return 3.0;
  };
  const double slow = fall(40), fast = fall(60);
  std::printf("  24 dB of decay: rate 40 %.2f s, rate 60 %.2f s\n", slow, fast);
  OPENAXE_EXPECT(slow / fast > 6.0 && slow / fast < 12.0);

  Patch sustained = Plain();
  sustained.Op(1, kFmRate1) = 50;
  sustained.Op(1, kFmLevel3) = 80;
  sustained.Op(1, kFmRate4) = 45;
  FmSynth synth;
  synth.Reset(kFs);
  synth.SetPatch(sustained.f, sustained.p, true);
  synth.NoteOn(0, 69, 1.0f);
  const auto held = Run(synth, 2.0);
  OPENAXE_EXPECT(Rms(held, 0.0, 0.01) < 0.5 * Rms(held, 0.5, 0.6));  // a slow start
  OPENAXE_EXPECT(std::fabs(Db(Rms(held, 1.5, 1.7) / Rms(held, 1.8, 2.0))) < 0.1);
  synth.NoteOff(0, 69);
  const auto tail = Run(synth, 4.0);
  OPENAXE_EXPECT(Rms(tail, 0.1, 0.2) > Rms(tail, 0.5, 0.6));
  OPENAXE_EXPECT(synth.ActiveVoices() == 0);
  OPENAXE_EXPECT(Rms(tail, 3.9) < 1e-6);

  // The macros: no effect at 0, longer and shorter either side.
  const auto release = [&](float amount) {
    FmSynth s;
    s.Reset(kFs);
    Patch p = sustained;
    p.p.release = amount;
    s.SetPatch(p.f, p.p, true);
    s.NoteOn(0, 69, 1.0f);
    Run(s, 1.0);
    s.NoteOff(0, 69);
    return Rms(Run(s, 0.5), 0.2, 0.3);
  };
  OPENAXE_EXPECT(release(-0.5f) < release(0.0f) && release(0.0f) < release(0.5f));
}

// Operators scale by key and velocity only as far as they are told to.
void TestScalingAndVelocity() {
  Patch patch = Plain();
  patch.Op(1, kFmRightDepth) = 60;
  patch.Op(1, kFmRightCurve) = 0;
  OPENAXE_EXPECT(Db(Rms(Render(patch, 96, 0.3), 0.1) / Rms(Render(patch, 48, 0.3), 0.1)) < -12.0);
  patch = Plain();
  OPENAXE_EXPECT(std::fabs(Db(Rms(Render(patch, 69, 0.3, 0.1f), 0.1) / Rms(Render(patch, 69, 0.3, 1.0f), 0.1))) < 0.1);
  patch.Op(1, kFmVelSens) = 7;
  OPENAXE_EXPECT(Db(Rms(Render(patch, 69, 0.3, 0.1f), 0.1) / Rms(Render(patch, 69, 0.3, 1.0f), 0.1)) < -20.0);
  patch.p.velocity = 0.0f;
  OPENAXE_EXPECT(std::fabs(Db(Rms(Render(patch, 69, 0.3, 0.1f), 0.1) / Rms(Render(patch, 69, 0.3, 1.0f), 0.1))) < 0.1);
}

// Fixed operators stay where they are, and ratios, fine and detune multiply.
void TestFrequencies() {
  Patch patch = Plain();
  patch.Op(1, kFmFixed) = 1;
  patch.Op(1, kFmCoarse) = 2;  // 10^2 Hz...
  patch.Op(1, kFmFine) = 50;   // ...times 10^0.5
  for (const int note : {40, 80}) OPENAXE_EXPECT(Level(Render(patch, note, 0.6), 316.23) > kHeard);
  patch = Plain();
  patch.Op(1, kFmCoarse) = 0;
  OPENAXE_EXPECT(Level(Render(patch, 69, 0.6), 220.0) > kHeard);
  patch.Op(1, kFmCoarse) = 2;
  patch.Op(1, kFmFine) = 50;
  OPENAXE_EXPECT(Level(Render(patch, 69, 0.6), 1320.0) > kHeard);
  patch = Plain();
  patch[kFmTranspose] = -12;
  OPENAXE_EXPECT(Level(Render(patch, 69, 0.6), 220.0) > kHeard);
  patch[kFmTranspose] = 0;
  patch[kFmTune] = 100;
  OPENAXE_EXPECT(Level(Render(patch, 69, 0.6), Hz(70)) > kHeard);
}

// Each wave has its own partials and no DC for the envelopes to thump with.
void TestWaves() {
  for (int wave = 0; wave < kFmWaveCount; ++wave) {
    Patch patch = Plain();
    patch.Op(1, kFmWave) = wave;
    const auto out = Render(patch, 69, 0.6);
    OPENAXE_EXPECT(Level(out, 0.0) < 0.002);
    const double second = Level(out, 880.0) / Level(out, 440.0), third = Level(out, 1320.0) / Level(out, 440.0);
    if (wave == kFmSine) OPENAXE_EXPECT(second < 1e-3 && third < 1e-3);
    if (wave == kFmSquaredSine) OPENAXE_EXPECT(second < 1e-3 && std::fabs(third - 0.2) < 0.01);
    if (wave == kFmHalfSine) OPENAXE_EXPECT(std::fabs(second - 0.4244) < 0.01);
    if (wave == kFmDoubleSine || wave == kFmDoubleSquared) OPENAXE_EXPECT(second > 0.5);
    // Two alike in one half: even partials cancel.
    if (wave == kFmDoubleHalf || wave == kFmDoubleHalfSquared) OPENAXE_EXPECT(second < 1e-3 && third > 0.1);
  }
}

// Feedback turns a sine into something like a saw, and stays tame at full level,
// in the two algorithms that go around several operators too.
void TestFeedback() {
  for (const int algorithm : {32, 4, 6}) {
    Patch patch = Plain(algorithm);
    for (float& level : patch.p.op_level) level = 99.0f;
    const auto without = Render(patch, 45, 0.5);
    patch.p.feedback = 7.0f;
    const auto with = Render(patch, 45, 0.5);
    float peak = 0.0f;
    for (float v : with) peak = std::max(peak, std::fabs(v));
    OPENAXE_EXPECT(std::isfinite(peak) && peak < 4.0f);
    OPENAXE_EXPECT(with != without);
  }
  Patch patch = Plain();
  patch.p.op_level[0] = 0.0f;
  patch.p.op_level[5] = 99.0f;
  patch.p.feedback = 6.0f;
  const auto out = Render(patch, 57, 0.6);
  for (int h = 2; h <= 5; ++h) OPENAXE_EXPECT(Db(Level(out, 220.0 * h) / Level(out, 220.0)) > -6.0 * h - 6.0);
}

void TestChordsStealingAndPedal() {
  FmSynth synth;
  synth.Reset(kFs);
  Patch patch = Plain();
  patch.Op(1, kFmRate4) = 30;
  synth.SetPatch(patch.f, patch.p, true);
  for (int i = 0; i < 16; ++i) synth.NoteOn(i, 48 + 2 * i, 0.8f);
  auto out = Run(synth, 0.6);
  OPENAXE_EXPECT(synth.GatedVoices() == 16);
  OPENAXE_EXPECT(Level(out, Hz(48)) > 0.05 && Level(out, Hz(78)) > 0.05);
  const double steady = Click(out, 0.3, 0.6);
  // A seventeenth: the oldest goes, without a click.
  synth.NoteOn(480, 90, 0.8f);
  out = Run(synth, 0.6);
  OPENAXE_EXPECT(synth.GatedVoices() == 16);
  OPENAXE_EXPECT(Db(Level(out, Hz(48))) < -60.0 && Level(out, Hz(90)) > 0.05);
  std::printf("  stealing: jumps of %.4f, steady %.4f\n", Click(out, 0.0, 0.05), steady);
  OPENAXE_EXPECT(Click(out, 0.0, 0.05) < 2.0 * steady);
  synth.NoteOff(0, 48);  // stolen: lets go of nothing else
  Run(synth, 0.01);
  OPENAXE_EXPECT(synth.GatedVoices() == 16);
  synth.NoteOff(0, 60);
  synth.NoteOn(1, 95, 0.8f);  // takes the one in release
  Run(synth, 0.01);
  OPENAXE_EXPECT(synth.GatedVoices() == 16);
  synth.AllNotesOff(0);
  Run(synth, 0.01);
  OPENAXE_EXPECT(synth.GatedVoices() == 0);

  synth.Sustain(0, true);
  synth.NoteOn(1, 60, 1.0f);
  synth.NoteOn(1, 64, 1.0f);
  synth.NoteOff(100, 60);
  Run(synth, 0.05);
  OPENAXE_EXPECT(synth.GatedVoices() == 2);
  synth.Sustain(0, false);
  Run(synth, 0.05);
  OPENAXE_EXPECT(synth.GatedVoices() == 1);

  // More events than fit are dropped and counted, and nothing else happens.
  for (int i = 0; i < FmSynth::kMaxEvents + 20; ++i) synth.NoteOn(0, 30 + i % 60, 0.5f);
  OPENAXE_EXPECT(synth.DroppedEvents() >= 20);
  for (float v : Run(synth, 0.1)) OPENAXE_EXPECT(std::isfinite(v));
}

void TestUnisonAndSpread() {
  Patch patch = Plain();
  patch[kFmUnison] = 1;
  patch.p.unison_cents = 20.0f;
  patch.p.spread = 1.0f;
  FmSynth synth;
  synth.Reset(kFs);
  synth.SetPatch(patch.f, patch.p, true);
  for (const int note : {45, 57}) synth.NoteOn(0, note, 1.0f);
  const auto wide = RunStereo(synth, 0.5);
  OPENAXE_EXPECT(synth.GatedVoices() == 2 * FmSynth::kUnisonVoices);
  double side = 0.0, mid = 0.0;
  for (size_t i = 4800; i < wide.l.size(); ++i) {
    side += std::pow(wide.l[i] - wide.r[i], 2.0);
    mid += std::pow(wide.l[i] + wide.r[i], 2.0);
  }
  OPENAXE_EXPECT(side > 0.05 * mid);
  for (const int note : {64, 69, 76}) synth.NoteOn(0, note, 1.0f);  // the first note gives way
  Run(synth, 0.1);
  OPENAXE_EXPECT(synth.GatedVoices() == 16);

  // Without spread both sides are the same.
  FmSynth narrow;
  narrow.Reset(kFs);
  patch.p.spread = 0.0f;
  narrow.SetPatch(patch.f, patch.p, true);
  narrow.NoteOn(0, 57, 1.0f);
  const auto same = RunStereo(narrow, 0.1);
  OPENAXE_EXPECT(same.l == same.r);
  // Turned off with a note held, no voice is left behind.
  patch[kFmUnison] = 0;
  narrow.SetPatch(patch.f, patch.p, false);
  narrow.NoteOff(0, 57);
  Run(narrow, 0.5);
  OPENAXE_EXPECT(narrow.ActiveVoices() == 0);
}

// How often the sound gets louder and softer in a second.
double TremoloHz(const std::vector<float>& x, double from, double to) {
  double best = 0.0, at = 0.0;
  for (double f = 0.5; f < 20.0; f += 0.05) {
    std::complex<double> sum;
    const double mean = Rms(x, from, to);
    for (double t = from; t + 0.005 <= to; t += 0.005) {
      const double w = 0.5 - 0.5 * std::cos(kTau * (t - from) / (to - from));
      sum += w * (Rms(x, t, t + 0.005) - mean) * std::polar(1.0, -kTau * f * t);
    }
    if (std::abs(sum) > best) best = std::abs(sum), at = f;
  }
  return at;
}

void TestLfo() {
  Patch patch = Plain();
  patch.Op(1, kFmAmpSens) = 3;
  patch.p.lfo_amp = 60.0f;
  patch.p.lfo_hz = 3.0f;
  OPENAXE_EXPECT(std::fabs(TremoloHz(Render(patch, 81, 3.0), 0.5, 2.9) - 3.0) < 0.15);
  // In note values it follows the tempo, whatever the rate knob says.
  patch[kFmLfoDivision] = 5;  // 1/8
  FmSynth synth;
  synth.Reset(kFs);
  synth.SetPatch(patch.f, patch.p, true);
  synth.SetTempo(120.0);
  synth.NoteOn(0, 81, 1.0f);
  OPENAXE_EXPECT(std::fabs(TremoloHz(Run(synth, 3.0), 0.5, 2.9) - 4.0) < 0.15);
  synth.SetTempo(180.0);
  OPENAXE_EXPECT(std::fabs(TremoloHz(Run(synth, 3.0), 0.5, 2.9) - 6.0) < 0.15);
  for (const double bpm : {0.0, -5.0, static_cast<double>(NAN)}) synth.SetTempo(bpm);
  for (float v : Run(synth, 0.1)) OPENAXE_EXPECT(std::isfinite(v));
  // The mod wheel always gives some vibrato, and the delay holds the LFO back.
  Patch plain = Plain();
  FmSynth wheel;
  wheel.Reset(kFs);
  wheel.SetPatch(plain.f, plain.p, true);
  wheel.NoteOn(0, 69, 1.0f);
  const double steady = Level(Run(wheel, 0.6), 440.0);
  wheel.ModWheel(0, 1.0f);
  OPENAXE_EXPECT(Level(Run(wheel, 0.6), 440.0) < 0.8 * steady);
  patch[kFmLfoDivision] = 0;
  patch[kFmLfoDelay] = 75;
  const auto delayed = Render(patch, 81, 4.0);
  OPENAXE_EXPECT(std::fabs(Db(Rms(delayed, 0.05, 0.1) / Rms(delayed, 0.1, 0.15))) < 0.5);
  OPENAXE_EXPECT(Rms(delayed, 3.5, 3.65) / Rms(delayed, 3.65, 3.8) > 1.2 || Rms(delayed, 3.65, 3.8) / Rms(delayed, 3.5, 3.65) > 1.2);
}

void TestPitchEnvelopeBendAndGlide() {
  Patch patch = Plain();
  patch[kFmPitchLevel4] = patch[kFmPitchLevel1] = patch[kFmPitchLevel2] = 50;
  patch[kFmPitchLevel3] = 82;  // an octave up
  OPENAXE_EXPECT(Level(Render(patch, 57, 1.0), 440.0, 24000) > kHeard);
  patch = Plain();
  FmSynth synth;
  synth.Reset(kFs);
  patch[kFmBendRange] = 12;
  patch.p.glide_s = 0.2f;
  synth.SetPatch(patch.f, patch.p, true);
  synth.NoteOn(0, 57, 1.0f);
  synth.PitchBend(0, 1.0f);
  OPENAXE_EXPECT(Level(Run(synth, 0.6), 440.0) > kHeard);
  synth.PitchBend(0, 0.0f);
  synth.NoteOff(0, 57);
  synth.NoteOn(0, 81, 1.0f);
  const auto out = Run(synth, 1.5);
  OPENAXE_EXPECT(Level(out, 880.0, 0, 2048) < 0.5 * Level(out, 880.0, 48000, 2048));  // on its way
  OPENAXE_EXPECT(Level(out, 880.0, 48000) > kHeard);
}

void TestFilter() {
  Patch patch = Plain(5);
  patch.p.op_level[1] = 92.0f;  // bright
  const auto open = Render(patch, 45, 0.6);
  patch.p.cutoff_hz = 200.0f;
  OPENAXE_EXPECT(open == Render(patch, 45, 0.6));  // off: the knob does nothing
  patch[kFmFilterOn] = 1;
  const auto closed = Render(patch, 45, 0.6);
  OPENAXE_EXPECT(Level(closed, 1100.0) < 0.1 * Level(open, 1100.0));
  patch.p.filter_env = 0.8f;
  patch.p.f_sustain = 1.0f;
  OPENAXE_EXPECT(Level(Render(patch, 45, 0.6), 1100.0) > 5.0 * Level(closed, 1100.0));
  patch.p.resonance = 1.0f;
  for (float v : Render(patch, 45, 0.6)) OPENAXE_EXPECT(std::isfinite(v) && std::fabs(v) < 4.0f);
}

// A new patch leaves the sounding notes to fade on the old one; an edit changes them.
void TestPatchChanges() {
  const Patch low = Plain();
  Patch high = Plain();
  high.Op(1, kFmCoarse) = 4;
  FmSynth synth;
  synth.Reset(kFs);
  synth.SetPatch(low.f, low.p, true);
  synth.NoteOn(0, 57, 1.0f);
  const double steady = Click(Run(synth, 0.3), 0.2, 0.3);
  synth.SetPatch(high.f, high.p, true);
  auto out = Run(synth, 0.3);
  std::printf("  another patch: jumps of %.5f, steady %.5f\n", Click(out, 0.0, 0.1), steady);
  OPENAXE_EXPECT(Click(out, 0.0, 0.1) < 3.0 * steady);
  OPENAXE_EXPECT(Level(out, 880.0, 0, 4096) < 1e-3);  // the held key doesn't play the new one
  OPENAXE_EXPECT(Rms(out, 0.02) < 1e-4);
  synth.NoteOn(0, 57, 1.0f);
  OPENAXE_EXPECT(Level(Run(synth, 0.6), 880.0) > kHeard);
  synth.SetPatch(low.f, low.p, false);
  OPENAXE_EXPECT(Level(Run(synth, 0.6), 220.0) > kHeard);
  // Patches faster than they can fade.
  for (int i = 0; i < 40; ++i) {
    synth.SetPatch(i % 2 ? low.f : high.f, low.p, true);
    synth.NoteOn(0, 50 + i % 12, 1.0f);
    for (float v : Run(synth, 0.002, 32)) OPENAXE_EXPECT(std::isfinite(v) && std::fabs(v) < 4.0f);
  }
}

// Level knobs turned hard under a held note are not heard as steps.
void TestKnobsAreSmooth() {
  Patch patch = Plain(5);
  patch.p.op_level[1] = 60.0f;
  FmSynth synth;
  synth.Reset(kFs);
  synth.SetPatch(patch.f, patch.p, true);
  synth.NoteOn(0, 45, 1.0f);
  Run(synth, 0.3);
  for (const auto& turn : {+[](FmSynthParams& p) { p.op_level[0] = 70.0f; }, +[](FmSynthParams& p) { p.level_db = -24.0f; },
                           +[](FmSynthParams& p) { p.blend = 0.0f; }}) {
    const double steady = Click(Run(synth, 0.1), 0.0, 0.1);
    turn(patch.p);
    synth.SetPatch(patch.f, patch.p, false);
    OPENAXE_EXPECT(Click(Run(synth, 0.1), 0.0, 0.1) < 2.5 * steady + 1e-6);
  }
}

// The guitar as a modulator: off, it changes nothing; on, it adds partials around
// the note, more for a louder input, and silence adds none.
void TestInputMod() {
  const auto render = [](int target, float amount, float guitar) {
    Patch patch = Plain(5);
    patch.p.op_level[1] = 70.0f;
    patch.p.input_mod = amount;
    patch[kFmInputTarget] = target;
    FmSynth synth;
    synth.Reset(kFs);
    synth.SetPatch(patch.f, patch.p, true);
    synth.NoteOn(0, 69, 1.0f);
    std::vector<float> in(static_cast<size_t>(0.6 * kFs));
    for (size_t i = 0; i < in.size(); ++i) in[i] = guitar * static_cast<float>(std::sin(kTau * 110.0 * static_cast<double>(i) / kFs));
    return RunStereo(synth, 0.6, 128, &in).l;
  };
  for (const int target : {0, 1}) {
    const auto off = render(target, 0.0f, 0.3f), on = render(target, 0.2f, 0.3f);
    OPENAXE_EXPECT(off == render(target, 0.0f, 0.0f));
    OPENAXE_EXPECT(off == render(target, 0.2f, 0.0f));
    OPENAXE_EXPECT(Level(off, 550.0) < 1e-4);
    OPENAXE_EXPECT(Level(on, 550.0) > 0.005);
    OPENAXE_EXPECT(Level(render(target, 0.2f, 0.05f), 550.0) < Level(on, 550.0));
    for (float v : render(target, 1.0f, 4.0f)) OPENAXE_EXPECT(std::isfinite(v) && std::fabs(v) < 4.0f);
  }
}

void TestBlockSizeInvariance() {
  const auto render = [](int block) {
    Patch patch;
    patch.f = FmDefaultFields();
    for (float& level : patch.p.op_level) level = 80.0f;
    patch[kFmFilterOn] = 1;
    patch.p.character = 0.5f;
    patch.p.lfo_pitch = 30.0f;
    patch.p.feedback = 5.0f;
    FmSynth synth;
    synth.Reset(kFs);
    synth.SetPatch(patch.f, patch.p, true);
    synth.NoteOn(0, 50, 0.7f);
    synth.NoteOn(700, 57, 0.9f);  // past the end of the smaller blocks
    synth.NoteOff(1500, 50);
    return Run(synth, 0.2, block);
  };
  const auto a = render(64), b = render(1024), c = render(37);
  double worst = 0.0;
  for (size_t i = 0; i < a.size(); ++i) {
    worst = std::max({worst, std::fabs(static_cast<double>(a[i]) - b[i]), std::fabs(static_cast<double>(a[i]) - c[i])});
  }
  OPENAXE_EXPECT(worst < 1e-5);
}

void TestDryIsDelayedToMatch() {
  Patch patch = Plain();
  patch.p.blend = 0.0f;
  FmSynth synth;
  synth.Reset(kFs);
  synth.SetPatch(patch.f, patch.p, true);
  std::vector<float> in(512, 0.0f), l(512), r(512);
  in[10] = 1.0f;
  synth.Process(in.data(), l.data(), r.data(), 512);
  OPENAXE_EXPECT(synth.LatencySamples() > 0);
  for (int i = 0; i < 512; ++i) {
    OPENAXE_EXPECT(std::fabs(l[static_cast<size_t>(i)] - (i == 10 + synth.LatencySamples() ? 1.0f : 0.0f)) < 1e-6f);
  }
}

// Swapping it with the Poly Synth shouldn't need the volume knob.
void TestLevelNextToThePolySynth() {
  PolySynth poly;
  poly.Reset(kFs);
  poly.SetParams({});
  poly.NoteOn(0, 57, 0.8f);
  std::vector<float> in(24000, 0.0f), reference(24000);
  poly.Process(in.data(), reference.data(), 24000);
  FmSynthBlock block;
  const auto run = [&](std::initializer_list<int> notes) {
    for (int n : notes) block.Midi(0, 0x90, static_cast<uint8_t>(n), 100);
    std::vector<float> l(24000), r(24000);
    const float* i2[2] = {in.data(), in.data()};
    float* o2[2] = {l.data(), r.data()};
    block.Process(i2, o2, 24000);
    return l;
  };
  const double one = Rms(run({57}));
  const auto chord = run({61, 64, 69});
  float peak = 0.0f;
  for (float v : chord) peak = std::max(peak, std::fabs(v));
  std::printf("  level: poly %.1f dB, first sound %.1f, chord peak %.2f\n", Db(Rms(reference)), Db(one), static_cast<double>(peak));
  OPENAXE_EXPECT(std::fabs(Db(one / Rms(reference))) < 6.0);
  OPENAXE_EXPECT(peak < 1.0f);
}

// Any patch at all: finite, and not louder than its knobs allow.
void TestRandomPatches() {
  std::mt19937 rng(854);
  const auto any = [&](float lo, float hi) { return std::uniform_real_distribution<float>(lo, hi)(rng); };
  float loudest = 0.0f;
  for (int round = 0; round < 60; ++round) {
    FmSynthBlock block;
    FmFields fields;
    for (int f = 0; f < kFmFieldCount; ++f) {
      const auto range = FmRange(f);
      fields[static_cast<size_t>(f)] = std::uniform_int_distribution<int>(range.min, range.max)(rng);
    }
    fields[kFmSource] = 2;
    fields[kFmMidiChannel] = 0;
    float params[FmSynthBlock::kParams];
    for (int i = 0; i < FmSynthBlock::kParams; ++i) {
      const auto& info = FmSynthBlock::GetParamInfo(i);
      params[i] = any(info.min_value, info.max_value);
    }
    params[FmSynthBlock::kParams - 1] = 0.0f;  // level
    block.Apply(fields, params, true);
    for (int n = 0; n < 10; ++n) block.Midi(n, 0x90, static_cast<uint8_t>(rng() % 128), 127);
    std::vector<float> in(128), l(128), r(128);
    const float* i2[2] = {in.data(), in.data()};
    float* o2[2] = {l.data(), r.data()};
    for (int k = 0; k < 100; ++k) {
      for (float& v : in) v = any(-0.5f, 0.5f);
      if (k == 60) block.AllNotesOff(0);
      block.Process(i2, o2, 128);
      for (int i = 0; i < 128; ++i) loudest = std::max({loudest, std::fabs(l[static_cast<size_t>(i)]), std::fabs(r[static_cast<size_t>(i)])});
      OPENAXE_EXPECT(std::isfinite(loudest));
    }
  }
  std::printf("  random patches: peak %.1f\n", static_cast<double>(loudest));
  OPENAXE_EXPECT(loudest < 20.0f);
}

// ── The block ─────────────────────────────────────────────────────────────

int Index(const char* symbol) {
  for (int i = 0; i < FmSynthBlock::ParamCount(); ++i)
    if (std::strcmp(FmSynthBlock::GetParamInfo(i).symbol, symbol) == 0) return i;
  return -1;
}

std::vector<float> Run(FmSynthBlock& block, const std::vector<float>& input) {
  std::vector<float> l(input.size()), r(input.size());
  for (size_t pos = 0; pos < input.size(); pos += 128) {
    const int n = static_cast<int>(std::min<size_t>(128, input.size() - pos));
    const float* in[2] = {input.data() + pos, input.data() + pos};
    float* o[2] = {l.data() + pos, r.data() + pos};
    block.Process(in, o, n);
  }
  return l;
}

std::vector<float> Params(const FmSynthBlock& block) {
  std::vector<float> p;
  for (int i = 0; i < FmSynthBlock::ParamCount(); ++i) p.push_back(block.GetParam(i));
  return p;
}

void TestBlockParamsAndFields() {
  OPENAXE_EXPECT(FmSynthBlock::ParamCount() == 30);
  FmSynthBlock block;
  for (int i = 0; i < FmSynthBlock::ParamCount(); ++i) {
    const auto& info = FmSynthBlock::GetParamInfo(i);
    OPENAXE_EXPECT(block.GetParam(i) >= info.min_value && block.GetParam(i) <= info.max_value);
  }
  OPENAXE_EXPECT(Index("spread") == FmSynthBlock::kSpreadParam);
  OPENAXE_EXPECT(block.GetParam(Index("op2_level")) == 56.0f);
  OPENAXE_EXPECT(block.GetParam(Index("brightness")) == 0.0f);
  OPENAXE_EXPECT(block.GetParam(Index("cutoff")) == 8000.0f);
  OPENAXE_EXPECT(block.GetParam(Index("f_release")) == 400.0f);
  OPENAXE_EXPECT(block.GetParam(Index("velocity")) == 1.0f);
  OPENAXE_EXPECT(block.GetParam(Index("blend")) == 1.0f);
  OPENAXE_EXPECT(block.GetParam(Index("level")) == 0.0f);
  for (int f = 0; f < kFmFieldCount; ++f) {
    OPENAXE_EXPECT(FmFieldKey(f) != nullptr);
    for (int g = 0; g < f; ++g) OPENAXE_EXPECT(std::strcmp(FmFieldKey(f), FmFieldKey(g)) != 0);
    const auto range = FmRange(f);
    OPENAXE_EXPECT(range.fallback >= range.min && range.fallback <= range.max);
    OPENAXE_EXPECT(ClampFmField(f, -1000) == range.min && ClampFmField(f, 1000) == range.max);
    for (int32_t v = range.min; v <= range.max; ++v) {
      const char* name = FmValueName(f, v);
      int32_t back = -99;
      if (name) OPENAXE_EXPECT(FmValueFromName(f, name, &back) && back == v);
    }
  }
  OPENAXE_EXPECT(std::strcmp(FmFieldKey(0), "op1Rate1") == 0 && std::strcmp(FmFieldKey(131), "op6On") == 0);
  OPENAXE_EXPECT(FmFieldKey(kFmFieldCount) == nullptr && FmFieldKey(-1) == nullptr);
  OPENAXE_EXPECT(ClampFmField(-1, 5) == 0);
}

void TestBlockPatches() {
  const std::vector<float> silence(4800, 0.0f);
  const auto apply = [&](bool other_fields, bool new_patch) {
    FmSynthBlock block;
    block.Midi(0, 0x90, 60, 100);
    Run(block, silence);
    FmFields fields = block.Fields();
    if (other_fields) fields[kFmAlgorithm] = 1;
    block.Apply(fields, Params(block).data(), new_patch);
    Run(block, silence);
    return block.ActiveVoices();
  };
  OPENAXE_EXPECT(apply(true, false) == 1);  // an edit
  OPENAXE_EXPECT(apply(false, true) == 1);  // the same patch again
  OPENAXE_EXPECT(apply(true, true) == 0);
}

void TestBlockMidi() {
  FmSynthBlock block;
  const auto set = [&](int field, int32_t v) {
    FmFields fields = block.Fields();
    fields[static_cast<size_t>(field)] = v;
    block.Apply(fields, Params(block).data(), false);
  };
  set(kFmSource, static_cast<int>(SynthSource::kMidi));
  set(kFmMidiChannel, 2);
  block.SetParam(Index("release"), -1.0f);
  const std::vector<float> silence(9600, 0.0f);
  Run(block, silence);
  block.Midi(0, 0x90, 60, 100);  // channel 1: not ours
  Run(block, silence);
  OPENAXE_EXPECT(block.ActiveVoices() == 0);
  for (uint8_t n : {60, 64, 67}) block.Midi(0, 0x91, n, 100);
  OPENAXE_EXPECT(Rms(Run(block, silence)) > 0.02);
  OPENAXE_EXPECT(block.ActiveVoices() == 3);
  OPENAXE_EXPECT(block.OperatorLevel(0) > 0.3f && block.OperatorLevel(0) <= 1.0f);
  // Moved to another channel, the held keys can still be let go.
  set(kFmMidiChannel, 5);
  Run(block, silence);
  block.Midi(0, 0x81, 60, 0);
  block.Midi(0, 0x91, 64, 0);
  Run(block, silence);
  OPENAXE_EXPECT(block.ActiveVoices() == 1);
  block.Midi(0, 0xFC, 0, 0);  // transport stop
  Run(block, silence);
  OPENAXE_EXPECT(block.ActiveVoices() == 0);
  OPENAXE_EXPECT(block.OperatorLevel(0) == 0.0f);
  block.Midi(0, 0x94, 60, 100);
  block.Midi(0, 0xB4, 11, 0);
  Run(block, silence);
  OPENAXE_EXPECT(Rms(Run(block, silence)) < 1e-4);
  block.Midi(0, 0xB4, 121, 0);
  Run(block, silence);
  OPENAXE_EXPECT(Rms(Run(block, silence)) > 0.01);
  set(kFmSource, static_cast<int>(SynthSource::kPitch));
  Run(block, silence);
  OPENAXE_EXPECT(block.ActiveVoices() == 0);
}

// A guitar note plays a voice, and lets it go when the string stops.
void TestBlockTracksTheInput() {
  FmSynthBlock block;
  block.SetParam(Index("release"), -1.0f);
  std::vector<float> in(48000, 0.0f);
  for (size_t i = 4800; i < 28800; ++i) {
    const double t = static_cast<double>(i - 4800) / kFs;
    for (int h = 1; h <= 6; ++h) in[i] += static_cast<float>(0.25 / h * std::exp(-2.0 * t) * std::sin(kTau * 110.0 * h * t));
  }
  const auto out = Run(block, {in.begin(), in.begin() + 24000});
  OPENAXE_EXPECT(block.Tracking().gate);
  OPENAXE_EXPECT(std::fabs(block.Tracking().hz - 110.0f) < 1.5f);
  OPENAXE_EXPECT(block.ActiveVoices() >= 1);
  OPENAXE_EXPECT(Rms(out, 0.3) > 0.01);
  Run(block, {in.begin() + 24000, in.end()});
  OPENAXE_EXPECT(!block.Tracking().gate);
  OPENAXE_EXPECT(block.ActiveVoices() == 0);
}

void TestNoAllocationAndCpu() {
  FmSynthBlock block;
  std::vector<float> in(128, 0.1f), l(128), r(128);
  const float* i2[2] = {in.data(), in.data()};
  float* o2[2] = {l.data(), r.data()};
  FmFields fields = block.Fields();
  const auto params = Params(block);
  g_allocs = 0;
  g_count_allocs = true;
  for (uint8_t n = 40; n < 60; ++n) block.Midi(n, 0x90, n, 100);
  block.Process(i2, o2, 128);
  for (int k = 0; k < 8; ++k) {
    fields[kFmAlgorithm] = 1 + 4 * k;
    fields[kFmTrackProfile] = k % 3;
    fields[kFmUnison] = k & 1;
    fields[kFmFilterOn] = k >> 1 & 1;
    block.Apply(fields, params.data(), true);
    block.SetTempo(100.0 + k);
    block.Midi(0, 0x90, static_cast<uint8_t>(50 + k), 100);
    block.Process(i2, o2, 128);
  }
  g_count_allocs = false;
  OPENAXE_EXPECT(g_allocs == 0);

  const auto cost = [&](bool everything) {
    FmSynthBlock b;
    FmFields f = b.Fields();
    f[kFmSource] = everything ? 2 : 0;
    f[kFmFilterOn] = everything;
    auto p = Params(b);
    if (everything) p[static_cast<size_t>(Index("input_mod"))] = p[static_cast<size_t>(Index("character"))] = p[FmSynthBlock::kSpreadParam] = 0.5f;
    b.Apply(f, p.data(), true);
    for (uint8_t n = 0; n < 16; ++n) b.Midi(0, 0x90, static_cast<uint8_t>(36 + 3 * n), 100);
    double best = 1e9;
    for (int run = 0; run < 10; ++run) {
      const auto start = std::chrono::steady_clock::now();
      for (int k = 0; k < 100; ++k) b.Process(i2, o2, 128);
      best = std::min(best, std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count());
    }
    return 100.0 * best / (100 * 128 / kFs);
  };
  std::printf("  CPU, 16 voices: %.2f%% of one core, every option on %.2f%%\n", cost(false), cost(true));
}

}  // namespace

void TestSolo() {
  Patch patch = Plain(5);  // 2 -> 1, 4 -> 3, 6 -> 5
  patch.Op(2, kFmCoarse) = 3;
  patch.Op(3, kFmCoarse) = 2;
  patch.p.op_level[1] = 60.0f;
  patch.p.op_level[2] = 99.0f;
  FmSynth synth;
  synth.Reset(kFs);
  synth.SetPatch(patch.f, patch.p, true);
  synth.NoteOn(0, 57, 1.0f);
  const double f = Hz(57);
  auto x = Run(synth, 0.7);
  OPENAXE_EXPECT(Level(x, f) > kHeard && Level(x, 2 * f) > kHeard);
  synth.SetSolo(2);  // a carrier
  x = Run(synth, 0.7);
  OPENAXE_EXPECT(Level(x, f) < 1e-4 && Level(x, 2 * f) > kHeard);
  synth.SetSolo(1);  // a modulator is heard itself
  x = Run(synth, 0.7);
  OPENAXE_EXPECT(Level(x, 3 * f) > 0.002 && Level(x, f) < 1e-4 && Level(x, 2 * f) < 1e-4);
  synth.SetSolo(-1);
  x = Run(synth, 0.7);
  OPENAXE_EXPECT(Level(x, f) > kHeard && Level(x, 2 * f) > kHeard);
}

int main() {
  TestSolo();
  TestTuning();
  TestAlgorithms();
  TestModulationIndex();
  TestEnvelopes();
  TestScalingAndVelocity();
  TestFrequencies();
  TestWaves();
  TestFeedback();
  TestChordsStealingAndPedal();
  TestUnisonAndSpread();
  TestLfo();
  TestPitchEnvelopeBendAndGlide();
  TestFilter();
  TestPatchChanges();
  TestKnobsAreSmooth();
  TestInputMod();
  TestBlockSizeInvariance();
  TestDryIsDelayedToMatch();
  TestLevelNextToThePolySynth();
  TestRandomPatches();
  TestBlockParamsAndFields();
  TestBlockPatches();
  TestBlockMidi();
  TestBlockTracksTheInput();
  TestNoAllocationAndCpu();
  if (openaxe::test::g_failures == 0) std::printf("fm_synth_test: all passed\n");
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
