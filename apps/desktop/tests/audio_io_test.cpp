#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <thread>
#include <vector>

#include "audio.h"
#include "openaxe/api.h"
#include "openaxe/engine.h"

// The audio callback test is deterministic - it calls RtProcessCallback with
// fake buffers, no hardware needed. The open/start/stop test only runs when
// the host has an audio device (CI runners often don't), and skips otherwise.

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

// Build a passthrough rig: IN rail -> Mixer -> OUT rail. The mixer is a
// monostate block (no DSP), so its output equals its input exactly.
OpenAxeGraph* MakePassthroughGraph(double sample_rate, int block_size) {
  OpenAxeGraph* graph = openaxe_graph_create();
  const int32_t mixer = openaxe_add_block(graph, OPENAXE_BLOCK_MIXER, 0, 0);
  openaxe_connect(graph, OPENAXE_IN_RAIL, 0, mixer, 0);
  openaxe_connect(graph, mixer, 0, OPENAXE_OUT_RAIL, 0);
  openaxe_reset(graph, sample_rate, block_size);
  return graph;
}

// Default callback frame count for TestCallbackInputChannelRouting's run_mode
// helper. It must live at namespace scope: a default argument may not reference
// a function-local variable (GCC rejects it; Clang happens to fold the
// constexpr), so the local kFrames the test body uses for its arrays cannot be
// named there.
constexpr int kDefaultRoutingFrames = 64;

void TestCallbackPassthrough() {
  constexpr double kRate = 48000.0;
  constexpr int kFrames = 64;
  constexpr int kBlock = 512;

  OpenAxeGraph* graph = MakePassthroughGraph(kRate, kBlock);
  openaxe_desktop::RtCallbackState state;
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);
  // Untouched stereo passthrough (the non-default routing mode).
  state.input_channel_mode.store(static_cast<int>(openaxe_desktop::InputChannelMode::kStereo),
                                 std::memory_order_relaxed);

  float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
  for (int i = 0; i < kFrames; ++i) {
    in0[i] = static_cast<float>(i) * 0.001f;
    in1[i] = -static_cast<float>(i) * 0.001f;
    out0[i] = 0.0f;
    out1[i] = 0.0f;
  }
  float* in[2] = {in0, in1};
  float* out[2] = {out0, out1};

  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);

  CHECK(state.callbacks.load() == 1);
  CHECK(state.frames_processed.load() == static_cast<unsigned int>(kFrames));
  for (int i = 0; i < kFrames; ++i) {
    CHECK(out0[i] == in0[i]);
    CHECK(out1[i] == in1[i]);
  }

  openaxe_graph_destroy(graph);
}

// The tuner can follow IN 2..4: its tap then carries that rail input while the
// input meter's tap stays on the primary input.
void TestTunerTapFollowsRailInput() {
  constexpr int kFrames = 64;
  constexpr int kBlock = 512;
  OpenAxeGraph* graph = MakePassthroughGraph(48000.0, kBlock);
  openaxe_set_rail_input_config(graph, 1, 3, 0.5f, 0);  // IN 2 = Ch 3 at half trim
  openaxe_desktop::RtCallbackState state;
  constexpr auto kCap = openaxe_desktop::RtCallbackState::kTapCapacity;
  for (auto& ch : state.tap_in) ch.assign(kCap, 0.0f);
  for (auto& ch : state.tap_out) ch.assign(kCap, 0.0f);
  for (auto& ch : state.tap_tuner) ch.assign(kCap, 0.0f);
  for (auto& ch : state.tuner_scratch) ch.assign(kBlock, 0.0f);
  for (auto& ch : state.in_scratch) ch.assign(kBlock, 0.0f);
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);
  state.input_channels = 4;

  float in_data[4][kFrames], out0[kFrames], out1[kFrames];
  for (int c = 0; c < 4; ++c) {
    for (float& v : in_data[c]) v = 0.1f * static_cast<float>(c + 1);
  }
  float* in[4] = {in_data[0], in_data[1], in_data[2], in_data[3]};
  float* out[2] = {out0, out1};

  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  CHECK(std::fabs(openaxe_desktop::ReadTunerTap(state, kFrames).l[kFrames - 1] - 0.1f) < 1e-6f);

  state.tuner_port.store(1, std::memory_order_relaxed);
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  CHECK(std::fabs(openaxe_desktop::ReadTunerTap(state, kFrames).l[kFrames - 1] - 0.15f) < 1e-6f);
  CHECK(std::fabs(openaxe_desktop::ReadTap(state, true, kFrames).l[kFrames - 1] - 0.1f) < 1e-6f);
  openaxe_graph_destroy(graph);
}

