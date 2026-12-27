// Native MIDI input (issue #594): the backend-agnostic router a libremidi port
// feeds, driven here as a fake port would drive it - no MIDI hardware or OS
// MIDI stack involved, so this runs the same on every CI host.
//
//   - ScheduleMidiOffset: the constant-one-period latency rule.
//   - MidiRouter: port ids, hot-plug add/remove, selection, the UI queue.
//   - The callback -> core path: a fake port's note plays a real synth block
//     at the scheduled frame, and unplugging the port releases it.
//   - The bridge methods the UI calls: midiInputs, midiSelectInput, midiPoll.
//   - The libremidi glue against the host's real MIDI stack, through a
//     virtual port this test creates (skipped where virtual ports don't
//     exist: WinMM, a Linux host without the ALSA sequencer).

#include <libremidi/libremidi.hpp>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "bridge.h"
#include "midi_input.h"
#include "openaxe/api.h"

using json = nlohmann::json;
using namespace openaxe_desktop;

static int g_failures = 0;
#define CHECK(cond)                                                                  \
  do {                                                                               \
    if (!(cond)) {                                                                   \
      std::fprintf(stderr, "CHECK failed: %s (%s:%d)\n", #cond, __FILE__, __LINE__); \
      ++g_failures;                                                                  \
    }                                                                                \
  } while (0)

namespace {

constexpr int64_t kMs = 1'000'000;

void TestScheduleOffset() {
  const AudioCallbackClock clock{1'000 * kMs, 256, 48000};  // 256 frames = 5.333 ms
  // No clock yet / stream never ran.
  CHECK(ScheduleMidiOffset(5 * kMs, AudioCallbackClock{}) == 0);
  // Arrived 2 ms into the period: sound 2 ms into the next one (96 frames).
  CHECK(ScheduleMidiOffset(1'002 * kMs, clock) == 96);
  // Arrived before this period started (raced the callback's stamp).
  CHECK(ScheduleMidiOffset(999 * kMs, clock) == 0);
  // The callback is late (7 ms after a 5.3 ms period): keep the latency,
  // carry the offset past the next block.
  CHECK(ScheduleMidiOffset(1'007 * kMs, clock) == 336);
  // Capped at two periods.
  CHECK(ScheduleMidiOffset(1'015 * kMs, clock) == 512);
  // Callbacks stalled (stream stopped): no grid, play at once.
  CHECK(ScheduleMidiOffset(1'100 * kMs, clock) == 0);
  std::printf("  schedule offset (one-period latency, stalls, caps): ok\n");
}

struct Recorder {
  std::vector<std::vector<uint8_t>> synth;
  int all_off = 0;
  MidiRouter::Sinks Sinks() {
    return {[this](const uint8_t* d, int n, int64_t) { synth.emplace_back(d, d + n); },
            [this] { ++all_off; }};
  }
};

void TestRouterPortsAndSelection() {
  Recorder rec;
  MidiRouter router(rec.Sinks());
  const uint64_t v0 = router.PortsVersion();
  const std::string a = router.AddPort("Keys", 11);
  const std::string b = router.AddPort("Keys", 12);  // two of the same model
  const std::string c = router.AddPort("", 13);
  CHECK(a == "Keys");
  CHECK(b == "Keys #2");
  CHECK(c == "MIDI input");
  CHECK(router.Ports().size() == 3);
  CHECK(router.PortsVersion() == v0 + 3);

  const uint8_t on[3] = {0x90, 60, 100};
  // No selection: every port feeds the synth and the UI.
  router.OnMessage(a, on, 3, 0);
  router.OnMessage(b, on, 3, 0);
  CHECK(rec.synth.size() == 2);
  // Selecting one port drops the others' feed, and releases what they held.
  router.Select(b);
  CHECK(rec.all_off == 1);
  router.OnMessage(a, on, 3, 0);
  router.OnMessage(b, on, 3, 0);
  CHECK(rec.synth.size() == 3);
  router.Select(b);  // unchanged: nothing to release
  CHECK(rec.all_off == 1);

  auto events = router.TakeEvents();
  CHECK(events.size() == 3);
  CHECK(events.size() == 3 && events[2].input == b && events[2].bytes.size() == 3);
  CHECK(router.TakeEvents().empty());

  // Hot-plug: unplugging an unrouted port releases nothing; the routed one does.
  router.RemovePort("Keys", 11);
  CHECK(rec.all_off == 1);
  CHECK(router.Ports().size() == 2);
  router.RemovePort("Keys", 12);
  CHECK(rec.all_off == 2);
  // Re-plugged, the device gets its old id back, so a persisted selection
  // follows it.
  CHECK(router.AddPort("Keys", 21) == "Keys");
  // Removal by name when the handle moved (WinMM indices shift).
  router.RemovePort("Keys", 999);
  CHECK(router.Ports().size() == 1);
  // Unknown removals are ignored.
  router.RemovePort("Nope", 5);
  CHECK(router.Ports().size() == 1);

  // The UI queue drops the oldest when the UI falls behind.
  router.Select("");
  for (size_t i = 0; i < MidiRouter::kMaxUiEvents + 10; ++i) router.OnMessage(c, on, 3, 0);
  CHECK(router.TakeEvents().size() == MidiRouter::kMaxUiEvents);
  CHECK(router.DroppedUiEvents() == 10);
  std::printf("  router (ids, hot-plug add/remove, selection, UI queue): ok\n");
}

// A real graph with one synth block on MIDI, fed by a router whose sink is
// the bridge's: openaxe_synth_block_midi at ScheduleMidiOffset.
struct SynthRig {
  static constexpr int kFrames = 256;
  OpenAxeGraph* g = openaxe_graph_create();
  int32_t synth = -1;
  AudioCallbackClock clock{};
  std::vector<float> in = std::vector<float>(kFrames, 0.0f);
  std::vector<float> l = std::vector<float>(kFrames, 0.0f), r = l;
  MidiRouter router{{[this](const uint8_t* d, int n, int64_t ns) {
                       openaxe_synth_block_midi(g, d, n, ScheduleMidiOffset(ns, clock));
                     },
                     [this] { openaxe_synth_block_all_notes_off(g); }}};

  SynthRig() {
    synth = openaxe_add_block(g, OPENAXE_BLOCK_SYNTH, 0, 0);
    openaxe_connect(g, OPENAXE_IN_RAIL, 0, synth, 0);
    openaxe_connect(g, synth, 0, OPENAXE_OUT_RAIL, 0);
    openaxe_reset(g, 48000.0, kFrames);
    openaxe_set_synth_block_config(g, synth, OPENAXE_SYNTH_SOURCE, 0);
    for (int32_t i = 0; i < openaxe_block_param_count(g, synth); ++i) {
      const char* symbol = nullptr;
      if (openaxe_block_param_info(g, synth, i, nullptr, &symbol, nullptr, nullptr, nullptr) &&
          std::string(symbol) == "a_decay") {
        openaxe_set_param(g, synth, i, 4.0f);  // fast release
      }
    }
  }
  ~SynthRig() { openaxe_graph_destroy(g); }

  // One period: stamp the clock like the device callback, then process.
  // Returns the first audible frame, or -1.
  int Period(int64_t start_ns) {
    clock = {start_ns, kFrames, 48000};
    const float* ins[1] = {in.data()};
    float* outs[2] = {l.data(), r.data()};
    openaxe_process(g, ins, 1, outs, 2, kFrames);
    for (int i = 0; i < kFrames; ++i)
      if (std::fabs(l[static_cast<size_t>(i)]) > 1e-6f) return i;
    return -1;
  }
  float Peak() const {
    float p = 0.0f;
    for (float v : l) p = std::max(p, std::fabs(v));
    return p;
  }
};

void TestCallbackToCore() {
  const int64_t period_ns = SynthRig::kFrames * 1'000'000'000LL / 48000;  // 5.333 ms
  SynthRig rig;
  const int latency = openaxe_get_block_latency(rig.g, rig.synth);
  const std::string port = rig.router.AddPort("Fake Keys", 1);
  int64_t t = 10 * kMs;
  CHECK(rig.Period(t) == -1);
  // A note-on arriving 2 ms into this period...
  const uint8_t on[3] = {0x90, 57, 100};
  rig.router.OnMessage(port, on, 3, t + 2 * kMs);
  // ...sounds 2 ms (96 frames) into the next one: one period after arrival.
  t += period_ns;
  const int at = rig.Period(t);
  CHECK(at >= 96 && at <= 96 + latency + 4);
  for (int i = 0; i < 20; ++i) rig.Period(t += period_ns);
  CHECK(rig.Peak() > 1e-3f);
  // Unplugging the device releases the held note.
  rig.router.RemovePort("Fake Keys", 1);
  for (int i = 0; i < 60; ++i) rig.Period(t += period_ns);
  CHECK(rig.Peak() < 1e-4f);
  CHECK(openaxe_synth_block_midi_dropped(rig.g) == 0);
  std::printf("  fake port -> core synth (scheduled onset %d, unplug releases): ok\n", at);
}

// Footswitches mapped to the Looper, through the router onto the audio clock.
void TestLooperPedals() {
  constexpr int kFrames = 256;
  OpenAxeGraph* g = openaxe_graph_create();
  const int32_t looper = openaxe_add_block(g, OPENAXE_BLOCK_LOOPER, 0, 0);
  openaxe_connect(g, OPENAXE_IN_RAIL, 0, looper, 0);
  openaxe_connect(g, looper, 0, OPENAXE_OUT_RAIL, 0);
  openaxe_reset(g, 48000.0, kFrames);
  AudioCallbackClock clock{};
  std::vector<std::pair<int, bool>> seen;
  MidiRouter router{{nullptr, nullptr, [&](const LooperPedal& pedal, bool pressed, int64_t ns) {
                       seen.emplace_back(pedal.command, pressed);
                       openaxe_looper_pedal(g, pedal.command, pressed, pedal.has_release, ScheduleMidiOffset(ns, clock));
                     }}};
  const std::string a = router.AddPort("Board", 1), b = router.AddPort("Keys", 2);
  router.SetLooperPedals({{"", OPENAXE_MIDI_CC, 0, 20, OPENAXE_LOOPER_RECORD, false},
                          {b, OPENAXE_MIDI_CC, 0, 20, -1, false},
                          {"", OPENAXE_MIDI_CC, 0, 21, OPENAXE_LOOPER_CLEAR, false},
                          {a, OPENAXE_MIDI_NOTEON, 0, 22, OPENAXE_LOOPER_CYCLE_PRESS, true}});
  std::vector<float> l(kFrames), r(kFrames);
  int64_t t = 1'000 * kMs;
  const int64_t period = kFrames * 1'000'000'000LL / 48000;
  const auto send = [&](const std::string& port, uint8_t status, uint8_t number, uint8_t value, int64_t ns) {
    const uint8_t bytes[3] = {status, number, value};
    router.OnMessage(port, bytes, 3, ns);
  };
  // Runs the audio up to `until`, each callback a little early or late.
  int wobble = 0;
  const auto run = [&](int64_t until) {
    for (; t + period <= until; t += period) {
      clock = {t + period + (wobble++ * 7919 % 400) * 1'000, kFrames, 48000};
      const float* in[2] = {l.data(), r.data()};
      float* out[2] = {l.data(), r.data()};
      openaxe_process(g, in, 2, out, 2, kFrames);
    }
  };
  int32_t status[OPENAXE_LOOPER_STATUS_FIELD_COUNT] = {};
  std::vector<double> off_by_ms;
  for (int i = 0; i < 100; ++i) {
    const int64_t start = t + (3 + i * 37 % 11) * kMs;
    const int64_t length = (200 + i * 53 % 400) * kMs + i * 13'000;
    run(start);
    send(a, 0xB0, 20, 127, start);
    run(start + length);
    send(a, 0xB0, 20, 127, start + length);
    run(start + length + 60 * kMs);
    openaxe_looper_status(g, status, OPENAXE_LOOPER_STATUS_FIELD_COUNT);
    CHECK(status[OPENAXE_LOOPER_STATUS_STATE] == OPENAXE_LOOPER_PLAYING);
    off_by_ms.push_back(std::fabs(status[OPENAXE_LOOPER_STATUS_LENGTH] / 48.0 - static_cast<double>(length) / kMs));
    send(a, 0xB0, 21, 127, t);
    run(t + 60 * kMs);
  }
  std::sort(off_by_ms.begin(), off_by_ms.end());
  CHECK(off_by_ms[94] < 2.0);
  std::printf("  looper pedal timing: p95 %.2f ms off\n", off_by_ms[94]);

  seen.clear();
  send(b, 0xB0, 20, 127, t);  // this port's switch does something else
  send(a, 0xB0, 20, 0, t);
  send(b, 0x90, 22, 100, t);
  send(a, 0x90, 22, 100, t);
  send(a, 0x80, 22, 0, t);
  CHECK((seen == std::vector<std::pair<int, bool>>{{OPENAXE_LOOPER_RECORD, false},
                                                   {OPENAXE_LOOPER_CYCLE_PRESS, true},
                                                   {OPENAXE_LOOPER_CYCLE_PRESS, false}}));
  router.SetDeviceRules(true, {{a, MidiPortRouting{true, -1, true, false}}});  // synth only
  send(a, 0xB0, 20, 127, t);
  CHECK(seen.size() == 3);
  openaxe_graph_destroy(g);
}

json Call(const std::string& reply) { return json::parse(reply); }

void TestBridgeMethods() {
  StudioBridge bridge;
  MidiRouter& router = bridge.MidiRouterForTest();

  // midiInputs starts whatever backend this host has (none is fine) and lists
  // the router's ports - including a fake one plugged in before and after.
  const std::string early = router.AddPort("Fake Early", 101);
  json r = Call(bridge.HandleMidiInputs("[]"));
  CHECK(r.value("ok", false));
  const auto has = [](const json& reply, const std::string& id) {
    for (const json& in : reply["inputs"])
      if (in.value("id", "") == id) return true;
    return false;
  };
  CHECK(has(r, early));
  CHECK(r["selected"].is_null());
  const uint64_t v1 = r.value("version", uint64_t{0});

  const std::string late = router.AddPort("Fake Late", 102);
  r = Call(bridge.HandleMidiInputs("[]"));
  CHECK(has(r, late));
  CHECK(r.value("version", uint64_t{0}) > v1);
  std::printf("  bridge midiInputs (backend \"%s\", %zu port(s)): ok\n",
              r.value("backend", std::string()).c_str(), r["inputs"].size());

  // The Looper's pedals, buttons and readout.
  CHECK(Call(bridge.HandleLooperStatus("[]"))["status"].is_null());
  CHECK(Call(bridge.HandleAddBlock(R"([{"kind":"looper","row":0,"col":0,"id":"l"}])"))["ok"] == true);
  CHECK(Call(bridge.HandleLooperStatus("[]"))["status"].size() == OPENAXE_LOOPER_STATUS_FIELD_COUNT);
  CHECK(Call(bridge.HandleLooperPedal(R"([{"command":0,"pressed":true,"hasRelease":false}])"))["ok"] == true);
  CHECK(Call(bridge.HandleMidiSetDevices(
      R"([{"defaultEnabled":true,"devices":[],"looper":[{"type":"cc","channel":0,"number":9,"command":0}]}])"))["ok"] == true);

  // midiPoll hands the UI each message with its bytes and age.
  const uint8_t cc[3] = {0xB0, 1, 64};
  router.OnMessage(early, cc, 3, 0);
  r = Call(bridge.HandleMidiPoll("[]"));
  CHECK(r.value("ok", false));
  CHECK(r["events"].size() == 1);
  if (r["events"].size() == 1) {
    const json& e = r["events"][0];
    CHECK(e.value("input", "") == early);
    CHECK(e["bytes"] == json::array({0xB0, 1, 64}));
    CHECK(e.value("ageMs", -1.0) >= 0.0);
  }
  CHECK(Call(bridge.HandleMidiPoll("[]"))["events"].empty());

  // midiSelectInput narrows the feed; null routes every port again.
  CHECK(Call(bridge.HandleMidiSelectInput(json::array({{{"id", late}}}).dump())).value("ok", false));
  CHECK(Call(bridge.HandleMidiInputs("[]"))["selected"] == late);
  router.OnMessage(early, cc, 3, 0);
  router.OnMessage(late, cc, 3, 0);
  r = Call(bridge.HandleMidiPoll("[]"));
  CHECK(r["events"].size() == 1 && r["events"][0].value("input", "") == late);
  Call(bridge.HandleMidiSelectInput(R"([{"id":null}])"));
  CHECK(Call(bridge.HandleMidiInputs("[]"))["selected"].is_null());

  // Hot-plug removal shows up in the next listing.
  router.RemovePort("Fake Late", 102);
  CHECK(!has(Call(bridge.HandleMidiInputs("[]")), late));
  std::printf("  bridge midiPoll / midiSelectInput / hot-plug: ok\n");
}

bool WaitFor(const std::function<bool()>& done, int timeout_ms = 3000) {
  const auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
  while (std::chrono::steady_clock::now() < until) {
    if (done()) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  return done();
}

void TestRealBackendVirtualPort() {
  std::mutex mutex;
  std::vector<std::vector<uint8_t>> received;
  int all_off = 0;
  MidiRouter router({[&](const uint8_t* d, int n, int64_t) {
                       std::lock_guard<std::mutex> lock(mutex);
                       received.emplace_back(d, d + n);
                     },
                     [&] {
                       std::lock_guard<std::mutex> lock(mutex);
                       ++all_off;
                     }});
  MidiInput input(router);
  if (!input.Start()) {
    std::printf("  real backend: skipped (no MIDI backend on this host)\n");
    return;
  }
  libremidi::midi_out out;
  if (out.open_virtual_port("OpenAxe Test Port") != stdx::error{}) {
    std::printf("  real backend (%s): skipped (no virtual ports)\n", input.Backend().c_str());
    return;
  }
  std::string id;
  const bool appeared = WaitFor([&] {
    for (const MidiPortInfo& p : router.Ports())
      if (p.name.find("OpenAxe Test Port") != std::string::npos) id = p.id;
    return !id.empty();
  });
  if (!appeared) {
#if defined(__APPLE__)
    CHECK(appeared);  // CoreMIDI always lists a process's own virtual sources
#endif
    std::printf("  real backend (%s): skipped (virtual port not listed)\n", input.Backend().c_str());
    return;
  }
  // Give the worker a moment to finish opening the port it just listed.
  std::this_thread::sleep_for(std::chrono::milliseconds(100));
  const unsigned char on[3] = {0x90, 64, 90};
  CHECK(out.send_message(on, 3) == stdx::error{});
  CHECK(WaitFor([&] {
    std::lock_guard<std::mutex> lock(mutex);
    return !received.empty();
  }));
  {
    std::lock_guard<std::mutex> lock(mutex);
    CHECK(!received.empty() && received[0] == std::vector<uint8_t>({0x90, 64, 90}));
  }
  // Unplug: the port leaves the list and its notes are released.
  out.close_port();
  CHECK(WaitFor([&] {
    for (const MidiPortInfo& p : router.Ports())
      if (p.id == id) return false;
    return true;
  }));
  {
    std::lock_guard<std::mutex> lock(mutex);
    CHECK(all_off == 1);
  }
  std::printf("  real backend (%s): virtual port hot-plug, note in, unplug: ok\n",
              input.Backend().c_str());
}

void TestMultiDeviceRules() {
  int synth_count = 0;
  int all_off = 0;
  MidiRouter router({[&](const uint8_t*, int, int64_t) { ++synth_count; },
                     [&] { ++all_off; }});
  const std::string p1 = router.AddPort("Keys", 1);
  const std::string p2 = router.AddPort("Pedal", 2);

  // Keys: enabled, ch 0, synth only. Pedal: enabled, ch 1, rig (UI) only.
  router.SetDeviceRules(false, {
                                   {p1, MidiPortRouting{true, 0, true, false}},
                                   {p2, MidiPortRouting{true, 1, false, true}},
                               });
  // Dropping Pedal from synth feed triggers all_notes_off once.
  CHECK(all_off == 1);

  const uint8_t ch0_note[3] = {0x90, 60, 100};
  const uint8_t ch1_note[3] = {0x91, 60, 100};
  const uint8_t ch1_cc[3] = {0xB1, 20, 127};

  // Keys on ch 0 -> synth only (no UI event).
  router.OnMessage(p1, ch0_note, 3, 1);
  CHECK(synth_count == 1);
  CHECK(router.TakeEvents().empty());

  // Keys on ch 1 -> filtered out by channel.
  router.OnMessage(p1, ch1_note, 3, 2);
  CHECK(synth_count == 1);

  // Pedal on ch 1 -> UI only (no synth).
  router.OnMessage(p2, ch1_cc, 3, 3);
  CHECK(synth_count == 1);
  auto evs = router.TakeEvents();
  CHECK(evs.size() == 1 && evs[0].input == p2);

  // Explicit AllNotesOff invokes sink.
  router.AllNotesOff();
  CHECK(all_off == 2);
  std::printf("  multi-device routing rules + all_notes_off: ok\n");
}

}  // namespace

int main() {
  TestScheduleOffset();
  TestRouterPortsAndSelection();
  TestMultiDeviceRules();
  TestCallbackToCore();
  TestLooperPedals();
  TestBridgeMethods();
  TestRealBackendVirtualPort();
  if (g_failures > 0) {
    std::fprintf(stderr, "%d failure(s)\n", g_failures);
    return 1;
  }
  std::printf("midi_input_test: all checks passed\n");
  return 0;
}
