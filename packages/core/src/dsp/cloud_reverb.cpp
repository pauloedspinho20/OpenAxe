#include "openaxe/dsp/cloud_reverb.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>

#include "cloudseed.h"

namespace openaxe::dsp {

namespace {

// Param indices, in the order generated from param_schema.json. The first
// seven symbols match the engine's ReverbControl abstraction (see
// ReverbControlSymbols in engine.cpp); the rest are Cloud-specific. New params
// are appended, never inserted, so automation slots keep their meaning.
constexpr int kDryLevelParam = 0;
constexpr int kDecayParam = 1;
constexpr int kHighCutParam = 2;
constexpr int kWidthParam = 3;
constexpr int kPredelayParam = 4;
constexpr int kSpinParam = 5;
constexpr int kEarlySendParam = 6;
constexpr int kSizeParam = 7;
constexpr int kDiffusionParam = 8;
constexpr int kModDepthParam = 9;
constexpr int kLowCutParam = 10;
constexpr int kLinesParam = 11;
constexpr int kLowShelfFreqParam = 12;
constexpr int kLowShelfGainParam = 13;
constexpr int kHighShelfFreqParam = 14;
constexpr int kHighShelfGainParam = 15;
constexpr int kParamCount = 16;

const CloudReverb::ParamInfo kParamInfo[kParamCount] = {
#include "generated/cloud_reverb_params.inc"
};

// Defaults, in kParamInfo order.
constexpr std::array<float, kParamCount> kDefaults = {
    80.0f,    // dry_level %
    4.0f,     // decay s
    7000.0f,  // high_cut Hz
    100.0f,   // width %
    20.0f,    // predelay ms
    0.3f,     // spin Hz
    20.0f,    // early_send %
    150.0f,   // size ms
    85.0f,    // diffusion %
    0.6f,     // mod_depth ms
    60.0f,    // low_cut Hz
    8.0f,     // lines
    200.0f,   // low_shelf_freq Hz
    0.0f,     // low_shelf_gain dB (0 = off)
    4000.0f,  // high_shelf_freq Hz
    0.0f,     // high_shelf_gain dB (0 = off)
};

// Fixed voicing, taken from Cloud Seed 2's "Dark Plate" factory program where
// the knob surface above does not cover it.
constexpr int kMaxLines = cloudseed::ReverbChannel::kMaxLines;  // storage for `lines` at max
constexpr int kEarlyStages = 4;
constexpr float kEarlyDelayMs = 37.6f;
constexpr float kEarlyModMs = 0.36f;
constexpr float kEarlyModHz = 0.11f;
constexpr int kLateStages = 4;
constexpr float kLateDelayMs = 31.6f;
// Diffusion % -> allpass feedback. 0.9 keeps the allpasses well clear of
// instability at 100%.
constexpr float kMaxDiffusionFeedback = 0.9f;
// Late (in-loop) diffusion runs a little denser than the early stage, as in
// the factory program (0.85 vs 0.77).
constexpr float kLateDiffusionRatio = 1.1f;
// Late-diffuser modulation follows the line modulation at a fraction of its
// depth and rate.
constexpr float kLateModDepthRatio = 0.5f;
constexpr float kLateModRateRatio = 0.6f;
// L/R input cross-feed (upstream InputMix, factory value 0.235 -> 0.117 each way).
constexpr float kInputCrossFeed = 0.117f;
// Seeds (upstream SeedDelay/SeedDiffusion/SeedPostDiffusion, factory values).
constexpr int kDelaySeed = 218;
constexpr int kDiffusionSeed = 185;
constexpr int kPostDiffusionSeed = 365;
// Upstream EqCrossSeed: 0 = the two channels use unrelated seeds (widest).
constexpr float kCrossSeed = 0.0f;
// Late-field gain. At 1.0 a sustained input came out 2.5 dB above Hall and
// Plate at the same decay (-5.1 vs -7.6 dB wet re input); 0.75 lines Cloud up
// with them so switching algorithm does not jump in level.
constexpr float kLateGain = 0.75f;

}  // namespace

struct CloudReverb::Impl {
  std::array<float, kParamCount> params = kDefaults;
  std::array<cloudseed::ReverbChannel, 2> channels{};
  float sr = 48000.0f;

  // Settings waiting for the next Process() call. SetParam only records the
  // value; recomputing the line table happens once per block, on the thread
  // that runs Process().
  bool lines_dirty = true;
  bool diffusion_dirty = true;
  bool filters_dirty = true;
  bool line_count_dirty = true;
  bool tail_eq_dirty = true;

  float P(int index) const { return params[static_cast<size_t>(index)]; }

  void Prepare(float sample_rate) {
    sr = sample_rate;
    cloudseed::ReverbChannel::Limits limits;
    limits.line_count = kMaxLines;
    limits.max_predelay_ms = kParamInfo[kPredelayParam].max_value;
    limits.max_line_size_ms = kParamInfo[kSizeParam].max_value;
    limits.max_line_mod_ms = kParamInfo[kModDepthParam].max_value;
    limits.early_stages = kEarlyStages;
    limits.max_early_delay_ms = kEarlyDelayMs;
    limits.max_early_mod_ms = kEarlyModMs;
    limits.late_stages = kLateStages;
    limits.max_late_delay_ms = kLateDelayMs;
    limits.max_late_mod_ms = kParamInfo[kModDepthParam].max_value * kLateModDepthRatio;
    for (size_t ch = 0; ch < channels.size(); ++ch) {
      auto& c = channels[ch];
      c.SetSeeds(kDelaySeed, kDiffusionSeed, kPostDiffusionSeed, kCrossSeed);
      c.Prepare(sample_rate, limits, ch == 1);
    }
    lines_dirty = diffusion_dirty = filters_dirty = line_count_dirty = tail_eq_dirty = true;
    Apply();
  }

