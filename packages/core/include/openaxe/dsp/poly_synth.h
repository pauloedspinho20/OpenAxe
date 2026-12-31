#pragma once

// Poly Synth voice engine: an eight-voice, two-oscillator analog-style
// polysynth. The signal and control architecture follows the published
// Behringer PRO-800 main-board schematics
// (github.com/MusicTribeOpenSource/PRO800-Firmware-Packer, Schematics/):
//
//   - per voice: oscillator A, oscillator B, a 24 dB/oct low-pass and a VCA,
//     each with its own control voltage;
//   - shared by all voices: pulse widths, resonance, mixer levels, one noise
//     source and one LFO (triangle/square) to pitch, pulse width and filter;
//   - oscillator A hard-synced to B, and "poly-mod": each voice's filter
//     envelope and oscillator B modulating oscillator A's pitch and the filter;
//   - envelopes and glide computed at a control rate, then smoothed by the
//     sample-and-hold outputs' RC (2k2 / 330 nF, 0.73 ms).
//
// The schematics cover the control side only: the voice board's analog values
// are not published, so the oscillators and the filter are our own models, not
// a component-level emulation. No code comes from that repository.
//
// Threading: as MonoSynth - everything belongs to the audio thread. Reset()
// allocates and must not run concurrently with Process(); nothing else does.

#include <cstdint>
#include <memory>

namespace openaxe::dsp {

// Oscillator shapes sum, as the panel's switches do: any mix of these bits.
inline constexpr int32_t kPolyShapeSaw = 1;
inline constexpr int32_t kPolyShapeTriangle = 2;
inline constexpr int32_t kPolyShapePulse = 4;

struct PolySynthParams {
  // Oscillators.
  float osc_octave[2] = {0.0f, 0.0f};  // -2..+2 (32' .. 2')
  int32_t osc_shape[2] = {kPolyShapeSaw, kPolyShapeSaw};
  float osc_b_detune = 0.07f;          // semitones
  float pulse_width[2] = {0.5f, 0.5f}; // 0.05..0.95
  bool sync = false;                   // B's cycle restarts A's
  // Mixer.
  float osc_level[2] = {0.8f, 0.8f};
  float noise_level = 0.0f;
  // Filter.
  float cutoff_hz = 1400.0f;
  float resonance = 0.2f;   // self-oscillates near 1
  float env_amount = 0.4f;  // 0..1 = 0..+6 octaves
  float kbd_track = 0.5f;   // 0..1
  // Envelopes, ms and 0..1.
  float f_attack_ms = 5.0f, f_decay_ms = 600.0f, f_sustain = 0.4f, f_release_ms = 500.0f;
  float a_attack_ms = 5.0f, a_decay_ms = 600.0f, a_sustain = 0.8f, a_release_ms = 400.0f;
  // LFO, one for all voices.
  float lfo_hz = 4.0f;
  float lfo_amount = 0.0f;
  bool lfo_square = false;
  bool lfo_pitch = false, lfo_pw = false, lfo_filter = false;
  // Poly-mod, per voice.
  float pmod_env = 0.0f;
  float pmod_osc_b = 0.0f;
  bool pmod_pitch = false, pmod_filter = false;
  // Performance.
  bool unison = false;           // every voice on the last note
  float unison_cents = 8.0f;     // spread of the outer voices
  float glide_s = 0.0f;
  float bend_range = 2.0f;
  float velocity_amount = 0.5f;
  float character = 0.2f;        // mixer drive, drift and voice-to-voice tolerance
  float tune_cents = 0.0f;
  int32_t octave = 0;
  // Output.
  float blend = 1.0f;     // 0 = dry input only, 1 = synth only
  float level_db = 0.0f;
};

class PolySynth {
 public:
  static constexpr int kVoices = 8;
  static constexpr int kMaxEvents = 256;

  PolySynth();
  ~PolySynth();
  PolySynth(const PolySynth&) = delete;
  PolySynth& operator=(const PolySynth&) = delete;

  void Reset(double sample_rate);
  // Changing `unison` releases whatever sounds.
  void SetParams(const PolySynthParams& params);

  // Events, `offset` frames from the start of the next Process() call; one
  // past that call's end waits for a later one. They reach the voices at the
  // next control tick (within 0.17 ms). With kMaxEvents waiting, a new one is
  // dropped and counted.
  void NoteOn(int offset, int note, float velocity);  // 0..1; 0 is a note-off
  void NoteOff(int offset, int note);
  void AllNotesOff(int offset);
  void PitchBend(int offset, float value);  // -1..+1
  void ModWheel(int offset, float value);   // 0..1, overrides lfo_amount until SetParams changes it
  void Expression(int offset, float value); // 0..1, output volume
  void Sustain(int offset, bool down);
  // The audio tracker's note: one at a time, each on a voice of its own so the
  // one before can ring out.
  void TrackedOn(int offset, float semitones, float velocity);
  void TrackedPitch(int offset, float semitones);
  void TrackedOff(int offset);
  int DroppedEvents() const;

  // Real-time safe. Mono in, one mono output. The dry side of the blend is
  // delayed by LatencySamples() to stay in phase with the synth's.
  void Process(const float* input, float* output, int num_frames);

  int LatencySamples() const;
  int ActiveVoices() const;  // sounding, releases included
  int GatedVoices() const;   // held

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
