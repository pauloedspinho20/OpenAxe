#pragma once

// Mono Synth voice engine (issue #590, epic #588): a subtractive synthesizer
// following the Minimoog Model D signal architecture - three oscillators, a
// mixer with noise and an external input, a 24 dB/oct ladder filter with its
// own contour, a loudness contour, glide and a modulation mix. This is the DSP
// only; the grid block, its param schema and the MIDI/tracker plumbing land in
// later issues (#592, #593, #591).
//
// Threading: everything here belongs to ONE thread, the audio thread. The
// block wrapper copies its atomically-published params into SetParams() and
// forwards note events right before Process(), the same way every other
// openaxe::dsp class is driven. Reset() allocates and must not run
// concurrently with Process(); nothing else allocates.
//
// Voices: up to kMaxVoices independent voices (one per string in the future
// hex mode, #597). In the normal mono mode only voice 0 sounds and every note
// event goes to it. Each voice has its own note stack, so key priority and
// legato behave per voice.

#include <cstdint>
#include <memory>

namespace openaxe::dsp {

// The six Model D shapes. OSC3 offers kReverseSaw in place of kShark on the
// original panel; here any oscillator can use any shape.
enum class SynthWave : int32_t {
  kTriangle = 0,
  kShark = 1,  // triangle/saw hybrid
  kSaw = 2,
  kSquare = 3,
  kWidePulse = 4,    // 30% duty
  kNarrowPulse = 5,  // 15% duty
  kReverseSaw = 6,
};

// Footage relative to the played key: 8' sounds the note, 16' an octave down,
// 32' two down, 4'/2' one/two up. kLo is sub-audio: the oscillator runs at
// MonoSynthParams::lfo_hz and ignores the keyboard (OSC3 as an LFO).
enum class OscRange : int32_t {
  kLo = 0,
  k32 = 1,
  k16 = 2,
  k8 = 3,
  k4 = 4,
  k2 = 5,
};

enum class KeyPriority : int32_t {
  kLast = 0,  // default: the most recent key held wins
  kLow = 1,   // Model D behaviour
  kHigh = 2,
};

enum class AmpSource : int32_t {
  kContour = 0,  // the loudness contour (ADS + release switch)
  kInput = 1,    // the VCA follows the input's own dynamics
};

struct MonoSynthParams {
  // Oscillators.
  OscRange osc_range[3] = {OscRange::k8, OscRange::k8, OscRange::k16};
  SynthWave osc_wave[3] = {SynthWave::kSaw, SynthWave::kSaw, SynthWave::kTriangle};
  bool osc3_key_track = true;  // off: OSC3 drones at its range, independent of the key
  float osc2_detune = 0.07f;   // semitones, -7..+7
  float osc3_detune = 0.0f;    // semitones, -7..+7
  // Mixer (0..1 each).
  float osc_level[3] = {1.0f, 0.8f, 0.0f};
  float noise_level = 0.0f;
  bool pink_noise = false;
  float ext_level = 0.0f;  // the block's input, straight into the filter
  // Filter.
  float cutoff_hz = 1200.0f;     // 20..20000
  float emphasis = 0.3f;         // 0..1, self-oscillates near 1
  float contour_amount = 0.5f;   // 0..1 = 0..+4 octaves of filter-contour sweep
  float kbd_track = 1.0f / 3.0f; // 0..1, 1 = cutoff follows the key 1:1
  float f_attack_ms = 5.0f;
  float f_decay_ms = 300.0f;
  float f_sustain = 0.3f;
  // Loudness contour.
  float a_attack_ms = 2.0f;
  float a_decay_ms = 400.0f;
  float a_sustain = 0.8f;
  // Model D "decay" switch: on, the release takes the decay time; off, a
  // short fixed release.
  bool release_on_decay = true;
  // Performance.
  float glide_s = 0.0f;        // portamento time constant, 0..5 s
  float mod_mix = 0.0f;        // 0 = OSC3/LFO, 1 = noise
  float mod_amount = 0.0f;     // the mod wheel, 0..1
  bool mod_osc = false;        // modulation -> oscillator pitch
  bool mod_filter = false;     // modulation -> cutoff
  float lfo_hz = 5.0f;         // rate of any oscillator in kLo range
  float bend_range = 2.0f;     // semitones
  float velocity_amount = 0.5f;  // how much velocity/pick strength scales level and contour
  float character = 0.2f;      // 0..1: oscillator drift, mixer saturation, filter drive
  float tune_cents = 0.0f;     // -100..+100
  int32_t octave = 0;          // -2..+2, transposes every note
  KeyPriority key_priority = KeyPriority::kLast;
  bool multi_trigger = false;  // false: legato notes don't retrigger the contours
  AmpSource amp_source = AmpSource::kContour;
  // Output.
  float blend = 1.0f;     // 0 = dry input only, 1 = synth only
  float level_db = 0.0f;  // -60..+12
};

class MonoSynth {
 public:
  static constexpr int kMaxVoices = 6;
  // Note events accepted per Process() call; extra events are dropped and
  // counted (DroppedEvents()).
  static constexpr int kMaxEventsPerBlock = 256;

  MonoSynth();
  ~MonoSynth();
  MonoSynth(const MonoSynth&) = delete;
  MonoSynth& operator=(const MonoSynth&) = delete;

  // Allocates. Clears every voice. max_block_size bounds nothing (Process
  // slices internally); it only sizes the working buffers.
  void Reset(double sample_rate, int max_block_size);

  void SetParams(const MonoSynthParams& params);
  const MonoSynthParams& Params() const;

  // Voices that sound: 1 in mono mode, up to kMaxVoices in hex mode. Voices
  // above the count are released.
  void SetVoiceCount(int count);
  int VoiceCount() const;

  // ── Note events for the NEXT Process() call ─────────────────────────────
  // `offset` is the frame within that block (clamped to it). Events must be
  // queued in non-decreasing offset order per call. `voice` is 0 in mono mode.
  void NoteOn(int offset, int note, float velocity, int voice = 0);  // velocity 0..1
  void NoteOff(int offset, int note, int voice = 0);
  void AllNotesOff(int offset);
  void PitchBend(int offset, float value);     // -1..+1, all voices
  void ModWheel(int offset, float value);      // 0..1, overrides mod_amount until SetParams changes it
  void Sustain(int offset, bool down);         // CC64, all voices
  // Continuous pitch from the audio tracker (#591): drives one voice
  // directly, bypassing its note stack. `semitones` is a fractional MIDI
  // note; a rising `gate` triggers the contours at `velocity`, a falling one
  // releases them.
  void TrackedPitch(int offset, float semitones, bool gate, float velocity, int voice = 0);
  int DroppedEvents() const;

  // Real-time safe. `input` is the block's mono input (the instrument: EXT
  // channel, dry signal and the input-dynamics VCA); `output` is two
  // channels. Delays the dry signal by LatencySamples() so blend stays
  // phase-aligned with the oversampled synth path.
  void Process(const float* input, float* const* output, int num_frames);

  // Base-rate latency of the synth path (the 2x oversampler's).
  int LatencySamples() const;

  // Introspection for tests and the UI: the voice's current pitch in
  // fractional MIDI notes (after glide, before bend/modulation) and whether
  // its gate is open.
  float VoicePitch(int voice) const;
  bool VoiceGate(int voice) const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
