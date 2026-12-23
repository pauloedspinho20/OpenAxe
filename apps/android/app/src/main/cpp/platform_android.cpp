// What Android supplies for the shared bridge (packages/shared/bridge/platform.h).
#include <android/log.h>

#include <chrono>
#include <cstdint>
#include <mutex>
#include <string>

#include "midi_input.h"
#include "platform.h"

namespace openaxe_desktop {

namespace {

std::mutex g_midi_router_mutex;
MidiRouter* g_midi_router = nullptr;

int64_t SteadyNowNs() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

// Length of a MIDI 1.0 message from its status byte, or 0 for SysEx / unknown.
int MidiMessageLength(uint8_t status) {
  if (status >= 0xF8) return 1;  // System Realtime
  switch (status & 0xF0) {
    case 0x80:  // Note Off
    case 0x90:  // Note On
    case 0xA0:  // Poly Aftertouch
    case 0xB0:  // Control Change
    case 0xE0:  // Pitch Bend
      return 3;
    case 0xC0:  // Program Change
    case 0xD0:  // Channel Pressure
      return 2;
    default:
      break;
  }
  switch (status) {
    case 0xF1:  // MTC Quarter Frame
    case 0xF3:  // Song Select
      return 2;
    case 0xF2:  // Song Position Pointer
      return 3;
    case 0xF6:  // Tune Request
      return 1;
    default:
      return 0;
  }
}

}  // namespace

void WriteLog(const std::string& line) {
  __android_log_write(ANDROID_LOG_INFO, "OpenAxe", line.c_str());
}

// Android's picker can't block. File import goes through WebChromeClient SAF (#563).
std::string PickModelFile() { return ""; }

// ── Android MidiManager bridge (issue #564) ────────────────────────────────

struct MidiInput::Impl {
  explicit Impl(MidiRouter& r) : router(r) {}
  MidiRouter& router;
  bool started = false;
};

MidiInput::MidiInput(MidiRouter& router) : impl_(std::make_unique<Impl>(router)) {
  std::lock_guard<std::mutex> lock(g_midi_router_mutex);
  g_midi_router = &router;
}

MidiInput::~MidiInput() {
  std::lock_guard<std::mutex> lock(g_midi_router_mutex);
  if (impl_ && g_midi_router == &impl_->router) g_midi_router = nullptr;
}

bool MidiInput::Start() {
  if (!impl_) return false;
  impl_->started = true;
  return true;
}

std::string MidiInput::Backend() const {
  return (impl_ && impl_->started) ? "android_midi" : "";
}

std::string AndroidMidiAddPort(uint64_t handle, const std::string& name) {
  std::lock_guard<std::mutex> lock(g_midi_router_mutex);
  if (!g_midi_router) return {};
  const std::string id = g_midi_router->AddPort(name, handle);
  WriteLog("midi: connected '" + id + "'");
  return id;
}

void AndroidMidiRemovePort(uint64_t handle, const std::string& name) {
  std::lock_guard<std::mutex> lock(g_midi_router_mutex);
  if (!g_midi_router) return;
  g_midi_router->RemovePort(name, handle);
  WriteLog("midi: disconnected '" + name + "'");
}

void AndroidMidiOnPacket(const std::string& port_id, const uint8_t* data, size_t count) {
  if (!data || count == 0 || port_id.empty()) return;
  std::lock_guard<std::mutex> lock(g_midi_router_mutex);
  if (!g_midi_router) return;

  const int64_t now_ns = SteadyNowNs();
  uint8_t running_status = 0;
  size_t i = 0;
  while (i < count) {
    const uint8_t b = data[i];
    if (b >= 0xF8) {
      g_midi_router->OnMessage(port_id, &b, 1, now_ns);
      ++i;
      continue;
    }
    if (b == 0xF0) {
      // Skip SysEx until 0xF7 or next non-realtime status byte.
      running_status = 0;
      ++i;
      while (i < count && data[i] != 0xF7 && (data[i] < 0x80 || data[i] >= 0xF8)) ++i;
      if (i < count && data[i] == 0xF7) ++i;
      continue;
    }

    uint8_t status = 0;
    if (b >= 0x80) {
      status = b;
      ++i;
      if (status < 0xF0) running_status = status;
      else running_status = 0;
    } else if (running_status >= 0x80) {
      status = running_status;
    } else {
      ++i;
      continue;
    }

    const int len = MidiMessageLength(status);
    if (len <= 0) continue;
    const size_t data_bytes = static_cast<size_t>(len - 1);
    if (i + data_bytes > count) break;

    uint8_t msg[3] = {status, 0, 0};
    for (size_t k = 0; k < data_bytes; ++k) msg[1 + k] = data[i + k];
    i += data_bytes;
    g_midi_router->OnMessage(port_id, msg, static_cast<size_t>(len), now_ns);
  }
}

}  // namespace openaxe_desktop
