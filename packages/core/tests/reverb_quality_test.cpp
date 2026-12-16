// Properties every reverb algorithm has to share (issue #618), measured on the
// audio: the decay knob means seconds, loudness holds across decay settings and
// across algorithms, no knob clicks, Level scales the reverb and only the
// reverb, and the defaults the UI shows are the ones the DSP starts with.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <functional>
#include <random>
#include <string>
#include <vector>

#include "openaxe/dsp/early_reflections.h"
#include "openaxe/dsp/hall_reverb.h"
#include "openaxe/dsp/plate_reverb.h"
#include "openaxe/dsp/room_reverb.h"
#include "openaxe/dsp/spring_reverb.h"
#include "serialization/json.h"
#include "test_harness.h"

using namespace openaxe::dsp;

namespace {

constexpr int kSr = 48000;
constexpr int kBlock = 128;

struct Stereo {
  std::vector<float> l, r;
};

template <typename R>
int Index(const char* symbol) {
  for (int i = 0; i < R::ParamCount(); ++i)
    if (std::strcmp(R::GetParamInfo(i).symbol, symbol) == 0) return i;
  return -1;
}

template <typename R>
void Set(R& r, const char* symbol, float value) {
  const int i = Index<R>(symbol);
  OPENAXE_EXPECT(i >= 0);
  if (i >= 0) r.SetParam(i, value);
}

template <typename R>
Stereo Render(R& r, const std::vector<float>& in, const std::function<void(int)>& at_frame = {}) {
  Stereo out{std::vector<float>(in.size()), std::vector<float>(in.size())};
  for (int i = 0; i < static_cast<int>(in.size()); i += kBlock) {
    if (at_frame) at_frame(i);
    const float* input[2] = {in.data() + i, in.data() + i};
    float* output[2] = {out.l.data() + i, out.r.data() + i};
    r.Process(input, output, std::min(kBlock, static_cast<int>(in.size()) - i));
  }
  return out;
}

double EnergyFrom(const Stereo& s, size_t from) {
  double e = 0.0;
  for (size_t i = from; i < s.l.size(); ++i)
    e += static_cast<double>(s.l[i]) * s.l[i] + static_cast<double>(s.r[i]) * s.r[i];
  return e;
}

double RmsDb(const Stereo& s, size_t from) {
  return 10.0 * std::log10(EnergyFrom(s, from) / (2.0 * static_cast<double>(s.l.size() - from)) + 1e-30);
}

std::vector<float> Noise(int frames) {
  std::mt19937 gen(1);  // raw engine output: identical on every standard library
  std::vector<float> v(static_cast<size_t>(frames));
  for (float& x : v) x = 0.2f * (static_cast<float>(gen()) / 2147483648.0f - 1.0f);
  return v;
}

std::vector<float> Sine(int frames) {
  std::vector<float> v(static_cast<size_t>(frames));
  for (int i = 0; i < frames; ++i)
    v[static_cast<size_t>(i)] = 0.5f * static_cast<float>(std::sin(6.283185307 * 220.0 * i / kSr));
  return v;
}

// RT60 at 500 Hz by Schroeder integration, extrapolated from -5..-35 dB.
double MeasureRt60(const Stereo& s) {
  std::vector<double> tail(s.l.size() + 1, 0.0);
  for (size_t i = s.l.size(); i-- > 0;)
    tail[i] = tail[i + 1] + static_cast<double>(s.l[i]) * s.l[i] + static_cast<double>(s.r[i]) * s.r[i];
  int from = -1;
  for (size_t i = 0; i < s.l.size(); ++i) {
    const double db = 10.0 * std::log10(tail[i] / tail[0] + 1e-30);
    if (from < 0 && db < -5.0) from = static_cast<int>(i);
    if (db < -35.0) return 2.0 * (static_cast<double>(i) - from) / kSr;
  }
  return 0.0;
}

template <typename R>
void TestDecayIsSeconds(const char* name, const char* open_damping, double tolerance) {
  for (const float decay : {2.0f, 5.0f, 10.0f}) {
    R r;
    r.Reset(kSr);
    Set(r, "dry_level", 0.0f);
    Set(r, "decay", decay);
    if (open_damping != nullptr) Set(r, open_damping, 16000.0f);
    std::vector<float> in(static_cast<size_t>(kSr * (decay * 1.5f + 1.0f)), 0.0f);
    for (int i = 0; i < 2400; ++i) {
      const double t = (i - 1200) / 400.0;
      in[static_cast<size_t>(i)] =
          static_cast<float>(std::exp(-t * t) * std::sin(6.283185307 * 500.0 * i / kSr));
    }
    const double rt60 = MeasureRt60(Render(r, in));
    if (std::fabs(rt60 / decay - 1.0) > tolerance) {
      std::fprintf(stderr, "FAILED: %s decay %.1fs measures %.2fs\n", name, decay, rt60);
      ++openaxe::test::g_failures;
    }
  }
}

// Issue #618: within +/-2 dB across the decay range.
template <typename R>
void TestLoudnessHoldsAcrossDecay(const char* name) {
  const std::vector<float> in = Noise(kSr * 12);
  double lo = 1e9, hi = -1e9;
  for (const float decay : {0.5f, 2.0f, 10.0f}) {
    R r;
    r.Reset(kSr);
    Set(r, "dry_level", 0.0f);
    Set(r, "decay", decay);
    const double db = RmsDb(Render(r, in), static_cast<size_t>(kSr) * 10);
    lo = std::min(lo, db);
    hi = std::max(hi, db);
  }
  if (hi - lo > 4.0) {
    std::fprintf(stderr, "FAILED: %s level spans %.1f dB across decay\n", name, hi - lo);
    ++openaxe::test::g_failures;
  }
}

// The wet level on harmonic plucks, at the same decay and brightness.
template <typename R>
double PluckDb(const char* high_cut, float decay) {
  R r;
  r.Reset(kSr);
  Set(r, "dry_level", 0.0f);
  Set(r, "decay", decay);
  Set(r, high_cut, 8500.0f);
  std::vector<float> in(static_cast<size_t>(kSr) * 10, 0.0f);
  for (size_t i = 0; i < in.size(); ++i) {
    const double t = static_cast<double>(i % 24000) / kSr;
    const double f = 110.0 * (1.0 + 0.25 * static_cast<double>((i / 24000) % 5));
    for (int h = 1; h < 12; ++h)
      in[i] += static_cast<float>(0.25 * std::sin(6.283185307 * f * h * t) * std::exp(-t * (3 + h)) / h);
  }
  return RmsDb(Render(r, in), static_cast<size_t>(kSr) * 5);
}

void TestAlgorithmsAreLevelMatched() {
  for (const float decay : {2.0f, 8.0f}) {
    const double spring = PluckDb<SpringReverb>("high_cut", decay);
    const double hall = PluckDb<HallReverb>("high_cut", decay);
    const double room = PluckDb<RoomReverb>("in_high_cut", decay);
    const double plate = PluckDb<PlateReverb>("high_cut", decay);
    std::printf("wet level at %.0f s: spring %.1f, hall %.1f, room %.1f, plate %.1f dB\n", decay,
                spring, hall, room, plate);
    for (const double db : {hall, room, plate}) OPENAXE_EXPECT(std::fabs(db - spring) < 2.0);
  }
}

std::vector<float> Impulse(int frames) {
  std::vector<float> v(static_cast<size_t>(frames), 0.0f);
  v[0] = 1.0f;
  return v;
}

// Energy of a sine-windowed correlation with `hz`, as a share of the window's
// own energy: 1 for a pure tone at that pitch.
double ToneShare(const std::vector<float>& x, size_t from, size_t len, double hz) {
  double re = 0.0, im = 0.0, e = 0.0, w2 = 0.0;
  for (size_t i = 0; i < len; ++i) {
    const double w = std::sin(3.14159265 * (static_cast<double>(i) + 0.5) / static_cast<double>(len));
    const double p = 6.283185307 * hz * static_cast<double>(i) / kSr;
    re += w * x[from + i] * std::cos(p);
    im += w * x[from + i] * std::sin(p);
    e += static_cast<double>(x[from + i]) * x[from + i];
    w2 += w * w;
  }
  return 2.0 * (re * re + im * im) / (e * w2 + 1e-30);
}

// Moving a delay-time knob must not bend the pitch of what is ringing.
template <typename R>
void TestKeepsPitch(const char* name, const char* symbol, float from, float to) {
  R r;
  r.Reset(kSr);
  Set(r, "dry_level", 0.0f);
  Set(r, symbol, from);
  const int change = kBlock * 750;
  const Stereo out =
      Render(r, Sine(change + kSr / 2), [&](int i) { if (i == change) Set(r, symbol, to); });
  // Average frequency from the slope of the waveform. A crossfade may dip, but
  // only a moving delay shifts this.
  double worst = 0.0;
  for (int i = change; i < change + kSr / 5; i += 480) {
    double slope = 0.0, power = 0.0;
    for (int k = i; k < i + 4800; ++k) {
      const double x = out.l[static_cast<size_t>(k)];
      const double d = x - out.l[static_cast<size_t>(k - 1)];
      slope += d * d;
      power += x * x;
    }
    const double hz = std::sqrt(slope / power) * kSr / 6.283185307;
    worst = std::max(worst, std::fabs(hz / 220.0 - 1.0));
  }
  if (worst > 0.04) {
    std::fprintf(stderr, "FAILED: %s %s bends pitch by %.0f%%\n", name, symbol, 100.0 * worst);
    ++openaxe::test::g_failures;
  }
}

// Normalized echo density (Abel & Huang): 1 once the response is as dense as
// noise, near 0 while single echoes still stand out.
double EchoDensity(const std::vector<float>& ir, int at_ms) {
  const size_t half = kSr / 50, mid = static_cast<size_t>(at_ms) * kSr / 1000;
  double e = 0.0;
  for (size_t i = mid - half; i < mid + half; ++i) e += static_cast<double>(ir[i]) * ir[i];
  const double sd = std::sqrt(e / static_cast<double>(2 * half));
  int outside = 0;
  for (size_t i = mid - half; i < mid + half; ++i) outside += std::fabs(ir[i]) > sd ? 1 : 0;
  return outside / static_cast<double>(2 * half) / 0.3173;
}

template <typename R>
void TestDenseAndCentred(const char* name, int dense_by_ms) {
  R r;
  r.Reset(kSr);
  Set(r, "dry_level", 0.0f);
  Set(r, Index<R>("delay") >= 0 ? "delay" : "predelay", 0.0f);
  const Stereo ir = Render(r, Impulse(kSr));
  const double density = EchoDensity(ir.l, dense_by_ms);
  // When a tenth of the first 80 ms of energy has arrived.
  const auto onset = [](const std::vector<float>& x) {
    double total = 0.0, sum = 0.0;
    for (size_t i = 0; i < kSr * 8 / 100; ++i) total += static_cast<double>(x[i]) * x[i];
    size_t i = 0;
    while (sum < 0.1 * total) sum += static_cast<double>(x[i]) * x[i], ++i;
    return static_cast<double>(i);
  };
  const double lag_ms = 1000.0 * std::fabs(onset(ir.l) - onset(ir.r)) / kSr;
  if (density < 0.8 || lag_ms > 0.5) {
    std::fprintf(stderr, "FAILED: %s density %.2f at %d ms, one side leads by %.2f ms\n", name,
                 density, dense_by_ms, lag_ms);
    ++openaxe::test::g_failures;
  }
}

// Duck pulls the reverb down under the playing, not the tail after it.
template <typename R>
void TestDuck(const char* name) {
  std::vector<float> in = Noise(kSr * 3);
  std::fill(in.begin() + kSr, in.end(), 0.0f);
  const auto render = [&](float duck) {
    R r;
    r.Reset(kSr);
    Set(r, "dry_level", 0.0f);
    Set(r, "duck", duck);
    return Render(r, in);
  };
  const auto db = [](const Stereo& s, size_t from, size_t to) {
    double e = 0.0;
    for (size_t i = from; i < to; ++i) e += static_cast<double>(s.l[i]) * s.l[i];
    return 10.0 * std::log10(e + 1e-30);
  };
  const Stereo off = render(0.0f), on = render(100.0f);
  const double playing = db(on, kSr / 2, kSr) - db(off, kSr / 2, kSr);
  OPENAXE_EXPECT(playing < -8.0);
  if (Index<R>("decay") >= 0) {  // early reflections have no tail to come back
    OPENAXE_EXPECT(db(on, kSr * 5 / 2, kSr * 3) - db(off, kSr * 5 / 2, kSr * 3) > -3.0);
  }
  if (playing >= -8.0) std::fprintf(stderr, "FAILED: %s ducks by only %.1f dB\n", name, -playing);
}

// Low Cut reaches 600 Hz at 12 dB/oct: an octave below is down ~12 dB.
template <typename R>
void TestLowCut(const char* name, const char* symbol) {
  std::vector<float> in(static_cast<size_t>(kSr) * 4);
  for (size_t i = 0; i < in.size(); ++i)
    in[i] = 0.3f * static_cast<float>(std::sin(6.283185307 * 150.0 * static_cast<double>(i) / kSr));
  const auto level = [&](float hz) {
    R r;
    r.Reset(kSr);
    Set(r, "dry_level", 0.0f);
    if (Index<R>("wander") >= 0) Set(r, "wander", 0.0f);
    Set(r, symbol, hz);
    return RmsDb(Render(r, in), static_cast<size_t>(kSr) * 3);
  };
  const double cut = level(600.0f) - level(0.0f);
  if (cut > -20.0 || cut < -28.0) {
    std::fprintf(stderr, "FAILED: %s low cut gives %.1f dB two octaves down\n", name, cut);
    ++openaxe::test::g_failures;
  }
}

// Room's highs must last in proportion to Decay, not die at a fixed speed.
void TestRoomDampingFollowsDecay() {
  const auto high_share = [](float decay) {
    RoomReverb r;
    r.Reset(kSr);
    Set(r, "dry_level", 0.0f);
    Set(r, "decay", decay);
    std::vector<float> in(static_cast<size_t>(kSr * (decay + 1.0f)), 0.0f);
    for (int i = 0; i < 2400; ++i) {
      const double t = (i - 1200) / 400.0;
      in[static_cast<size_t>(i)] =
          static_cast<float>(std::exp(-t * t) * std::sin(6.283185307 * 4000.0 * i / kSr));
    }
    return MeasureRt60(Render(r, in)) / decay;
  };
  const double at_short = high_share(1.5f), at_long = high_share(8.0f);
  OPENAXE_EXPECT(at_long > 0.4);
  OPENAXE_EXPECT(std::fabs(at_short - at_long) < 0.15);
}

// Full Spin and Wander must still sound in tune.
template <typename R>
void TestModulationStaysInTune(const char* name) {
  R r;
  r.Reset(kSr);
  Set(r, "dry_level", 0.0f);
  Set(r, "spin", 100.0f);
  Set(r, "wander", 100.0f);
  if (Index<R>("modulation") >= 0) Set(r, "modulation", 100.0f);
  const Stereo out = Render(r, Sine(kSr * 3));
  double sum = 0.0;
  int n = 0;
  for (int i = kSr; i < kSr * 5 / 2; i += 4800, ++n)
    sum += ToneShare(out.l, static_cast<size_t>(i), 9600, 220.0);
  if (sum / n < 0.8) {
    std::fprintf(stderr, "FAILED: %s modulation detunes (%.2f on the note)\n", name, sum / n);
    ++openaxe::test::g_failures;
  }
}

// Jump a param mid-tone and look for a step: the largest second difference
// around the change, against the steady tone's own. A step of height h shows up
// as h; a 20 ms glide of the same size is hundreds of times smaller.
template <typename R>
void TestNoClick(const char* name, const char* symbol, float from, float to) {
  R r;
  r.Reset(kSr);
  Set(r, "dry_level", 50.0f);
  Set(r, symbol, from);
  const int change = kBlock * 500;
  const Stereo out =
      Render(r, Sine(change + kSr / 4), [&](int i) { if (i == change) Set(r, symbol, to); });
  double steady = 0.0, after = 0.0;
  for (const std::vector<float>* ch : {&out.l, &out.r}) {
    for (int i = change - 4800; i < static_cast<int>(ch->size()); ++i) {
      const float* x = ch->data() + i;
      const double d2 = std::fabs(x[0] - 2.0 * x[-1] + x[-2]);
      (i < change ? steady : after) = std::max(i < change ? steady : after, d2);
    }
  }
  if (after > steady + 0.012) {
    std::fprintf(stderr, "FAILED: %s %s %.0f->%.0f clicks (%.4f, steady %.4f)\n", name, symbol,
                 from, to, after, steady);
    ++openaxe::test::g_failures;
  }
}

template <typename R>
void TestLevelScalesOnlyTheReverb(const char* name) {
  const std::vector<float> in = Noise(kSr);
  const auto render = [&](float dry, float level) {
    R r;
    r.Reset(kSr);
    Set(r, "dry_level", dry);
    Set(r, "wet_level", level);
    return Render(r, in);
  };
  const Stereo full = render(0.0f, 100.0f);
  const Stereo half = render(0.0f, 50.0f);
  const Stereo boost = render(0.0f, 150.0f);
  const Stereo none = render(100.0f, 0.0f);
  double scale_err = 0.0, dry_err = 0.0;
  for (size_t i = 0; i < in.size(); ++i) {
    scale_err = std::max({scale_err, std::fabs(half.l[i] - 0.5 * full.l[i]),
                          std::fabs(boost.r[i] - 1.5 * full.r[i])});
    dry_err = std::max({dry_err, std::fabs(static_cast<double>(none.l[i]) - in[i]),
                        std::fabs(static_cast<double>(none.r[i]) - in[i])});
  }
  OPENAXE_EXPECT(EnergyFrom(full, 0) > 1e-3);
  if (scale_err > 1e-5 || dry_err > 1e-5) {
    std::fprintf(stderr, "FAILED: %s level: scale error %g, dry error %g\n", name, scale_err,
                 dry_err);
    ++openaxe::test::g_failures;
  }
}

Stereo EarlyIr(float program, float size) {
  EarlyReflections r;
  r.Reset(kSr);
  Set(r, "dry_level", 0.0f);
  Set(r, "program", program);
  Set(r, "size", size);
  std::vector<float> in(24000, 0.0f);
  in[0] = 1.0f;
  return Render(r, in);
}

void TestEarlyReflectionsStereoAndPrograms() {
  const Stereo ir = EarlyIr(2.0f, 30.0f);
  double ll = 0.0, rr = 0.0, lr = 0.0;
  for (size_t i = 0; i < ir.l.size(); ++i) {
    ll += static_cast<double>(ir.l[i]) * ir.l[i];
    rr += static_cast<double>(ir.r[i]) * ir.r[i];
    lr += static_cast<double>(ir.l[i]) * ir.r[i];
  }
  OPENAXE_EXPECT(std::fabs(lr) / std::sqrt(ll * rr) < 0.5);

  // A program is more than a Size offset: cancel its scale out with `size` and
  // the pattern must still differ from the default program's.
  for (const int program : {0, 1, 3, 4, 5, 6, 7}) {
    const float scale = (0.6f + 0.143f * static_cast<float>(program)) / (0.6f + 0.143f * 2.0f);
    const Stereo other = EarlyIr(static_cast<float>(program), 30.0f / scale);
    double diff = 0.0;
    for (size_t i = 0; i < ir.l.size(); ++i)
      diff += std::pow(static_cast<double>(other.l[i]) - ir.l[i], 2);
    OPENAXE_EXPECT(diff > 0.1 * ll);
  }
}

// The UI shows param_schema.json's `default` for a knob nobody has touched.
template <typename R>
void TestSchemaDefaults(const openaxe::json::Value& variants, const char* variant) {
  const openaxe::json::Value* def = variants.Find(variant);
  const openaxe::json::Value* params = def != nullptr ? def->Find("params") : nullptr;
  OPENAXE_EXPECT(params != nullptr && params->IsArray());
  if (params == nullptr || !params->IsArray()) return;
  OPENAXE_EXPECT(static_cast<int>(params->items().size()) == R::ParamCount());
  const R r;
  int i = 0;
  for (const openaxe::json::Value& p : params->items()) {
    const openaxe::json::Value* value = p.Find("default");
    if (value == nullptr || !value->IsNumber() ||
        std::fabs(value->AsNumber() - r.GetParam(i)) > 1e-5) {
      std::fprintf(stderr, "FAILED: %s.%s schema default is not the DSP's %.3f\n", variant,
                   R::GetParamInfo(i).symbol, static_cast<double>(r.GetParam(i)));
      ++openaxe::test::g_failures;
    }
    ++i;
  }
}

void TestAllSchemaDefaults() {
  std::string text;
  FILE* f = std::fopen(OPENAXE_PARAM_SCHEMA, "rb");
  OPENAXE_EXPECT(f != nullptr);
  if (f == nullptr) return;
  char buf[8192];
  size_t n;
  while ((n = std::fread(buf, 1, sizeof(buf), f)) > 0) text.append(buf, n);
  std::fclose(f);
  openaxe::json::Value doc;
  std::string error;
  OPENAXE_EXPECT(openaxe::json::Parse(text.c_str(), doc, &error));
  const openaxe::json::Value* v = &doc;
  for (const char* key : {"effects", "reverb", "variants"}) v = v != nullptr ? v->Find(key) : nullptr;
  OPENAXE_EXPECT(v != nullptr);
  if (v == nullptr) return;
  TestSchemaDefaults<HallReverb>(*v, "hall");
  TestSchemaDefaults<RoomReverb>(*v, "room");
  TestSchemaDefaults<PlateReverb>(*v, "plate");
  TestSchemaDefaults<EarlyReflections>(*v, "early-reflections");
  TestSchemaDefaults<SpringReverb>(*v, "spring");
}

}  // namespace

