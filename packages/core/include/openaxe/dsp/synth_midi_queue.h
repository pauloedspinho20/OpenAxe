#pragma once

// The MIDI note path into synth blocks (issue #593): raw MIDI bytes from a
// front end (Web MIDI in the worklet, the plugin host's event list, the
// desktop's MIDI ports) become timestamped channel messages that the engine
// drains at the start of each Process() and fans out to its synth blocks.
//
// Producer side (Push*): one thread at a time - whichever thread the front
// end delivers MIDI on. Lock-free and allocation-free, never blocks: when the
// ring is full the newest message overwrites the oldest one the consumer has
// not read yet, and the consumer counts it as dropped.
//
// Consumer side (Drain): the audio thread.
//
// Each slot is a pair of atomics (a sequence number and the packed message),
// read seqlock-style, so a slot overwritten mid-read is detected and dropped
// rather than torn.

#include <array>
#include <atomic>
#include <cstdint>

namespace openaxe::dsp {

class SynthMidiQueue {
 public:
  static constexpr int kCapacity = 1024;  // power of two

  // One complete channel message (status 0x80..0xEF with its data bytes),
  // or one of the two system messages the synth acts on: 0xFC (transport
  // stop) and 0xFF (reset), both meaning "all notes off".
  struct Event {
    int32_t offset = 0;  // frames from the start of the next Process() call
    uint8_t status = 0;
    uint8_t data1 = 0;
    uint8_t data2 = 0;
  };

  // Parses a byte stream - one message, several, or a fragment - with
  // running status. SysEx is skipped; system realtime bytes other than stop
  // and reset are ignored, wherever they appear. Every message parsed from
  // this call is stamped `sample_offset` (clamped to >= 0).
  void Push(const uint8_t* data, int size, int sample_offset);
  void PushEvent(const Event& event);

  // Moves every message pushed so far (oldest first) into `out`, up to
  // `max_events`; what doesn't fit stays queued. Returns the count.
  int Drain(Event* out, int max_events);

  // Messages lost to overflow since construction.
  uint64_t Dropped() const { return dropped_.load(std::memory_order_relaxed); }

 private:
  struct Slot {
    std::atomic<uint64_t> seq{0};  // 2*index+1 while writing, 2*index+2 when written
    std::atomic<uint64_t> payload{0};
  };
  std::array<Slot, kCapacity> slots_{};
  std::atomic<uint64_t> write_{0};
  uint64_t read_ = 0;  // consumer only
  std::atomic<uint64_t> dropped_{0};

  // Parser state - producer only.
  uint8_t running_ = 0;
  uint8_t pending_[2] = {0, 0};
  int pending_count_ = 0;
  bool in_sysex_ = false;
};

}  // namespace openaxe::dsp
