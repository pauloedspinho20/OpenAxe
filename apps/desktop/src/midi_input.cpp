#include "midi_input.h"

#include "openaxe/midi.h"

#include <libremidi/libremidi.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <map>
#include <optional>
#include <thread>
#include <utility>

#include "debug_log.h"

namespace openaxe_desktop {

namespace {

int64_t SteadyNowNs() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

// libremidi's SystemMonotonic stamp is the backend's own arrival time where
// it has one (CoreMIDI's packet time, on the same mach clock as steady_clock)
// and steady_clock otherwise. A backend that reports something else - a zero
// "now" packet, WinMM's start-relative time - is replaced by the callback's
// own arrival time, which is within microseconds of it.
int64_t ArrivalNs(int64_t stamp) {
  const int64_t now = SteadyNowNs();
  constexpr int64_t kSaneWindowNs = 100'000'000;  // 100 ms
  if (stamp > now || stamp < now - kSaneWindowNs) return now;
  return stamp;
}

}  // namespace

int32_t ScheduleMidiOffset(int64_t msg_ns, const AudioCallbackClock& clock) {
  if (clock.start_ns <= 0 || clock.frames == 0 || clock.rate == 0) return 0;
  const int64_t since = msg_ns - clock.start_ns;
  if (since <= 0) return 0;
  const double period_ns = static_cast<double>(clock.frames) * 1e9 / clock.rate;
  if (static_cast<double>(since) > 4.0 * period_ns) return 0;
  const auto frames = static_cast<int64_t>(std::llround(static_cast<double>(since) * clock.rate / 1e9));
  return static_cast<int32_t>(std::min<int64_t>(frames, 2 * static_cast<int64_t>(clock.frames)));
}

// ── MidiRouter ─────────────────────────────────────────────────────────────

MidiRouter::MidiRouter(Sinks sinks) : sinks_(std::move(sinks)) {}

std::string MidiRouter::AddPort(const std::string& name, uint64_t handle) {
  std::lock_guard<std::mutex> lock(mutex_);
  const std::string base = name.empty() ? std::string("MIDI input") : name;
  std::string id = base;
  for (int n = 2;; ++n) {
    const bool taken = std::any_of(ports_.begin(), ports_.end(),
                                   [&](const Port& p) { return p.info.id == id; });
    if (!taken) break;
    id = base + " #" + std::to_string(n);
  }
  ports_.push_back({{id, id}, handle});
  version_.fetch_add(1, std::memory_order_release);
  return id;
}

void MidiRouter::RemovePort(const std::string& name, uint64_t handle) {
  std::unique_lock<std::mutex> lock(mutex_);
  const std::string base = name.empty() ? std::string("MIDI input") : name;
  auto it = std::find_if(ports_.begin(), ports_.end(), [&](const Port& p) {
    return p.handle == handle && (p.info.id == base || p.info.id.rfind(base + " #", 0) == 0);
  });
  if (it == ports_.end()) {
    it = std::find_if(ports_.begin(), ports_.end(), [&](const Port& p) { return p.info.id == base; });
  }
  if (it == ports_.end()) return;
  const bool was_routed = RoutesSynthLocked(it->info.id);
  ports_.erase(it);
  version_.fetch_add(1, std::memory_order_release);
  // Notes the unplugged device was holding would otherwise sustain forever.
  if (was_routed && sinks_.all_notes_off) sinks_.all_notes_off();
}

MidiPortRouting MidiRouter::RuleForLocked(const std::string& id) const {
  if (use_device_rules_) {
    const auto it = device_rules_.find(id);
    if (it != device_rules_.end()) return it->second;
    return MidiPortRouting{default_enabled_, -1, true, true};
  }
  const bool routed = selected_.empty() || selected_ == id;
  return MidiPortRouting{routed, -1, routed, routed};
}

bool MidiRouter::RoutesSynthLocked(const std::string& id) const {
  const MidiPortRouting r = RuleForLocked(id);
  return r.enabled && r.to_synth;
}

void MidiRouter::OnMessage(const std::string& id, const uint8_t* data, size_t size, int64_t ns) {
  if (!data || size == 0) return;
  std::lock_guard<std::mutex> lock(mutex_);
  const MidiPortRouting rule = RuleForLocked(id);
  if (!rule.enabled) return;
  const uint8_t status = data[0];
  if (rule.channel >= 0 && status >= 0x80 && status < 0xF0) {
    if (static_cast<int>(status & 0x0F) != rule.channel) return;
  }
  // Under the lock: the core's MIDI queue takes one producer at a time, and
  // each port's messages arrive on its own backend thread.
  if (rule.to_synth && sinks_.synth) sinks_.synth(data, static_cast<int>(size), ns);
  if (rule.to_ui) {
    RouteLooperLocked(id, data, size, ns);
    if (events_.size() >= kMaxUiEvents) {
      events_.pop_front();
      ++dropped_;
    }
    events_.push_back({id, std::vector<uint8_t>(data, data + size), ns});
  }
}

void MidiRouter::RouteLooperLocked(const std::string& id, const uint8_t* data, size_t size, int64_t ns) const {
  if (looper_pedals_.empty() || !sinks_.looper) return;
  namespace midi = openaxe::midi;
  const auto released = midi::ParseMidiRelease(data, size);
  const auto message = midi::ParseMidiMessage(data, size);
  if (!released && (!message || !midi::IsTriggerEdge(*message))) return;
  const midi::MidiMatch from = released ? *released : midi::MidiMatch{message->type, message->channel, message->number};
  // A mapping for this port comes before one for any port, as in the UI.
  const LooperPedal* hit = nullptr;
  for (const LooperPedal& pedal : looper_pedals_) {
    if (pedal.type != static_cast<int>(from.type) || pedal.channel != from.channel || pedal.number != from.number) {
      continue;
    }
    if (pedal.input == id || (pedal.input.empty() && !hit)) hit = &pedal;
    if (pedal.input == id) break;
  }
  if (hit && hit->command >= 0) sinks_.looper(*hit, !released, ns);
}

void MidiRouter::SetLooperPedals(std::vector<LooperPedal> pedals) {
  std::lock_guard<std::mutex> lock(mutex_);
  looper_pedals_ = std::move(pedals);
}

std::vector<MidiPortInfo> MidiRouter::Ports() const {
  std::lock_guard<std::mutex> lock(mutex_);
  std::vector<MidiPortInfo> out;
  out.reserve(ports_.size());
  for (const Port& p : ports_) out.push_back(p.info);
  return out;
}

uint64_t MidiRouter::PortsVersion() const { return version_.load(std::memory_order_acquire); }

void MidiRouter::Select(const std::string& id) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (!use_device_rules_ && id == selected_) return;
  // Any port that fed the synth under the old selection and won't under the
  // new one may be holding notes: release them.
  bool loses_a_feed = false;
  for (const Port& p : ports_) {
    if (RoutesSynthLocked(p.info.id) && !(id.empty() || id == p.info.id)) loses_a_feed = true;
  }
  use_device_rules_ = false;
  device_rules_.clear();
  selected_ = id;
  if (loses_a_feed && sinks_.all_notes_off) sinks_.all_notes_off();
}

