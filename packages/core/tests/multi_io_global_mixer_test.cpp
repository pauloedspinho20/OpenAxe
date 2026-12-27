#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "openaxe/api.h"
#include "openaxe/engine.h"
#include "openaxe/grid_config.h"

namespace {

int g_failures = 0;

void Check(bool cond, const char* msg) {
  if (!cond) {
    std::fprintf(stderr, "FAIL: %s\n", msg);
    ++g_failures;
  }
}

bool Near(float a, float b, float eps = 1e-3f) { return std::fabs(a - b) <= eps; }

void TestMultiIoValidationAndRouting() {
  OpenAxeGraph* g = openaxe_graph_create();
  openaxe_reset(g, 48000.0, 64);

  // Port 0..3 valid on IN and OUT; port 4 rejected.
  int32_t cab0 = openaxe_add_block(g, OPENAXE_BLOCK_CAB, 0, 1);
  openaxe_set_block_output_trim(g, cab0, 1.0f);
  int32_t cab1 = openaxe_add_block(g, OPENAXE_BLOCK_CAB, 1, 1);
  openaxe_set_block_output_trim(g, cab1, 1.0f);
  Check(openaxe_connect(g, OPENAXE_IN_RAIL, 0, cab0, 0) >= 0, "IN:0 -> cab0 accepted");
  Check(openaxe_connect(g, OPENAXE_IN_RAIL, 3, cab1, 0) >= 0, "IN:3 -> cab1 accepted");
  Check(openaxe_connect(g, OPENAXE_IN_RAIL, 4, cab1, 0) < 0, "IN:4 rejected");
  Check(openaxe_connect(g, cab0, 0, OPENAXE_OUT_RAIL, 0) >= 0, "cab0 -> OUT:0 accepted");
  Check(openaxe_connect(g, cab1, 0, OPENAXE_OUT_RAIL, 3) >= 0, "cab1 -> OUT:3 accepted");
  Check(openaxe_connect(g, cab1, 0, OPENAXE_OUT_RAIL, 4) < 0, "OUT:4 rejected");

  // Configure IN 1 = Ch 1 (mono), IN 4 = Ch 3 (mono); OUT 1 = primary, OUT 4 = Ch 4 (mono).
  openaxe_set_rail_input_config(g, 0, 1, 1.0f, 0);
  openaxe_set_rail_input_config(g, 3, 3, 0.5f, 0);
  openaxe_set_rail_output_config(g, 0, 0, 1.0f, 0);
  openaxe_set_rail_output_config(g, 3, 4, 1.0f, 0);

  constexpr int N = 32;
  std::vector<float> in_ch0(N, 0.8f);
  std::vector<float> in_ch1(N, 0.0f);
  std::vector<float> in_ch2(N, 0.6f);  // Ch 3 (1-based)
  std::vector<float> in_ch3(N, 0.0f);
  const float* hw_in[4] = {in_ch0.data(), in_ch1.data(), in_ch2.data(), in_ch3.data()};

  std::vector<float> out_ch0(N, 0.0f);
  std::vector<float> out_ch1(N, 0.0f);
  std::vector<float> out_ch2(N, 0.0f);
  std::vector<float> out_ch3(N, 0.0f);  // Ch 4 (1-based)
  float* hw_out[4] = {out_ch0.data(), out_ch1.data(), out_ch2.data(), out_ch3.data()};

  std::vector<float> main_in_l(N, 0.0f), main_in_r(N, 0.0f);
  const float* main_in[2] = {main_in_l.data(), main_in_r.data()};
  std::vector<float> main_out_l(N, 0.0f), main_out_r(N, 0.0f);
  float* main_out[2] = {main_out_l.data(), main_out_r.data()};

  openaxe_process_io(g, main_in, 2, main_out, 2, hw_in, 4, hw_out, 4, N);

  // OUT 1 should carry IN 1 (0.8), OUT 4 (hw Ch 4) should carry IN 4 * 0.5 = 0.3, no crosstalk!
  Check(Near(main_out_l[N - 1], 0.8f), "OUT 1 carries IN 1 without crosstalk");
  Check(Near(out_ch3[N - 1], 0.3f), "OUT 4 (Ch 4) carries IN 4 * trim");
  Check(Near(out_ch2[N - 1], 0.0f), "Unmapped hw_out Ch 3 stays silent");

  // CopyRailOutput exposes OUT 4 even when aux_hw_bypass is enabled.
  openaxe_set_rail_aux_hw_bypass(g, 1);
  openaxe_process_io(g, main_in, 2, main_out, 2, hw_in, 4, hw_out, 4, N);
  Check(Near(out_ch3[N - 1], 0.0f), "aux_hw_bypass skips writing OUT 4 to hw_out");
  std::vector<float> copy_l(N, 0.0f), copy_r(N, 0.0f);
  openaxe_copy_rail_output(g, 3, copy_l.data(), copy_r.data(), N);
  Check(Near(copy_l[N - 1], 0.3f), "CopyRailOutput reads OUT 4 cleanly");

  // Master/Preset Mute silences ALL outputs.
  openaxe_set_master_muted(g, 1);
  for (int frames = 0; frames <= 480; frames += N) {  // the mute glides for 10 ms (#723)
    openaxe_process_io(g, main_in, 2, main_out, 2, hw_in, 4, hw_out, 4, N);
  }
  openaxe_copy_rail_output(g, 3, copy_l.data(), copy_r.data(), N);
  Check(Near(main_out_l[N - 1], 0.0f), "Master mute silences OUT 1");
  Check(Near(copy_l[N - 1], 0.0f), "Master mute silences OUT 4");

  // Rig state serialization round-trip preserves non-zero rail ports.
  openaxe_set_master_muted(g, 0);
  int32_t needed = openaxe_serialize_state(g, nullptr, 0);
  Check(needed > 0, "serialize_state returns positive length");
  std::vector<char> json(static_cast<size_t>(needed));
  openaxe_serialize_state(g, json.data(), needed);

  OpenAxeGraph* g2 = openaxe_graph_create();
  openaxe_reset(g2, 48000.0, 64);
  Check(openaxe_load_state(g2, json.data()) == OPENAXE_LOAD_STATE_OK, "load_state round-trip ok");
  openaxe_set_rail_input_config(g2, 3, 3, 0.5f, 0);
  openaxe_set_rail_output_config(g2, 3, 4, 1.0f, 0);
  openaxe_process_io(g2, main_in, 2, main_out, 2, hw_in, 4, hw_out, 4, N);
  Check(Near(out_ch3[N - 1], 0.3f), "Deserialized IN:3 -> cab -> OUT:3 routes audio");

  openaxe_graph_destroy(g2);
  openaxe_graph_destroy(g);
}

// IN 1 -> OUT 1 and IN 2 -> OUT 2 on straight cables.
void ConnectTwoRails(OpenAxeGraph* g) {
  Check(openaxe_connect(g, OPENAXE_IN_RAIL, 0, OPENAXE_OUT_RAIL, 0) >= 0, "IN 1 -> OUT 1");
  Check(openaxe_connect(g, OPENAXE_IN_RAIL, 1, OPENAXE_OUT_RAIL, 1) >= 0, "IN 2 -> OUT 2");
}

// A front end that mixes the rail port buffers itself must hear the same
// gapless switch as one that plays the process output.
void TestRailOutputsCrossfadeOnSwitch() {
  constexpr int N = 64;
  OpenAxeGraph* g = openaxe_graph_create();
  openaxe_reset(g, 48000.0, N);
  ConnectTwoRails(g);
  openaxe_set_rail_input_config(g, 1, 3, 1.0f, 0);
  openaxe_set_rail_aux_hw_bypass(g, 1);

  std::vector<float> in(N, 0.5f), hw(N, 0.4f), out_l(N), out_r(N);
  const float* ins[2] = {in.data(), in.data()};
  float* outs[2] = {out_l.data(), out_r.data()};
  const float* hw_in[4] = {hw.data(), hw.data(), hw.data(), hw.data()};
  std::vector<float> l(N), r(N);
  openaxe_process_io(g, ins, 2, outs, 2, hw_in, 4, nullptr, 0, N);

  // The next rig is empty, so everything heard after the commit is the old one.
  OpenAxeGraph* staged = openaxe_staged_graph_create(g);
  openaxe_reset(staged, 48000.0, N);
  Check(openaxe_staged_graph_commit(g, staged, 20, 0) == 1, "commit accepted");

  float prev[2] = {0.5f, 0.4f};
  float max_step = 0.0f;
  for (int block = 0; block < 30; ++block) {
    openaxe_process_io(g, ins, 2, outs, 2, hw_in, 4, nullptr, 0, N);
    for (int port = 0; port < 2; ++port) {
      openaxe_copy_rail_output(g, port, l.data(), r.data(), N);
      if (block == 0) {
        Check(l[0] > 0.9f * prev[port], "old rig still sounds right after the switch");
      }
      if (port == 0) Check(Near(l[N - 1], out_l[N - 1], 1e-5f), "OUT 1 port matches the output");
      for (float v : l) {
        max_step = std::max(max_step, std::fabs(v - prev[port]));
        prev[port] = v;
      }
    }
  }
  Check(max_step < 0.01f, "rail outputs fade without a jump");
  Check(Near(prev[0], 0.0f) && Near(prev[1], 0.0f), "old rig is gone after the fade");
  openaxe_graph_destroy(g);
}

void TestRailLiveState() {
  constexpr int N = 32;
  OpenAxeGraph* g = openaxe_graph_create();
  openaxe_reset(g, 48000.0, N);
  ConnectTwoRails(g);
  openaxe_set_rail_input_config(g, 1, 3, 0.5f, 0);

  std::vector<float> in(N, 0.8f), hw(N, 0.6f), out_l(N), out_r(N), l(N), r(N);
  const float* ins[2] = {in.data(), in.data()};
  float* outs[2] = {out_l.data(), out_r.data()};
  const float* hw_in[4] = {hw.data(), hw.data(), hw.data(), hw.data()};
  const auto run = [&](float want1, float want2, const char* what) {
    openaxe_process_io(g, ins, 2, outs, 2, hw_in, 4, nullptr, 0, N);
    openaxe_copy_rail_output(g, 1, l.data(), r.data(), N);
    Check(Near(out_l[N - 1], want1) && Near(l[N - 1], want2), what);
    openaxe_copy_rail_input(g, 1, l.data(), r.data(), N);
    Check(Near(l[N - 1], want2), "CopyRailInput matches what IN 2 fed the rig");
  };
  run(0.8f, 0.3f, "live: both inputs sound");
  openaxe_set_rail_live_state(g, -1, 1);
  run(0.8f, 0.0f, "live mute silences IN 2");
  openaxe_set_rail_live_state(g, 0, 0);
  run(0.8f, 0.0f, "DI on IN 1 silences live IN 2");
  openaxe_set_rail_live_state(g, 1, 1);
  run(0.0f, 0.4f, "DI on IN 2 plays there alone, through its trim, mic guard or not");
  openaxe_set_rail_live_state(g, -1, 0);
  run(0.8f, 0.3f, "live routing restored");
  openaxe_graph_destroy(g);
}

void TestCoreMetronome() {
  OpenAxeMetronome* m = openaxe_metronome_create();
  openaxe_metronome_reset(m, 48000.0);
  openaxe_metronome_set_bpm(m, 120.0f);
  openaxe_metronome_set_time_signature(m, 4, 4);
  openaxe_metronome_set_volume(m, 0.8f);

  std::vector<float> l(256, 0.0f), r(256, 0.0f);
  // Disabled -> silent.
  openaxe_metronome_render(m, l.data(), r.data(), 256);
  float peak_off = 0.0f;
  for (float v : l) peak_off = std::max(peak_off, std::fabs(v));
  Check(peak_off == 0.0f, "Metronome silent when disabled");

  // Enabled -> immediate beat 0 click.
  openaxe_metronome_set_enabled(m, 1);
  openaxe_metronome_render(m, l.data(), r.data(), 256);
  float peak_on = 0.0f;
  for (float v : l) peak_on = std::max(peak_on, std::fabs(v));
  Check(peak_on > 0.3f, "Metronome produces audible click when enabled");
  Check(openaxe_metronome_get_meter(m) > 0.3f, "Metronome meter reflects click peak");

  openaxe_metronome_destroy(m);
}

void TestGlobalMixerAndCueRouting() {
  OpenAxeGlobalMixer* mix = openaxe_global_mixer_create();
  openaxe_global_mixer_reset(mix, 48000.0);

  constexpr int N = 1024;  // >5ms so smoothers settle
  std::vector<float> rig0(N, 0.25f);
  std::vector<float> rig1(N, 0.40f);
  std::vector<float> met(N, 0.20f);
  std::vector<float> plr(N, 0.15f);
  std::vector<float> tab(N, 0.10f);

  const float* rig_l[4] = {rig0.data(), rig1.data(), nullptr, nullptr};
  const float* rig_r[4] = {rig0.data(), rig1.data(), nullptr, nullptr};
  std::vector<float> out0_l(N, 0.0f), out0_r(N, 0.0f);
  std::vector<float> out1_l(N, 0.0f), out1_r(N, 0.0f);
  std::vector<float> out2_l(N, 0.0f), out2_r(N, 0.0f);
  std::vector<float> out3_l(N, 0.0f), out3_r(N, 0.0f);
  float* out_l[4] = {out0_l.data(), out1_l.data(), out2_l.data(), out3_l.data()};
  float* out_r[4] = {out0_r.data(), out1_r.data(), out2_r.data(), out3_r.data()};

  // Default: all to OUT 1 (0.25 + 0.20 + 0.15 + 0.10 = 0.70), rig1 to OUT 2 (0.40).
  openaxe_global_mixer_process_multi(mix, rig_l, rig_r, met.data(), met.data(),
                                     plr.data(), plr.data(), tab.data(), tab.data(),
                                     out_l, out_r, N);
  Check(Near(out0_l[N - 1], 0.70f, 0.01f), "Default OUT 1 sums Rig + Met + Player + Tabs");
  Check(Near(out1_l[N - 1], 0.40f, 0.01f), "Default OUT 2 carries Rig OUT 2");

  // Cue route Metronome -> OUT 2, Player -> OUT 3.
  openaxe_global_mixer_set_channel_output_port(mix, OPENAXE_GMIX_METRONOME, 1);
  openaxe_global_mixer_set_channel_output_port(mix, OPENAXE_GMIX_PLAYER, 2);
  openaxe_global_mixer_process_multi(mix, rig_l, rig_r, met.data(), met.data(),
                                     plr.data(), plr.data(), tab.data(), tab.data(),
                                     out_l, out_r, N);
  Check(Near(out0_l[N - 1], 0.35f, 0.01f), "OUT 1 has Rig + Tabs after cue routing");
  Check(Near(out1_l[N - 1], 0.60f, 0.01f), "OUT 2 has Rig OUT 2 + Metronome cue");
  Check(Near(out2_l[N - 1], 0.15f, 0.01f), "OUT 3 has Player cue");

  // Solo Metronome -> only Metronome audible (on OUT 2), OUT 1 & OUT 3 silent.
  openaxe_global_mixer_set_channel_solo(mix, OPENAXE_GMIX_METRONOME, 1);
  openaxe_global_mixer_process_multi(mix, rig_l, rig_r, met.data(), met.data(),
                                     plr.data(), plr.data(), tab.data(), tab.data(),
                                     out_l, out_r, N);
  Check(Near(out0_l[N - 1], 0.0f, 0.01f), "Solo Metronome silences OUT 1");
  Check(Near(out1_l[N - 1], 0.20f, 0.01f), "Solo Metronome leaves Metronome on OUT 2");
  Check(Near(out2_l[N - 1], 0.0f, 0.01f), "Solo Metronome silences Player on OUT 3");

  // Master Mute -> panic silences ALL outputs including cue OUT 2.
  openaxe_global_mixer_set_master_mute(mix, 1);
  openaxe_global_mixer_process_multi(mix, rig_l, rig_r, met.data(), met.data(),
                                     plr.data(), plr.data(), tab.data(), tab.data(),
                                     out_l, out_r, N);
  Check(Near(out1_l[N - 1], 0.0f, 0.01f), "Master Mute panics Cue OUT 2 as well");

  openaxe_global_mixer_destroy(mix);
}

void TestGlobalMixerMetersEachSide() {
  OpenAxeGlobalMixer* mix = openaxe_global_mixer_create();
  openaxe_global_mixer_reset(mix, 48000.0);

  constexpr int N = 4096;
  const std::vector<float> loud(N, 0.5f), quiet(N, 0.1f);
  std::vector<float> out_l(N), out_r(N);
  const auto run = [&] {
    openaxe_global_mixer_process(mix, loud.data(), loud.data(), loud.data(), loud.data(),
                                 loud.data(), quiet.data(), nullptr, nullptr, out_l.data(),
                                 out_r.data(), N);
  };
  const auto channel = [&](int c, int side) {
    return openaxe_global_mixer_get_channel_meter(mix, c, side);
  };

  run();
  Check(Near(channel(OPENAXE_GMIX_RIG, 0), 0.5f, 0.001f), "Rig meter reads the left side");
  Check(Near(channel(OPENAXE_GMIX_RIG, 1), channel(OPENAXE_GMIX_RIG, 0), 0.001f),
        "A mono channel meters the same on both sides");
  Check(Near(channel(OPENAXE_GMIX_PLAYER, 0), 0.5f, 0.001f), "Player meter reads the left side");
  Check(Near(channel(OPENAXE_GMIX_PLAYER, 1), 0.1f, 0.001f), "Player meter reads the right side");
  Check(channel(OPENAXE_GMIX_TABS, 0) == 0.0f, "A silent channel meters nothing");
  Check(Near(openaxe_global_mixer_get_master_meter(mix, 0), 1.5f, 0.01f), "Master left");
  Check(Near(openaxe_global_mixer_get_master_meter(mix, 1), 1.1f, 0.01f), "Master right");
  Check(channel(OPENAXE_GMIX_RIG, 2) == 0.0f, "There is no third side");

  // Panned right: the left side falls once the peak hold runs out.
  openaxe_global_mixer_set_channel_pan(mix, OPENAXE_GMIX_METRONOME, 1.0f);
  for (int i = 0; i < 8; ++i) run();
  Check(channel(OPENAXE_GMIX_METRONOME, 0) < 0.001f, "Panned right: the left meter is silent");
  Check(Near(channel(OPENAXE_GMIX_METRONOME, 1), 0.5f, 0.001f), "Panned right: right meter");

  openaxe_global_mixer_destroy(mix);
}

}  // namespace

int main() {
  openaxe::engine::AudioEngine::blocks_dc = false;
  TestMultiIoValidationAndRouting();
  TestRailOutputsCrossfadeOnSwitch();
  TestRailLiveState();
  TestCoreMetronome();
  TestGlobalMixerAndCueRouting();
  TestGlobalMixerMetersEachSide();
  if (g_failures > 0) {
    std::fprintf(stderr, "%d failure(s)\n", g_failures);
    return 1;
  }
  return 0;
}