// Rendered tabs and backing tracks share one player; the load's bus decides
// which mixer channel it plays on.
void TestPlayerBusFollowsLoadedTrack() {
  constexpr int kFrames = 512;
  OpenAxeGraph* graph = MakePassthroughGraph(48000.0, kFrames);
  openaxe_desktop::RtCallbackState state;
  for (auto* bufs : {&state.met_scratch, &state.plr_scratch, &state.tab_scratch}) {
    for (auto& ch : *bufs) ch.assign(kFrames, 0.0f);
  }
  for (auto* bufs : {&state.rig_port_l, &state.rig_port_r, &state.mix_out_l, &state.mix_out_r}) {
    for (auto& ch : *bufs) ch.assign(kFrames, 0.0f);
  }
  state.graph = graph;
  state.player = openaxe_player_create();
  state.global_mixer = openaxe_global_mixer_create();
  openaxe_player_reset(state.player, 48000.0, kFrames);
  openaxe_global_mixer_reset(state.global_mixer, 48000.0);
  const std::vector<float> pcm(48000, 0.5f);
  openaxe_player_load_begin(state.player, 48000, 1, 48000.0);
  openaxe_player_load_write(state.player, 0, pcm.data(), 48000);
  openaxe_player_load_end(state.player);
  openaxe_player_play(state.player);
  state.graph_ready.store(true, std::memory_order_release);

  std::vector<float> silence(kFrames, 0.0f), out_l(kFrames), out_r(kFrames);
  float* in[2] = {silence.data(), silence.data()};
  float* out[2] = {out_l.data(), out_r.data()};
  constexpr int kPlayer = 2, kTabs = 3;

  state.player_on_tabs.store(true);
  for (int i = 0; i < 8; ++i) openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  CHECK(openaxe_global_mixer_get_channel_meter(state.global_mixer, kTabs, 0) > 0.1f);
  CHECK(openaxe_global_mixer_get_channel_meter(state.global_mixer, kPlayer, 0) < 1e-4f);

  openaxe_global_mixer_reset(state.global_mixer, 48000.0);
  state.player_on_tabs.store(false);
  for (int i = 0; i < 8; ++i) openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  CHECK(openaxe_global_mixer_get_channel_meter(state.global_mixer, kPlayer, 0) > 0.1f);

  openaxe_player_destroy(state.player);
  openaxe_global_mixer_destroy(state.global_mixer);
  openaxe_graph_destroy(graph);
}

// Issue #115: the input TRIM scales the signal before the graph AND before the
// monitor tap, so the input meter/tuner read post-trim exactly as they do on
// the web path (where they hang off the input GainNode's output).
void TestCallbackAppliesInputGain() {
  constexpr double kRate = 48000.0;
  constexpr int kFrames = 64;
  constexpr int kBlock = 512;
  constexpr float kGain = 0.5f;

  OpenAxeGraph* graph = MakePassthroughGraph(kRate, kBlock);
  openaxe_desktop::RtCallbackState state;
  for (auto& ch : state.tap_in) ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
  for (auto& ch : state.tap_out) ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
  for (auto& ch : state.in_scratch) ch.assign(kBlock, 0.0f);
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);
  state.input_gain.store(kGain, std::memory_order_relaxed);
  // Per-channel expectations below need the untouched stereo passthrough.
  state.input_channel_mode.store(static_cast<int>(openaxe_desktop::InputChannelMode::kStereo),
                                 std::memory_order_relaxed);

  float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
  for (int i = 0; i < kFrames; ++i) {
    in0[i] = 0.5f;
    in1[i] = -0.25f;
    out0[i] = out1[i] = 0.0f;
  }
  float* in[2] = {in0, in1};
  float* out[2] = {out0, out1};

  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);

  for (int i = 0; i < kFrames; ++i) {
    CHECK(out0[i] == 0.5f * kGain);
    CHECK(out1[i] == -0.25f * kGain);
    // The backend's own input buffers must never be written to - only the
    // scratch copy is scaled.
    CHECK(in0[i] == 0.5f);
    CHECK(in1[i] == -0.25f);
  }

  const openaxe_desktop::TapFrame tap = openaxe_desktop::ReadTap(state, /*input=*/true, kFrames);
  CHECK(tap.frames == static_cast<unsigned int>(kFrames));
  for (unsigned int i = 0; i < tap.frames; ++i) {
    CHECK(tap.l[i] == 0.5f * kGain);
    CHECK(tap.r[i] == -0.25f * kGain);
  }

  openaxe_graph_destroy(graph);
}

// Unity gain must not route through the scratch buffers at all, and an
// unsized scratch (a block bigger than SetGraph armed for) must fall back to
// the untrimmed signal rather than allocate on the audio thread.
void TestCallbackInputGainEdgeCases() {
  constexpr double kRate = 48000.0;
  constexpr int kFrames = 64;
  constexpr int kBlock = 512;

  OpenAxeGraph* graph = MakePassthroughGraph(kRate, kBlock);
  openaxe_desktop::RtCallbackState state;
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);

  float in0[kFrames], out0[kFrames];
  for (int i = 0; i < kFrames; ++i) {
    in0[i] = 0.5f;
    out0[i] = 0.0f;
  }
  float* in[1] = {in0};
  float* out[1] = {out0};
  state.input_channels = 1;
  state.output_channels = 1;

  // Unity: scratch is empty, but unity never needs it.
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  for (int i = 0; i < kFrames; ++i) CHECK(out0[i] == 0.5f);

  // Non-unity with a scratch too small for this block: untrimmed, not crashed.
  state.input_gain.store(0.25f, std::memory_order_relaxed);
  for (auto& ch : state.in_scratch) ch.assign(kFrames / 2, 0.0f);
  for (int i = 0; i < kFrames; ++i) out0[i] = 0.0f;
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  for (int i = 0; i < kFrames; ++i) CHECK(out0[i] == 0.5f);

  openaxe_graph_destroy(graph);
}

