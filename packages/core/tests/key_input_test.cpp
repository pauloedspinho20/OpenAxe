// The gate and the compressor can listen to a Send instead of their own input (#723).
#include "openaxe/api.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <numbers>
#include <string>
#include <vector>

#include "test_harness.h"

namespace {

constexpr double kSr = 48000.0;
constexpr int kBlock = 128;
constexpr float kQuiet = 0.001f;  // -60 dBFS: under both default thresholds
constexpr float kLoud = 0.7f;

float Db(float x) { return 20.0f * std::log10(std::max(x, 1e-9f)); }

void SetBySymbol(OpenAxeGraph* g, int32_t block, const char* wanted, float value) {
  for (int32_t i = 0; i < openaxe_block_param_count(g, block); ++i) {
    const char* symbol = nullptr;
    openaxe_block_param_info(g, block, i, nullptr, &symbol, nullptr, nullptr, nullptr);
    if (symbol && std::strcmp(symbol, wanted) == 0) {
      openaxe_set_param(g, block, i, value);
      return;
    }
  }
  OPENAXE_EXPECT(!"unknown param");
}

// IN 1 -> `block` -> OUT 1, and IN 2 -> a Send that nothing but the key can read.
struct Rig {
  OpenAxeGraph* g = openaxe_graph_create();
  int32_t block = -1;
  int32_t send = -1;
  int32_t cable = -1;  // from IN 1 to `block`
  long position = 0;
  std::vector<float> out;

  explicit Rig(OpenAxeBlockKind kind) {
    openaxe_reset(g, kSr, kBlock);
    openaxe_set_rail_input_config(g, 0, 1, 1.0f, 0);
    openaxe_set_rail_input_config(g, 1, 2, 1.0f, 0);
    block = openaxe_add_block(g, kind, 0, 3);
    openaxe_set_block_output_trim(g, block, 1.0f);
    // To the right of the block it keys: the link ignores columns.
    if (kind == OPENAXE_BLOCK_NOISE_GATE) SetBySymbol(g, block, "mix", 1.0f);
    send = openaxe_add_block(g, OPENAXE_BLOCK_SEND, 1, 6);
    openaxe_set_block_output_trim(g, send, 1.0f);
    cable = openaxe_connect(g, OPENAXE_IN_RAIL, 0, block, 0);
    OPENAXE_EXPECT(cable >= 0);
    OPENAXE_EXPECT(openaxe_connect(g, block, 0, OPENAXE_OUT_RAIL, 0) >= 0);
    OPENAXE_EXPECT(openaxe_connect(g, OPENAXE_IN_RAIL, 1, send, 0) >= 0);
  }
  ~Rig() { openaxe_graph_destroy(g); }
  Rig(const Rig&) = delete;
  Rig& operator=(const Rig&) = delete;

  bool Key() { return openaxe_set_relay_link(g, block, openaxe_get_relay_link(g, send)) == 1; }

  // Peak of the last buffer. The two inputs are sines of these levels.
  float Run(float signal, float key, int buffers, double key_hz = 1000.0) {
    std::vector<float> in[2] = {std::vector<float>(kBlock), std::vector<float>(kBlock)};
    std::vector<float> l(kBlock), r(kBlock);
    for (int b = 0; b < buffers; ++b) {
      for (int i = 0; i < kBlock; ++i, ++position) {
        const double t = 2.0 * std::numbers::pi * static_cast<double>(position) / kSr;
        in[0][static_cast<size_t>(i)] = signal * static_cast<float>(std::sin(500.0 * t));
        in[1][static_cast<size_t>(i)] = key * static_cast<float>(std::sin(key_hz * t));
      }
      const float* hw[2] = {in[0].data(), in[1].data()};
      float* main_out[2] = {l.data(), r.data()};
      openaxe_process_io(g, hw, 2, main_out, 2, hw, 2, nullptr, 0, kBlock);
      out.insert(out.end(), l.begin(), l.end());
    }
    float peak = 0.0f;
    for (float x : l) peak = std::max(peak, std::fabs(x));
    return peak;
  }

