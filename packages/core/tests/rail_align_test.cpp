// OUT 1-4 leave the rig in time with each other (issue #723): a port whose path is
// shorter waits for the slowest one, unless it is set to the lowest latency.
#include "openaxe/api.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>

#include "test_harness.h"

namespace {

constexpr double kSr = 48000.0;
constexpr int kMaxBlock = 1024;
constexpr int kOut1 = 0, kOut2 = 1;
constexpr float kTone = 0.5f;

// IN 1 through a pitch shifter to one output, and straight to the other. The shifter
// plays its dry side alone, which it delays by its latency and otherwise leaves as is.
struct Rig {
  OpenAxeGraph* graph = openaxe_graph_create();
  int32_t pitch = -1;
  int32_t in_cable = -1;  // from IN 1 to `pitch`
  int latency = 0;
  int position = 0;
  int interface_outputs = 4;
  std::vector<float> out[2];

  explicit Rig(int slow_port = kOut1, int out2_hw = 3) {
    openaxe_reset(graph, kSr, kMaxBlock);
    openaxe_set_rail_output_config(graph, kOut2, out2_hw, 1.0f, 0);
    openaxe_set_rail_aux_hw_bypass(graph, 1);
    AddPitch(slow_port);
    OPENAXE_EXPECT(openaxe_connect(graph, OPENAXE_IN_RAIL, 0, OPENAXE_OUT_RAIL, 1 - slow_port) >= 0);
  }
  ~Rig() { openaxe_graph_destroy(graph); }
  Rig(const Rig&) = delete;
  Rig& operator=(const Rig&) = delete;

  // Before the one that is there, if any, or else before `port`.
  void AddPitch(int port) {
    const int32_t next = pitch;
    pitch = openaxe_add_block(graph, OPENAXE_BLOCK_PITCH_SHIFTER, 0, next < 0 ? 1 : 0);
    openaxe_set_block_output_trim(graph, pitch, 1.0f);
    for (int32_t i = 0; i < openaxe_block_param_count(graph, pitch); ++i) {
      const char* symbol = nullptr;
      openaxe_block_param_info(graph, pitch, i, nullptr, &symbol, nullptr, nullptr, nullptr);
      if (symbol && std::strcmp(symbol, "mix") == 0) openaxe_set_param(graph, pitch, i, 0.0f);
    }
    if (next >= 0) openaxe_disconnect(graph, in_cable);
    in_cable = openaxe_connect(graph, OPENAXE_IN_RAIL, 0, pitch, 0);
    OPENAXE_EXPECT(in_cable >= 0);
    if (next < 0) {
      OPENAXE_EXPECT(openaxe_connect(graph, pitch, 0, OPENAXE_OUT_RAIL, port) >= 0);
    } else {
      OPENAXE_EXPECT(openaxe_connect(graph, pitch, 0, next, 0) >= 0);
    }
    latency = openaxe_get_block_latency(graph, next < 0 ? pitch : next);
    OPENAXE_EXPECT(latency > 100);
  }

