#pragma once

// FM Synth voice engine (epic #854): sixteen voices of six operators in the
// 32 algorithms of the Yamaha DX7, whose patches it plays, plus what that
// instrument never had: eight operator waves, a filter per voice, stereo,
// unison, and the player's own instrument as a modulator.
//
// The engine is our own, in floating point and at twice the sample rate. The
// numbers that make a patch sound as written (level, rate, velocity and
// scaling curves) follow the measurements in Google's
// music-synthesizer-for-android (Apache-2.0, THIRD_PARTY_NOTICES.md).
//
// Threading: as PolySynth - everything belongs to the audio thread, except
// OperatorLevel(). Reset() allocates; nothing else does.

#include <array>
#include <cstdint>
#include <memory>

namespace openaxe::dsp {

inline constexpr int kFmOperators = 6;

// One operator's settings, `op * kFmOpFieldCount` from the start of a patch's
// fields. Operator 1 comes first. Values are the DX7's own unless noted.
enum FmOpField : int {
  kFmRate1 = 0, kFmRate2, kFmRate3, kFmRate4,       // 0..99
  kFmLevel1, kFmLevel2, kFmLevel3, kFmLevel4,       // 0..99
  kFmBreakPoint,                                    // 0..99, 39 = C3 (MIDI 60)
  kFmLeftDepth, kFmRightDepth,                      // 0..99
  kFmLeftCurve, kFmRightCurve,                      // 0 -lin, 1 -exp, 2 +exp, 3 +lin
  kFmRateScaling,                                   // 0..7
  kFmAmpSens,                                       // 0..3
  kFmVelSens,                                       // 0..7
  kFmFixed,                                         // 0 ratio, 1 fixed frequency
  kFmCoarse,                                        // 0..31
  kFmFine,                                          // 0..99
  kFmDetune,                                        // -7..7
  kFmWave,                                          // FmWave
  kFmOn,                                            // 0/1
  kFmOpFieldCount,
};

// The rest of a patch. Ordinals are ABI (OpenAxeFmSynthConfigField in api.h)
// and continue the operators': append only.
enum FmField : int {
  kFmAlgorithm = kFmOperators * kFmOpFieldCount,    // 1..32
  kFmOscSync,                                       // 0/1: each note restarts the phases
  kFmPitchRate1, kFmPitchRate2, kFmPitchRate3, kFmPitchRate4,
  kFmPitchLevel1, kFmPitchLevel2, kFmPitchLevel3, kFmPitchLevel4,  // 50 = no shift
  kFmLfoWave,                                       // 0 tri, 1 saw down, 2 saw up, 3 square, 4 sine, 5 S&H
  kFmLfoSync,                                       // 0/1: each note restarts it
  kFmLfoDelay,                                      // 0..99
  kFmLfoPitchSens,                                  // 0..7
  kFmLfoDivision,                                   // 0 = free, else FmDivisionBeats
  kFmFilterOn,                                      // 0/1
  kFmFilterKeys,                                    // 0..100 %
  kFmTranspose,                                     // -24..24 semitones
  kFmTune,                                          // -100..100 cents
  kFmBendRange,                                     // 0..12 semitones
  kFmUnison,                                        // 0/1: four voices a note
  kFmInputTarget,                                   // input_mod goes to 0 the carriers, 1 the top modulators
  // Who plays it, read by the block only.
  kFmSource,                                        // SynthSource
  kFmMidiChannel,                                   // 0 omni, 1..16
  kFmTrackProfile,                                  // TrackerProfile
  kFmPitchMode,                                     // TrackerPitchMode
  kFmFieldCount,
};

enum FmWave : int {
  kFmSine = 0,
  kFmSquaredSine,   // sin * |sin|
  kFmHalfSine,      // the positive half, then silence
  kFmHalfSquared,
  kFmDoubleSine,    // a whole sine in the first half, then silence
  kFmDoubleSquared,
  kFmDoubleHalf,    // two positive humps in the first half, then silence
  kFmDoubleHalfSquared,
  kFmWaveCount,
};

using FmFields = std::array<int32_t, kFmFieldCount>;

constexpr int FmOp(int op, int field) { return op * kFmOpFieldCount + field; }

// The range of a field and what a new block holds. Unknown fields: all 0.
struct FmFieldRange {
  int32_t min, max, fallback;
};
FmFieldRange FmRange(int field);
FmFields FmDefaultFields();

// How long an LFO division is in quarter notes; 0 for none.
float FmDivisionBeats(int division);
inline constexpr int kFmDivisionCount = 8;  // 1/1, 1/2, 1/4, 1/4 dotted, 1/8, 1/8 dotted, 1/8 triplet, 1/16

// An algorithm (1..32): which operators (bit 0 = operator 1) feed each one,
// which are heard, and the feedback loop.
struct FmAlgorithm {
  uint8_t modulators[kFmOperators];
  uint8_t carriers;
  uint8_t feedback_from, feedback_to;  // operator indices
};
const FmAlgorithm& GetFmAlgorithm(int number);

struct FmSynthParams {
  float op_level[kFmOperators] = {99.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};  // 0..99
  // Offsets on the patch, 0 = as written.
  float brightness = 0.0f;              // -1..1, modulator levels
  float attack = 0.0f;                  // -1..1, shorter..longer
  float decay = 0.0f;
  float release = 0.0f;
  float feedback = 0.0f;                // 0..7
  float input_mod = 0.0f;               // 0..1
  float character = 0.0f;               // 0..1
  float lfo_hz = 5.0f;
  float lfo_pitch = 0.0f;               // 0..99
  float lfo_amp = 0.0f;                 // 0..99
  float cutoff_hz = 8000.0f;
  float resonance = 0.1f;               // self-oscillates near 1
  float filter_env = 0.0f;              // -1..1 = -6..+6 octaves
  float f_attack_ms = 5.0f, f_decay_ms = 600.0f, f_sustain = 0.5f, f_release_ms = 400.0f;
  float unison_cents = 8.0f;
  float spread = 0.0f;                  // 0..1
  float glide_s = 0.0f;
  float velocity = 1.0f;                // 0 = every note alike, 1 = as the patch says
  float blend = 1.0f;
  float level_db = 0.0f;
};

class FmSynth {
 public:
  static constexpr int kVoices = 16;
  static constexpr int kUnisonVoices = 4;
  static constexpr int kMaxEvents = 256;