void TestCallbackSilenceWhenNoGraph() {
  constexpr int kFrames = 32;
  openaxe_desktop::RtCallbackState state;  // graph_ready defaults to false

  float out0[kFrames], out1[kFrames];
  for (int i = 0; i < kFrames; ++i) out0[i] = out1[i] = 1.0f;
  float* out[2] = {out0, out1};

  openaxe_desktop::RtProcessCallback(out, nullptr, kFrames, &state);

  for (int i = 0; i < kFrames; ++i) {
    CHECK(out0[i] == 0.0f);
    CHECK(out1[i] == 0.0f);
  }
}

// Issue #43: hammer the tap's writer (CaptureTap, via RtProcessCallback) and
// its seqlock reader (ReadTap) concurrently for a bounded time. The writer
// must never block (no locks anywhere in its path) and the reader must never
// observe a torn snapshot.
//
// The writer plays one endless ramp on the left channel and twice it on the
// right (a passthrough graph carries that straight to the output tap too). In
// any consistent snapshot each sample is therefore one more than the last, and
// `r[i] == 2 * l[i]`. A read that mixes two writes, or pairs the samples of one
// with the write position of another, breaks the ramp.
void TestTapConcurrentReadWrite() {
  constexpr double kRate = 48000.0;
  constexpr int kFrames = 128;
  constexpr int kBlock = 512;
  constexpr unsigned int kRamp = 1u << 16;  // exact in a float, longer than the ring

  OpenAxeGraph* graph = MakePassthroughGraph(kRate, kBlock);
  openaxe_desktop::RtCallbackState state;
  for (auto& ch : state.tap_in) ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
  for (auto& ch : state.tap_out) ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);
  // The r == 2*l tap invariant below needs the untouched stereo passthrough.
  state.input_channel_mode.store(static_cast<int>(openaxe_desktop::InputChannelMode::kStereo),
                                 std::memory_order_relaxed);

  std::atomic<bool> stop{false};
  std::atomic<bool> reader_failed{false};
  std::atomic<unsigned int> reads_done{0};
  std::atomic<unsigned int> callbacks_done{0};

  std::thread writer([&] {
    float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
    float* in[2] = {in0, in1};
    float* out[2] = {out0, out1};
    unsigned int next = 0;
    while (!stop.load(std::memory_order_relaxed)) {
      for (int i = 0; i < kFrames; ++i) {
        const float value = static_cast<float>(next++ % kRamp);
        in0[i] = value;
        in1[i] = value * 2.0f;
      }
      openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
      callbacks_done.fetch_add(1, std::memory_order_relaxed);
    }
  });

  std::thread reader([&] {
    while (!stop.load(std::memory_order_relaxed)) {
      for (const bool input : {true, false}) {
        const openaxe_desktop::TapFrame tap = openaxe_desktop::ReadTap(state, input, kFrames * 4);
        for (unsigned int i = 0; i < tap.frames; ++i) {
          const bool follows =
              i == 0 ||
              static_cast<unsigned int>(tap.l[i]) == (static_cast<unsigned int>(tap.l[i - 1]) + 1) % kRamp;
          if (!follows || tap.r[i] != tap.l[i] * 2.0f) {
            reader_failed.store(true, std::memory_order_relaxed);
          }
        }
      }
      reads_done.fetch_add(1, std::memory_order_relaxed);
    }
  });

  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  stop.store(true, std::memory_order_relaxed);
  writer.join();
  reader.join();

  CHECK(!reader_failed.load());
  CHECK(callbacks_done.load() > 0);
  CHECK(reads_done.load() > 0);
  std::printf("  TestTapConcurrentReadWrite: %u callbacks, %u reads, no torn read\n",
              callbacks_done.load(), reads_done.load());

  openaxe_graph_destroy(graph);
}

// A second process touching the same shared audio device (e.g. a browser tab
// also open on the built-in mic/speakers) can force the OS to reconfigure the
// device mid-stream. Once AudioIO's device error callback observes that (see
// AudioIO::HandleStreamError), RtProcessCallback must stop touching
// input_channels/output_channels against buffers whose real shape may have
// just changed - checked here without needing real hardware, since the
// callback takes RtCallbackState directly.
void TestCallbackHoldsSilenceOnStreamError() {
  constexpr double kRate = 48000.0;
  constexpr int kFrames = 32;
  constexpr int kBlock = 512;

  OpenAxeGraph* graph = MakePassthroughGraph(kRate, kBlock);
  openaxe_desktop::RtCallbackState state;
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);
  state.stream_error.store(true, std::memory_order_release);

  // Sentinel values the callback must never touch - not zeroed (that would
  // still mean it read/wrote the buffer, just not through openaxe_process)
  // and not passed through either.
  float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
  for (int i = 0; i < kFrames; ++i) {
    in0[i] = 1.0f;
    in1[i] = 1.0f;
    out0[i] = -1.0f;
    out1[i] = -1.0f;
  }
  float* in[2] = {in0, in1};
  float* out[2] = {out0, out1};

  const unsigned int callbacks_before = state.callbacks.load();
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);

  // Still counted as a callback (diagnostics keep working)...
  CHECK(state.callbacks.load() == callbacks_before + 1);
  // ...but the output buffer is untouched - proof openaxe_process was
  // never called with it, and nothing else wrote to it either.
  for (int i = 0; i < kFrames; ++i) {
    CHECK(out0[i] == -1.0f);
    CHECK(out1[i] == -1.0f);
  }

  openaxe_graph_destroy(graph);
}