  void Run(const std::vector<float>& in, int block) {
    const int frames = static_cast<int>(in.size());
    for (int at = 0; at < frames; at += block) {
      const int n = std::min(block, frames - at);
      const auto size = static_cast<size_t>(n);
      std::vector<float> left(size), right(size), aux_l(size), aux_r(size);
      const float* ins[2] = {in.data() + at, in.data() + at};
      float* outs[2] = {left.data(), right.data()};
      std::vector<float> hw(size);
      float* const hw_out[4] = {hw.data(), hw.data(), hw.data(), hw.data()};
      openaxe_process_io(graph, ins, 2, outs, 2, nullptr, 0, hw_out, interface_outputs, n);
      openaxe_copy_rail_output(graph, kOut2, aux_l.data(), aux_r.data(), n);
      out[0].insert(out[0].end(), left.begin(), left.end());
      out[1].insert(out[1].end(), aux_l.begin(), aux_l.end());
    }
  }
  void RunTone(int frames, int block = 256) {
    std::vector<float> in(static_cast<size_t>(frames));
    for (float& x : in) x = kTone * static_cast<float>(std::sin(6.283185307179586 * 220.0 * position++ / kSr));
    Run(in, block);
  }
  // Where a click sent in now leaves each output.
  void Click(int (&at)[2]) {
    Run(std::vector<float>(kMaxBlock * 24), 256);  // Mix settles
    for (auto& o : out) o.clear();
    std::vector<float> in(kMaxBlock * 8);
    in[0] = 1.0f;
    Run(in, 256);
    for (int p = 0; p < 2; ++p) {
      const auto peak = std::max_element(out[p].begin(), out[p].end(),
                                         [](float a, float b) { return std::fabs(a) < std::fabs(b); });
      OPENAXE_EXPECT(std::fabs(*peak - 1.0f) < 1e-4f);
      at[p] = static_cast<int>(peak - out[p].begin());
    }
  }
};

void ExpectClick(Rig& rig, int out1, int out2, const char* what) {
  int at[2];
  rig.Click(at);
  if (at[0] != out1 || at[1] != out2)
    std::printf("  %s: OUT 1 at %d (expected %d), OUT 2 at %d (expected %d)\n", what, at[0], out1, at[1], out2);
  OPENAXE_EXPECT(at[0] == out1 && at[1] == out2);
}

void TestOutputsArriveTogether() {
  for (const int slow : {kOut1, kOut2}) {
    Rig rig(slow);
    ExpectClick(rig, rig.latency, rig.latency, slow == kOut1 ? "shifter on OUT 1" : "shifter on OUT 2");
  }
}

void TestLowestLatencyOptsOut() {
  {
    Rig rig;
    openaxe_set_rail_output_low_latency(rig.graph, kOut2, 1);
    ExpectClick(rig, rig.latency, 0, "OUT 2 at the lowest latency");
    openaxe_set_rail_output_low_latency(rig.graph, kOut2, 0);
    ExpectClick(rig, rig.latency, rig.latency, "OUT 2 lined up again");
  }
  // Nobody waits for an output that opted out.
  Rig rig;
  openaxe_set_rail_output_low_latency(rig.graph, kOut1, 1);
  ExpectClick(rig, rig.latency, 0, "OUT 1 at the lowest latency");
}

// OUT 2 has a cable but no channel, or one that the interface does not have, so
// nobody hears it.
void TestUnheardOutputHoldsNobodyBack() {
  for (const int hw_code : {0, 3, OPENAXE_RELAY_HW_PAIR_BASE + 2}) {
    Rig rig(kOut2, hw_code);
    rig.interface_outputs = 2;
    int at[2];
    rig.Click(at);
    OPENAXE_EXPECT(at[0] == 0);
  }
}

// The last of an old rig stays in time while a new one fades in over it.
void TestOutgoingRigStaysInTime() {
  Rig rig;
  rig.RunTone(48000);
  OpenAxeGraph* staged = openaxe_staged_graph_create(rig.graph);
  openaxe_reset(staged, kSr, kMaxBlock);
  OPENAXE_EXPECT(openaxe_staged_graph_commit(rig.graph, staged, 100, 0) == 1);
  for (auto& out : rig.out) out.clear();
  rig.RunTone(3600);
  float loudest = 0.0f, apart = 0.0f;
  for (size_t i = 0; i < rig.out[0].size(); ++i) {
    loudest = std::max(loudest, std::fabs(rig.out[0][i]));
    apart = std::max(apart, std::fabs(rig.out[0][i] - rig.out[1][i]));
  }
  OPENAXE_EXPECT(loudest > 0.9f * kTone);
  if (apart >= 0.01f) std::printf("  OUT 1 and OUT 2 differ by %.4f during a switch\n", apart);
  OPENAXE_EXPECT(apart < 0.01f);
}

void TestRigWithoutLatencyIsUntouched() {
  Rig rig;
  openaxe_remove_block(rig.graph, rig.pitch);
  OPENAXE_EXPECT(openaxe_connect(rig.graph, OPENAXE_IN_RAIL, 0, OPENAXE_OUT_RAIL, 0) >= 0);
  ExpectClick(rig, 0, 0, "no latency");
}

float LargestStep(const std::vector<float>& x) {
  float step = 0.0f;
  for (size_t i = 1; i < x.size(); ++i) step = std::max(step, std::fabs(x[i] - x[i - 1]));
  return step;
}

// What the tone itself moves by, and a 10 ms fade of all of it on top.
constexpr float kSmoothStep = kTone * (6.2831853f * 220.0f / 48000.0f + 2.0f / 480.0f) * 1.05f;

// Nothing clicks when the switch moves, when a rig starts, or when an edit changes how
// long an output has to wait.
void TestChangesAreSmooth() {
  Rig rig;
  rig.RunTone(8192);
  for (const int low : {1, 0, 1, 0}) {
    openaxe_set_rail_output_low_latency(rig.graph, kOut2, low);
    rig.RunTone(low ? 4096 : 256);  // the last one lands inside the fade before it
  }
  rig.RunTone(8192);
  // A longer wait than there was room for, while the shorter one is still sounding.
  const int32_t first = rig.pitch;
  const int once = rig.latency;
  rig.AddPitch(kOut1);
  OPENAXE_EXPECT(rig.latency == 2 * once);
  rig.RunTone(16384);
  openaxe_remove_block(rig.graph, rig.pitch);
  openaxe_remove_block(rig.graph, first);
  rig.pitch = -1;
  rig.RunTone(8192);
  rig.AddPitch(kOut1);
  rig.RunTone(8192);
  const float step = LargestStep(rig.out[1]);
  if (step > kSmoothStep) std::printf("  OUT 2 stepped by %.4f (allowed %.4f)\n", step, kSmoothStep);
  OPENAXE_EXPECT(step <= kSmoothStep);
  // And it is back in time after all of that.
  ExpectClick(rig, rig.latency, rig.latency, "after the edits");
}

// An edit that leaves the timing alone must not cut the sound already on its way.
void TestUnrelatedEditKeepsSound() {
  Rig rig;
  rig.RunTone(8192);
  rig.out[1].clear();
  openaxe_add_block(rig.graph, OPENAXE_BLOCK_CAB, 3, 3);
  rig.RunTone(4096);
  float quietest = 1.0f;
  for (size_t at = 0; at + 256 <= rig.out[1].size(); at += 256) {
    float peak = 0.0f;
    for (size_t i = at; i < at + 256; ++i) peak = std::max(peak, std::fabs(rig.out[1][i]));
    quietest = std::min(quietest, peak);
  }
  OPENAXE_EXPECT(quietest > 0.95f * kTone);
}

void TestBufferSizeDoesNotMatter() {
  const auto render = [](int block) {
    Rig rig;
    rig.RunTone(4096, block);
    openaxe_set_rail_output_low_latency(rig.graph, kOut2, 1);
    rig.RunTone(128, block);
    openaxe_set_rail_output_low_latency(rig.graph, kOut2, 0);
    rig.RunTone(4096, block);
    return rig.out[1];
  };
  OPENAXE_EXPECT(render(32) == render(128));
}

}  // namespace

int main() {
  TestOutputsArriveTogether();
  TestLowestLatencyOptsOut();
  TestUnheardOutputHoldsNobodyBack();
  TestOutgoingRigStaysInTime();
  TestRigWithoutLatencyIsUntouched();
  TestChangesAreSmooth();
  TestUnrelatedEditKeepsSound();
  TestBufferSizeDoesNotMatter();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
