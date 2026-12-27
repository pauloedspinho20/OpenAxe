// The levels and mutes at the rig's rails (issue #723): master level and mute, tuner
// mute, and each IN and OUT port's own. They have to move smoothly, by the sample and
// not by the buffer, and apply at once to a rig that has not been heard yet.
#include "openaxe/api.h"
#include "openaxe/engine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>
#include <limits>
#include <vector>

#include "test_harness.h"

namespace {

constexpr double kSr = 48000.0;
constexpr int kMaxBlock = 1024;
constexpr int kGlide = 480;  // 10 ms

struct Rig {
  OpenAxeGraph* graph = openaxe_graph_create();
  int position = 0;
  std::vector<float> out[2];  // OUT 1 and OUT 2, left

  Rig() {
    openaxe_reset(graph, kSr, kMaxBlock);
    // IN 1 to OUT 1, IN 2 to OUT 2.
    OPENAXE_EXPECT(openaxe_connect(graph, OPENAXE_IN_RAIL, 0, OPENAXE_OUT_RAIL, 0) >= 0);
    OPENAXE_EXPECT(openaxe_connect(graph, OPENAXE_IN_RAIL, 1, OPENAXE_OUT_RAIL, 1) >= 0);
    openaxe_set_rail_input_config(graph, 1, 1, 1.0f, 0);
    openaxe_set_rail_aux_hw_bypass(graph, 1);
  }
  ~Rig() { openaxe_graph_destroy(graph); }
  Rig(const Rig&) = delete;
  Rig& operator=(const Rig&) = delete;

