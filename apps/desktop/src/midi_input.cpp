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