int main() {
  TestDecayIsSeconds<HallReverb>("hall", nullptr, 0.10);
  TestDecayIsSeconds<RoomReverb>("room", "late_damp", 0.10);
  TestDecayIsSeconds<PlateReverb>("plate", "early_damp", 0.10);

  TestLoudnessHoldsAcrossDecay<HallReverb>("hall");
  TestLoudnessHoldsAcrossDecay<RoomReverb>("room");
  TestLoudnessHoldsAcrossDecay<PlateReverb>("plate");
  TestAlgorithmsAreLevelMatched();

  // Every continuous gain/time knob. Size and predelay glide the read position,
  // so their pitch bends for 20 ms; that is not a step.
  for (const char* s : {"dry_level", "early_level", "late_level", "wet_level", "early_send"}) {
    TestNoClick<HallReverb>("hall", s, 100.0f, 20.0f);
    TestNoClick<RoomReverb>("room", s, 100.0f, 20.0f);
  }
  TestNoClick<HallReverb>("hall", "wander", 5.0f, 40.0f);
  TestNoClick<HallReverb>("hall", "modulation", 100.0f, 0.0f);
  TestNoClick<HallReverb>("hall", "decay", 1.0f, 8.0f);
  TestNoClick<HallReverb>("hall", "width", 50.0f, 150.0f);
  TestNoClick<HallReverb>("hall", "size", 30.0f, 36.0f);
  TestNoClick<HallReverb>("hall", "delay", 0.0f, 5.0f);
  TestNoClick<RoomReverb>("room", "wander", 0.0f, 100.0f);
  TestNoClick<RoomReverb>("room", "decay", 1.0f, 8.0f);
  TestNoClick<RoomReverb>("room", "width", 50.0f, 150.0f);
  TestNoClick<RoomReverb>("room", "size", 16.0f, 19.0f);
  TestNoClick<RoomReverb>("room", "predelay", 0.0f, 5.0f);
  for (const char* s : {"dry_level", "early_level", "wet_level"}) {
    TestNoClick<PlateReverb>("plate", s, 100.0f, 20.0f);
    TestNoClick<EarlyReflections>("early", s, 100.0f, 20.0f);
  }
  TestNoClick<PlateReverb>("plate", "decay", 1.0f, 8.0f);
  TestNoClick<PlateReverb>("plate", "width", 50.0f, 150.0f);
  TestNoClick<PlateReverb>("plate", "predelay", 0.0f, 5.0f);
  TestNoClick<EarlyReflections>("early", "width", 50.0f, 150.0f);
  TestNoClick<EarlyReflections>("early", "size", 30.0f, 36.0f);
  TestNoClick<EarlyReflections>("early", "program", 2.0f, 3.0f);

  TestKeepsPitch<HallReverb>("hall", "size", 12.0f, 60.0f);
  TestKeepsPitch<HallReverb>("hall", "delay", 0.0f, 80.0f);
  TestKeepsPitch<RoomReverb>("room", "size", 8.0f, 32.0f);
  TestKeepsPitch<PlateReverb>("plate", "predelay", 0.0f, 80.0f);
  TestKeepsPitch<EarlyReflections>("early", "size", 12.0f, 60.0f);
  TestKeepsPitch<EarlyReflections>("early", "program", 0.0f, 7.0f);

  TestDenseAndCentred<HallReverb>("hall", 120);
  TestDenseAndCentred<RoomReverb>("room", 60);
  TestDenseAndCentred<PlateReverb>("plate", 40);
  TestRoomDampingFollowsDecay();
  TestModulationStaysInTune<HallReverb>("hall");
  TestModulationStaysInTune<RoomReverb>("room");

  TestDuck<HallReverb>("hall");
  TestDuck<RoomReverb>("room");
  TestDuck<PlateReverb>("plate");
  TestDuck<EarlyReflections>("early");
  TestDuck<SpringReverb>("spring");
  TestLowCut<HallReverb>("hall", "low_cut");
  TestLowCut<RoomReverb>("room", "in_low_cut");
  TestLowCut<PlateReverb>("plate", "low_cut");
  TestLowCut<EarlyReflections>("early", "low_cut");

  TestLevelScalesOnlyTheReverb<HallReverb>("hall");
  TestLevelScalesOnlyTheReverb<RoomReverb>("room");
  TestLevelScalesOnlyTheReverb<PlateReverb>("plate");
  TestLevelScalesOnlyTheReverb<EarlyReflections>("early");
  TestLevelScalesOnlyTheReverb<SpringReverb>("spring");

  TestEarlyReflectionsStereoAndPrograms();
  TestAllSchemaDefaults();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
