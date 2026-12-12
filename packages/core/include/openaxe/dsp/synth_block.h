#pragma once

// The Mono Synth grid block (issue #592, epic #588): the voice (MonoSynth,
// #590) played by MIDI and/or by the pitch of the block's own input through
// the audio-to-MIDI tracker (PitchTracker, #591).
//
// Two kinds of setting, as with the reverb's algorithm:
//   - 31 continuous/2-state params (param_schema.json "synth"), set through
//     the generic param path and smoothed by the engine;
//   - a structured config (SynthConfig: oscillator ranges and waves, note
//     source, key priority, tracker profile...), set through
//     openaxe_set_synth_config and serialized as `synthConfig`.
//
// Threading: Reset() allocates. Everything else is called on the audio
// thread (the engine applies params and config at the start of a block)
// except the tracking readout, which is atomic and safe from any thread.

#include <atomic>
#include <cstdint>
#include <memory>

#include "openaxe/dsp/dspark_param.h"
#include "openaxe/dsp/mono_synth.h"
#include "openaxe/dsp/pitch_tracker.h"

namespace openaxe::dsp {

enum class SynthSource : int32_t {
  kMidi = 0,   // MIDI notes only
  kPitch = 1,  // the input's pitch only
  kBoth = 2,   // either; MIDI wins while a key is held
};

enum class SynthInputMode : int32_t {
  kRig = 0,  // the block's own (grid) input
  kHex = 1,  // one interface channel per string (hex pickup, #597) - not yet accepted
};

inline constexpr int kSynthHexStrings = 6;

struct SynthConfig {
  OscRange osc_range[3] = {OscRange::k8, OscRange::k8, OscRange::k16};
  SynthWave osc_wave[3] = {SynthWave::kSaw, SynthWave::kSaw, SynthWave::kTriangle};
  bool osc3_key_track = true;
  bool pink_noise = false;
  SynthSource source = SynthSource::kPitch;
  int32_t midi_channel = 0;  // 0 = omni, 1..16
  KeyPriority key_priority = KeyPriority::kLast;
  bool multi_trigger = false;
  TrackerProfile track_profile = TrackerProfile::kGuitar;
  TrackerPitchMode pitch_mode = TrackerPitchMode::kQuantize;
  AmpSource amp_source = AmpSource::kContour;
  int32_t octave = 0;  // -2..+2
  SynthInputMode input_mode = SynthInputMode::kRig;
  int32_t hex_channels[kSynthHexStrings] = {0, 1, 2, 3, 4, 5};  // interface input channel per string
};

// Clamps every field to its valid range; a hex input mode is turned back to
// rig until hex mode is implemented. Returns false if anything was changed.
bool SanitizeSynthConfig(SynthConfig& config);

// Field-by-field access to a SynthConfig, so the engine can keep the config as
// lock-free per-field atomics (Tier 1) and the C ABI and serialization can
// address it without marshalling a struct. Ordinals are ABI
// (OpenAxeSynthConfigField in api.h): append only.
enum class SynthConfigField : int32_t {
  kOsc1Range = 0,
  kOsc2Range,
  kOsc3Range,
  kOsc1Wave,
  kOsc2Wave,
  kOsc3Wave,
  kOsc3KeyTrack,  // 0/1
  kNoiseColor,    // 0 white, 1 pink
  kSource,
  kMidiChannel,   // 0 omni, 1..16
  kKeyPriority,
  kTrigger,       // 0 single, 1 multi
  kTrackProfile,
  kPitchMode,
  kAmpSource,
  kOctave,        // -2..+2
  kInputMode,
  kHexChannel1,   // ..kHexChannel6: interface channel per string, low string first
  kHexChannel2,
  kHexChannel3,
  kHexChannel4,
  kHexChannel5,
  kHexChannel6,
  kCount,
};
inline constexpr int kSynthConfigFieldCount = static_cast<int>(SynthConfigField::kCount);

// Raw read/write of one field (no clamping; SanitizeSynthConfig after a
// write). Out-of-range fields read 0 and are ignored on write.
int32_t GetSynthConfigField(const SynthConfig& config, int field);
void SetSynthConfigField(SynthConfig& config, int field, int32_t value);

// Serialization names (rig_state's `synthConfig`): the JSON key of a field
// ("osc1Range"), and for enumerated fields the name of a value ("saw") -
// nullptr for numeric/boolean fields or an unknown value.
const char* SynthConfigFieldKey(int field);
const char* SynthConfigValueName(int field, int32_t value);
bool SynthConfigValueFromName(int field, const char* name, int32_t* out);

struct SynthTracking {
  float hz = 0.0f;          // last confident reading of the input, 0 if none
  float confidence = 0.0f;  // 0..1
  bool gate = false;        // a tracked note is sounding
};

class SynthBlock {
 public:
  using ParamInfo = DsparkParamInfo;

  SynthBlock();
  ~SynthBlock();
  SynthBlock(const SynthBlock&) = delete;
  SynthBlock& operator=(const SynthBlock&) = delete;

  // Allocates (every tracker profile is built here, so switching profile
  // later does not).
  void Reset(double sample_rate, int max_block_size);
  void Reset(double sample_rate);  // the engine's entry: max_block_size is internal

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);

  void SetConfig(const SynthConfig& config);
  const SynthConfig& Config() const;

  // One MIDI message at `offset` frames into the next Process() block
  // (offsets must be non-decreasing within a block). Ignored when the source
  // is pitch-only or the channel doesn't match. Notes (velocity-0 note-on =
  // note-off), pitch bend (14-bit), CC1 mod wheel, CC2 breath and channel
  // pressure (all three drive modulation; the strongest wins), CC11
  // expression (output volume), CC64 sustain, CC120/123 all notes off, CC121
  // reset controllers; status 0xFC (stop) / 0xFF (reset) release every note
  // whatever the channel.
  void Midi(int offset, uint8_t status, uint8_t data1, uint8_t data2);
  // Releases every held note (MIDI and tracked) - bypass, transport stop.
  void AllNotesOff(int offset);

  // Stereo in, stereo out. The tracker and the synth's EXT/dry path use the
  // mono sum of the input.
  void Process(const float* const* input, float* const* output, int num_frames);

  int LatencySamples() const;
  SynthTracking Tracking() const;  // any thread

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