// A fresh AudioIO (or one that just reopened successfully) must report no
// pending stream error - otherwise the JS layer's poll would immediately
// treat a perfectly healthy stream as broken.
void TestTakeStreamErrorDefaultsToNoError() {
  openaxe_desktop::AudioIO io;
  std::string message;
  CHECK(!io.TakeStreamError(&message));
  CHECK(message.empty());
}

void TestDeviceEnumeration() {
  openaxe_desktop::AudioIO io;
  std::vector<openaxe_desktop::AudioDeviceInfo> devices = io.ListDevices();
  // Hosts without audio hardware (e.g. CI) legitimately return an empty
  // list; only assert the call itself never throws.
  std::printf("  AudioIO::ListDevices: %zu device(s)\n", devices.size());
  for (size_t i = 0; i < devices.size(); ++i) {
    const auto& d = devices[i];
    std::printf("    [%zu] name='%s' id=%u default=%d in=%d out=%d inCh=%d outCh=%d api=%s\n",
                i, d.name.c_str(), d.id, d.is_default ? 1 : 0, d.is_input ? 1 : 0,
                d.is_output ? 1 : 0, d.input_channels, d.output_channels, d.api.c_str());
  }
}

// Opens a real duplex stream on a single device that offers 2 in / 2 out and
// verifies the real-time callback actually fires. Skips silently when the
// host has no such device.
//
// Open() rejects two independent physical devices outright (an unfixable
// acoustic feedback loop from mic straight into open speakers - see Open()'s
// comment) - so this deliberately looks for one device that can serve both
// directions, rather than picking the best input and the best output
// independently. This test previously reproduced a RtAudio CoreAudio-backend
// crash (garbage input pointer on the very first callback(s) during its
// internal duplex bridging) on this exact single-device setup - it's now the
// regression test for the swap to miniaudio's own from-scratch CoreAudio
// backend.
void TestOpenStartStop() {
  openaxe_desktop::AudioIO io;
  const std::vector<openaxe_desktop::AudioDeviceInfo> devices = io.ListDevices();
  if (devices.empty()) {
    std::printf("  Skipping open/start/stop: no audio devices on this host\n");
    return;
  }

  unsigned int duplex_device = 0xFFFFFFFFu;
  for (const auto& d : devices) {
    if (d.input_channels >= 2 && d.output_channels >= 2) {
      duplex_device = d.id;
      if (d.is_default) break;  // prefer a default duplex device if one exists
    }
  }
  if (duplex_device == 0xFFFFFFFFu) {
    std::printf(
        "  Skipping open/start/stop: no single device offers 2-channel in+out on this host\n");
    return;
  }

  const bool opened = io.Open(duplex_device, duplex_device, 48000.0, 128);
  if (!opened) {
    std::printf("  Skipping open/start/stop: stream open failed (%s)\n", io.LastError().c_str());
    return;
  }
  CHECK(io.IsOpen());
  CHECK(io.BufferFrames() <= 256);

  OpenAxeGraph* graph = MakePassthroughGraph(io.SampleRate(), io.BufferFrames());
  io.SetGraph(graph, io.SampleRate(), io.BufferFrames());
  CHECK(io.Start());

  // Give the device a moment to run a few callbacks.
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  CHECK(io.CallbackCount() > 0);
  CHECK(io.FramesProcessed() >= io.CallbackCount());

  // A DI recording: stopped by hand, then one that reaches its limit.
  double rate = 0.0;
  CHECK(io.StartDIRecording("sum", 10.0));
  CHECK(!io.StartDIRecording("l", 10.0));
  std::this_thread::sleep_for(std::chrono::milliseconds(200));
  CHECK(io.GetDIRecordingStatus().active);
  const size_t recorded = io.StopDIRecording(&rate).size();
  CHECK(recorded > 0 && recorded < static_cast<size_t>(rate));
  CHECK(rate == io.SampleRate());
  CHECK(io.StopDIRecording(&rate).empty());
  CHECK(io.StartDIRecording("l", 0.05));
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  CHECK(!io.GetDIRecordingStatus().active);
  CHECK(io.StopDIRecording(&rate).size() == static_cast<size_t>(rate * 0.05));

  CHECK(io.Stop());
  CHECK(!io.StartDIRecording("l", 1.0));
  CHECK(!io.IsRunning());
  io.Close();
  CHECK(!io.IsOpen());

  openaxe_graph_destroy(graph);
}

