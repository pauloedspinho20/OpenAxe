#pragma once

// Real-time audio-to-MIDI for guitar and bass (issue #591, epic #588).
//
// Turns a monophonic instrument signal into note events and a continuous
// pitch, on the audio thread, with no allocation after Reset(). It is the
// note source for the Mono Synth block when it follows the instrument, and
// is written so it can later drive a MIDI output too.
//
// How it works (docs/plans/synth-block.md section 4):
//   1. Attacks, at the full sample rate, from three cues: the level rising
//      over its recent average; a pick transient (a burst in a high band the
//      ringing string has already lost); and, while a note sounds, the
//      signal no longer matching itself one period earlier. The last catches
//      a pick that is no louder than the note it replaces, from its first
//      samples.
//   2. Pitch: the input is band-limited and decimated to an analysis rate
//      chosen per profile, then a normalized difference function (the McLeod
//      NSDF) is kept up to date incrementally for every candidate lag, over
//      two windows: a short one (half a period, 2 ms at least) and a long
//      one (a period). Every millisecond the tracker reads them, using only
//      data since the attack.
//   3. A small state machine turns readings into events. A note opens on
//      the long window's first confident reading, or on two agreeing short
//      ones; it never opens on a guess. While it sounds, the peak near its
//      own period is followed first (bends, vibrato); a change of note needs
//      agreeing readings, more for an octave. An attack seen only by the
//      period cue that lands on another note with no pick transient and no
//      change of level is a hammer-on or pull-off: a pitch change, not a new
//      note.
//
// Threading: one thread (the audio thread) owns the object. Reset() and
// SetConfig()'s profile change allocate/rebuild and must not run
// concurrently with Process(); every other setting is plain data read at the
// next Process().

#include <cstdint>
#include <memory>

namespace openaxe::dsp {

enum class TrackerProfile : int32_t {
  kGuitar = 0,    // E2-E6 (6-string)
  kBaritone = 1,  // B1 and up (7-string, baritone)
  kBass = 2,      // B0-G4 (4/5-string bass); the lowest notes take longest (a B0 period is 32 ms)
};

enum class TrackerPitchMode : int32_t {
  kQuantize = 0,  // nearest semitone, steps like a keyboard
  kBend = 1,      // note fixed at the attack, bends and vibrato on top
  kFree = 2,      // the continuous pitch
};

struct PitchTrackerConfig {
  TrackerProfile profile = TrackerProfile::kGuitar;
  TrackerPitchMode pitch_mode = TrackerPitchMode::kQuantize;
  // 0..1. Higher = quieter notes open the gate (threshold from -24 down to
  // -72 dBFS).
  float sensitivity = 0.5f;
  float tune_cents = 0.0f;  // reference for quantizing (A4 = 440 Hz * 2^(c/1200))
};

struct TrackerEvent {
  enum Type : int32_t {
    kNoteOn = 0,   // pitch, velocity
    kPitch = 1,    // pitch changed while the note sounds (legato, bend, vibrato)
    kNoteOff = 2,
  };
  int32_t offset = 0;  // frame within the Process() block
  Type type = kNoteOn;
  float pitch = 0.0f;     // fractional MIDI note (already mapped by pitch_mode)
  float velocity = 0.0f;  // 0..1, from the attack strength
};

class PitchTracker {
 public:
  PitchTracker();
  ~PitchTracker();
  PitchTracker(const PitchTracker&) = delete;
  PitchTracker& operator=(const PitchTracker&) = delete;

  // Allocates. Must be called before Process(), and again on a sample rate
  // change.
  void Reset(double sample_rate);

  // A profile change rebuilds the analysis (allocates); the other fields are
  // read at the next Process().
  void SetConfig(const PitchTrackerConfig& config);
  const PitchTrackerConfig& Config() const;

  // Real-time safe. Analyses `num_frames` of mono input and writes up to
  // `max_events` events (in offset order) into `events`; returns how many.
  // Events beyond max_events are dropped and counted in DroppedEvents().
  int Process(const float* input, int num_frames, TrackerEvent* events, int max_events);

  // State after the last Process(), for the UI and for tests.
  bool Gate() const;
  float Pitch() const;       // mapped pitch of the sounding note, fractional MIDI (0 when none)
  float RawPitch() const;    // last confident continuous reading, fractional MIDI
  float Confidence() const;  // 0..1 clarity of the last reading
  int DroppedEvents() const;

  // The analysis rate the current profile runs at (for tests/benchmarks).
  double AnalysisRate() const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
