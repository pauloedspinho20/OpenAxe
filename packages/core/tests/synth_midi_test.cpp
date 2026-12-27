// MIDI into synth blocks (issue #593): the byte parser and lock-free queue,
// and the engine path - sample-accurate placement, offsets carried across
// calls, channel filtering, all-notes-off (CC123, panic, bypass), overflow.

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

#include "openaxe/api.h"
#include "openaxe/engine.h"
#include "openaxe/dsp/synth_midi_queue.h"
#include "openaxe/generated/enabled_blocks.h"
#include "test_harness.h"

namespace {

using openaxe::dsp::SynthMidiQueue;

constexpr double kFs = 48000.0;
constexpr int kBlock = 256;

std::vector<SynthMidiQueue::Event> DrainAll(SynthMidiQueue& q) {
  std::vector<SynthMidiQueue::Event> out(SynthMidiQueue::kCapacity);
  out.resize(static_cast<size_t>(q.Drain(out.data(), static_cast<int>(out.size()))));
  return out;
}

void TestParser() {
  SynthMidiQueue q;
  // Running status: two notes after one status byte, then a velocity-0 off.
  const uint8_t notes[] = {0x90, 60, 100, 62, 90, 60, 0};
  q.Push(notes, sizeof(notes), 7);
  auto ev = DrainAll(q);
  OPENAXE_EXPECT(ev.size() == 3);
  OPENAXE_EXPECT(ev[0].status == 0x90 && ev[0].data1 == 60 && ev[0].data2 == 100 && ev[0].offset == 7);
  OPENAXE_EXPECT(ev[1].data1 == 62 && ev[1].data2 == 90);
  OPENAXE_EXPECT(ev[2].data1 == 60 && ev[2].data2 == 0);

  // One-data-byte messages (channel pressure), with running status.
  const uint8_t pressure[] = {0xD3, 40, 50};
  q.Push(pressure, sizeof(pressure), 0);
  ev = DrainAll(q);
  OPENAXE_EXPECT(ev.size() == 2 && ev[0].status == 0xD3 && ev[1].data1 == 50);

  // SysEx is skipped, a realtime stop inside it still counts, clock is
  // ignored, and running status does not survive SysEx.
  const uint8_t sysex[] = {0xF0, 1, 2, 0xFC, 3, 0xF8, 0xF7, 64, 64};
  q.Push(sysex, sizeof(sysex), 3);
  ev = DrainAll(q);
  OPENAXE_EXPECT(ev.size() == 1 && ev[0].status == 0xFC && ev[0].offset == 3);

  // A message split across calls, with a clock byte in the middle.
  const uint8_t part1[] = {0xE1, 0x00};
  const uint8_t part2[] = {0xF8, 0x40};
  q.Push(part1, sizeof(part1), 0);
  OPENAXE_EXPECT(DrainAll(q).empty());
  q.Push(part2, sizeof(part2), 0);
  ev = DrainAll(q);
  OPENAXE_EXPECT(ev.size() == 1 && ev[0].status == 0xE1 && ev[0].data1 == 0 && ev[0].data2 == 0x40);

  // Orphan data bytes (no status yet) and negative offsets.
  SynthMidiQueue fresh;
  const uint8_t orphan[] = {60, 100, 0xB0, 123, 0};
  fresh.Push(orphan, sizeof(orphan), -50);
  ev = DrainAll(fresh);
  OPENAXE_EXPECT(ev.size() == 1 && ev[0].status == 0xB0 && ev[0].data1 == 123 && ev[0].offset == 0);
}

void TestOverflowDropsOldest() {
  SynthMidiQueue q;
  const int total = SynthMidiQueue::kCapacity + 476;
  for (int i = 0; i < total; ++i) q.PushEvent({i, 0x90, static_cast<uint8_t>(i & 0x7F), 1});
  const auto ev = DrainAll(q);
  OPENAXE_EXPECT(static_cast<int>(ev.size()) == SynthMidiQueue::kCapacity);
  OPENAXE_EXPECT(ev.front().offset == 476);  // the oldest went
  OPENAXE_EXPECT(ev.back().offset == total - 1);
  OPENAXE_EXPECT(q.Dropped() == 476);
  // Drained partially, the rest stays queued.
  for (int i = 0; i < 10; ++i) q.PushEvent({i, 0x80, 0, 0});
  SynthMidiQueue::Event few[4];
  OPENAXE_EXPECT(q.Drain(few, 4) == 4 && few[3].offset == 3);
  OPENAXE_EXPECT(DrainAll(q).size() == 6);
}

// A rig of IN -> synth -> OUT, the synth on MIDI only with a fast amp decay.
struct Rig {
  OpenAxeGraph* graph = openaxe_graph_create();
  int32_t synth = -1;
  std::vector<float> in = std::vector<float>(kBlock, 0.0f);
  std::vector<float> out_l = std::vector<float>(kBlock, 0.0f);
  std::vector<float> out_r = std::vector<float>(kBlock, 0.0f);

  Rig() {
    synth = openaxe_add_block(graph, OPENAXE_BLOCK_SYNTH, 0, 0);
    openaxe_connect(graph, OPENAXE_IN_RAIL, 0, synth, 0);
    openaxe_connect(graph, synth, 0, OPENAXE_OUT_RAIL, 0);
    openaxe_reset(graph, kFs, kBlock);
    openaxe_set_synth_block_config(graph, synth, OPENAXE_SYNTH_SOURCE, 0);  // MIDI
    SetParam("a_decay", 4.0f);
    SetParam("a_attack", 1.0f);
  }
  ~Rig() { openaxe_graph_destroy(graph); }