// Two independent physical devices for input/output cause an acoustic
// feedback loop the app has no way to fix - Open() must refuse the pairing
// outright rather than let it happen.
void TestOpenAcceptsSplitDevices() {
  openaxe_desktop::AudioIO io;
  const std::vector<openaxe_desktop::AudioDeviceInfo> devices = io.ListDevices();
  if (devices.size() < 2) {
    std::printf("  Skipping split-device test: fewer than 2 devices on this host\n");
    return;
  }

  const unsigned int a = devices[0].id;
  const unsigned int b = devices[1].id;
  // Open() no longer refuses different input/output endpoints outright - it
  // lets miniaudio's duplex device bridge them (needed for interfaces like the
  // FM3 that CoreAudio exposes under separate input/output names). It may still
  // fail for genuine hardware reasons, but the old "must be the same audio
  // device" rejection is gone, so that specific error must never appear.
  io.Open(a, b, 48000.0, 128);
  const std::string err = io.LastError();
  CHECK(err.find("must be the same audio device") == std::string::npos);
  io.Close();
}

// The ioStore strings map to routing modes exactly like the web's
// buildChannelRouter and the VST3's InputChannelModeFromName. Unknown names
// degrade to stereo passthrough rather than silence.
void TestInputChannelModeFromName() {
  using openaxe_desktop::InputChannelMode;
  using openaxe_desktop::InputChannelModeFromName;
  CHECK(InputChannelModeFromName("l") == InputChannelMode::kLeft);
  CHECK(InputChannelModeFromName("r") == InputChannelMode::kRight);
  CHECK(InputChannelModeFromName("sum") == InputChannelMode::kSum);
  CHECK(InputChannelModeFromName("stereo") == InputChannelMode::kStereo);
  CHECK(InputChannelModeFromName("") == InputChannelMode::kStereo);
  CHECK(InputChannelModeFromName("bogus") == InputChannelMode::kStereo);
}

// Input channel routing: a guitar is one cable on a stereo pair, so the
// desktop reduces stereo live input to the selected mono source before the
// graph - the core then duplicates it to centered stereo out. kStereo keeps
// the untouched passthrough. The monitor tap mirrors the routed signal on
// both channels, so meters/tuner agree with what the rig processes.
void TestCallbackInputChannelRouting() {
  using openaxe_desktop::InputChannelMode;
  constexpr double kRate = 48000.0;
  constexpr int kFrames = 64;
  constexpr int kBlock = 512;

  auto run_mode = [&](InputChannelMode mode, int in_ch, float* in_bufs[2], float* out_bufs[2],
                      openaxe_desktop::TapFrame* tap, int frames = kDefaultRoutingFrames) {
    OpenAxeGraph* graph = MakePassthroughGraph(kRate, kBlock);
    openaxe_desktop::RtCallbackState state;
    for (auto& ch : state.tap_in)
      ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
    for (auto& ch : state.tap_out)
      ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
    for (auto& ch : state.in_scratch) ch.assign(kBlock, 0.0f);
    state.graph = graph;
    state.graph_ready.store(true, std::memory_order_release);
    state.input_channels = in_ch;
    state.output_channels = 2;
    state.input_channel_mode.store(static_cast<int>(mode), std::memory_order_relaxed);

    openaxe_desktop::RtProcessCallback(out_bufs, in_bufs, frames, &state);
    if (tap) *tap = openaxe_desktop::ReadTap(state, /*input=*/true, frames);

    openaxe_graph_destroy(graph);
  };

  // Default mode is Ch 1 (mirrors the web's inputChannel 'l'): stereo in
  // comes out dual-mono from channel 0 - the reported "mono in, mono out"
  // case now lands centered instead of left-only.
  {
    float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
    for (int i = 0; i < kFrames; ++i) {
      in0[i] = 0.5f;
      in1[i] = -0.25f;
      out0[i] = out1[i] = 0.0f;
    }
    float* in[2] = {in0, in1};
    float* out[2] = {out0, out1};
    openaxe_desktop::RtCallbackState fresh;  // assert the shipped default
    CHECK(fresh.input_channel_mode.load() == static_cast<int>(InputChannelMode::kLeft));
    openaxe_desktop::TapFrame tap;
    run_mode(InputChannelMode::kLeft, 2, in, out, &tap);
    for (int i = 0; i < kFrames; ++i) {
      CHECK(out0[i] == 0.5f);
      CHECK(out1[i] == 0.5f);
      CHECK(in0[i] == 0.5f);  // backend buffers never written, only scratch
      CHECK(in1[i] == -0.25f);
    }
    CHECK(tap.frames == static_cast<unsigned int>(kFrames));
    for (unsigned int i = 0; i < tap.frames; ++i) {
      CHECK(tap.l[i] == 0.5f);
      CHECK(tap.r[i] == 0.5f);
    }
  }

  // Ch 2 takes channel 1 as mono.
  {
    float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
    for (int i = 0; i < kFrames; ++i) {
      in0[i] = 0.5f;
      in1[i] = -0.25f;
      out0[i] = out1[i] = 0.0f;
    }
    float* in[2] = {in0, in1};
    float* out[2] = {out0, out1};
    run_mode(InputChannelMode::kRight, 2, in, out, nullptr);
    for (int i = 0; i < kFrames; ++i) {
      CHECK(out0[i] == -0.25f);
      CHECK(out1[i] == -0.25f);
    }
  }

  // Ch 1+2 averages (halved, matching the web down-mix and the plugin).
  {
    float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
    for (int i = 0; i < kFrames; ++i) {
      in0[i] = 0.5f;
      in1[i] = -0.25f;
      out0[i] = out1[i] = 0.0f;
    }
    float* in[2] = {in0, in1};
    float* out[2] = {out0, out1};
    run_mode(InputChannelMode::kSum, 2, in, out, nullptr);
    for (int i = 0; i < kFrames; ++i) {
      CHECK(out0[i] == 0.125f);
      CHECK(out1[i] == 0.125f);
    }
  }

  // Stereo keeps the untouched passthrough.
  {
    float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
    for (int i = 0; i < kFrames; ++i) {
      in0[i] = 0.5f;
      in1[i] = -0.25f;
      out0[i] = out1[i] = 0.0f;
    }
    float* in[2] = {in0, in1};
    float* out[2] = {out0, out1};
    run_mode(InputChannelMode::kStereo, 2, in, out, nullptr);
    for (int i = 0; i < kFrames; ++i) {
      CHECK(out0[i] == 0.5f);
      CHECK(out1[i] == -0.25f);
    }
  }

  // A genuinely mono source is already mono: routing is a no-op whatever the
  // mode, and the core duplicates it to both outputs.
  {
    float in0[kFrames], out0[kFrames], out1[kFrames];
    for (int i = 0; i < kFrames; ++i) {
      in0[i] = 0.5f;
      out0[i] = out1[i] = 0.0f;
    }
    float* in[2] = {in0, nullptr};
    float* out[2] = {out0, out1};
    run_mode(InputChannelMode::kRight, 1, in, out, nullptr);
    for (int i = 0; i < kFrames; ++i) {
      CHECK(out0[i] == 0.5f);
      CHECK(out1[i] == 0.5f);
    }
  }

  // Routing must still apply when the callback block exactly fills the
  // in_scratch capacity - the boundary the DataCallback chunk cap guarantees
  // (native periods larger than the requested block used to silently degrade
  // the routing/DI/TRIM guards to passthrough).
  {
    constexpr int kScratchFull = kBlock;  // in_scratch is sized kBlock above
    float in0[kScratchFull], in1[kScratchFull], out0[kScratchFull], out1[kScratchFull];
    for (int i = 0; i < kScratchFull; ++i) {
      in0[i] = 0.5f;
      in1[i] = -0.25f;
      out0[i] = out1[i] = 0.0f;
    }
    float* in[2] = {in0, in1};
    float* out[2] = {out0, out1};
    run_mode(InputChannelMode::kLeft, 2, in, out, nullptr, kScratchFull);
    for (int i = 0; i < kScratchFull; ++i) {
      CHECK(out0[i] == 0.5f);
      CHECK(out1[i] == 0.5f);
    }
  }
}

