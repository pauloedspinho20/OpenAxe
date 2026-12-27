// Loading into a graph that plays (issue #730, openaxe/live_load.h), with a thread
// that stands in for the audio callback and counts how often it has to pause.
#include "openaxe/live_load.h"

#include <atomic>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <mutex>
#include <string>
#include <thread>

static int g_failures = 0;
#define CHECK(cond)                                                                    \
  do {                                                                                 \
    if (!(cond)) {                                                                     \
      std::fprintf(stderr, "CHECK failed: %s (%s:%d)\n", #cond, __FILE__, __LINE__);   \
      ++g_failures;                                                                    \
    }                                                                                  \
  } while (0)

namespace {

std::string Model(const char* name) {
  std::ifstream file(std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/" + name, std::ios::binary);
  return std::string((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
}

struct Player {
  static constexpr int kFrames = 128;
  OpenAxeGraph* graph = openaxe_graph_create();
  int32_t amp = openaxe_add_block(graph, OPENAXE_BLOCK_AMP, 0, 0);
  int32_t cab = openaxe_add_block(graph, OPENAXE_BLOCK_CAB, 0, 1);
  double rate = 48000.0;
  std::mutex callback;  // held while audio runs or is paused
  std::atomic<bool> stop{false}, clean{true};
  std::atomic<int> buffers{0};
  int pauses = 0;
  openaxe::LiveGraph live;
  std::thread thread;

  explicit Player(bool channels) {
    openaxe_connect(graph, OPENAXE_IN_RAIL, 0, amp, 0);
    openaxe_connect(graph, amp, 0, cab, 0);
    openaxe_connect(graph, cab, 0, OPENAXE_OUT_RAIL, 0);
    openaxe_reset(graph, rate, kFrames);
    if (channels) CHECK(openaxe_enable_channels(graph) == 1);
    live.format = [this](double* r, int32_t* block) {
      *r = rate;
      *block = kFrames;
    };
    live.run = [this](bool pause, const std::function<void(OpenAxeGraph*)>& call) {
      std::unique_lock<std::mutex> lock(callback, std::defer_lock);
      if (pause) {
        lock.lock();
        ++pauses;
      }
      call(graph);
    };
  }
  ~Player() {
    Stop();
    openaxe_graph_destroy(graph);
  }
  void Start() {
    thread = std::thread([this] {
      float in[kFrames], out[kFrames];
      std::fill_n(in, kFrames, 0.1f);
      const float* i[1] = {in};
      float* o[1] = {out};
      while (!stop.load()) {
        {
          std::lock_guard<std::mutex> lock(callback);
          openaxe_process(graph, i, 1, o, 1, kFrames);
        }
        ++buffers;
        for (const float v : out) {
          if (!std::isfinite(v)) clean = false;
        }
        std::this_thread::sleep_for(std::chrono::microseconds(200));
      }
    });
  }
  void Stop() {
    stop = true;
    if (thread.joinable()) thread.join();
  }
};

std::vector<uint8_t> Wav() {
  std::vector<uint8_t> b;
  const auto put = [&](uint32_t v, int bytes) {
    for (int i = 0; i < bytes; ++i) b.push_back(static_cast<uint8_t>(v >> (8 * i)));
  };
  const auto tag = [&](const char* s) { b.insert(b.end(), s, s + 4); };
  tag("RIFF"), put(36 + 200, 4), tag("WAVE"), tag("fmt "), put(16, 4), put(1, 2), put(1, 2);
  put(48000, 4), put(96000, 4), put(2, 2), put(16, 2), tag("data"), put(200, 4);
  for (int i = 0; i < 100; ++i) put(static_cast<uint32_t>(16000 / (i + 1)), 2);
  return b;
}

void TestPlaying(bool channels) {
  Player p(channels);
  p.Start();
  const auto wav = Wav();
  int loads = 0;
  for (int round = 0; round < 12; ++round) {
    for (const char* name : {"wavenet.nam", "lstm.nam", "A2.nam"}) {
      const int before = p.buffers;
      CHECK(openaxe::LoadModelLive(p.live, p.amp, channels ? round % 4 : -1, Model(name)) == OPENAXE_LOAD_OK);
      if (std::string(name) == "A2.nam") CHECK(p.buffers > before);  // it went on playing
      ++loads;
    }
    CHECK(openaxe::LoadIrLive(p.live, p.cab, channels ? round % 4 : -1, wav.data(), wav.size()) == 100);
    ++loads;
  }
  openaxe::UnloadModelLive(p.live, p.amp, -1);
  openaxe::UnloadIrLive(p.live, p.cab, -1);
  loads += 2;
  CHECK(openaxe_block_has_model(p.graph, p.amp) == 0);
  CHECK(openaxe_block_ir_length(p.graph, p.cab) <= 0);
  p.Stop();
  std::printf("  %s: %d loads, audio paused %d times\n", channels ? "channels" : "no channels", loads, p.pauses);
  CHECK(p.pauses == (channels ? 0 : loads));
  CHECK(p.clean);
}

// With oversampling on (issue #574) a channel still loads without a pause.
void TestOversampled() {
  Player p(true);
  openaxe_set_model_oversampling(p.graph, 1);
  p.Start();
  CHECK(openaxe::LoadModelLive(p.live, p.amp, 0, Model("wavenet.nam")) == OPENAXE_LOAD_OK);
  p.Stop();
  CHECK(p.pauses == 0);
  CHECK(p.clean);
}

void TestRefusals() {
  Player p(true);
  p.Start();
  CHECK(openaxe::LoadModelLive(p.live, p.amp, 0, "") == OPENAXE_LOAD_INVALID_FORMAT);
  CHECK(openaxe::LoadModelLive(p.live, p.amp, 0, "{\"weights\": [1") == OPENAXE_LOAD_INVALID_FORMAT);
  CHECK(openaxe::LoadModelLive(p.live, p.cab, -1, Model("wavenet.nam")) != OPENAXE_LOAD_OK);
  CHECK(openaxe::LoadModelLive(p.live, 999, -1, Model("wavenet.nam")) != OPENAXE_LOAD_OK);
  CHECK(openaxe::LoadModelLive(p.live, p.amp, 7, Model("wavenet.nam")) != OPENAXE_LOAD_OK);
  const uint8_t junk[] = {1, 2, 3};
  CHECK(openaxe::LoadIrLive(p.live, p.cab, -1, junk, sizeof(junk)) == 0);
  CHECK(openaxe_block_has_model(p.graph, p.amp) == 0);
}

// The device changes its rate while the model is being made ready.
void TestRateChange() {
  Player p(true);
  const auto run = p.live.run;
  bool changed = false;
  p.live.run = [&](bool pause, const std::function<void(OpenAxeGraph*)>& call) {
    if (!changed) {
      changed = true;
      p.rate = 44100.0;
      openaxe_reset(p.graph, p.rate, Player::kFrames);
    }
    run(pause, call);
  };
  CHECK(openaxe::LoadModelLive(p.live, p.amp, 0, Model("wavenet.nam")) == OPENAXE_LOAD_OK);
  CHECK(openaxe_block_has_model(p.graph, p.amp) == 1);
}

// With no audio nothing ever lets go of an old model: it pauses, and goes on.
void TestStopped() {
  Player p(true);
  for (int i = 0; i < 6; ++i) {
    CHECK(openaxe::LoadModelLive(p.live, p.amp, 0, Model(i % 2 ? "wavenet.nam" : "lstm.nam")) == OPENAXE_LOAD_OK);
  }
  CHECK(p.pauses > 0);
}

}  // namespace

int main() {
  TestPlaying(true);
  TestPlaying(false);
  TestOversampled();
  TestRefusals();
  TestRateChange();
  TestStopped();
  if (g_failures == 0) std::printf("live_load_test: all passed\n");
  return g_failures == 0 ? 0 : 1;
}
