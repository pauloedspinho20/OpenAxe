#pragma once

// What plays a polyphonic synth block (PolySynthBlock, FmSynthBlock): MIDI
// messages on its channel, and the pitch of its own input. `Synth` is the voice
// engine; both have the same note calls.

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>

#include "openaxe/dsp/pitch_tracker.h"
#include "openaxe/dsp/synth_block.h"

namespace openaxe::dsp::internal {

template <typename Synth>
class SynthNoteInput {
 public:
  void Reset(double sample_rate) {
    for (int i = 0; i < 3; ++i) {
      PitchTrackerConfig tc;
      tc.profile = static_cast<TrackerProfile>(i);
      trackers_[static_cast<size_t>(i)].Reset(sample_rate);
      trackers_[static_cast<size_t>(i)].SetConfig(tc);
    }
    tracked_gate_ = false;
    key_channel_.fill(0);
    hz_.store(0.0f);
    confidence_.store(0.0f);
    gate_.store(false);
  }

  // When the source or the channel the block listens to becomes another one.
  void SetSource(Synth& synth, int source, int channel) {
    const bool source_changed = source != static_cast<int>(source_);
    const bool channel_changed = channel != channel_;
    source_ = static_cast<SynthSource>(source);
    channel_ = channel;
    if (source_changed) {
      AllNotesOff(synth, 0);  // whatever the old source was holding
      key_channel_.fill(0);
    }
    if (source_changed || channel_changed) {
      // The block may never hear the pedal or the bend wheel let go.
      synth.Sustain(0, false);
      synth.PitchBend(0, 0.0f);
    }
  }

  void SetTracking(Synth& synth, int profile, int pitch_mode, float sensitivity) {
    if (profile != active_) {
      if (tracked_gate_) synth.TrackedOff(0);
      tracked_gate_ = false;
      active_ = profile;
    }
    PitchTrackerConfig tc;
    tc.profile = static_cast<TrackerProfile>(active_);
    tc.pitch_mode = static_cast<TrackerPitchMode>(pitch_mode);
    tc.sensitivity = sensitivity;
    trackers_[static_cast<size_t>(active_)].SetConfig(tc);  // same profile: no rebuild
  }

  void AllNotesOff(Synth& synth, int offset) {
    synth.AllNotesOff(offset);
    tracked_gate_ = false;
  }

  // `resting_wheel` is what ModWheel() goes back to on a controller reset.
  void Midi(Synth& synth, int offset, uint8_t status, uint8_t data1, uint8_t data2, float resting_wheel) {
    if (source_ == SynthSource::kPitch) return;
    if (status == 0xFC || status == 0xFF) {  // transport stop / reset: on every channel
      synth.AllNotesOff(offset);
      return;
    }
    if (status < 0x80 || status >= 0xF0) return;
    const int type = status & 0xF0;
    const int channel = (status & 0x0F) + 1;
    const int number = data1 & 0x7F;
    const int value = data2 & 0x7F;
    const bool key_down = type == 0x90 && value > 0;
    const bool key_up = type == 0x80 || (type == 0x90 && value == 0);
    uint8_t& key = key_channel_[static_cast<size_t>(number)];
    if (channel_ != 0 && channel_ != channel && !(key_up && key == channel)) return;
    if (key_down) {
      key = static_cast<uint8_t>(channel);
      synth.NoteOn(offset, number, Unit(value));
    } else if (key_up) {
      key = 0;
      synth.NoteOff(offset, number);
    } else if (type == 0xB0) {
      switch (number) {
        case 1: wheel_ = Unit(value); ModSources(synth, offset); break;
        case 2: breath_ = Unit(value); ModSources(synth, offset); break;
        case 11: synth.Expression(offset, Unit(value)); break;
        case 64: synth.Sustain(offset, value >= 64); break;
        case 120:
        case 123: synth.AllNotesOff(offset); break;
        case 121:  // reset all controllers: back to the panel's own modulation
          wheel_ = breath_ = pressure_ = 0.0f;
          synth.ModWheel(offset, resting_wheel);
          synth.PitchBend(offset, 0.0f);
          synth.Sustain(offset, false);
          synth.Expression(offset, 1.0f);
          break;
        default: break;
      }
    } else if (type == 0xD0) {
      pressure_ = Unit(number);
      ModSources(synth, offset);
    } else if (type == 0xE0) {
      synth.PitchBend(offset, static_cast<float>(((value << 7) | number) - 8192) / 8192.0f);
    }
  }

  void Track(Synth& synth, const float* in, int n) {
    if (source_ == SynthSource::kMidi) return;
    const int count = trackers_[static_cast<size_t>(active_)].Process(in, n, events_.data(), static_cast<int>(events_.size()));
    for (int e = 0; e < count; ++e) {
      const TrackerEvent& ev = events_[static_cast<size_t>(e)];
      switch (ev.type) {
        case TrackerEvent::kNoteOn:
          synth.TrackedOn(ev.offset, ev.pitch, ev.velocity);
          tracked_gate_ = true;
          break;
        case TrackerEvent::kPitch:
          if (tracked_gate_) synth.TrackedPitch(ev.offset, ev.pitch);
          break;
        case TrackerEvent::kNoteOff:
          synth.TrackedOff(ev.offset);
          tracked_gate_ = false;
          break;
      }
    }
  }

  void Publish() {
    const PitchTracker& tracker = trackers_[static_cast<size_t>(active_)];
    const bool on = source_ != SynthSource::kMidi;
    const float raw = on && tracker.Gate() ? tracker.RawPitch() : 0.0f;
    hz_.store(raw > 0.0f ? 440.0f * std::exp2((raw - 69.0f) / 12.0f) : 0.0f, std::memory_order_relaxed);
    confidence_.store(on ? tracker.Confidence() : 0.0f, std::memory_order_relaxed);
    gate_.store(on && tracker.Gate(), std::memory_order_relaxed);
  }

  SynthTracking Tracking() const {  // any thread
    return {hz_.load(std::memory_order_relaxed), confidence_.load(std::memory_order_relaxed),
            gate_.load(std::memory_order_relaxed)};
  }

 private:
  static float Unit(int value) { return static_cast<float>(value) / 127.0f; }
  // Mod wheel, breath and pressure: the strongest wins.
  void ModSources(Synth& synth, int offset) { synth.ModWheel(offset, std::max({wheel_, breath_, pressure_})); }

  SynthSource source_ = SynthSource::kBoth;
  int channel_ = 0;  // 0 omni
  // One per profile, built in Reset: switching must not allocate.
  std::array<PitchTracker, 3> trackers_;
  int active_ = 0;
  bool tracked_gate_ = false;
  std::array<TrackerEvent, 64> events_{};
  float wheel_ = 0.0f, breath_ = 0.0f, pressure_ = 0.0f;
  // The channel each held key came in on, 0 = up, so that its key-up is heard
  // even if the block has moved to another channel since.
  std::array<uint8_t, 128> key_channel_{};
  std::atomic<float> hz_{0.0f};
  std::atomic<float> confidence_{0.0f};
  std::atomic<bool> gate_{false};
};

}  // namespace openaxe::dsp::internal