void MidiRouter::SetDeviceRules(bool default_enabled,
                                std::unordered_map<std::string, MidiPortRouting> rules) {
  std::lock_guard<std::mutex> lock(mutex_);
  // Also true when only the channel filter changes: a note held on the old
  // channel would never get its note-off.
  auto keeps_feed = [&](const std::string& id) {
    const auto it = rules.find(id);
    const MidiPortRouting next =
        it != rules.end() ? it->second : MidiPortRouting{default_enabled, -1, true, true};
    if (!next.enabled || !next.to_synth) return false;
    return next.channel == -1 || next.channel == RuleForLocked(id).channel;
  };
  bool loses_a_feed = false;
  for (const Port& p : ports_) {
    if (RoutesSynthLocked(p.info.id) && !keeps_feed(p.info.id)) loses_a_feed = true;
  }
  use_device_rules_ = true;
  default_enabled_ = default_enabled;
  device_rules_ = std::move(rules);
  selected_.clear();
  if (loses_a_feed && sinks_.all_notes_off) sinks_.all_notes_off();
}

void MidiRouter::AllNotesOff() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (sinks_.all_notes_off) sinks_.all_notes_off();
}

std::string MidiRouter::Selected() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return selected_;
}

std::vector<MidiUiEvent> MidiRouter::TakeEvents(size_t max) {
  std::lock_guard<std::mutex> lock(mutex_);
  const size_t n = std::min(max, events_.size());
  std::vector<MidiUiEvent> out(std::make_move_iterator(events_.begin()),
                               std::make_move_iterator(events_.begin() + static_cast<std::ptrdiff_t>(n)));
  events_.erase(events_.begin(), events_.begin() + static_cast<std::ptrdiff_t>(n));
  return out;
}

uint64_t MidiRouter::DroppedUiEvents() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return dropped_;
}

// ── MidiInput (libremidi) ──────────────────────────────────────────────────

struct MidiInput::Impl {
  explicit Impl(MidiRouter& r) : router(r) {}

  struct Open {
    std::string id;
    std::string name;
    std::unique_ptr<libremidi::midi_in> in;
  };

  // Hot-plug by polling: the worker re-lists the backend's ports every
  // kPollInterval and opens/closes whatever changed, keyed by the port's
  // handle (CoreMIDI's endpoint unique id, ALSA's client:port). Not the
  // observer's add/remove callbacks: CoreMIDI only delivers those on the run
  // loop of the thread that created the client, and with libremidi 5.4.3 they
  // did not fire at all in testing even with that run loop pumped, while
  // listing always reflects the system. Half a second is quick enough for a
  // cable being plugged in, and listing costs microseconds.
  static constexpr auto kPollInterval = std::chrono::milliseconds(500);

