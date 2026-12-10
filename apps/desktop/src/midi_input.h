#pragma once
// Native MIDI input for the desktop shell (issue #594). WKWebView/WebView2/
// WebKitGTK have no Web MIDI, so the desktop app reads MIDI ports itself with
// libremidi and splits each message two ways:
//
//   - into the core's synth blocks (openaxe_synth_block_midi) straight from
//     the MIDI thread, scheduled against the audio callback's clock so a note
//     lands a constant one audio period after it arrived - no UI round trip,
//     no jitter from where in the period it happened to arrive;
//   - into a queue the UI drains over the bridge (midiPoll), so the web app's
//     own MIDI module (mappings, learn, the tab editor's step entry, VISUALS)
//     works unchanged on desktop.
//
// MidiRouter is the backend-agnostic part (port list, selection, routing,
// the UI queue) and is what the tests drive. MidiInput is the libremidi glue:
// a worker that keeps one open midi_in per port, re-listing the ports to
// follow hot-plug (see MidiInput::Impl::kPollInterval).

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace openaxe_desktop {

// The audio callback's clock, as AudioIO publishes it at the top of every
// device callback (steady_clock nanoseconds, the callback's frame count and
// the device rate). start_ns == 0 means no callback has run yet.
struct AudioCallbackClock {
  int64_t start_ns = 0;
  uint32_t frames = 0;
  uint32_t rate = 0;
};

// Frames into the next openaxe_process call at which a MIDI message received
// at `msg_ns` (steady_clock) should sound: the time since the current audio
// callback started. A message that arrives a fraction f into period k sounds
// at the same fraction into period k+1, so every note's latency is exactly
// one period and none of it depends on when the message happened to arrive.
// Returns 0 when there is no clock (stream not running), when the message
// predates the callback, or when callbacks have stalled (more than four
// periods ago) and there is no grid left to align to. Capped at two periods.
int32_t ScheduleMidiOffset(int64_t msg_ns, const AudioCallbackClock& clock);

struct MidiPortInfo {
  std::string id;    // stable across reconnects: the port's display name, deduplicated
  std::string name;  // what the UI shows
};

struct MidiUiEvent {
  std::string input;           // MidiPortInfo::id
  std::vector<uint8_t> bytes;  // one complete message
  int64_t ns = 0;              // steady_clock arrival time
};

class MidiRouter {
 public:
  struct Sinks {
    // One message for the synth blocks, already filtered by the selection.
    // Calls are serialized (never concurrent), as the core's MIDI queue
    // requires of its producer.
    std::function<void(const uint8_t* data, int size, int64_t ns)> synth;
    // A port that was feeding the synth stopped doing so (unplugged, or the
    // selection moved off it): release whatever it was holding.
    std::function<void()> all_notes_off;
  };
  static constexpr size_t kMaxUiEvents = 512;

  explicit MidiRouter(Sinks sinks);

  // Backend side (observer / MIDI threads). AddPort returns the new port's
  // id; RemovePort matches the backend handle first, then the name (WinMM's
  // handles are indices that shift when a device goes away).
  std::string AddPort(const std::string& name, uint64_t handle);
  void RemovePort(const std::string& name, uint64_t handle);
  void OnMessage(const std::string& id, const uint8_t* data, size_t size, int64_t ns);

  // UI side.
  std::vector<MidiPortInfo> Ports() const;
  // Bumped on every port add/remove, so the UI re-lists only when it changed.
  uint64_t PortsVersion() const;
  // "" routes every port (the web app's default: no selection = all inputs).
  void Select(const std::string& id);
  std::string Selected() const;
  // Oldest first, at most `max`. When the UI falls behind, the oldest events
  // are dropped (counted by DroppedUiEvents) rather than growing without bound.
  std::vector<MidiUiEvent> TakeEvents(size_t max = kMaxUiEvents);
  uint64_t DroppedUiEvents() const;

 private:
  struct Port {
    MidiPortInfo info;
    uint64_t handle = 0;
  };
  bool RoutesLocked(const std::string& id) const;

  Sinks sinks_;
  mutable std::mutex mutex_;
  std::vector<Port> ports_;
  std::string selected_;
  std::deque<MidiUiEvent> events_;
  uint64_t dropped_ = 0;
  std::atomic<uint64_t> version_{0};
};

// libremidi glue. Start() is lazy (the bridge calls it the first time the UI
// asks for MIDI ports), so hosts with no MIDI stack - headless CI, a Linux box
// without the ALSA sequencer - never pay for or trip over it.
class MidiInput {
 public:
  explicit MidiInput(MidiRouter& router);
  ~MidiInput();
  MidiInput(const MidiInput&) = delete;
  MidiInput& operator=(const MidiInput&) = delete;

  // Idempotent. False when no MIDI backend could be started.
  bool Start();
  // libremidi's API name ("core" for CoreMIDI, "alsa_seq", "winmm"), or ""
  // before Start / when none started.
  std::string Backend() const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe_desktop
