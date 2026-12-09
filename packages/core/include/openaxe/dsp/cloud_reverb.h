#pragma once

#include <memory>

namespace openaxe::dsp {

// Cloud reverb: Ghost Note Audio's Cloud Seed 2 algorithm (CloudSeedCore, MIT -
// adapted copy in third_party/cloudseed, see its README.md). A long, lush,
// modulated algorithmic reverb built from a pre-delay, a cascade of seeded,
// modulated allpasses (the early diffusion), and 1-12 (default 8) parallel
// recirculating delay lines, each with its own modulated delay, allpass
// diffuser, shelving EQ and damping lowpass in the loop. Where Hall/Room/Plate
// aim at real spaces, Cloud aims at ambient washes: decays up to 60 s that stay smooth instead of metallic.
//
// Parameter surface mirrors the engine's ReverbControl abstraction where it can
// (dry_level/decay/high_cut/width/predelay/spin/early_send), so the UI's
// dryLevel/roomSize/damping/width/predelay/spin/earlySend knobs map straight
// onto it. The rest are Cloud-specific and reach the UI as raw symbols:
//   size       - base length of the late lines (ms); bigger = sparser, larger
//   diffusion  - early and late allpass feedback (%); smears transients
//   mod_depth  - line + diffuser modulation depth (ms); the chorused shimmer
//   low_cut    - input high-pass (Hz); keeps low end out of the wash
//   lines      - parallel late lines (1-12); fewer = sparser, grainier
//   low_shelf_freq/low_shelf_gain, high_shelf_freq/high_shelf_gain
//              - shelving cuts inside the feedback loop (0 dB = off), so the
//                bass or treble dies away faster than the rest of the tail
//
// Stereo; the two channels run separately seeded tanks (that is what makes a
// mono source wide) and `width` is mid/side scaling of the wet signal.
//
// Real-time safe after Reset(): Process/SetParam/Mute never allocate. Reset is
// the only allocating method and sizes every delay buffer for the sample rate
// (about 4 MB at 48 kHz).
class CloudReverb {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  CloudReverb();
  ~CloudReverb();
  CloudReverb(const CloudReverb&) = delete;
  CloudReverb& operator=(const CloudReverb&) = delete;

  // (Re)allocates every delay buffer for the given sample rate and clears the
  // tail. Must be called at least once before Process(). Not real-time safe.
  void Reset(double sample_rate);

  // Real-time safe. input/output are planar stereo (input[0] = L, input[1] =
  // R) and may alias. Any num_frames is accepted: it is processed in internal
  // chunks of 64, so the output is identical for any block size that is a
  // multiple of 64.
  void Process(const float* const* input, float* const* output, int num_frames);

  // Silences the tail immediately without touching parameter values.
  // Real-time safe.
  void Mute();

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  // Real-time safe. Values are clamped to the declared range; structural
  // changes (size, decay, modulation) are applied at the start of the next
  // Process() call.
  void SetParam(int index, float value);

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
