// Runs the checks in dsp_quality.h over the effects (issue #723).
//
// A row may name the issue of a fault that is not fixed yet. It then has to keep
// failing: the PR that fixes it gets told to remove the marker, so the check
// guards the fix from then on.
#include "dsp_quality.h"

#include <cstdio>

#include "openaxe/generated/enabled_blocks.h"
#include "test_harness.h"

using openaxe::engine::ReverbAlgorithm;
using openaxe::graph::BlockKind;
using namespace openaxe::test;

namespace {

constexpr const char* kFixed = nullptr;

struct Subject {
  const char* name;
  BlockKind kind;
  std::vector<QualityParam> params;
  std::optional<ReverbAlgorithm> algorithm = std::nullopt;
};

void Report(const char* check, const char* name, double value, double limit, bool good,
            const char* known_issue) {
  const bool expected = good == (known_issue == nullptr);
  std::printf("%-6s %-14s %-26s %9.2f (limit %.2f)%s%s\n", expected ? "ok" : "FAILED", check, name,
              value, limit, known_issue ? " known: " : "", known_issue ? known_issue : "");
  if (expected) return;
  if (good) std::fprintf(stderr, "  %s / %s now passes: remove its known-issue marker\n", check, name);
  ++openaxe::test::g_failures;
}

bool Compiled(const Subject& s) { return openaxe::blocks::IsCompiled(s.kind); }

// A decaying note spends most of its life quiet, where rounding error shows.
void QuietNoise(const Subject& s, const char* known = kFixed) {
  if (!Compiled(s)) return;
  BlockRig rig(s.kind, s.params, s.algorithm);
  OPENAXE_EXPECT(rig.ok());
  const double db = ResidueDb(rig.Settled(441.0, 0.005, 4.0, 1.0), 441.0);
  constexpr double kLimit = -80.0;
  Report("quiet noise", s.name, db, kLimit, db < kLimit, known);
}

void Aliasing(const Subject& s, const char* known = kFixed) {
  if (!Compiled(s)) return;
  BlockRig rig(s.kind, s.params, s.algorithm);
  OPENAXE_EXPECT(rig.ok());
  const double db = ResidueDb(rig.Settled(5003.0, 0.8, 4.0, 1.0), 5003.0);
  constexpr double kLimit = -60.0;
  Report("aliasing", s.name, db, kLimit, db < kLimit, known);
}

void OutputDc(const Subject& s, const char* known = kFixed) {
  if (!Compiled(s)) return;
  BlockRig rig(s.kind, s.params, s.algorithm);
  OPENAXE_EXPECT(rig.ok());
  const double db = ToDb(std::fabs(MeanOf(rig.Settled(221.0, 0.5, 5.0, 1.0))));
  constexpr double kLimit = -60.0;
  Report("dc", s.name, db, kLimit, db < kLimit, known);
}

// Mixing dry with wet may land between the two levels, never well below both:
// that means the wet side comes back out of phase and cancels the dry.
void PartialMix(const Subject& s, const char* known = kFixed) {
  if (!Compiled(s)) return;
  double worst = 0.0;
  for (const double freq : {100.0, 200.0, 400.0, 600.0, 800.0, 1000.0, 1600.0, 4000.0, 8000.0}) {
    BlockRig wet(s.kind, s.params);
    OPENAXE_EXPECT(wet.ok() && wet.Set("mix", 1.0f));
    wet.Silence(0.5);
    BlockRig half(s.kind, s.params);
    OPENAXE_EXPECT(half.Set("mix", 0.5f));
    half.Silence(0.5);
    worst = std::min(worst, half.GainDb(freq) - std::min(0.0, wet.GainDb(freq)));
  }
  constexpr double kLimit = -1.0;
  Report("partial mix", s.name, worst, kLimit, worst > kLimit, known);
}

// Moving `symbol` from 0 to `on` switches a stage in. The signal must not step.
void StageSwitch(const Subject& s, const char* symbol, float on, const char* known = kFixed) {
  if (!Compiled(s)) return;
  BlockRig rig(s.kind, s.params, s.algorithm);
  OPENAXE_EXPECT(rig.ok() && rig.Set(symbol, 0.0f));
  rig.Silence(0.5);
  const auto tone = QualitySine(150.0, 0.3, 96000);  // whole periods: runs join up
  rig.Run(tone);
  const double steady = PeakCurvature(rig.Run(tone));
  auto across = rig.Run(tone);
  rig.Set(symbol, on);
  const auto after = rig.Run(tone);
  across.insert(across.end(), after.begin(), after.end());
  const double ratio = PeakCurvature(across) / steady;
  constexpr double kLimit = 3.0;
  Report("stage switch", s.name, ratio, kLimit, ratio < kLimit, known);
}

// A stopped rotary must sound the same wherever its rotors came to rest.
void RotaryStop(const char* known = kFixed) {
  const Subject s{"rotary/stopped",
                  BlockKind::kRotary,
                  {{"speed", 2.0f}, {"drive", 0.0f}, {"mic_distance", 0.0f}, {"mix", 1.0f}}};
  if (!Compiled(s)) return;
  double lo = 1e9, hi = -1e9;
  for (int i = 0; i < 6; ++i) {
    BlockRig rig(s.kind, s.params);
    OPENAXE_EXPECT(rig.ok());
    rig.Silence(1.3 + 0.03 * i);
    rig.Set("speed", 0.0f);
    rig.Silence(8.0);
    const double db = rig.GainDb(800.0, 0.2, 0.25);
    lo = std::min(lo, db);
    hi = std::max(hi, db);
  }
  constexpr double kLimit = 1.0;
  Report("settled", s.name, hi - lo, kLimit, hi - lo < kLimit, known);
}

}  // namespace

