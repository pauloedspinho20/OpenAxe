#include "openaxe/dsp/dragonfly_room_reverb.h"

// Studio-grade 8-channel compact Hadamard FDN room reverb (issue #618).
//
// Preserves the original 17 parameters and their order (so presets and
// plugin automation keep working) and appends `level`, the overall wet level.
//
// Voiced smaller and tighter than Hall: shorter incommensurate FDN lines
// (11.3..40.9 ms scaled by `size / 16`), shared-buffer 6-tap decorrelated
// stereo early reflections with independent `early_damp`, 2-stage stereo input
// diffusers (`diffuse`), per-line `late_damp` inside the FDN loop, RT60 energy
// normalization, `low_boost` shelving around `boost_freq`, quadrature LFO
// modulation (`spin`/`wander`), and full per-frame parameter smoothing.

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>

#include "internal/reverb_dsp.h"
#include "internal/variable_delay.h"

namespace openaxe {
namespace dsp {
namespace {

constexpr int kParamCount = 18;

constexpr int kDryLevel = 0;
constexpr int kEarlyLevel = 1;
constexpr int kEarlySend = 2;
constexpr int kLateLevel = 3;
constexpr int kSize = 4;
constexpr int kWidth = 5;
constexpr int kPredelay = 6;
constexpr int kDecay = 7;
constexpr int kDiffuse = 8;
constexpr int kSpin = 9;
constexpr int kWander = 10;  // % (unlike Hall's ms)
constexpr int kInHighCut = 11;
constexpr int kEarlyDamp = 12;
constexpr int kLateDamp = 13;
constexpr int kLowBoost = 14;
constexpr int kBoostFreq = 15;
constexpr int kInLowCut = 16;
constexpr int kLevel = 17;  // scales the whole wet signal, never the dry

const DragonflyRoomReverb::ParamInfo kParamInfo[kParamCount] = {
#include "generated/dragonfly_room_reverb_params.inc"
};

constexpr int kFdnLines = 8;
constexpr int kInputAllpasses = 2;
constexpr int kErTaps = 6;

// Compact room delay lengths (ms) at nominal size = 16 m.
constexpr float kFdnMs[kFdnLines] = {11.3f, 14.2f, 17.8f, 21.4f, 25.9f, 30.7f, 35.3f, 40.9f};

constexpr float kDiffMs[2][kInputAllpasses] = {
    {2.93f, 6.47f},
    {3.41f, 7.19f},
};

// Decorrelated L/R early reflection taps (ms) at nominal size = 16 m.
constexpr float kErMs[2][kErTaps] = {
    {2.3f, 5.7f, 9.8f, 14.6f, 20.1f, 26.4f},
    {3.4f, 7.1f, 11.9f, 17.2f, 22.8f, 29.1f},
};
constexpr float kErGains[2][kErTaps] = {
    {0.58f, -0.47f, 0.40f, -0.34f, 0.28f, -0.22f},
    {-0.55f, 0.46f, -0.39f, 0.33f, -0.27f, 0.21f},
};

constexpr float kMaxFdnMs = 95.0f;
constexpr float kMaxDiffMs = 25.0f;
constexpr float kMaxPredelayMs = 105.0f;
constexpr float kMaxErMs = 70.0f;
constexpr float kSmoothTauS = 0.020f;

// Level-matches the wet signal to the spring tank at the UI's default knobs.
constexpr float kWetMakeup = 2.95f;

struct FdnLine {
  internal::VariableDelay line;
  float damp = 0.0f;

  void Prepare(float sr) { line.Prepare(sr, kMaxFdnMs); }
  void Clear() {
    line.Reset();
    damp = 0.0f;
  }
};

}  // namespace

struct DragonflyRoomReverb::Impl {
  float dry = 80.0f, early = 55.0f, early_send = 50.0f, late = 60.0f;
  float size = 16.0f, width = 100.0f, predelay = 0.0f, decay = 1.2f, diffuse = 60.0f;
  float spin = 0.4f, wander = 20.0f;
  float in_high_cut = 8000.0f, early_damp = 8000.0f, late_damp = 6000.0f;
  float low_boost = 0.0f, boost_freq = 200.0f, in_low_cut = 0.0f;
  float level = 100.0f;

  float sr = 48000.0f;

  std::array<internal::VariableDelay, 2> predelay_line;
  std::array<internal::VariableDelay, 2> er_line;
  std::array<std::array<internal::AllpassStage, kInputAllpasses>, 2> diff;
  std::array<FdnLine, kFdnLines> fdn;

  float in_lp[2] = {0.0f, 0.0f};
  float in_hp[2] = {0.0f, 0.0f};
  float er_lp[2] = {0.0f, 0.0f};
  float boost_lp[2] = {0.0f, 0.0f};
  internal::QuadLfo lfo;

