#include "openaxe/dsp/synth_midi_queue.h"

#include <algorithm>

namespace openaxe::dsp {

namespace {

constexpr uint64_t kMask = SynthMidiQueue::kCapacity - 1;
static_assert((SynthMidiQueue::kCapacity & (SynthMidiQueue::kCapacity - 1)) == 0);

uint64_t Pack(const SynthMidiQueue::Event& e) {
  return static_cast<uint64_t>(static_cast<uint32_t>(std::max(e.offset, 0))) |
         (static_cast<uint64_t>(e.status) << 32) | (static_cast<uint64_t>(e.data1) << 40) |
         (static_cast<uint64_t>(e.data2) << 48);
}

SynthMidiQueue::Event Unpack(uint64_t v) {
  SynthMidiQueue::Event e;
  e.offset = static_cast<int32_t>(v & 0x7FFFFFFFu);
  e.status = static_cast<uint8_t>(v >> 32);
  e.data1 = static_cast<uint8_t>(v >> 40);
  e.data2 = static_cast<uint8_t>(v >> 48);
  return e;
}

// Data bytes that follow a channel status.
int DataBytes(uint8_t status) {
  const uint8_t type = status & 0xF0;
  return type == 0xC0 || type == 0xD0 ? 1 : 2;
}

}  // namespace

void SynthMidiQueue::PushEvent(const Event& event) {
  const uint64_t index = write_.load(std::memory_order_relaxed);
  Slot& slot = slots_[index & kMask];
  slot.seq.store(2 * index + 1, std::memory_order_relaxed);
  std::atomic_thread_fence(std::memory_order_release);
  slot.payload.store(Pack(event), std::memory_order_relaxed);
  slot.seq.store(2 * index + 2, std::memory_order_release);
  write_.store(index + 1, std::memory_order_release);
}

void SynthMidiQueue::Push(const uint8_t* data, int size, int sample_offset) {
  if (!data || size <= 0) return;
  const int offset = std::max(sample_offset, 0);
  for (int i = 0; i < size; ++i) {
    const uint8_t b = data[i];
    if (b >= 0xF8) {  // system realtime: may appear anywhere, even inside SysEx
      if (b == 0xFC || b == 0xFF) PushEvent({offset, b, 0, 0});
      continue;
    }
    if (b == 0xF0) {
      in_sysex_ = true;
      running_ = 0;
      continue;
    }
    if (b == 0xF7) {
      in_sysex_ = false;
      continue;
    }
    if (b & 0x80) {
      in_sysex_ = false;
      pending_count_ = 0;
      // System common (F1..F6) cancels running status and carries nothing
      // the synth uses; its data bytes are skipped as orphans below.
      running_ = b < 0xF0 ? b : 0;
      continue;
    }
    if (in_sysex_ || running_ == 0) continue;  // SysEx payload / orphan data byte
    pending_[pending_count_++] = b;
    if (pending_count_ == DataBytes(running_)) {
      PushEvent({offset, running_, pending_[0], pending_count_ > 1 ? pending_[1] : uint8_t{0}});
      pending_count_ = 0;  // running status stays for the next message
    }
  }
}

int SynthMidiQueue::Drain(Event* out, int max_events) {
  const uint64_t written = write_.load(std::memory_order_acquire);
  if (written - read_ > kCapacity) {
    // Lapped: everything older than the ring's span was overwritten.
    dropped_.fetch_add(written - kCapacity - read_, std::memory_order_relaxed);
    read_ = written - kCapacity;
  }
  int count = 0;
  while (read_ < written && count < max_events) {
    const Slot& slot = slots_[read_ & kMask];
    const uint64_t expected = 2 * read_ + 2;
    const uint64_t before = slot.seq.load(std::memory_order_acquire);
    const uint64_t payload = slot.payload.load(std::memory_order_relaxed);
    std::atomic_thread_fence(std::memory_order_acquire);
    const uint64_t after = slot.seq.load(std::memory_order_relaxed);
    if (before == expected && after == expected) {
      out[count++] = Unpack(payload);
    } else {
      dropped_.fetch_add(1, std::memory_order_relaxed);  // overwritten while we read it
    }
    ++read_;
  }
  return count;
}

}  // namespace openaxe::dsp