// SetInputChannelMode round-trips through AudioIO (safe headless - it only
// touches the routing atomic), including the unknown-mode fallback.
void TestAudioIOInputChannelMode() {
  openaxe_desktop::AudioIO io;
  CHECK(io.InputChannelModeName() == "l");  // shipped default mirrors the web
  io.SetInputChannelMode("r");
  CHECK(io.InputChannelModeName() == "r");
  io.SetInputChannelMode("sum");
  CHECK(io.InputChannelModeName() == "sum");
  io.SetInputChannelMode("stereo");
  CHECK(io.InputChannelModeName() == "stereo");
  io.SetInputChannelMode("bogus");
  CHECK(io.InputChannelModeName() == "stereo");
}

void TestCallbackHardwareCapture() {
  constexpr double kRate = 48000.0;
  constexpr int kFrames = 32;
  constexpr int kBlock = 512;

  OpenAxeGraph* graph = MakePassthroughGraph(kRate, kBlock);
  openaxe_desktop::RtCallbackState state;
  for (auto& ch : state.tap_in) ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
  for (auto& ch : state.tap_out) ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);

  // Prepare a 48-sample sweep (spans 2 callbacks of 32 frames, clamping tail cleanly).
  state.capture_send.resize(48);
  for (size_t i = 0; i < state.capture_send.size(); ++i) {
    state.capture_send[i] = 0.5f * std::sin(static_cast<float>(i) * 0.2f);
  }
  state.capture_recorded.assign(48, 0.0f);
  state.capture_pos.store(0);
  state.capture_total_frames.store(48);
  state.capture_send_mask.store(0x2);     // Right output only
  state.capture_return_channel.store(0);  // Left input only
  state.capture_send_gain.store(0.5f);
  state.capture_live_peak.store(0.0f);
  state.capture_clip_count.store(0);
  state.capture_done.store(false);
  state.capture_active.store(true, std::memory_order_release);

  float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
  for (int i = 0; i < kFrames; ++i) {
    in0[i] = (i == 5) ? 1.0f : 0.25f;  // 1 clipped sample on Left
    in1[i] = -0.1f;
    out0[i] = out1[i] = 99.0f;
  }
  float* in[2] = {in0, in1};
  float* out[2] = {out0, out1};

  // Callback 1: processes frames 0..31
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  CHECK(state.capture_active.load() == true);
  CHECK(state.capture_pos.load() == 32);
  CHECK(state.capture_clip_count.load() == 1);
  for (int i = 0; i < kFrames; ++i) {
    CHECK(out0[i] == 0.0f);  // Left output muted for safety
    CHECK(std::fabs(out1[i] - state.capture_send[i] * 0.5f) < 1e-6f);
    CHECK(state.capture_recorded[i] == in0[i]);
  }

  // Callback 2: processes remaining 16 frames (32..47) and marks done
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  CHECK(state.capture_active.load() == false);
  CHECK(state.capture_done.load() == true);
  CHECK(state.capture_pos.load() == 48);
  for (int i = 0; i < 16; ++i) {
    CHECK(out0[i] == 0.0f);
    CHECK(std::fabs(out1[i] - state.capture_send[32 + i] * 0.5f) < 1e-6f);
    CHECK(state.capture_recorded[32 + i] == in0[i]);
  }
  for (int i = 16; i < kFrames; ++i) {
    CHECK(out0[i] == 0.0f);
    CHECK(out1[i] == 0.0f);
  }

  openaxe_graph_destroy(graph);
}

