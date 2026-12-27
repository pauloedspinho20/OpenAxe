// The IR convolution behind Cab blocks (dsp/convolver.cpp). The important test
// is parity with brute-force direct convolution: a partitioned FFT convolver has
// plenty of room for off-by-one errors in its delay line, and every one of them
// sounds like a comb filter rather than an obvious failure.
#include "openaxe/dsp/convolver.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <vector>

#include "test_harness.h"

using openaxe::dsp::Convolver;

namespace {
// Counts heap allocations, to check that Process makes none.
std::atomic<int> g_allocations{0};
}  // namespace

void* operator new(std::size_t size) {
  g_allocations.fetch_add(1, std::memory_order_relaxed);
  if (void* p = std::malloc(size > 0 ? size : 1)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

namespace {

constexpr int kPartition = Convolver::kPartitionFrames;

// A deterministic pseudo-random sequence in [-1, 1) - no <random> so the
// expected values are identical on every platform and compiler.
struct Lcg {
  unsigned int state;
  float Next() {
    state = state * 1664525u + 1013904223u;
    return static_cast<float>(static_cast<int>(state >> 8) % 20000 - 10000) / 10000.0f;
  }
};

// y[n] = sum_k x[n-k] * ir[k], the definition the FFT version has to match.
std::vector<float> DirectConvolve(const std::vector<float>& input, const std::vector<float>& ir) {
  std::vector<float> out(input.size(), 0.0f);
  for (size_t n = 0; n < input.size(); ++n) {
    float sum = 0.0f;
    for (size_t k = 0; k < ir.size(); ++k) {
      if (k > n) break;
      sum += input[n - k] * ir[k];
    }
    out[n] = sum;
  }
  return out;
}

// Run `input` through the convolver in fixed-size blocks.
std::vector<float> RunBlocked(Convolver& conv, const std::vector<float>& input, int block) {
  std::vector<float> out = input;
  for (size_t offset = 0; offset < out.size(); offset += static_cast<size_t>(block)) {
    const int n = static_cast<int>(std::min(static_cast<size_t>(block), out.size() - offset));
    conv.Process(out.data() + offset, n);
  }
  return out;
}

// The core guarantee: for any IR length and any partition-aligned block size,
// the output equals direct convolution.
void TestMatchesDirectConvolution() {
  Lcg rng{12345};
  for (const int ir_length : {1, 7, 63, 64, 65, 128, 200, 1024, 2048, 4096}) {
    std::vector<float> ir(static_cast<size_t>(ir_length));
    for (float& sample : ir) sample = rng.Next();

    std::vector<float> input(4096);
    for (float& sample : input) sample = rng.Next();

    const std::vector<float> expected = DirectConvolve(input, ir);

    for (const int block : {1, 17, 64, 100, 128, 256, 512}) {
      Convolver conv;
      conv.SetImpulseResponse(ir.data(), ir_length);
      OPENAXE_EXPECT(conv.HasImpulseResponse());
      OPENAXE_EXPECT(conv.ImpulseResponseLength() == ir_length);
      OPENAXE_EXPECT(conv.LatencyFrames() == 0);

      const std::vector<float> actual = RunBlocked(conv, input, block);
      OPENAXE_EXPECT(conv.LatencyFrames() == 0);  // still aligned afterwards

      double worst = 0.0;
      for (size_t i = 0; i < expected.size(); ++i) {
        worst = std::max(worst, std::fabs(static_cast<double>(actual[i] - expected[i])));
      }
      // Float FFT round-trip error over a 4096-tap IR; a real indexing bug shows
      // up orders of magnitude above this.
      if (worst >= 2e-3) {
        std::printf("  ir_length=%d block=%d worst error %.6f\n", ir_length, block, worst);
      }
      OPENAXE_EXPECT(worst < 2e-3);
    }
  }
}

// An impulse in, IR out - the most human-readable check that taps aren't shifted.
void TestImpulseReproducesTheIr() {
  std::vector<float> ir(300);
  Lcg rng{999};
  for (float& sample : ir) sample = rng.Next();

  Convolver conv;
  conv.SetImpulseResponse(ir.data(), static_cast<int>(ir.size()));

  std::vector<float> input(512, 0.0f);
  input[0] = 1.0f;
  const std::vector<float> out = RunBlocked(conv, input, 128);

  for (size_t i = 0; i < ir.size(); ++i) OPENAXE_EXPECT(std::fabs(out[i] - ir[i]) < 1e-4f);
  // Past the IR's length the output must fall silent, not keep ringing.
  for (size_t i = ir.size(); i < out.size(); ++i) OPENAXE_EXPECT(std::fabs(out[i]) < 1e-4f);
}

// Convolution has to carry its tail across Process() calls - a block-local
// implementation would truncate every repeat at the block boundary.
void TestTailCrossesBlockBoundaries() {
  std::vector<float> ir(500, 0.0f);
  ir[0] = 1.0f;
  ir[499] = 0.5f;  // a single late reflection

  Convolver conv;
  conv.SetImpulseResponse(ir.data(), static_cast<int>(ir.size()));

  std::vector<float> input(1024, 0.0f);
  input[0] = 1.0f;
  const std::vector<float> out = RunBlocked(conv, input, 64);

  OPENAXE_EXPECT(std::fabs(out[0] - 1.0f) < 1e-4f);
  OPENAXE_EXPECT(std::fabs(out[499] - 0.5f) < 1e-4f);  // eight blocks later
}

// Block sizes that aren't a multiple of the partition size must be just as
// correct and just as un-delayed. This is what the direct head buys: a
// single-part FFT scheme passes the aligned cases above and then either delays
// the stream or leaves a gap in it here.
void TestUnalignedBlockSizesAreExactAndUndelayed() {
  std::vector<float> ir(200);
  Lcg rng{4242};
  for (float& sample : ir) sample = rng.Next();

  std::vector<float> input(2048);
  for (float& sample : input) sample = rng.Next();
  const std::vector<float> expected = DirectConvolve(input, ir);

  Convolver conv;
  conv.SetImpulseResponse(ir.data(), static_cast<int>(ir.size()));
  const std::vector<float> actual = RunBlocked(conv, input, 100);  // not a multiple of 64

  // Find the shift that best explains the output, and assert it is under one
  // partition and consistent for the whole buffer.
  int best_shift = -1;
  double best_error = 1e9;
  for (int shift = 0; shift < kPartition; ++shift) {
    double worst = 0.0;
    for (size_t i = 0; i + static_cast<size_t>(shift) < expected.size() && i < 1500; ++i) {
      worst = std::max(worst,
                       std::fabs(static_cast<double>(actual[i + static_cast<size_t>(shift)] - expected[i])));
    }
    if (worst < best_error) {
      best_error = worst;
      best_shift = shift;
    }
  }
  OPENAXE_EXPECT(best_error < 2e-3);
  OPENAXE_EXPECT(best_shift == 0);  // zero latency, not merely a consistent delay
  OPENAXE_EXPECT(conv.LatencyFrames() == 0);
  std::printf("  unaligned 100-frame blocks: shift %d samples, worst error %.6f\n", best_shift,
              best_error);
}

// No IR installed means untouched samples, not silence - a cab block with
// nothing loaded has to pass the guitar through.
void TestPassthroughWithoutIr() {
  Convolver conv;
  OPENAXE_EXPECT(!conv.HasImpulseResponse());
  OPENAXE_EXPECT(conv.ImpulseResponseLength() == 0);

  std::vector<float> input(128);
  for (int i = 0; i < 128; ++i) input[static_cast<size_t>(i)] = 0.01f * static_cast<float>(i);
  const std::vector<float> original = input;
  conv.Process(input.data(), 128);
  for (size_t i = 0; i < input.size(); ++i) OPENAXE_EXPECT(input[i] == original[i]);

  // ...and clearing an installed IR restores passthrough.
  std::vector<float> ir(64, 0.5f);
  conv.SetImpulseResponse(ir.data(), 64);
  OPENAXE_EXPECT(conv.HasImpulseResponse());
  conv.Clear();
  OPENAXE_EXPECT(!conv.HasImpulseResponse());
  input = original;
  conv.Process(input.data(), 128);
  for (size_t i = 0; i < input.size(); ++i) OPENAXE_EXPECT(input[i] == original[i]);
}

// ResetState drops the tail but keeps the IR, so a rewired graph can't leak the
// previous route's reverberation.
void TestResetStateDropsTailKeepsIr() {
  std::vector<float> ir(300, 0.0f);
  ir[0] = 1.0f;
  ir[200] = 1.0f;

  Convolver conv;
  conv.SetImpulseResponse(ir.data(), static_cast<int>(ir.size()));

  std::vector<float> burst(128, 0.0f);
  burst[0] = 1.0f;
  conv.Process(burst.data(), 128);

  conv.ResetState();
  OPENAXE_EXPECT(conv.HasImpulseResponse());

  // The late reflection from the pre-reset impulse must not appear.
  std::vector<float> silence(256, 0.0f);
  conv.Process(silence.data(), 256);
  for (float sample : silence) OPENAXE_EXPECT(std::fabs(sample) < 1e-5f);
}

// A decaying noise IR scaled to unit energy, which is how the engine installs one.
std::vector<float> MakeLongIr(int length, Lcg& rng) {
  std::vector<float> ir(static_cast<size_t>(length));
  double energy = 0.0;
  for (size_t i = 0; i < ir.size(); ++i) {
    ir[i] = rng.Next() * std::exp(-3.0f * static_cast<float>(i) / static_cast<float>(length));
    energy += static_cast<double>(ir[i]) * ir[i];
  }
  const float scale = static_cast<float>(1.0 / std::sqrt(energy));
  for (float& sample : ir) sample *= scale;
  return ir;
}

// Run `input` in blocks whose size changes on every call, 1 to 700 samples.
std::vector<float> RunVaryingBlocks(Convolver& conv, const std::vector<float>& input, Lcg rng) {
  std::vector<float> out = input;
  size_t offset = 0;
  while (offset < out.size()) {
    const size_t wanted = 1 + static_cast<size_t>((rng.Next() + 1.0f) * 349.5f);
    const size_t n = std::min(wanted, out.size() - offset);
    conv.Process(out.data() + offset, static_cast<int>(n));
    offset += n;
  }
  return out;
}

double WorstDifference(const std::vector<float>& a, const std::vector<float>& b) {
  double worst = 0.0;
  for (size_t i = 0; i < a.size(); ++i) {
    worst = std::max(worst, std::fabs(static_cast<double>(a[i]) - b[i]));
  }
  return worst;
}

// Long IRs use larger partitions further in. Lengths on both sides of each point
// where a new size comes in, plus half a second and two seconds at 48 kHz.
void TestLongIrs() {
  Lcg rng{777};
  for (const int length : {3071, 3072, 3073, 24000, 24575, 24576, 24577, 96000}) {
    const std::vector<float> ir = MakeLongIr(length, rng);
    Convolver conv;
    conv.SetImpulseResponse(ir.data(), length);
    OPENAXE_EXPECT(conv.ImpulseResponseLength() == length);

    // An impulse that is not on a partition boundary returns every tap in place,
    // then silence.
    const size_t at = 1000;
    std::vector<float> impulse(at + ir.size() + 10000, 0.0f);
    impulse[at] = 1.0f;
    std::vector<float> expected(impulse.size(), 0.0f);
    std::copy(ir.begin(), ir.end(), expected.begin() + static_cast<std::ptrdiff_t>(at));
    const double impulse_error = WorstDifference(RunVaryingBlocks(conv, impulse, rng), expected);
    OPENAXE_EXPECT(impulse_error < 1e-6);

    // Continuous noise, so every partition has input at once. Summing directly for
    // every output would take minutes; 211 shares no factor with a partition size,
    // so the outputs checked fall everywhere within one.
    std::vector<float> noise(ir.size() + 14000);
    for (float& sample : noise) sample = rng.Next();
    conv.ResetState();
    const std::vector<float> actual = RunVaryingBlocks(conv, noise, rng);
    double noise_error = 0.0;
    for (size_t n = 0; n < noise.size(); n += 211) {
      double sum = 0.0;
      const size_t taps = std::min(ir.size(), n + 1);
      for (size_t k = 0; k < taps; ++k) sum += static_cast<double>(noise[n - k]) * ir[k];
      noise_error = std::max(noise_error, std::fabs(actual[n] - sum));
    }
    OPENAXE_EXPECT(noise_error < 1e-5);

    // The caller's block size must not change the result.
    for (const int block : {64, 128, 441, 8192}) {
      conv.ResetState();
      OPENAXE_EXPECT(WorstDifference(RunBlocked(conv, noise, block), actual) < 1e-6);
    }
    std::printf("  %d-tap IR: worst error %.1e (impulse), %.1e (noise)\n", length, impulse_error,
                noise_error);
  }
}

// A reset can land while a large partition's work is part-way through. Nothing of
// it may surface later: the convolver must behave like a new one.
void TestResetMidwayThroughLongIr() {
  Lcg rng{31};
  const std::vector<float> ir = MakeLongIr(40000, rng);
  std::vector<float> noise(50000);
  for (float& sample : noise) sample = rng.Next();

  Convolver fresh;
  fresh.SetImpulseResponse(ir.data(), static_cast<int>(ir.size()));
  const std::vector<float> expected = RunBlocked(fresh, noise, 128);

  for (const size_t before : {4096u + 30u, 8192u + 2000u, 30001u}) {
    Convolver conv;
    conv.SetImpulseResponse(ir.data(), static_cast<int>(ir.size()));
    RunBlocked(conv, std::vector<float>(noise.begin(), noise.begin() + static_cast<std::ptrdiff_t>(before)), 128);
    conv.ResetState();
    OPENAXE_EXPECT(WorstDifference(RunBlocked(conv, noise, 128), expected) == 0.0);
  }
}

// Process runs on the audio thread, where an allocation can block.
void TestProcessDoesNotAllocate() {
  Lcg rng{8};
  const std::vector<float> ir = MakeLongIr(40000, rng);
  Convolver conv;
  conv.SetImpulseResponse(ir.data(), static_cast<int>(ir.size()));
  std::vector<float> buffer(100, 0.1f);
  const int before = g_allocations.load();
  for (int i = 0; i < 600; ++i) conv.Process(buffer.data(), 100);
  OPENAXE_EXPECT(g_allocations.load() == before);
}

// Degenerate inputs must not crash or produce NaN.
void TestEdgeCases() {
  Convolver conv;
  conv.SetImpulseResponse(nullptr, 100);   // no samples: stays cleared
  OPENAXE_EXPECT(!conv.HasImpulseResponse());
  std::vector<float> ir(10, 1.0f);
  conv.SetImpulseResponse(ir.data(), 0);   // zero length: same
  OPENAXE_EXPECT(!conv.HasImpulseResponse());

  conv.SetImpulseResponse(ir.data(), 10);
  conv.Process(nullptr, 128);              // must not crash
  std::vector<float> buffer(128, 1.0f);
  conv.Process(buffer.data(), 0);
  conv.Process(buffer.data(), 128);
  for (float sample : buffer) OPENAXE_EXPECT(std::isfinite(sample));
}

}  // namespace

int main() {
  TestMatchesDirectConvolution();
  TestImpulseReproducesTheIr();
  TestTailCrossesBlockBoundaries();
  TestUnalignedBlockSizesAreExactAndUndelayed();
  TestPassthroughWithoutIr();
  TestResetStateDropsTailKeepsIr();
  TestLongIrs();
  TestResetMidwayThroughLongIr();
  TestProcessDoesNotAllocate();
  TestEdgeCases();

  return openaxe::test::g_failures == 0 ? 0 : 1;
}
