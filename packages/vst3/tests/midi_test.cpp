// CTest for MIDI mapping via plugin MIDI bus — issue #124.
// The plugin declares a MIDI/event input bus (PLUG_DOES_MIDI_IN) and
// forwards the host's event list sample-accurately to core's
// openaxe_midi_handle_message. Core owns the mapping model so every
// front end reuses it. This test verifies the forwarding contract offline
// (no host/SDK needed) by driving the core API the plugin forwards to.

#include <cstdio>
#include <vector>
#include <cmath>
#include <algorithm>
#include <string>

#include "openaxe/api.h"

static int g_failures = 0;
#define CHECK(cond) do { if(!(cond)){ std::fprintf(stderr,"CHECK failed: %s (%s:%d)\n",#cond,__FILE__,__LINE__); ++g_failures; } } while(0)

namespace {

void TestMidiBusForwarding() {
  OpenAxeGraph* g = openaxe_graph_create();
  const uint8_t cc_on[3] = {0xB0, 1, 127}; // CC 1, value 127 on ch 0
  const uint8_t cc_off[3] = {0xB0, 1, 0};   // CC 1, value 0 (not a trigger edge)
  const uint8_t note_on[3] = {0x90, 60, 100}; // Note 60

  int added = openaxe_midi_add_mapping(g, OPENAXE_MIDI_CC, 0, 1, OPENAXE_MIDI_ACTION_SLOT, 0, 0);
  CHECK(added == 1);
  CHECK(openaxe_midi_mapping_count(g) == 1);

  OpenAxeMidiActionKind out_kind;
  int out_slot, out_scene;
  OpenAxeMidiMessageType out_type;
  int out_ch, out_num;
  int r0 = openaxe_midi_handle_message(g, cc_on, 3, 0, &out_kind, &out_slot, &out_scene, &out_type, &out_ch, &out_num);
  CHECK(r0 == 1); // dispatched
  CHECK(out_kind == OPENAXE_MIDI_ACTION_SLOT && out_slot == 0);
  int r1 = openaxe_midi_handle_message(g, cc_on, 3, 42, &out_kind, &out_slot, &out_scene, &out_type, &out_ch, &out_num);
  CHECK(r1 == 1); // same, sample_offset 42 still dispatches (offset is accepted, currently dispatched immediately)

  int r2 = openaxe_midi_handle_message(g, cc_off, 3, 10, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr);
  CHECK(r2 == 0);

  int r3 = openaxe_midi_handle_message(g, note_on, 3, 5, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr);
  CHECK(r3 == 0);

  // Learn mode: arm for scene 3, then feed CC 7
  CHECK(openaxe_midi_arm_learn(g, OPENAXE_MIDI_ACTION_SCENE, 0, 3) == 1);
  CHECK(openaxe_midi_is_learning(g) == 1);
  const uint8_t cc_learn[3] = {0xB0, 7, 127};
  int r_learn = openaxe_midi_handle_message(g, cc_learn, 3, 0, &out_kind, &out_slot, &out_scene, &out_type, &out_ch, &out_num);
  CHECK(r_learn == 2); // learn completed
  CHECK(openaxe_midi_is_learning(g) == 0);
  CHECK(openaxe_midi_mapping_count(g) == 2); // CC 7 -> scene 3 added

  std::printf("  MIDI bus forwarding (CC, note, learn, offset): ok\n");
  openaxe_graph_destroy(g);
}

void TestMidiBindingsSurviveState() {
  OpenAxeGraph* g = openaxe_graph_create();
  const int32_t blk = openaxe_add_block(g, OPENAXE_BLOCK_MIXER, 0, 0);
  (void)blk;
  CHECK(openaxe_midi_add_mapping(g, OPENAXE_MIDI_CC, 1, 10, OPENAXE_MIDI_ACTION_SLOT, 2, 0) == 1);
  int32_t needed = openaxe_serialize_state_ex(g, 1, nullptr, 0);
  CHECK(needed > 0);
  std::string s;
  s.resize(static_cast<size_t>(needed - 1));
  int32_t written = openaxe_serialize_state_ex(g, 1, s.data(), needed);
  (void)written;
  CHECK(s.find("\"midiMappings\"") != std::string::npos);
  OpenAxeGraph* g2 = openaxe_graph_create();
  int r = openaxe_load_state(g2, s.c_str());
  CHECK(r == OPENAXE_LOAD_STATE_OK);
  // single reset as plugin_state::Restore does — not required for midi count, but mirrors real restore
  openaxe_reset(g2, 48000.0, 128);
  CHECK(openaxe_midi_mapping_count(g2) == 1);
  OpenAxeMidiMessageType out_type;
  int out_ch, out_num;
  OpenAxeMidiActionKind out_kind;
  int out_slot, out_scene;
  CHECK(openaxe_midi_get_mapping(g2, 0, &out_type, &out_ch, &out_num, &out_kind, &out_slot, &out_scene) == 1);
  CHECK(out_type == OPENAXE_MIDI_CC && out_ch == 1 && out_num == 10);
  CHECK(out_kind == OPENAXE_MIDI_ACTION_SLOT && out_slot == 2);
  openaxe_graph_destroy(g);
  openaxe_graph_destroy(g2);
  std::printf("  MIDI bindings survive state round-trip: ok\n");
}

void TestMidiPortedTestsParity() {
  OpenAxeGraph* g = openaxe_graph_create();
  CHECK(openaxe_midi_add_mapping(g, OPENAXE_MIDI_PC, 0, 5, OPENAXE_MIDI_ACTION_NEXT_SCENE, 0, 0) == 1);
  const uint8_t pc[2] = {0xC0, 5};
  int r = openaxe_midi_handle_message(g, pc, 2, 0, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr);
  CHECK(r == 1);
  openaxe_graph_destroy(g);
  std::printf("  MIDI ported tests parity (PC): ok\n");
}

} // namespace