  // `hz` 0 plays a constant 0.5.
  void Run(int frames, int block, double hz = 0.0) {
    for (int done = 0; done < frames; done += block) {
      const int n = std::min(block, frames - done);
      const auto size = static_cast<size_t>(n);
      std::vector<float> in(size, 0.5f), left(size), right(size), aux_l(size), aux_r(size);
      if (hz > 0.0) {
        for (int i = 0; i < n; ++i)
          in[static_cast<size_t>(i)] = static_cast<float>(0.5 * std::sin(6.283185307179586 * hz * (position + i) / kSr));
      }
      const float* ins[2] = {in.data(), in.data()};
      float* outs[2] = {left.data(), right.data()};
      openaxe_process_io(graph, ins, 2, outs, 2, ins, 2, nullptr, 0, n);
      openaxe_copy_rail_output(graph, 1, aux_l.data(), aux_r.data(), n);
      out[0].insert(out[0].end(), left.begin(), left.end());
      out[1].insert(out[1].end(), aux_l.begin(), aux_l.end());
      position += n;
    }
  }
};

struct Control {
  const char* name;
  std::function<void(OpenAxeGraph*, bool)> set;  // true: turned down
  bool heard[2];                                 // on OUT 1, on OUT 2
  float low;                                     // the gain once turned down
};

const std::vector<Control>& Controls() {
  static const std::vector<Control> controls = {
      {"master level", [](OpenAxeGraph* g, bool d) { openaxe_set_master_level(g, d ? 0.25f : 1.0f); }, {true, true}, 0.25f},
      {"master mute", [](OpenAxeGraph* g, bool d) { openaxe_set_master_muted(g, d); }, {true, true}, 0.0f},
      {"tuner mute", [](OpenAxeGraph* g, bool d) { openaxe_set_tuner_muted(g, d); }, {true, true}, 0.0f},
      {"OUT 1 level", [](OpenAxeGraph* g, bool d) { openaxe_set_rail_output_config(g, 0, 0, d ? 0.25f : 1.0f, 0); }, {true, false}, 0.25f},
      {"OUT 2 mute", [](OpenAxeGraph* g, bool d) { openaxe_set_rail_output_config(g, 1, 0, 1.0f, d); }, {false, true}, 0.0f},
      {"IN 1 trim", [](OpenAxeGraph* g, bool d) { openaxe_set_rail_input_config(g, 0, 0, d ? 0.25f : 1.0f, 0); }, {true, false}, 0.25f},
      {"IN 2 mute", [](OpenAxeGraph* g, bool d) { openaxe_set_rail_input_config(g, 1, 1, 1.0f, d); }, {false, true}, 0.0f},
  };
  return controls;
}

float LargestStep(const std::vector<float>& x) {
  float step = 0.0f;
  for (size_t i = 1; i < x.size(); ++i) step = std::max(step, std::fabs(x[i] - x[i - 1]));
  return step;
}

void TestChangesDoNotJump() {
  for (const Control& control : Controls()) {
    for (const bool down : {true, false}) {
      Rig rig;
      control.set(rig.graph, !down);
      rig.Run(1024, 256);
      control.set(rig.graph, down);
      rig.Run(1024, 256);
      for (int port = 0; port < 2; ++port) {
        const auto& out = rig.out[port];
        const float step = LargestStep(out);
        const float allowed = control.heard[port] ? 0.5f * (1.0f - control.low) / kGlide * 1.05f : 0.0f;
        const float settled = 0.5f * (control.heard[port] && down ? control.low : 1.0f);
        if (step > allowed || out.back() != settled)
          std::printf("  %s, %s, OUT %d: step %.5f (allowed %.5f), settled at %.4f\n", control.name,
                      down ? "down" : "up", port + 1, step, allowed, out.back());
        OPENAXE_EXPECT(step <= allowed);
        OPENAXE_EXPECT(out.back() == settled);
      }
    }
  }
}

// The same moves, one of them made while the last is still under way, in buffers of
// 32 and 128 frames; then one move in buffers of 32 and 1024.
void TestBufferSizeDoesNotMatter() {
  for (const Control& control : Controls()) {
    const auto render = [&](int block, int every) {
      Rig rig;
      rig.Run(1024, block, 220.0);
      control.set(rig.graph, true);
      rig.Run(every, block, 220.0);
      control.set(rig.graph, false);
      rig.Run(2048, block, 220.0);
      rig.out[0].insert(rig.out[0].end(), rig.out[1].begin(), rig.out[1].end());
      return rig.out[0];
    };
    OPENAXE_EXPECT(render(32, 128) == render(128, 128));
    OPENAXE_EXPECT(render(32, 1024) == render(1024, 1024));
  }
}

void TestNewRigStartsAtItsLevels() {
  for (const Control& control : Controls()) {
    Rig rig;
    control.set(rig.graph, true);
    rig.Run(256, 64);
    for (int port = 0; port < 2; ++port) {
      if (control.heard[port]) OPENAXE_EXPECT(rig.out[port].front() == 0.5f * control.low);
    }
    // Reset is a new start as well.
    control.set(rig.graph, false);
    openaxe_reset(rig.graph, kSr, kMaxBlock);
    rig.out[0].clear();
    rig.out[1].clear();
    rig.Run(256, 64);
    OPENAXE_EXPECT(rig.out[0].front() == 0.5f && rig.out[1].front() == 0.5f);
  }
}

// A preset loaded into the same graph is a new sound: it must not open with 10 ms at
// the last one's master level.
void TestLoadedPresetStartsAtItsLevel() {
  Rig quiet;
  openaxe_set_master_level(quiet.graph, 0.1f);
  std::vector<char> state(static_cast<size_t>(openaxe_serialize_state(quiet.graph, nullptr, 0)));
  openaxe_serialize_state(quiet.graph, state.data(), static_cast<int32_t>(state.size()));

  Rig rig;
  rig.Run(256, 64);
  OPENAXE_EXPECT(openaxe_load_state(rig.graph, state.data()) == OPENAXE_LOAD_STATE_OK);
  rig.out[0].clear();
  rig.Run(64, 64);
  OPENAXE_EXPECT(rig.out[0].front() == 0.5f * 0.1f);
}

// A glide starts from the last gain, but one bad value must not stay in it.
void TestRecoversFromBadLevels() {
  for (const float bad : {std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity()}) {
    Rig rig;
    rig.Run(256, 64);
    openaxe_set_master_level(rig.graph, bad);
    openaxe_set_rail_output_config(rig.graph, 0, 0, bad, 0);
    openaxe_set_rail_input_config(rig.graph, 0, 0, bad, 0);
    rig.Run(1024, 64);
    openaxe_set_master_level(rig.graph, 1.0f);
    openaxe_set_rail_output_config(rig.graph, 0, 0, 1.0f, 0);
    openaxe_set_rail_input_config(rig.graph, 0, 0, 1.0f, 0);
    rig.Run(1024, 64);
    OPENAXE_EXPECT(rig.out[0].back() == 0.5f);
  }
}

}  // namespace

int main() {
  openaxe::engine::AudioEngine::blocks_dc = false;
  TestChangesDoNotJump();
  TestBufferSizeDoesNotMatter();
  TestNewRigStartsAtItsLevels();
  TestLoadedPresetStartsAtItsLevel();
  TestRecoversFromBadLevels();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