  MidiRouter& router;
  std::unique_ptr<libremidi::observer> observer;  // worker-only after Start
  std::string backend;

  std::thread worker;
  std::mutex mutex;
  std::condition_variable cv;
  bool stop = false;
  // Start() handshake: set by the worker once the observer exists (or failed).
  bool started = false;
  bool start_ok = false;

  // Worker-only.
  std::map<uint64_t, Open> open;
  // Ports that refused to open, so a broken one isn't retried every poll.
  std::map<uint64_t, std::string> failed;

  static std::string NameOf(const libremidi::input_port& port) {
    if (!port.display_name.empty()) return port.display_name;
    if (!port.port_name.empty()) return port.port_name;
    return port.device_name;
  }

  void OpenPort(const libremidi::input_port& port) {
    const std::string name = NameOf(port);
    const std::string id = router.AddPort(name, port.port);
    libremidi::input_configuration conf;
    conf.on_message = [this, id](libremidi::message&& message) {
      router.OnMessage(id, message.bytes.data(), message.bytes.size(),
                       ArrivalNs(message.timestamp));
    };
    conf.on_error = [id](std::string_view text, const libremidi::source_location&) {
      WriteLog("midi: error on " + id + ": " + std::string(text));
    };
    conf.ignore_sysex = true;
    conf.ignore_timing = true;   // clock / MTC: the synth has no use for them
    conf.ignore_sensing = true;  // active sensing
    conf.timestamps = libremidi::timestamp_mode::SystemMonotonic;
    auto in = std::make_unique<libremidi::midi_in>(
        conf, libremidi::midi_in_configuration_for(*observer));
    if (auto err = in->open_port(port, "OpenAxe input"); err != stdx::error{}) {
      WriteLog("midi: could not open " + name);
      router.RemovePort(name, port.port);
      failed[port.port] = name;
      return;
    }
    WriteLog("midi: opened " + id);
    open[port.port] = {id, name, std::move(in)};
  }

  void ClosePort(std::map<uint64_t, Open>::iterator it) {
    it->second.in.reset();  // closes the port; no callback runs after this
    router.RemovePort(it->second.name, it->first);
    WriteLog("midi: closed " + it->second.id);
    open.erase(it);
  }

  void Sync() {
    const std::vector<libremidi::input_port> ports = observer->get_input_ports();
    std::map<uint64_t, const libremidi::input_port*> present;
    for (const auto& port : ports) present[port.port] = &port;
    for (auto it = open.begin(); it != open.end();) {
      const auto next = std::next(it);
      if (present.count(it->first) == 0) ClosePort(it);
      it = next;
    }
    for (auto it = failed.begin(); it != failed.end();) {
      it = present.count(it->first) == 0 ? failed.erase(it) : std::next(it);
    }
    for (const auto& [handle, port] : present) {
      if (open.count(handle) == 0 && failed.count(handle) == 0) OpenPort(*port);
    }
  }

  void Run() {
    try {
      // No callbacks: this observer only lists ports (see kPollInterval).
      libremidi::observer_configuration conf;
      conf.track_hardware = true;
      conf.track_virtual = true;  // IAC buses, loopMIDI, other apps' virtual outs
      conf.on_error = [](std::string_view text, const libremidi::source_location&) {
        WriteLog("midi: observer error: " + std::string(text));
      };
      observer = std::make_unique<libremidi::observer>(conf);
      backend = std::string(libremidi::get_api_name(observer->get_current_api()));
      // libremidi falls back to a dummy backend when no real one starts.
      if (observer->get_current_api() == libremidi::API::DUMMY) {
        observer.reset();
        backend.clear();
      }
    } catch (...) {
      observer.reset();
      backend.clear();
    }
    std::unique_lock<std::mutex> lock(mutex);
    started = true;
    start_ok = observer != nullptr;
    cv.notify_all();
    while (start_ok && !stop) {
      lock.unlock();
      Sync();
      lock.lock();
      cv.wait_for(lock, kPollInterval, [this] { return stop; });
    }
    lock.unlock();
    // Torn down on this thread, like their creation.
    open.clear();
    observer.reset();
  }
};

MidiInput::MidiInput(MidiRouter& router) : impl_(std::make_unique<Impl>(router)) {}

MidiInput::~MidiInput() {
  if (!impl_) return;
  // The worker closes every open port and drops the observer on its way out.
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    impl_->stop = true;
  }
  impl_->cv.notify_all();
  if (impl_->worker.joinable()) impl_->worker.join();
}

bool MidiInput::Start() {
  std::unique_lock<std::mutex> lock(impl_->mutex);
  if (!impl_->worker.joinable()) {
    impl_->worker = std::thread([impl = impl_.get()] { impl->Run(); });
  }
  impl_->cv.wait(lock, [impl = impl_.get()] { return impl->started; });
  if (impl_->start_ok) WriteLog("midi: started (" + impl_->backend + ")");
  return impl_->start_ok;
}

std::string MidiInput::Backend() const { return impl_->backend; }

}  // namespace openaxe_desktop