  void Apply() {
    if (diffusion_dirty) {
      const float d = P(kDiffusionParam) / 100.0f;
      const float early_fb = d * kMaxDiffusionFeedback;
      const float late_fb = std::min(early_fb * kLateDiffusionRatio, kMaxDiffusionFeedback);
      for (auto& c : channels) {
        c.SetEarlyDiffusion(kEarlyStages, kEarlyDelayMs, early_fb, kEarlyModMs, kEarlyModHz);
        c.SetLateDiffusion(kLateStages, kLateDelayMs, late_fb);
      }
      diffusion_dirty = false;
    }
    if (lines_dirty) {
      const float mod = P(kModDepthParam);
      const float spin = P(kSpinParam);
      for (auto& c : channels) {
        c.SetLines(P(kSizeParam), P(kDecayParam), mod, spin, mod * kLateModDepthRatio,
                   spin * kLateModRateRatio);
      }
      lines_dirty = false;
    }
    if (line_count_dirty) {
      // The knob is continuous (automation, MIDI); the line count is not.
      const int lines = static_cast<int>(std::lround(P(kLinesParam)));
      for (auto& c : channels) c.SetLineCount(lines);
      line_count_dirty = false;
    }
    if (tail_eq_dirty) {
      for (auto& c : channels) {
        c.SetTailEq(P(kLowShelfFreqParam), P(kLowShelfGainParam), P(kHighShelfFreqParam),
                    P(kHighShelfGainParam));
      }
      tail_eq_dirty = false;
    }
    if (filters_dirty) {
      for (auto& c : channels) {
        c.SetLowCut(P(kLowCutParam));
        c.SetDamping(P(kHighCutParam));
        c.SetPredelayMs(P(kPredelayParam));
      }
      filters_dirty = false;
    }
  }
};

CloudReverb::CloudReverb() : impl_(std::make_unique<Impl>()) { impl_->Prepare(48000.0f); }

CloudReverb::~CloudReverb() = default;

void CloudReverb::Reset(double sample_rate) { impl_->Prepare(static_cast<float>(sample_rate)); }

void CloudReverb::Mute() {
  for (auto& c : impl_->channels) c.ClearBuffers();
}

// Input cross-feed -> two independently seeded tanks -> dry + early + late,
// with the wet pair widened or narrowed by mid/side. Additive like the rest of
// the reverb family: the Dry knob keeps dry signal alongside the wet and
// never ducks the effect.
void CloudReverb::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  Impl& s = *impl_;
  s.Apply();

  const float dry = s.P(kDryLevelParam) / 100.0f;
  const float early = s.P(kEarlySendParam) / 100.0f;
  const float width = s.P(kWidthParam) / 100.0f;

  float in_l[cloudseed::kChunk];
  float in_r[cloudseed::kChunk];
  float early_l[cloudseed::kChunk];
  float early_r[cloudseed::kChunk];
  float late_l[cloudseed::kChunk];
  float late_r[cloudseed::kChunk];

  for (int offset = 0; offset < num_frames; offset += cloudseed::kChunk) {
    const int n = std::min(cloudseed::kChunk, num_frames - offset);
    const float* src_l = input[0] + offset;
    const float* src_r = input[1] + offset;
    for (int i = 0; i < n; ++i) {
      in_l[i] = src_l[i] * (1.0f - kInputCrossFeed) + src_r[i] * kInputCrossFeed;
      in_r[i] = src_r[i] * (1.0f - kInputCrossFeed) + src_l[i] * kInputCrossFeed;
    }
    s.channels[0].Process(in_l, early_l, late_l, n);
    s.channels[1].Process(in_r, early_r, late_r, n);

    float* dst_l = output[0] + offset;
    float* dst_r = output[1] + offset;
    for (int i = 0; i < n; ++i) {
      const float wet_l = early * early_l[i] + kLateGain * late_l[i];
      const float wet_r = early * early_r[i] + kLateGain * late_r[i];
      const float mid = 0.5f * (wet_l + wet_r);
      const float side = 0.5f * (wet_l - wet_r) * width;
      // Read the dry input before writing: input and output may alias.
      const float dl = src_l[i];
      const float dr = src_r[i];
      dst_l[i] = dry * dl + mid + side;
      dst_r[i] = dry * dr + mid - side;
    }
  }
}

int CloudReverb::ParamCount() { return kParamCount; }

const CloudReverb::ParamInfo& CloudReverb::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float CloudReverb::GetParam(int index) const {
  if (index < 0 || index >= kParamCount) return 0.0f;
  return impl_->P(index);
}

void CloudReverb::SetParam(int index, float value) {
  if (index < 0 || index >= kParamCount) return;
  const ParamInfo& info = kParamInfo[static_cast<size_t>(index)];
  const float clamped = std::clamp(value, info.min_value, info.max_value);
  float& slot = impl_->params[static_cast<size_t>(index)];
  if (slot == clamped) return;
  slot = clamped;
  switch (index) {
    case kDecayParam:
    case kSpinParam:
    case kSizeParam:
    case kModDepthParam: impl_->lines_dirty = true; break;
    case kDiffusionParam: impl_->diffusion_dirty = true; break;
    case kHighCutParam:
    case kPredelayParam:
    case kLowCutParam: impl_->filters_dirty = true; break;
    case kLinesParam: impl_->line_count_dirty = true; break;
    case kLowShelfFreqParam:
    case kLowShelfGainParam:
    case kHighShelfFreqParam:
    case kHighShelfGainParam: impl_->tail_eq_dirty = true; break;
    default: break;  // dry/width/early are read directly by Process()
  }
}

}  // namespace openaxe::dsp