  internal::SmoothValue sm_dry, sm_early, sm_send, sm_late, sm_level, sm_wander;
  internal::SmoothValue sm_size, sm_width, sm_predelay, sm_diff;
  internal::SmoothValue sm_in_lp, sm_in_hp, sm_er_lp, sm_late_lp;
  internal::SmoothValue sm_boost_t, sm_boost_g, sm_in_scale;
  std::array<internal::SmoothValue, kFdnLines> sm_fb;

  void Resize(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    for (int ch = 0; ch < 2; ++ch) {
      predelay_line[ch].Prepare(sr, kMaxPredelayMs);
      er_line[ch].Prepare(sr, kMaxErMs);
      for (int a = 0; a < kInputAllpasses; ++a) diff[ch][a].Prepare(sr, kMaxDiffMs);
    }
    for (auto& f : fdn) f.Prepare(sr);
    Silence();
  }

  void Silence() {
    for (int ch = 0; ch < 2; ++ch) {
      predelay_line[ch].Reset();
      er_line[ch].Reset();
      for (int a = 0; a < kInputAllpasses; ++a) diff[ch][a].Reset();
      in_lp[ch] = in_hp[ch] = er_lp[ch] = boost_lp[ch] = 0.0f;
    }
    for (auto& f : fdn) f.Clear();
    lfo.Reset(0.0f);
    sm_dry.Reset();
    sm_early.Reset();
    sm_send.Reset();
    sm_late.Reset();
    sm_level.Reset();
    sm_wander.Reset();
    sm_size.Reset();
    sm_width.Reset();
    sm_predelay.Reset();
    sm_diff.Reset();
    sm_in_lp.Reset();
    sm_in_hp.Reset();
    sm_er_lp.Reset();
    sm_late_lp.Reset();
    sm_boost_t.Reset();
    sm_boost_g.Reset();
    sm_in_scale.Reset();
    for (auto& s : sm_fb) s.Reset();
  }
};

DragonflyRoomReverb::DragonflyRoomReverb() : impl_(std::make_unique<Impl>()) {
  impl_->Resize(48000.0f);
}

DragonflyRoomReverb::~DragonflyRoomReverb() = default;

void DragonflyRoomReverb::Reset(double sample_rate) {
  impl_->Resize(static_cast<float>(sample_rate));
}

void DragonflyRoomReverb::Mute() { impl_->Silence(); }

void DragonflyRoomReverb::Process(const float* const* input, float* const* output,
                                  int num_frames) {
  if (num_frames <= 0) return;
  Impl& st = *impl_;
  const float sr = st.sr;
  const float ms_to_samps = sr / 1000.0f;
  const float smooth_a = internal::SmoothCoeff(kSmoothTauS, sr);

  const float dry_tgt = std::clamp(st.dry, 0.0f, 100.0f) / 100.0f;
  const float early_tgt = std::clamp(st.early, 0.0f, 100.0f) / 100.0f;
  const float send_tgt = std::clamp(st.early_send, 0.0f, 100.0f) / 100.0f;
  const float late_tgt = std::clamp(st.late, 0.0f, 100.0f) / 100.0f;
  const float level_tgt = std::clamp(st.level, 0.0f, 150.0f) / 100.0f * kWetMakeup;
  const float size_tgt = std::clamp(st.size, 8.0f, 32.0f) / 16.0f;
  const float width_tgt = std::clamp(st.width, 50.0f, 150.0f) / 100.0f;
  const float predelay_tgt = std::clamp(st.predelay, 0.0f, 100.0f) * ms_to_samps;
  const float diff_tgt = 0.25f + 0.45f * (std::clamp(st.diffuse, 0.0f, 100.0f) / 100.0f);

  const float in_hc = std::clamp(st.in_high_cut, 1000.0f, 16000.0f);
  const float in_lp_tgt = in_hc < 15950.0f ? internal::OnePoleCoeff(in_hc, sr) : 1.0f;
  const float in_hp_tgt = st.in_low_cut > 1.0f
                              ? internal::OnePoleCoeff(std::clamp(st.in_low_cut, 0.0f, 200.0f), sr)
                              : 0.0f;
  const float er_lp_tgt = internal::OnePoleCoeff(std::clamp(st.early_damp, 1000.0f, 16000.0f), sr);
  const float late_lp_tgt = internal::OnePoleCoeff(std::clamp(st.late_damp, 1000.0f, 16000.0f), sr);
  const float boost_t_tgt = internal::OnePoleCoeff(std::clamp(st.boost_freq, 50.0f, 1050.0f), sr);
  const float boost_g_tgt = std::clamp(st.low_boost, 0.0f, 100.0f) / 100.0f;

  const float decay = std::max(st.decay, 0.1f);
  float fb_tgt[kFdnLines];
  float fb_sum = 0.0f;
  for (int i = 0; i < kFdnLines; ++i) {
    const float t_sec = kFdnMs[i] * size_tgt / 1000.0f;
    fb_tgt[i] = std::clamp(std::pow(10.0f, -3.0f * t_sec / decay), 0.0f, 0.9985f);
    fb_sum += fb_tgt[i];
  }
  const float fb_avg = fb_sum / static_cast<float>(kFdnLines);
  const float in_scale_tgt = std::sqrt(std::max(1.0f - fb_avg * fb_avg, 0.003f)) * 0.72f;

  const float spin = std::clamp(st.spin, 0.0f, 5.0f);
  const float wander_tgt = std::clamp(st.wander, 0.0f, 100.0f) / 100.0f * 0.8f * ms_to_samps;
  st.lfo.SetFreq(spin, sr);

  const float max_fdn_samps = (kMaxFdnMs - 2.0f) * ms_to_samps;
  const float max_er_samps = (kMaxErMs - 2.0f) * ms_to_samps;

  for (int n = 0; n < num_frames; ++n) {
    const float in_l = input[0][n];
    const float in_r = input[1][n];

    const float dry_g = st.sm_dry.Step(dry_tgt, smooth_a);
    const float early_g = st.sm_early.Step(early_tgt, smooth_a);
    const float send = st.sm_send.Step(send_tgt, smooth_a);
    const float late_g = st.sm_late.Step(late_tgt, smooth_a);
    const float level_g = st.sm_level.Step(level_tgt, smooth_a);
    const float wander_samps = st.sm_wander.Step(wander_tgt, smooth_a);
    const float size_s = st.sm_size.Step(size_tgt, smooth_a);
    const float width = st.sm_width.Step(width_tgt, smooth_a);
    const float predelay_s = st.sm_predelay.Step(predelay_tgt, smooth_a);
    const float diff_g = st.sm_diff.Step(diff_tgt, smooth_a);
    const float in_lp_t = st.sm_in_lp.Step(in_lp_tgt, smooth_a);
    const float in_hp_t = st.sm_in_hp.Step(in_hp_tgt, smooth_a);
    const float er_lp_t = st.sm_er_lp.Step(er_lp_tgt, smooth_a);
    const float late_lp_t = st.sm_late_lp.Step(late_lp_tgt, smooth_a);
    const float boost_t = st.sm_boost_t.Step(boost_t_tgt, smooth_a);
    const float boost_g = st.sm_boost_g.Step(boost_g_tgt, smooth_a);
    const float in_scale = st.sm_in_scale.Step(in_scale_tgt, smooth_a);

    float er_out[2] = {0.0f, 0.0f};
    float tank_in[2] = {0.0f, 0.0f};

    for (int ch = 0; ch < 2; ++ch) {
      float x = (ch == 0) ? in_l : in_r;
      if (in_lp_t < 0.9999f) {
        st.in_lp[ch] = internal::FlushDenormal(st.in_lp[ch] + in_lp_t * (x - st.in_lp[ch]));
        x = st.in_lp[ch];
      }
      if (in_hp_t > 0.0f) {
        st.in_hp[ch] = internal::FlushDenormal(st.in_hp[ch] + in_hp_t * (x - st.in_hp[ch]));
        x -= st.in_hp[ch];
      }

      const float delayed = internal::ReadPredelay(st.predelay_line[ch], x, predelay_s);

      st.er_line[ch].Write(delayed);
      float er_sum = 0.0f;
      for (int t = 0; t < kErTaps; ++t) {
        const float tap_samps =
            std::clamp(kErMs[ch][t] * size_s * ms_to_samps, 4.0f, max_er_samps);
        er_sum += st.er_line[ch].ReadSamples(tap_samps) * kErGains[ch][t];
      }
      er_sum *= 0.34f;
      st.er_lp[ch] = internal::FlushDenormal(st.er_lp[ch] + er_lp_t * (er_sum - st.er_lp[ch]));
      er_out[ch] = st.er_lp[ch];

      float d_sig = delayed + send * er_out[ch];
      for (int a = 0; a < kInputAllpasses; ++a) {
        const float ap_samps = std::max(kDiffMs[ch][a] * ms_to_samps, 4.0f);
        d_sig = st.diff[ch][a].Process(d_sig, ap_samps, diff_g);
      }
      tank_in[ch] = d_sig * in_scale;
    }

    st.lfo.Step();
    const float lfo_vals[4] = {st.lfo.s, st.lfo.c, -st.lfo.s, -st.lfo.c};

    float taps[kFdnLines];
    for (int i = 0; i < kFdnLines; ++i) {
      const float fb = st.sm_fb[i].Step(fb_tgt[i], smooth_a);
      float d_samps = kFdnMs[i] * size_s * ms_to_samps +
                      wander_samps * lfo_vals[i & 3] * (i >= 4 ? 0.65f : 1.0f);
      d_samps = std::clamp(d_samps, 4.0f, max_fdn_samps);

      FdnLine& f = st.fdn[i];
      const float raw = f.line.ReadSamples(d_samps);
      f.damp = internal::FlushDenormal(f.damp + late_lp_t * (raw - f.damp));
      taps[i] = f.damp * fb;
    }

    float late_ch[2] = {
        (taps[0] - taps[2] + taps[4] - taps[6]) * 0.48f,
        (taps[1] - taps[3] + taps[5] - taps[7]) * 0.48f,
    };

    for (int ch = 0; ch < 2; ++ch) {
      st.boost_lp[ch] =
          internal::FlushDenormal(st.boost_lp[ch] + boost_t * (late_ch[ch] - st.boost_lp[ch]));
      late_ch[ch] += boost_g * st.boost_lp[ch];
    }

    internal::Hadamard8(taps);
    for (int i = 0; i < kFdnLines; ++i) {
      const float inj = (i & 1) == 0 ? tank_in[0] : tank_in[1];
      st.fdn[i].line.Write(internal::FlushDenormal(taps[i] + inj));
    }

    const float wet_l = level_g * (early_g * er_out[0] + late_g * late_ch[0]);
    const float wet_r = level_g * (early_g * er_out[1] + late_g * late_ch[1]);
    const float mid = 0.5f * (wet_l + wet_r);
    const float side = 0.5f * (wet_l - wet_r) * width;
    output[0][n] = dry_g * in_l + mid + side;
    output[1][n] = dry_g * in_r + mid - side;
  }
}

int DragonflyRoomReverb::ParamCount() { return kParamCount; }

const DragonflyRoomReverb::ParamInfo& DragonflyRoomReverb::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float DragonflyRoomReverb::GetParam(int index) const {
  const Impl& st = *impl_;
  switch (index) {
    case kDryLevel: return st.dry;
    case kEarlyLevel: return st.early;
    case kEarlySend: return st.early_send;
    case kLateLevel: return st.late;
    case kSize: return st.size;
    case kWidth: return st.width;
    case kPredelay: return st.predelay;
    case kDecay: return st.decay;
    case kDiffuse: return st.diffuse;
    case kSpin: return st.spin;
    case kWander: return st.wander;
    case kInHighCut: return st.in_high_cut;
    case kEarlyDamp: return st.early_damp;
    case kLateDamp: return st.late_damp;
    case kLowBoost: return st.low_boost;
    case kBoostFreq: return st.boost_freq;
    case kInLowCut: return st.in_low_cut;
    case kLevel: return st.level;
    default: return 0.0f;
  }
}

void DragonflyRoomReverb::SetParam(int index, float value) {
  Impl& st = *impl_;
  switch (index) {
    case kDryLevel: st.dry = std::clamp(value, 0.0f, 100.0f); break;
    case kEarlyLevel: st.early = std::clamp(value, 0.0f, 100.0f); break;
    case kEarlySend: st.early_send = std::clamp(value, 0.0f, 100.0f); break;
    case kLateLevel: st.late = std::clamp(value, 0.0f, 100.0f); break;
    case kSize: st.size = std::clamp(value, 8.0f, 32.0f); break;
    case kWidth: st.width = std::clamp(value, 50.0f, 150.0f); break;
    case kPredelay: st.predelay = std::clamp(value, 0.0f, 100.0f); break;
    case kDecay: st.decay = std::clamp(value, 0.1f, 10.0f); break;
    case kDiffuse: st.diffuse = std::clamp(value, 0.0f, 100.0f); break;
    case kSpin: st.spin = std::clamp(value, 0.0f, 5.0f); break;
    case kWander: st.wander = std::clamp(value, 0.0f, 100.0f); break;
    case kInHighCut: st.in_high_cut = std::clamp(value, 1000.0f, 16000.0f); break;
    case kEarlyDamp: st.early_damp = std::clamp(value, 1000.0f, 16000.0f); break;
    case kLateDamp: st.late_damp = std::clamp(value, 1000.0f, 16000.0f); break;
    case kLowBoost: st.low_boost = std::clamp(value, 0.0f, 100.0f); break;
    case kBoostFreq: st.boost_freq = std::clamp(value, 50.0f, 1050.0f); break;
    case kInLowCut: st.in_low_cut = std::clamp(value, 0.0f, 200.0f); break;
    case kLevel: st.level = std::clamp(value, 0.0f, 150.0f); break;
    default: break;
  }
}

}  // namespace dsp
}  // namespace openaxe
