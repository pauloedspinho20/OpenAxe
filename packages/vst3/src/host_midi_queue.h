#pragma once

#include <array>
#include <atomic>
#include <cstdint>
#include <vector>

namespace openaxe_vst3 {

// What the engine leaves alone while the window is open: a pedal pressed to learn or
// edit a mapping, and notes played into the tab editor or THEORY, must not act on the
// rig as well.
enum class MidiHold : int { kNone, kNotes, kAll };

// Only presses. A switch let go always counts, or one pressed just before would stay held.
inline bool IsHeldBack(MidiHold hold, uint8_t status, uint8_t value) {
  const int type = status & 0xF0;
  if (hold == MidiHold::kNone) return false;
  if (type == 0x90) return value > 0;
  if (hold == MidiHold::kNotes) return false;
  return type == 0xC0 || (type == 0xB0 && value >= 64);
}

// The DAW's MIDI on its way to the plugin window (issue #712), for MIDI Learn, knobs
// and preset changes. One writer (the audio thread, which never waits) and one reader.
// Messages that arrive while it is full are dropped: a window that is not reading has
// no use for old ones.
class HostMidiQueue {
 public:
  void Push(uint8_t status, uint8_t data1, uint8_t data2) {
    const uint32_t write = write_.load(std::memory_order_relaxed);
    if (write - read_.load(std::memory_order_acquire) >= kSize) return;
    slots_[write % kSize] = {status, data1, data2};
    write_.store(write + 1, std::memory_order_release);
  }

  std::vector<std::array<uint8_t, 3>> Drain() {
    std::vector<std::array<uint8_t, 3>> out;
    uint32_t read = read_.load(std::memory_order_relaxed);
    const uint32_t write = write_.load(std::memory_order_acquire);
    for (; read != write; ++read) out.push_back(slots_[read % kSize]);
    read_.store(read, std::memory_order_release);
    return out;
  }

 private:
  static constexpr uint32_t kSize = 256;
  std::array<std::array<uint8_t, 3>, kSize> slots_{};
  std::atomic<uint32_t> write_{0};
  std::atomic<uint32_t> read_{0};
};

}  // namespace openaxe_vst3