void TestMultiChannelRoutingAndCapture() {
  constexpr double kRate = 48000.0;
  constexpr int kFrames = 16;
  constexpr int kBlock = 512;

  OpenAxeGraph* graph = MakePassthroughGraph(kRate, kBlock);
  openaxe_desktop::RtCallbackState state;
  for (auto& ch : state.in_scratch) ch.assign(kBlock, 0.0f);
  for (auto& ch : state.out_scratch) ch.assign(kBlock, 0.0f);
  for (auto& ch : state.tap_in) ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
  for (auto& ch : state.tap_out) ch.assign(openaxe_desktop::RtCallbackState::kTapCapacity, 0.0f);
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);
  state.input_channels = 4;
  state.output_channels = 4;

  // Input ch3 (index 2) + Output pair3-4 (indices 2, 3)
  state.input_channel_mode.store(static_cast<int>(openaxe_desktop::InputChannelMode::kLeft));
  state.input_channel_l.store(2);
  state.input_channel_r.store(3);
  state.output_channel_mode.store(static_cast<int>(openaxe_desktop::OutputChannelMode::kStereo));
  state.output_channel_l.store(2);
  state.output_channel_r.store(3);

  float in0[kFrames], in1[kFrames], in2[kFrames], in3[kFrames];
  float out0[kFrames], out1[kFrames], out2[kFrames], out3[kFrames];
  for (int i = 0; i < kFrames; ++i) {
    in0[i] = 0.0f;
    in1[i] = 0.0f;
    in2[i] = 0.6f;
    in3[i] = -0.2f;
    out0[i] = out1[i] = out2[i] = out3[i] = 0.0f;
  }
  float* in[4] = {in0, in1, in2, in3};
  float* out[4] = {out0, out1, out2, out3};
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  for (int i = 0; i < kFrames; ++i) {
    CHECK(out0[i] == 0.0f);
    CHECK(out1[i] == 0.0f);
    CHECK(std::fabs(out2[i] - 0.6f) < 1e-6f);
    CHECK(std::fabs(out3[i] - 0.6f) < 1e-6f);
  }

  // Mono output to ch3 (index 2) with stereo Ch3+4 input
  state.input_channel_mode.store(static_cast<int>(openaxe_desktop::InputChannelMode::kStereo));
  state.output_channel_mode.store(static_cast<int>(openaxe_desktop::OutputChannelMode::kMono));
  state.output_channel_l.store(2);
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  for (int i = 0; i < kFrames; ++i) {
    CHECK(out0[i] == 0.0f);
    CHECK(out1[i] == 0.0f);
    CHECK(std::fabs(out2[i] - 0.2f) < 1e-6f);
    CHECK(out3[i] == 0.0f);
  }

  // AudioIO SetOutputChannelMode round-trip
  openaxe_desktop::AudioIO io;
  CHECK(io.OutputChannelModeName() == "stereo");
  io.SetOutputChannelMode("pair3-4");
  CHECK(io.OutputChannelModeName() == "pair3-4");
  io.SetOutputChannelMode("ch3");
  CHECK(io.OutputChannelModeName() == "ch3");
  io.SetInputChannelMode("ch4");
  CHECK(io.InputChannelModeName() == "ch4");
  io.SetInputChannelMode("pair3-4");
  CHECK(io.InputChannelModeName() == "pair3-4");

  // 4-channel hardware capture: send Ch 3 (3) and return In 3 (2)
  state.capture_send.assign(kFrames, 0.4f);
  state.capture_recorded.assign(kFrames, 0.0f);
  state.capture_pos.store(0);
  state.capture_total_frames.store(kFrames);
  state.capture_send_mask.store(0x4);  // Out 3 only
  state.capture_return_channel.store(2);
  state.capture_send_gain.store(0.5f);
  state.capture_live_peak.store(0.0f);
  state.capture_clip_count.store(0);
  state.capture_done.store(false);
  state.capture_active.store(true, std::memory_order_release);

  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  CHECK(state.capture_done.load() == true);
  for (int i = 0; i < kFrames; ++i) {
    CHECK(out0[i] == 0.0f);
    CHECK(out1[i] == 0.0f);
    CHECK(std::fabs(out2[i] - 0.2f) < 1e-6f);
    CHECK(out3[i] == 0.0f);
    CHECK(std::fabs(state.capture_recorded[i] - 0.6f) < 1e-6f);
  }

  // Arbitrary channel send beyond the old 4-channel limit: mask Out 1 + Out 4.
  state.capture_send.assign(kFrames, 0.4f);
  state.capture_recorded.assign(kFrames, 0.0f);
  state.capture_pos.store(0);
  state.capture_total_frames.store(kFrames);
  state.capture_send_mask.store(0x9);
  state.capture_return_channel.store(3);
  state.capture_done.store(false);
  state.capture_active.store(true, std::memory_order_release);
  openaxe_desktop::RtProcessCallback(out, in, kFrames, &state);
  for (int i = 0; i < kFrames; ++i) {
    CHECK(std::fabs(out0[i] - 0.2f) < 1e-6f);
    CHECK(out1[i] == 0.0f);
    CHECK(out2[i] == 0.0f);
    CHECK(std::fabs(out3[i] - 0.2f) < 1e-6f);
  }

  CHECK(openaxe_desktop::CaptureSendMaskFromLegacy(2) == 0x3);
  CHECK(openaxe_desktop::CaptureSendMaskFromLegacy(5) == 0xC);
  CHECK(openaxe_desktop::CaptureSendMaskFromLegacy(9) == 0);

  openaxe_graph_destroy(graph);
}

}  // namespace

