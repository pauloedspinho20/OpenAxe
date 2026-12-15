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

#include "openaxe/dsp/dragonfly_early_reflections.h"
#include "openaxe/dsp/dragonfly_hall_reverb.h"
#include "openaxe/dsp/dragonfly_plate_reverb.h"
#include "openaxe/dsp/dragonfly_room_reverb.h"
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

// The wet level at the UI's default knobs (Size 84% = 8.67 s, Damping 50%).
template <typename R>
double UiDefaultDb(const char* high_cut) {
  R r;
  r.Reset(kSr);
  Set(r, "dry_level", 0.0f);
  Set(r, "decay", 8.67f);
  Set(r, high_cut, 8500.0f);
  // Harmonic plucks: what these will actually be fed.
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
  const double spring = UiDefaultDb<SpringReverb>("high_cut");
  const double hall = UiDefaultDb<DragonflyHallReverb>("high_cut");
  const double room = UiDefaultDb<DragonflyRoomReverb>("in_high_cut");
  const double plate = UiDefaultDb<DragonflyPlateReverb>("high_cut");
  std::printf("UI-default wet level: spring %.1f, hall %.1f, room %.1f, plate %.1f dB\n", spring,
              hall, room, plate);
  for (const double db : {hall, room, plate}) OPENAXE_EXPECT(std::fabs(db - spring) < 2.0);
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
  DragonflyEarlyReflections r;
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
  TestSchemaDefaults<DragonflyHallReverb>(*v, "hall");
  TestSchemaDefaults<DragonflyRoomReverb>(*v, "room");
  TestSchemaDefaults<DragonflyPlateReverb>(*v, "plate");
  TestSchemaDefaults<DragonflyEarlyReflections>(*v, "early-reflections");
  TestSchemaDefaults<SpringReverb>(*v, "spring");
}

}  // namespace

int main() {
  TestDecayIsSeconds<DragonflyHallReverb>("hall", nullptr, 0.10);
  TestDecayIsSeconds<DragonflyRoomReverb>("room", "late_damp", 0.10);
  TestDecayIsSeconds<DragonflyPlateReverb>("plate", "early_damp", 0.10);

  TestLoudnessHoldsAcrossDecay<DragonflyHallReverb>("hall");
  TestLoudnessHoldsAcrossDecay<DragonflyRoomReverb>("room");
  TestLoudnessHoldsAcrossDecay<DragonflyPlateReverb>("plate");
  TestAlgorithmsAreLevelMatched();

  // Every continuous gain/time knob. Size and predelay glide the read position,
  // so their pitch bends for 20 ms; that is not a step.
  for (const char* s : {"dry_level", "early_level", "late_level", "wet_level", "early_send"}) {
    TestNoClick<DragonflyHallReverb>("hall", s, 100.0f, 20.0f);
    TestNoClick<DragonflyRoomReverb>("room", s, 100.0f, 20.0f);
  }
  TestNoClick<DragonflyHallReverb>("hall", "wander", 5.0f, 40.0f);
  TestNoClick<DragonflyHallReverb>("hall", "modulation", 100.0f, 0.0f);
  TestNoClick<DragonflyHallReverb>("hall", "decay", 1.0f, 8.0f);
  TestNoClick<DragonflyHallReverb>("hall", "width", 50.0f, 150.0f);
  TestNoClick<DragonflyHallReverb>("hall", "size", 30.0f, 36.0f);
  TestNoClick<DragonflyHallReverb>("hall", "delay", 0.0f, 5.0f);
  TestNoClick<DragonflyRoomReverb>("room", "wander", 0.0f, 100.0f);
  TestNoClick<DragonflyRoomReverb>("room", "decay", 1.0f, 8.0f);
  TestNoClick<DragonflyRoomReverb>("room", "width", 50.0f, 150.0f);
  TestNoClick<DragonflyRoomReverb>("room", "size", 16.0f, 19.0f);
  TestNoClick<DragonflyRoomReverb>("room", "predelay", 0.0f, 5.0f);
  for (const char* s : {"dry_level", "early_level", "wet_level"}) {
    TestNoClick<DragonflyPlateReverb>("plate", s, 100.0f, 20.0f);
    TestNoClick<DragonflyEarlyReflections>("early", s, 100.0f, 20.0f);
  }
  TestNoClick<DragonflyPlateReverb>("plate", "decay", 1.0f, 8.0f);
  TestNoClick<DragonflyPlateReverb>("plate", "width", 50.0f, 150.0f);
  TestNoClick<DragonflyPlateReverb>("plate", "predelay", 0.0f, 5.0f);
  TestNoClick<DragonflyEarlyReflections>("early", "width", 50.0f, 150.0f);
  TestNoClick<DragonflyEarlyReflections>("early", "size", 30.0f, 36.0f);
  TestNoClick<DragonflyEarlyReflections>("early", "program", 2.0f, 3.0f);

  TestLevelScalesOnlyTheReverb<DragonflyHallReverb>("hall");
  TestLevelScalesOnlyTheReverb<DragonflyRoomReverb>("room");
  TestLevelScalesOnlyTheReverb<DragonflyPlateReverb>("plate");
  TestLevelScalesOnlyTheReverb<DragonflyEarlyReflections>("early");
  TestLevelScalesOnlyTheReverb<SpringReverb>("spring");

  TestEarlyReflectionsStereoAndPrograms();
  TestAllSchemaDefaults();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