  FmSynth();
  ~FmSynth();
  FmSynth(const FmSynth&) = delete;
  FmSynth& operator=(const FmSynth&) = delete;

  void Reset(double sample_rate);

  // An edit of the patch that is playing: sounding notes follow it. With
  // `replace` it is another patch: what sounds fades on the old one within
  // 15 ms, and only notes started afterwards play the new one.
  void SetPatch(const FmFields& fields, const FmSynthParams& params, bool replace);
  void SetTempo(double bpm);
  // Hear one operator alone, with what modulates it; -1 for the whole algorithm.
  void SetSolo(int op);

  // Events, as PolySynth's. They reach the voices at the next control tick
  // (within 0.34 ms).
  void NoteOn(int offset, int note, float velocity);
  void NoteOff(int offset, int note);
  void AllNotesOff(int offset);
  void PitchBend(int offset, float value);   // -1..1
  void ModWheel(int offset, float value);    // 0..1, adds vibrato
  void Expression(int offset, float value);  // 0..1
  void Sustain(int offset, bool down);
  void TrackedOn(int offset, float semitones, float velocity);
  void TrackedPitch(int offset, float semitones);
  void TrackedOff(int offset);
  int DroppedEvents() const;

  // Real-time safe. Mono in, stereo out. The dry side of the blend is delayed
  // by LatencySamples() to stay in phase with the synth's.
  void Process(const float* input, float* left, float* right, int num_frames);

  int LatencySamples() const;
  int ActiveVoices() const;  // sounding, releases included
  int GatedVoices() const;   // held
  // The loudest an operator is in any voice, 0..1 over 90 dB. Any thread.
  float OperatorLevel(int op) const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