// A DI recording takes the raw input whatever TRIM or a playing sample do to
// the rig, mixes a pair to mono and stops by itself when it is full.
void TestCallbackRecordsDI() {
  constexpr int kFrames = 32;
  OpenAxeGraph* graph = MakePassthroughGraph(48000.0, 512);
  openaxe_desktop::RtCallbackState state;
  state.graph = graph;
  state.graph_ready.store(true, std::memory_order_release);
  for (auto& scratch : state.in_scratch) scratch.assign(kFrames, 0.0f);
  state.input_gain.store(0.25f);

  float in0[kFrames], in1[kFrames], out0[kFrames], out1[kFrames];
  for (int i = 0; i < kFrames; ++i) {
    in0[i] = 0.01f * static_cast<float>(i);
    in1[i] = -0.5f;
  }
  float* in_ptrs[2] = {in0, in1};
  float* out_ptrs[2] = {out0, out1};
  const auto run = [&] { openaxe_desktop::RtProcessCallback(out_ptrs, in_ptrs, kFrames, &state); };

  run();
  CHECK(state.di_rec_pos.load() == 0);

  state.di_rec_buffer.assign(48, 9.0f);
  state.di_rec_mode.store(static_cast<int>(openaxe_desktop::InputChannelMode::kLeft));
  state.di_rec_active.store(true);
  run();
  CHECK(state.di_rec_active.load());
  CHECK(state.di_rec_pos.load() == 32);
  CHECK(std::fabs(out0[10] - in0[10] * 0.25f) < 1e-6f);  // the rig keeps playing
  run();
  CHECK(!state.di_rec_active.load());
  CHECK(state.di_rec_pos.load() == 48);
  for (int i = 0; i < 48; ++i) CHECK(state.di_rec_buffer[i] == in0[i % kFrames]);
  CHECK(state.di_rec_peak.load() == in0[kFrames - 1]);

  state.di_rec_pos.store(0);
  state.di_rec_mode.store(static_cast<int>(openaxe_desktop::InputChannelMode::kSum));
  state.di_rec_active.store(true);
  run();
  for (int i = 0; i < kFrames; ++i) {
    CHECK(std::fabs(state.di_rec_buffer[i] - (in0[i] + in1[i]) * 0.5f) < 1e-6f);
  }
  openaxe_graph_destroy(graph);
}

int main() {
  openaxe::engine::AudioEngine::blocks_dc = false;  // it sends constants, and compares bit by bit
  TestCallbackPassthrough();
  TestTunerTapFollowsRailInput();
  TestPlayerBusFollowsLoadedTrack();
  TestCallbackAppliesInputGain();
  TestCallbackInputGainEdgeCases();
  TestCallbackSilenceWhenNoGraph();
  TestCallbackHoldsSilenceOnStreamError();
  TestTakeStreamErrorDefaultsToNoError();
  TestTapConcurrentReadWrite();
  TestDeviceEnumeration();
  TestOpenStartStop();
  TestOpenAcceptsSplitDevices();
  TestInputChannelModeFromName();
  TestCallbackInputChannelRouting();
  TestAudioIOInputChannelMode();
  TestCallbackHardwareCapture();
  TestMultiChannelRoutingAndCapture();
  TestCallbackRecordsDI();

  if (g_failures > 0) {
    std::fprintf(stderr, "%d failure(s)\n", g_failures);
    return 1;
  }
  std::printf("audio_io_test: all checks passed\n");
  return 0;
}