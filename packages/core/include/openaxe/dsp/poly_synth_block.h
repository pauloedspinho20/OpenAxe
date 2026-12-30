#pragma once

// The Poly Synth grid block: the PolySynth voice engine played by MIDI and/or
// by the pitch of the block's own input (PitchTracker, which follows one note
// at a time - chords need MIDI).
//
// Two kinds of setting, as with SynthBlock: 31 continuous params
// (param_schema.json "poly-synth") and a structured config of selectors and
// switches (PolySynthConfig), set one field at a time through
// openaxe_set_synth_block_config and serialized as `synthConfig`.
//
// Threading: as SynthBlock. Reset() allocates; the rest is the audio thread's,
// except the atomic tracking readout.

#include <cstdint>
#include <memory>

#include "openaxe/dsp/dspark_param.h"
#include "openaxe/dsp/synth_block.h"

namespace openaxe::dsp {

// Ordinals are ABI (OpenAxePolySynthConfigField in api.h): append only.
enum class PolySynthField : int32_t {
  kOscARange = 0,  // 0 32', 1 16', 2 8', 3 4', 4 2'
  kOscBRange,
  kOscAShape,      // bits: 1 saw, 2 triangle, 4 pulse
  kOscBShape,
  kSync,           // 0/1, as every switch below
  kUnison,
  kLfoShape,       // 0 triangle, 1 square
  kLfoPitch,
  kLfoPw,
  kLfoFilter,
  kPmodPitch,
  kPmodFilter,
  kSource,         // SynthSource
  kMidiChannel,    // 0 omni, 1..16
  kTrackProfile,   // TrackerProfile
  kPitchMode,      // TrackerPitchMode
  kOctave,         // -2..+2
  kCount,
};
inline constexpr int kPolySynthFieldCount = static_cast<int>(PolySynthField::kCount);

struct PolySynthConfig {
  int32_t value[kPolySynthFieldCount];

  PolySynthConfig();  // the defaults
  int32_t operator[](PolySynthField f) const { return value[static_cast<int>(f)]; }
  int32_t& operator[](PolySynthField f) { return value[static_cast<int>(f)]; }
};

// Every field stands alone, so each is clamped alone. Unknown fields give 0.
int32_t ClampPolySynthField(int field, int32_t value);

// Serialization names, as SynthConfigFieldKey and its neighbours.
const char* PolySynthFieldKey(int field);
const char* PolySynthValueName(int field, int32_t value);
bool PolySynthValueFromName(int field, const char* name, int32_t* out);

class PolySynthBlock {
 public:
  using ParamInfo = DsparkParamInfo;

  PolySynthBlock();
  ~PolySynthBlock();
  PolySynthBlock(const PolySynthBlock&) = delete;
  PolySynthBlock& operator=(const PolySynthBlock&) = delete;

  void Reset(double sample_rate);

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);

  void SetConfig(const PolySynthConfig& config);
  const PolySynthConfig& Config() const;

  // The same messages SynthBlock::Midi answers, mod wheel, breath and
  // pressure driving the LFO amount.
  void Midi(int offset, uint8_t status, uint8_t data1, uint8_t data2);
  void AllNotesOff(int offset);

  // Stereo in, stereo out; the synth and the dry side are the mono sum.
  void Process(const float* const* input, float* const* output, int num_frames);

  int LatencySamples() const;
  int ActiveVoices() const;
  SynthTracking Tracking() const;  // any thread

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