  float Reduction() { return openaxe_get_gain_reduction(g, block); }
};

void TestGateFollowsKey() {
  Rig own(OPENAXE_BLOCK_NOISE_GATE);
  OPENAXE_EXPECT(own.Run(kQuiet, kLoud, 2000) < kQuiet * 0.01f);

  Rig keyed(OPENAXE_BLOCK_NOISE_GATE);
  OPENAXE_EXPECT(keyed.Key());
  const float open = keyed.Run(kQuiet, kLoud, 200);
  const float closed = keyed.Run(kLoud, 0.0f, 2000);
  std::printf("gate, key loud: %.1f dB, key silent: %.1f dB\n", Db(open / kQuiet), Db(closed / kLoud));
  OPENAXE_EXPECT(std::fabs(Db(open / kQuiet)) < 0.5f);
  OPENAXE_EXPECT(Db(closed / kLoud) < -60.0f);
}

void TestCompressorFollowsKey() {
  for (int character = 0; character < 4; ++character) {
    Rig rig(OPENAXE_BLOCK_COMPRESSOR);
    SetBySymbol(rig.g, rig.block, "character", static_cast<float>(character));
    OPENAXE_EXPECT(rig.Key());
    const float loud_key = Db(rig.Run(kQuiet, kLoud, 400) / kQuiet);
    const float silent_key = Db(rig.Run(kLoud, 0.0f, 2000) / kLoud);
    // The high-pass acts on what the detector hears, so on the key.
    SetBySymbol(rig.g, rig.block, "sidechain_hpf", 500.0f);
    const float low_key = Db(rig.Run(kQuiet, 0.2f, 2000, 41.2) / kQuiet);
    std::printf("character %d, key loud: %.2f dB, silent: %.2f dB, low E through the high-pass: %.2f dB\n",
                character, loud_key, silent_key, low_key);
    OPENAXE_EXPECT(loud_key < -5.0f);
    OPENAXE_EXPECT(std::fabs(silent_key) < 0.5f);
    OPENAXE_EXPECT(std::fabs(low_key) < 0.5f);
  }
}

// No key, and a key taken off again, are the block as it always was.
void TestNoKeyChangesNothing() {
  for (const OpenAxeBlockKind kind : {OPENAXE_BLOCK_NOISE_GATE, OPENAXE_BLOCK_COMPRESSOR}) {
    for (int character = 0; character < (kind == OPENAXE_BLOCK_COMPRESSOR ? 4 : 1); ++character) {
      Rig plain(kind);
      Rig unkeyed(kind);
      if (kind == OPENAXE_BLOCK_COMPRESSOR) {
        SetBySymbol(plain.g, plain.block, "character", static_cast<float>(character));
        SetBySymbol(unkeyed.g, unkeyed.block, "character", static_cast<float>(character));
      }
      OPENAXE_EXPECT(openaxe_get_relay_link(plain.g, plain.block) == 0);
      OPENAXE_EXPECT(unkeyed.Key());
      OPENAXE_EXPECT(openaxe_set_relay_link(unkeyed.g, unkeyed.block, 0) == 1);
      plain.Run(kLoud, 0.3f, 100);
      unkeyed.Run(kLoud, 0.3f, 100);
      OPENAXE_EXPECT(plain.out == unkeyed.out);
    }
  }
}

void TestLinkRules() {
  Rig rig(OPENAXE_BLOCK_NOISE_GATE);
  OPENAXE_EXPECT(rig.Key());
  OPENAXE_EXPECT(openaxe_get_relay_link(rig.g, rig.block) == 1);
  OPENAXE_EXPECT(openaxe_set_relay_link(rig.g, rig.block, -1) == 0);
  // A key has no jack to put a cable on.
  OPENAXE_EXPECT(openaxe_connect(rig.g, OPENAXE_IN_RAIL, 1, rig.block, 1) < 0);

  // Its Send gone, the block goes back to its own input, and stays there when a
  // new Send takes the number.
  openaxe_remove_block(rig.g, rig.send);
  OPENAXE_EXPECT(openaxe_get_relay_link(rig.g, rig.block) == 0);
  openaxe_add_block(rig.g, OPENAXE_BLOCK_SEND, 1, 6);
  OPENAXE_EXPECT(openaxe_get_relay_link(rig.g, rig.block) == 0);
  OPENAXE_EXPECT(std::fabs(Db(rig.Run(kLoud, 0.0f, 200) / kLoud)) < 0.5f);
}

// A Send fed by the block itself can't key it. It listens to its own input, and
// the hop from that Send to its Return, on the same loop, still plays.
void TestLoopFallsBack() {
  Rig rig(OPENAXE_BLOCK_NOISE_GATE);
  OpenAxeGraph* g = rig.g;
  const int32_t after = openaxe_add_block(g, OPENAXE_BLOCK_SEND, 2, 5);
  openaxe_set_block_output_trim(g, after, 1.0f);
  const int32_t ret = openaxe_add_block(g, OPENAXE_BLOCK_RETURN, 2, 7);
  openaxe_set_block_output_trim(g, ret, 1.0f);
  OPENAXE_EXPECT(openaxe_connect(g, rig.block, 0, after, 0) >= 0);
  OPENAXE_EXPECT(openaxe_connect(g, ret, 0, OPENAXE_OUT_RAIL, 1) >= 0);
  OPENAXE_EXPECT(openaxe_set_relay_link(g, ret, openaxe_get_relay_link(g, after)) == 1);
  OPENAXE_EXPECT(openaxe_set_relay_link(g, rig.block, openaxe_get_relay_link(g, after)) == 1);
  OPENAXE_EXPECT(std::fabs(Db(rig.Run(0.2f, 0.0f, 200) / 0.2f)) < 0.5f);
  std::vector<float> l(kBlock), r(kBlock);
  openaxe_copy_rail_output(g, 1, l.data(), r.data(), kBlock);
  OPENAXE_EXPECT(std::fabs(Db(*std::max_element(l.begin(), l.end()) / 0.2f)) < 0.5f);
}

// The key arrives with the sound it was split from: a slower path to the block
// holds the key back by as much.
void TestKeyLinesUp() {
  Rig rig(OPENAXE_BLOCK_COMPRESSOR);
  OpenAxeGraph* g = rig.g;
  const int32_t pitch = openaxe_add_block(g, OPENAXE_BLOCK_PITCH_SHIFTER, 0, 1);
  openaxe_disconnect(g, rig.cable);
  OPENAXE_EXPECT(openaxe_connect(g, OPENAXE_IN_RAIL, 0, pitch, 0) >= 0);
  OPENAXE_EXPECT(openaxe_connect(g, pitch, 0, rig.block, 0) >= 0);
  OPENAXE_EXPECT(rig.Key());
  const int latency = openaxe_get_block_latency(g, pitch);
  OPENAXE_EXPECT(latency > 2 * kBlock);
  rig.Run(0.0f, kLoud, latency / kBlock);
  OPENAXE_EXPECT(rig.Reduction() > -0.01f);
  rig.Run(0.0f, kLoud, 20);
  OPENAXE_EXPECT(rig.Reduction() < -3.0f);
}

std::string Save(OpenAxeGraph* g) {
  std::string json(static_cast<size_t>(openaxe_serialize_state(g, nullptr, 0)), '\0');
  openaxe_serialize_state(g, json.data(), static_cast<int32_t>(json.size()));
  return json.c_str();
}

void TestSavedWithTheRig() {
  Rig rig(OPENAXE_BLOCK_NOISE_GATE);
  const auto count = [](const std::string& json) {
    int n = 0;
    for (size_t at = json.find("relayLink"); at != std::string::npos; at = json.find("relayLink", at + 1)) ++n;
    return n;
  };
  OPENAXE_EXPECT(count(Save(rig.g)) == 1);  // the Send's own; no key, nothing written
  OPENAXE_EXPECT(openaxe_set_relay_link(rig.g, rig.send, 4) == 1);
  OPENAXE_EXPECT(rig.Key());
  std::string json = Save(rig.g);
  OPENAXE_EXPECT(count(json) == 2);

  OpenAxeGraph* loaded = openaxe_graph_create();
  OPENAXE_EXPECT(openaxe_load_state(loaded, json.c_str()) == OPENAXE_LOAD_STATE_OK);
  OPENAXE_EXPECT(openaxe_get_relay_link(loaded, 0) == 4);
  openaxe_graph_destroy(loaded);

  // A key naming a bus no Send has is dropped.
  const size_t at = json.find("relayLink");
  const size_t four = json.find('4', at);
  json[four] = '9';
  loaded = openaxe_graph_create();
  OPENAXE_EXPECT(openaxe_load_state(loaded, json.c_str()) == OPENAXE_LOAD_STATE_OK);
  OPENAXE_EXPECT(openaxe_get_relay_link(loaded, 0) == 0);
  openaxe_graph_destroy(loaded);
}

}  // namespace

int main() {
  TestGateFollowsKey();
  TestCompressorFollowsKey();
  TestNoKeyChangesNothing();
  TestLinkRules();
  TestLoopFallsBack();
  TestKeyLinesUp();
  TestSavedWithTheRig();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