  void SetParam(const char* wanted, float value) {
    for (int32_t i = 0; i < openaxe_block_param_count(graph, synth); ++i) {
      const char* symbol = nullptr;
      if (openaxe_block_param_info(graph, synth, i, nullptr, &symbol, nullptr, nullptr, nullptr) &&
          std::strcmp(symbol, wanted) == 0) {
        openaxe_set_param(graph, synth, i, value);
      }
    }
  }
  void Midi(std::initializer_list<uint8_t> bytes, int offset) {
    std::vector<uint8_t> data(bytes);
    openaxe_synth_block_midi(graph, data.data(), static_cast<int32_t>(data.size()), offset);
  }
  // One block; returns the index of the first audible sample, or -1.
  int Process() {
    const float* ins[1] = {in.data()};
    float* outs[2] = {out_l.data(), out_r.data()};
    openaxe_process(graph, ins, 1, outs, 2, kBlock);
    for (int i = 0; i < kBlock; ++i)
      if (std::fabs(out_l[static_cast<size_t>(i)]) > 1e-6f) return i;
    return -1;
  }
  double Rms() const {
    double s = 0.0;
    for (float v : out_l) s += static_cast<double>(v) * v;
    return std::sqrt(s / kBlock);
  }
  // Runs `blocks` blocks and returns the last one's RMS.
  double Run(int blocks) {
    for (int b = 0; b < blocks; ++b) Process();
    return Rms();
  }
};

void TestSampleAccurate() {
  Rig rig;
  rig.Process();
  OPENAXE_EXPECT(rig.Process() == -1);  // silent before any note
  rig.Midi({0x90, 57, 100}, 100);
  const int latency = openaxe_get_block_latency(rig.graph, rig.synth);
  const int onset = rig.Process();
  OPENAXE_EXPECT(onset >= 100 && onset <= 100 + latency + 4);

  // An offset past this call's length lands in the next call.
  Rig later;
  later.Process();
  later.Midi({0x90, 57, 100}, kBlock + 44);
  OPENAXE_EXPECT(later.Process() == -1);
  const int next = later.Process();
  OPENAXE_EXPECT(next >= 44 && next <= 44 + latency + 4);
}

void TestChannelFilter() {
  Rig rig;
  openaxe_set_synth_block_config(rig.graph, rig.synth, OPENAXE_SYNTH_MIDI_CHANNEL, 2);
  rig.Midi({0x90, 57, 100}, 0);  // channel 1
  OPENAXE_EXPECT(rig.Run(4) < 1e-6);
  rig.Midi({0x91, 57, 100}, 0);  // channel 2
  OPENAXE_EXPECT(rig.Run(4) > 1e-3);
  // Pitch-only source ignores MIDI entirely.
  Rig pitch;
  openaxe_set_synth_block_config(pitch.graph, pitch.synth, OPENAXE_SYNTH_SOURCE, 1);
  pitch.Midi({0x90, 57, 100}, 0);
  OPENAXE_EXPECT(pitch.Run(4) < 1e-6);
}

void TestAllNotesOff() {
  // CC123 on the note's channel.
  Rig cc;
  cc.Midi({0x90, 57, 100, 60, 100}, 0);
  OPENAXE_EXPECT(cc.Run(8) > 1e-3);
  cc.Midi({0xB0, 123, 0}, 0);
  OPENAXE_EXPECT(cc.Run(20) < 1e-4);

  // Panic from the ABI (transport stop in the plugin).
  Rig panic;
  panic.Midi({0x90, 57, 100}, 0);
  OPENAXE_EXPECT(panic.Run(8) > 1e-3);
  openaxe_synth_block_all_notes_off(panic.graph);
  OPENAXE_EXPECT(panic.Run(20) < 1e-4);

  // Bypass releases held notes: no note comes back with the block.
  Rig bypass;
  bypass.Midi({0x90, 57, 100}, 0);
  OPENAXE_EXPECT(bypass.Run(8) > 1e-3);
  openaxe_set_bypass(bypass.graph, bypass.synth, 1);
  bypass.Run(2);
  openaxe_set_bypass(bypass.graph, bypass.synth, 0);
  OPENAXE_EXPECT(bypass.Run(20) < 1e-4);

  // A note-off releases (velocity-0 note-on form).
  Rig off;
  off.Midi({0x90, 57, 100}, 0);
  OPENAXE_EXPECT(off.Run(8) > 1e-3);
  off.Midi({0x90, 57, 0}, 0);
  OPENAXE_EXPECT(off.Run(20) < 1e-4);
}

void TestOverflowNeverBlocks() {
  Rig rig;
  // Far more than the queue holds, between two process calls.
  for (int i = 0; i < 5000; ++i) rig.Midi({0xB0, 1, static_cast<uint8_t>(i & 0x7F)}, 0);
  rig.Process();
  OPENAXE_EXPECT(openaxe_synth_block_midi_dropped(rig.graph) >= 5000 - SynthMidiQueue::kCapacity);
  // Still playing normally afterwards.
  rig.Midi({0x90, 57, 100}, 0);
  OPENAXE_EXPECT(rig.Run(4) > 1e-3);
}

}  // namespace

int main() {
  openaxe::engine::AudioEngine::blocks_dc = false;
  TestParser();
  TestOverflowDropsOldest();
  if (openaxe::blocks::IsCompiled(openaxe::graph::BlockKind::kSynth)) {
    TestSampleAccurate();
    TestChannelFilter();
    TestAllNotesOff();
    TestOverflowNeverBlocks();
  }
  if (openaxe::test::g_failures == 0) std::printf("synth_midi_test: all passed\n");
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