int main() {
  const Subject tremolo{"tremolo/sine", BlockKind::kTremolo, {{"depth", 0.7f}, {"mode", 0.0f}}};
  const Subject harmonic_0{"tremolo/harmonic-0", BlockKind::kTremolo, {{"depth", 0.0f}, {"mode", 1.0f}}};
  const Subject harmonic_50{"tremolo/harmonic-50", BlockKind::kTremolo, {{"depth", 0.5f}, {"mode", 1.0f}}};
  const Subject harmonic_100{"tremolo/harmonic-100", BlockKind::kTremolo, {{"depth", 1.0f}, {"mode", 1.0f}}};
  const Subject eq{"eq/flat", BlockKind::kEq, {{"mix", 1.0f}}};
  const Subject compressor{"compressor/default", BlockKind::kCompressor, {{"mix", 1.0f}}};
  const Subject multiband{"multiband/default", BlockKind::kMultibandCompressor, {{"mix", 1.0f}}};
  const Subject delay{"delay/digital", BlockKind::kDelay, {{"model", 0.0f}, {"time", 60.0f}, {"mix", 0.5f}}};
  const Subject ladder{"filter/ladder", BlockKind::kFilter,
                       {{"type", 2.0f}, {"frequency", 4000.0f}, {"drive", 1.0f}, {"mix", 1.0f}}};
  const Subject rotary{"rotary/drive", BlockKind::kRotary, {{"speed", 0.0f}, {"drive", 1.0f}, {"mix", 1.0f}}};
  const Subject spring{"reverb/spring", BlockKind::kReverb,
                       {{"dry_level", 0.0f}, {"decay", 1.0f}, {"drive", 0.5f}}, ReverbAlgorithm::kSpring};
  const Subject spring_hot{"reverb/spring-hot", BlockKind::kReverb,
                           {{"dry_level", 0.0f}, {"decay", 1.0f}, {"drive", 1.0f}}, ReverbAlgorithm::kSpring};

  for (const Subject* s : {&eq, &compressor, &multiband, &delay, &ladder, &rotary, &spring, &harmonic_0}) QuietNoise(*s);
  for (const Subject* s : {&tremolo, &harmonic_0, &harmonic_50, &harmonic_100, &eq, &compressor, &multiband}) PartialMix(*s);

  Aliasing(ladder);
  Aliasing(rotary);
  Aliasing(spring_hot);

  for (const Subject* s : {&compressor, &multiband, &delay, &ladder, &rotary, &spring_hot}) OutputDc(*s);

  StageSwitch(rotary, "drive", 0.01f);
  StageSwitch(spring, "drive", 0.01f);
  RotaryStop();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
