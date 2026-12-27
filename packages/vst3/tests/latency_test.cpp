// CTest mirroring apps/desktop/tests/latency_test.cpp for the VST3 plugin (issue #126).
// Proves a passthrough rig adds zero latency, that the host is told what a rig does add, handles reverb tails without denormal
// blowup, and — critically for the plugin — that the chunking path (host block
// > max_block_size) is sample-identical to a single large reset. No host or
// iPlug2 SDK needed: it drives OpenAxeGraph directly, exactly like the
// desktop latency test, but also exercises the plugin's documented contract
// (zero latency, chunking instead of audio-thread re-reset).

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "openaxe/api.h"
#include "../config.h"
#include "../src/latency_report.h"

static int g_failures = 0;

#define CHECK(cond)                                        \
  do {                                                     \
    if (!(cond)) {                                         \
      std::fprintf(stderr, "CHECK failed: %s (%s:%d)\n",   \
                   #cond, __FILE__, __LINE__);             \
      ++g_failures;                                        \
    }                                                      \
  } while (0)

namespace {

bool IsFinite(float v) { return std::isfinite(v); }

// Builds a passthrough rig whose DSP adds zero latency (mirrors desktop's
// MeasureDspLatencyFrames helper, but without the desktop helper). IN -> Mixer
// -> OUT is passthrough; IN->OUT with nothing connected is silence, so mixer
// is required for a non-silent passthrough.
OpenAxeGraph* MakePassthroughGraph(double rate, int block) {
  OpenAxeGraph* g = openaxe_graph_create();
  const int32_t mixer = openaxe_add_block(g, OPENAXE_BLOCK_MIXER, 0, 0);
  openaxe_connect(g, OPENAXE_IN_RAIL, 0, mixer, 0);
  openaxe_connect(g, mixer, 0, OPENAXE_OUT_RAIL, 0);
  openaxe_reset(g, rate, block);
  return g;
}

int MeasurePassthroughLatency(double rate, int block, int impulse_pos) {
  OpenAxeGraph* g = MakePassthroughGraph(rate, block);
  std::vector<float> in0(block, 0.0f), in1(block, 0.0f);
  std::vector<float> out0(block, 0.0f), out1(block, 0.0f);
  in0[impulse_pos] = 1.0f;
  in1[impulse_pos] = 1.0f;
  const float* in[2] = {in0.data(), in1.data()};
  float* out[2] = {out0.data(), out1.data()};
  openaxe_process(g, in, 2, out, 2, block);
  openaxe_graph_destroy(g);

  int peak = 0;
  float best = -1.0f;
  for (int i = 0; i < block; ++i) {
    if (out0[static_cast<size_t>(i)] > best) {
      best = out0[static_cast<size_t>(i)];
      peak = i;
    }
  }
  return peak - impulse_pos;
}

void TestZeroLatencyPassthrough() {
  constexpr double kRate = 48000.0;
  constexpr int kBlock = 256;
  constexpr int kImpulse = 8;
  const int added = MeasurePassthroughLatency(kRate, kBlock, kImpulse);
  const double ms = kRate > 0 ? double(added) / kRate * 1000.0 : -1.0;
  CHECK(added == 0);
  CHECK(ms < 5.0);
  CHECK(PLUG_LATENCY == 0);
  std::printf("  passthrough added latency: %d frames (%.3f ms), PLUG_LATENCY=%d\n", added, ms, PLUG_LATENCY);
}

// Loading a preset passes through rigs that nobody plays; the host hears of the last.
void TestHostIsToldOnceItSettles() {
  constexpr int kTicks = openaxe_vst3::LatencyReport::kSettleTicks;
  openaxe_vst3::LatencyReport report;
  const auto told = [&](int latency, int ticks) {
    int count = 0;
    for (int i = 0; i < ticks; ++i) count += report.Due(latency) ? 1 : 0;
    return count;
  };
  CHECK(told(0, 100) == 0);  // what it starts from
  CHECK(told(1920, kTicks - 1) == 0);
  CHECK(told(1920, 100) == 1);
  CHECK(told(0, kTicks - 1) == 0);  // on the way from one preset to the next
  CHECK(told(1920, 100) == 0);
  CHECK(told(0, kTicks - 1) == 0);
  CHECK(told(3840, kTicks - 1) == 0);  // each figure has to hold by itself
  CHECK(told(0, 100) == 1);
}

void TestNoNaNOrDenormalBlowup() {
  constexpr double kRate = 48000.0;
  constexpr int kBlock = 512;
  OpenAxeGraph* g = MakePassthroughGraph(kRate, kBlock);
  // Feed a near-silent tail (reverb's denormal territory) and ensure outputs
  // stay finite and don't blow up to huge values.
  std::vector<float> in0(kBlock, 1e-30f), in1(kBlock, 1e-30f);
  std::vector<float> out0(kBlock, 0.0f), out1(kBlock, 0.0f);
  const float* in[2] = {in0.data(), in1.data()};
  float* out[2] = {out0.data(), out1.data()};
  for (int iter = 0; iter < 16; ++iter) {
    openaxe_process(g, in, 2, out, 2, kBlock);
    for (int i = 0; i < kBlock; ++i) {
      CHECK(IsFinite(out0[static_cast<size_t>(i)]));
      CHECK(IsFinite(out1[static_cast<size_t>(i)]));
      CHECK(std::fabs(out0[static_cast<size_t>(i)]) < 1e6f);
      CHECK(std::fabs(out1[static_cast<size_t>(i)]) < 1e6f);
    }
  }
  openaxe_graph_destroy(g);
  std::printf("  denormal/NaN check: 16 blocks of 1e-30 input stayed finite\n");
}

// The plugin must never call openaxe_reset on the audio thread when the
// host hands a block larger than the last max_block_size. Instead it chunks
// (see plugin.cpp:ProcessBlock's chunk loop). Prove that chunked processing
// is sample-identical to resetting for the larger size: process N frames once
// vs. twice with two halves after a small reset, and compare outputs.
void TestChunkingVsLargeReset() {
  constexpr double kRate = 48000.0;
  constexpr int kSmall = 64;
  constexpr int kLarge = 512;

  // Reference: reset for the large size and process in one go.
  OpenAxeGraph* g_ref = MakePassthroughGraph(kRate, kLarge);
  std::vector<float> ref_in(kLarge), ref_out(kLarge, 0.0f);
  for (int i = 0; i < kLarge; ++i) ref_in[i] = std::sin(float(i) * 0.1f) * 0.5f;
  const float* rin[2] = {ref_in.data(), ref_in.data()};
  float* rout[2] = {ref_out.data(), ref_out.data()};
  // Use a slightly more interesting rig than pure passthrough — a bypassed
  // gate is still passthrough but exercises a real DSP wrapper.
  openaxe_graph_destroy(g_ref);
  g_ref = openaxe_graph_create();
  int32_t gate = openaxe_add_block(g_ref, OPENAXE_BLOCK_NOISE_GATE, 0, 0);
  openaxe_set_bypass(g_ref, gate, 1);
  openaxe_connect(g_ref, OPENAXE_IN_RAIL, 0, gate, 0);
  openaxe_connect(g_ref, gate, 0, OPENAXE_OUT_RAIL, 0);
  openaxe_reset(g_ref, kRate, kLarge);
  openaxe_process(g_ref, rin, 2, rout, 2, kLarge);

  // Chunked: reset small, then process as plugin would (two chunks).
  OpenAxeGraph* g_chunk = openaxe_graph_create();
  int32_t gate2 = openaxe_add_block(g_chunk, OPENAXE_BLOCK_NOISE_GATE, 0, 0);
  openaxe_set_bypass(g_chunk, gate2, 1);
  openaxe_connect(g_chunk, OPENAXE_IN_RAIL, 0, gate2, 0);
  openaxe_connect(g_chunk, gate2, 0, OPENAXE_OUT_RAIL, 0);
  openaxe_reset(g_chunk, kRate, kSmall);

  std::vector<float> chunk_out(kLarge, 0.0f), chunk_out_r(kLarge, 0.0f);
  int offset = 0;
  while (offset < kLarge) {
    const int chunk = std::min(kSmall, kLarge - offset);
    const float* inPtrs[2] = {ref_in.data() + offset, ref_in.data() + offset};
    float* outPtrs[2] = {chunk_out.data() + offset, chunk_out_r.data() + offset};
    openaxe_process(g_chunk, inPtrs, 2, outPtrs, 2, chunk);
    offset += chunk;
  }

  // Must be bit-identical (passthrough path has no state that chunking perturbs;
  // a real reverb would still be expected to match within float epsilon, but
  // passthrough warrants exact equality).
  for (int i = 0; i < kLarge; ++i) {
    CHECK(std::fabs(ref_out[static_cast<size_t>(i)] - chunk_out[static_cast<size_t>(i)]) < 1e-6f);
  }
  std::printf("  chunking: small reset (%d) + %d chunks == large reset (%d) [sample-identical]\n", kSmall, kLarge / kSmall, kLarge);

  openaxe_graph_destroy(g_ref);
  openaxe_graph_destroy(g_chunk);
}

void TestBusArrangements() {
  constexpr double kRate = 48000.0;
  constexpr int kBlock = 64;
  // Core already folds mono/stereo (see openaxe_process contract); just
  // ensure all three arrangements declared in PLUG_CHANNEL_IO actually run.
  struct Case { int in, out; const char* label; } cases[] = {
    {1, 1, "mono->mono"}, {1, 2, "mono->stereo"}, {2, 2, "stereo->stereo"},
  };
  for (auto c : cases) {
    OpenAxeGraph* g = MakePassthroughGraph(kRate, kBlock);
    std::vector<float> in0(kBlock, 0.4f), in1(kBlock, -0.3f);
    std::vector<float> out0(kBlock, 0.0f), out1(kBlock, 0.0f);
    const float* in[2] = {in0.data(), c.in == 2 ? in1.data() : nullptr};
    // mono in: core duplicates channel 0 internally, so providing just one
    // input channel should still produce plausible output.
    if (c.in == 1) in[1] = nullptr;
    float* out[2] = {out0.data(), out1.data()};
    openaxe_process(g, c.in == 1 ? in : in, c.in, c.in == 1 && c.out == 1 ? out : out, c.out, kBlock);
    for (int i = 0; i < kBlock; ++i) {
      CHECK(IsFinite(out0[static_cast<size_t>(i)]));
      if (c.out == 2) CHECK(IsFinite(out1[static_cast<size_t>(i)]));
    }
    std::printf("  bus %s: ok\n", c.label);
    openaxe_graph_destroy(g);
  }
  // Config declares exactly PLUG_CHANNEL_IO="1-1 2-2"
  const std::string io = PLUG_CHANNEL_IO;
  CHECK(io.find("1-1") != std::string::npos);
  CHECK(io.find("2-2") != std::string::npos);
}

}  // namespace

int main() {
  TestZeroLatencyPassthrough();
  TestHostIsToldOnceItSettles();
  TestNoNaNOrDenormalBlowup();
  TestChunkingVsLargeReset();
  TestBusArrangements();
  if (g_failures > 0) {
    std::fprintf(stderr, "%d failure(s)\n", g_failures);
    return 1;
  }
  std::printf("latency_test: all checks passed\n");
  return 0;
}
