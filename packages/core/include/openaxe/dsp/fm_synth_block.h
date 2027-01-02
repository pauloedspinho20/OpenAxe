#pragma once

// The FM Synth grid block (epic #854): the FmSynth voice engine played by MIDI
// and/or by the pitch of the block's own input, which can also modulate it.
//
// Two kinds of setting, as with the other synths: 30 continuous params
// (param_schema.json "fm-synth") and the patch's fields (fm_synth.h), which
// serialize as `synthConfig`. Unlike theirs they reach the block together, in
// Apply(), so that no note plays half of one patch and half of another.
//
// Threading: as PolySynthBlock.

#include <cstdint>
#include <memory>

#include "openaxe/dsp/dspark_param.h"
#include "openaxe/dsp/fm_synth.h"
#include "openaxe/dsp/synth_block.h"

namespace openaxe::dsp {

int32_t ClampFmField(int field, int32_t value);

// Serialization names, as PolySynthFieldKey and its neighbours.
const char* FmFieldKey(int field);
const char* FmValueName(int field, int32_t value);
bool FmValueFromName(int field, const char* name, int32_t* out);

class FmSynthBlock {
 public:
  using ParamInfo = DsparkParamInfo;
  static constexpr int kParams = 30;
  static constexpr int kSpreadParam = 24;  // above 0 the output is stereo

  FmSynthBlock();
  ~FmSynthBlock();
  FmSynthBlock(const FmSynthBlock&) = delete;
  FmSynthBlock& operator=(const FmSynthBlock&) = delete;

  void Reset(double sample_rate);

  static int ParamCount() { return kParams; }
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);
  const FmFields& Fields() const;

  // The whole patch. Sounding notes follow an edit; of a `new_patch`, which has
  // other fields, they hear nothing and fade instead.
  void Apply(const FmFields& fields, const float* params, bool new_patch);
  void SetTempo(double bpm);  // for an LFO in note values
  void SetSolo(int op);       // for an editor, never saved; -1: none

  void Midi(int offset, uint8_t status, uint8_t data1, uint8_t data2);
  void AllNotesOff(int offset);

  // Stereo in, stereo out; the dry side and what the synth hears are the mono sum.
  void Process(const float* const* input, float* const* output, int num_frames);

  int LatencySamples() const;
  int ActiveVoices() const;
  float OperatorLevel(int op) const;  // any thread, 0..1
  SynthTracking Tracking() const;     // any thread

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