// The synth note path (#593) as OpenAxePlugin drives it: ProcessMidiMsg
// forwards each host event with its mOffset (relative to the HOST block),
// then ProcessBlock may split that block into several openaxe_process calls
// of at most max_block_size frames. Core must carry an offset past the first
// call into the next one, so a note lands at the same host frame either way.
// A transport stop edge calls openaxe_synth_block_all_notes_off.
struct SynthHost {
  static constexpr int kChunk = 256;  // the plugin's max_block_size
  OpenAxeGraph* g = openaxe_graph_create();
  int32_t synth = -1;
  std::vector<float> in = std::vector<float>(kChunk, 0.0f);
  std::vector<float> out_l = std::vector<float>(kChunk, 0.0f), out_r = out_l;

  SynthHost() {
    synth = openaxe_add_block(g, OPENAXE_BLOCK_SYNTH, 0, 0);
    openaxe_connect(g, OPENAXE_IN_RAIL, 0, synth, 0);
    openaxe_connect(g, synth, 0, OPENAXE_OUT_RAIL, 0);
    openaxe_reset(g, 48000.0, kChunk);
    openaxe_set_synth_block_config(g, synth, OPENAXE_SYNTH_SOURCE, 0);  // MIDI
    for (int32_t i = 0; i < openaxe_block_param_count(g, synth); ++i) {
      const char* symbol = nullptr;
      if (openaxe_block_param_info(g, synth, i, nullptr, &symbol, nullptr, nullptr, nullptr) &&
          std::string(symbol) == "a_decay") {
        openaxe_set_param(g, synth, i, 4.0f);  // fast release
      }
    }
  }
  ~SynthHost() { openaxe_graph_destroy(g); }

  // ProcessMidiMsg's synth forwarding, byte count included.
  void MidiMsg(uint8_t status, uint8_t d1, uint8_t d2, int offset) {
    const uint8_t data[3] = {status, d1, d2};
    int size = 3;
    if ((status & 0xF0) == 0xC0) size = 2;
    if (status >= 0xF0) size = 1;
    else if ((status & 0xF0) == 0xD0) size = 2;
    openaxe_synth_block_midi(g, data, size, offset);
  }
  // One host block of `frames`, split like ProcessBlock; returns the host
  // frame of the first audible sample, or -1.
  int HostBlock(int frames) {
    int first = -1;
    for (int pos = 0; pos < frames; pos += kChunk) {
      const int n = std::min(kChunk, frames - pos);
      const float* ins[1] = {in.data()};
      float* outs[2] = {out_l.data(), out_r.data()};
      openaxe_process(g, ins, 1, outs, 2, n);
      for (int i = 0; i < n && first < 0; ++i)
        if (std::fabs(out_l[static_cast<size_t>(i)]) > 1e-6f) first = pos + i;
    }
    return first;
  }
  float LastPeak() const {
    float peak = 0.0f;
    for (float v : out_l) peak = std::max(peak, std::fabs(v));
    return peak;
  }
};

void TestSynthNotePath() {
  const int latency = [] {
    SynthHost h;
    return openaxe_get_block_latency(h.g, h.synth);
  }();
  // A note in the first chunk of a split host block.
  {
    SynthHost h;
    h.HostBlock(512);
    h.MidiMsg(0x90, 57, 100, 100);
    const int at = h.HostBlock(512);
    CHECK(at >= 100 && at <= 100 + latency + 4);
  }
  // A note in the SECOND chunk: its mOffset is past the first core call.
  {
    SynthHost h;
    h.HostBlock(512);
    h.MidiMsg(0x90, 57, 100, 300);
    const int at = h.HostBlock(512);
    CHECK(at >= 300 && at <= 300 + latency + 4);
  }
  // Transport stop (the plugin's edge detector) releases a held note.
  {
    SynthHost h;
    h.MidiMsg(0x90, 57, 100, 0);
    for (int b = 0; b < 8; ++b) h.HostBlock(512);
    CHECK(h.LastPeak() > 1e-3f);
    openaxe_synth_block_all_notes_off(h.g);
    for (int b = 0; b < 20; ++b) h.HostBlock(512);
    CHECK(h.LastPeak() < 1e-4f);
  }
  // Channel pressure goes through with its single data byte.
  {
    SynthHost h;
    h.MidiMsg(0xD0, 90, 0, 0);
    h.MidiMsg(0x90, 57, 100, 0);
    for (int b = 0; b < 4; ++b) h.HostBlock(512);
    CHECK(h.LastPeak() > 1e-3f);
    CHECK(openaxe_synth_block_midi_dropped(h.g) == 0);
  }
  std::printf("  synth note path (split host blocks, transport stop, pressure): ok\n");
}

int main() {
  TestSynthNotePath();
  TestMidiBusForwarding();
  TestMidiBindingsSurviveState();
  TestMidiPortedTestsParity();
  std::printf("  Config PLUG_DOES_MIDI_IN=1: documented (see config.h)\n");
  if (g_failures > 0) {
    std::fprintf(stderr, "%d failure(s)\n", g_failures);
    return 1;
  }
  std::printf("midi_test: all checks passed\n");
  return 0;
}
