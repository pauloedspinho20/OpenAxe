// How much impulse response a cab block accepts. The size of a file does not bound
// the size of the IR: the samples are resampled from whatever rate the WAV header
// claims, so a few kilobytes could ask for gigabytes, and raw samples had no limit
// at all.
#include "openaxe/engine.h"

#include <cmath>
#include <vector>

#include "openaxe/dsp/wav.h"
#include "test_harness.h"

using openaxe::dsp::EncodeWavF32;
using openaxe::engine::AudioEngine;
using openaxe::engine::BlockId;
using openaxe::graph::BlockKind;

namespace {

constexpr int kRate = 48000;
constexpr int kLimit = 10 * kRate;  // kMaxIrSeconds at this rate

// A quiet constant: long, but under unit energy, so leveling leaves it alone.
std::vector<float> Flat(int length) {
  return std::vector<float>(static_cast<size_t>(length), 0.0005f);
}

struct Cab {
  AudioEngine engine;
  BlockId id;
  Cab() : id(engine.AddBlock(BlockKind::kCab, 0, 0)) { engine.Reset(kRate, 64); }
};

int LoadWav(Cab& cab, const std::vector<uint8_t>& wav) {
  return cab.engine.LoadIrWav(cab.id, wav.data(), wav.size());
}

// A header rate no recorder produces is refused, and the IR already installed stays.
void TestImplausibleHeaderRateIsRejected() {
  Cab cab;
  const std::vector<float> good = Flat(500);
  cab.engine.LoadIr(cab.id, good.data(), 500);
  for (const double rate : {1.0, 100.0, 7999.0, 768001.0, 4294967295.0}) {
    OPENAXE_EXPECT(LoadWav(cab, EncodeWavF32(Flat(100), rate)) == 0);
    OPENAXE_EXPECT(cab.engine.IrLength(cab.id) == 500);
  }
  for (const double rate : {8000.0, 768000.0}) {
    OPENAXE_EXPECT(LoadWav(cab, EncodeWavF32(Flat(1600), rate)) ==
                   static_cast<int>(1600 * kRate / rate));
  }
}

// A long WAV is cut to the limit, measured in seconds rather than file samples.
void TestLongWavIsCut() {
  Cab cab;
  OPENAXE_EXPECT(LoadWav(cab, EncodeWavF32(Flat(kLimit), kRate)) == kLimit);
  OPENAXE_EXPECT(LoadWav(cab, EncodeWavF32(Flat(kLimit + 5000), kRate)) == kLimit);
  OPENAXE_EXPECT(cab.engine.IrLength(cab.id) == kLimit);
  OPENAXE_EXPECT(LoadWav(cab, EncodeWavF32(Flat(12 * 8000), 8000.0)) == kLimit);
}

// Raw samples get the same limit. What is kept for saving is the cut version, so it
// restores to the same IR; the cut ends in a fade, not a click.
void TestLongRawSamplesAreCutAndFaded() {
  Cab cab;
  const std::vector<float> ir = Flat(kLimit + 5000);
  cab.engine.LoadIr(cab.id, ir.data(), static_cast<int>(ir.size()));
  OPENAXE_EXPECT(cab.engine.IrLength(cab.id) == kLimit);

  const auto source = cab.engine.BlockIrAsset(cab.id);
  OPENAXE_EXPECT(source.has_value());
  if (!source) return;
  const auto kept = openaxe::dsp::DecodeWav(source->wav_bytes.data(), source->wav_bytes.size());
  OPENAXE_EXPECT(kept && static_cast<int>(kept->samples.size()) == kLimit);
  if (!kept || static_cast<int>(kept->samples.size()) != kLimit) return;
  OPENAXE_EXPECT(kept->samples[kLimit / 2] == ir[0]);
  OPENAXE_EXPECT(std::fabs(kept->samples.back()) < 0.01f * ir[0]);

  Cab restored;
  OPENAXE_EXPECT(LoadWav(restored, source->wav_bytes) == kLimit);
}

// At the limit nothing is changed.
void TestIrAtTheLimitIsUntouched() {
  Cab cab;
  const std::vector<float> ir = Flat(kLimit);
  cab.engine.LoadIr(cab.id, ir.data(), kLimit);
  const auto source = cab.engine.BlockIrAsset(cab.id);
  OPENAXE_EXPECT(source && source->wav_bytes == EncodeWavF32(ir, kRate));
}

}  // namespace

int main() {
  TestImplausibleHeaderRateIsRejected();
  TestLongWavIsCut();
  TestLongRawSamplesAreCutAndFaded();
  TestIrAtTheLimitIsUntouched();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
