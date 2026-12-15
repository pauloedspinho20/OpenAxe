#include "openaxe/dsp/room_reverb.h"

// 16-line FDN room reverb (issue #618); the tank is internal/fdn_tank.h.
//
// Preserves the original 17 parameters and their order (so presets and
// plugin automation keep working) and appends `wet_level` and `duck`.
//
// Same layout as the hall, voiced smaller: shorter lines and diffuser, 6 early
// taps with their own `early_damp`, highs that last a set share of `decay`
// above `late_damp`, and a `low_boost` shelf at `boost_freq` on the tail.

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>

#include "internal/fdn_tank.h"
#include "internal/reverb_dsp.h"
#include "internal/variable_delay.h"

namespace openaxe {
namespace dsp {
namespace {

constexpr int kParamCount = 19;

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
constexpr int kDuck = 18;

const RoomReverb::ParamInfo kParamInfo[kParamCount] = {
#include "generated/room_reverb_params.inc"
};

constexpr int kErTaps = 6;

// Tank line lengths (ms) at nominal size = 16 m; see the hall for the pairing.
constexpr internal::TankFrame kLineMs = {19.9f, 20.5f, 23.9f, 23.1f, 27.1f, 27.9f, 32.3f, 31.5f,
                                         36.7f, 37.9f, 43.9f, 42.7f, 50.3f, 51.7f, 60.1f, 58.9f};
constexpr std::array<float, 3> kDiffuserMs = {4.0f, 9.0f, 19.0f};
constexpr uint32_t kDiffuserSeed = 183;  // picked so both sides build up together

// Early-reflection taps (ms) at nominal size = 16 m, centred like the hall's.
constexpr float kErMs[2][kErTaps] = {
    {2.3f, 7.1f, 9.8f, 17.2f, 20.1f, 29.1f},
    {2.3f, 5.7f, 11.9f, 14.6f, 22.8f, 26.4f},
};
constexpr float kErGains[kErTaps] = {0.58f, -0.47f, 0.40f, -0.34f, 0.28f, -0.22f};

// Above `late_damp` the tail lasts this fraction of `decay`.
constexpr float kDampedDecay = 0.25f;

constexpr float kMaxSize = 2.0f;  // 32 m
constexpr float kMaxPredelayMs = 105.0f;
constexpr float kMaxErMs = 70.0f;
constexpr float kSmoothTauS = 0.020f;

constexpr float kBurst = 0.60f;   // see the hall
constexpr float kTankOut = 2.8f;

// Level-matches the wet signal to the spring tank.
constexpr float kWetMakeup = 1.54f;

inline float TankSize(float size) { return std::pow(size, 0.5f); }

}  // namespace

struct RoomReverb::Impl {
  float dry = 100.0f, early = 55.0f, early_send = 50.0f, late = 60.0f;
  float size = 16.0f, width = 100.0f, predelay = 0.0f, decay = 1.2f, diffuse = 60.0f;
  float spin = 0.4f, wander = 20.0f;
  float in_high_cut = 8000.0f, early_damp = 8000.0f, late_damp = 6000.0f;
  float low_boost = 0.0f, boost_freq = 200.0f, in_low_cut = 0.0f;
  float level = 100.0f, duck = 0.0f;

  float sr = 48000.0f;

  internal::Predelay pre;
  std::array<internal::VariableDelay, 2> er_line;
  internal::Crossfade er_size;
  internal::Diffuser16 diffuser;
  internal::FdnTank tank;
  std::array<internal::LowCut, 2> low_cut_f;
  float in_lp[2] = {0.0f, 0.0f};
  float er_lp[2] = {0.0f, 0.0f};
  float boost_lp[2] = {0.0f, 0.0f};
  internal::Ducker ducker;

  // Per-frame smoothers.
  internal::SmoothValue sm_dry, sm_early, sm_late, sm_level, sm_duck, sm_wander;
  internal::SmoothValue sm_width, sm_diff, sm_send, sm_in_scale;
  internal::SmoothValue sm_damp_t, sm_er_lp, sm_boost_t, sm_boost_g, sm_hp, sm_lp_t;

  void Resize(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    pre.Prepare(sr, kMaxPredelayMs);
    for (auto& l : er_line) l.Prepare(sr, kMaxErMs);
    diffuser.Prepare(sr, kDiffuserMs, kDiffuserSeed);
    tank.Prepare(sr, kLineMs, TankSize(kMaxSize));
    ducker.Prepare(sr);
    Silence();
  }

  void Silence() {
    pre.Reset();
    for (auto& l : er_line) l.Reset();
    er_size.Reset();
    diffuser.Reset();
    tank.Reset();
    for (auto& f : low_cut_f) f.Reset();
    for (int ch = 0; ch < 2; ++ch) in_lp[ch] = er_lp[ch] = boost_lp[ch] = 0.0f;
    ducker.Reset();
    for (auto* s : {&sm_dry, &sm_early, &sm_late, &sm_level, &sm_duck, &sm_wander, &sm_width,
                    &sm_diff, &sm_send, &sm_in_scale, &sm_damp_t, &sm_er_lp, &sm_boost_t, &sm_boost_g, &sm_hp, &sm_lp_t})
      s->Reset();
  }
};

RoomReverb::RoomReverb() : impl_(std::make_unique<Impl>()) {
  impl_->Resize(48000.0f);
}

RoomReverb::~RoomReverb() = default;

void RoomReverb::Reset(double sample_rate) {
  impl_->Resize(static_cast<float>(sample_rate));
}

void RoomReverb::Mute() { impl_->Silence(); }

void RoomReverb::Process(const float* const* input, float* const* output,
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
  const float diff_tgt = 0.7853982f * std::clamp(st.diffuse * 0.01f, 0.0f, 1.0f);
  const float duck_tgt = std::clamp(st.duck, 0.0f, 100.0f) / 100.0f;

  const float in_hc = std::clamp(st.in_high_cut, 1000.0f, 16000.0f);
  const float lp_t_tgt = in_hc < 15950.0f ? internal::OnePoleCoeff(in_hc, sr) : 1.0f;
  const float hp_tgt = internal::LowCut::Coeff(st.in_low_cut, sr);
  const float er_lp_tgt = internal::OnePoleCoeff(std::clamp(st.early_damp, 1000.0f, 16000.0f), sr);
  const float boost_t_tgt = internal::OnePoleCoeff(std::clamp(st.boost_freq, 50.0f, 1050.0f), sr);
  const float boost_g_tgt = std::clamp(st.low_boost, 0.0f, 100.0f) / 100.0f;

  const float decay = std::max(st.decay, 0.1f);
  // Damping sets how long the highs last relative to `decay`, in every line
  // alike; a fixed filter in the loop made them die at the same speed whatever
  // the decay, so long settings turned to bass. Fully open, nothing is damped.
  const float damp_hz = std::clamp(st.late_damp, 1000.0f, 16000.0f);
  const float damp_t_tgt = internal::OnePoleCoeff(damp_hz, sr);
  const float damped =
      kDampedDecay + (1.0f - kDampedDecay) * std::max(damp_hz - 8000.0f, 0.0f) / 8000.0f;
  const float tank_size = TankSize(size_tgt);
  st.tank.SetDecay(tank_size, decay, decay, decay * damped);
  const float in_scale_tgt = st.tank.input_gain;

  const float spin = std::clamp(st.spin, 0.0f, 5.0f);
  const float wander_tgt =
      internal::WanderDepthMs(std::clamp(st.wander, 0.0f, 100.0f) * 0.025f, spin) *
      ms_to_samps;
  const float wander_step = spin / sr;
  const float fade_step = 1.0f / (internal::kDelayFadeS * sr);

  for (int n = 0; n < num_frames; ++n) {
    const float in_l = input[0][n];
    const float in_r = input[1][n];

    const float dry_g = st.sm_dry.Step(dry_tgt, smooth_a);
    const float early_g = st.sm_early.Step(early_tgt, smooth_a);
    const float late_g = st.sm_late.Step(late_tgt, smooth_a);
    const float wet_g = st.sm_level.Step(level_tgt, smooth_a) *
                        st.ducker.Process(in_l, in_r, st.sm_duck.Step(duck_tgt, smooth_a));
    const float wander_samps = st.sm_wander.Step(wander_tgt, smooth_a);
    const float width = st.sm_width.Step(width_tgt, smooth_a);
    const float diff = st.sm_diff.Step(diff_tgt, smooth_a);
    const float send = st.sm_send.Step(send_tgt, smooth_a);
    const float in_scale = st.sm_in_scale.Step(in_scale_tgt, smooth_a);
    const float damp_t = st.sm_damp_t.Step(damp_t_tgt, smooth_a);
    const float er_lp_t = st.sm_er_lp.Step(er_lp_tgt, smooth_a);
    const float boost_t = st.sm_boost_t.Step(boost_t_tgt, smooth_a);
    const float boost_g = st.sm_boost_g.Step(boost_g_tgt, smooth_a);
    const float hp_g = st.sm_hp.Step(hp_tgt, smooth_a);
    const float lp_t = st.sm_lp_t.Step(lp_t_tgt, smooth_a);

    float x[2] = {in_l, in_r};
    for (int ch = 0; ch < 2; ++ch) {
      x[ch] = st.low_cut_f[static_cast<size_t>(ch)].Process(x[ch], hp_g);
      st.in_lp[ch] = internal::FlushDenormal(st.in_lp[ch] + lp_t * (x[ch] - st.in_lp[ch]));
      x[ch] = st.in_lp[ch];
    }
    st.pre.Process(x[0], x[1], predelay_tgt, fade_step);

    st.er_size.Step(size_tgt, fade_step);
    float er_out[2];
    for (size_t ch = 0; ch < 2; ++ch) {
      st.er_line[ch].Write(x[ch]);
      const auto taps = [&](float size) {
        float sum = 0.0f;
        for (int t = 0; t < kErTaps; ++t)
          sum += kErGains[t] * internal::ReadTap(st.er_line[ch],
                                                 static_cast<int>(kErMs[ch][t] * size * ms_to_samps));
        return sum;
      };
      const float er = 0.34f * (st.er_size.Fading()
                              ? st.er_size.Blend(taps(st.er_size.from), taps(st.er_size.to))
                              : taps(st.er_size.to));
      st.er_lp[ch] = internal::FlushDenormal(st.er_lp[ch] + er_lp_t * (er - st.er_lp[ch]));
      er_out[ch] = st.er_lp[ch];
    }

    internal::TankFrame burst = internal::Spread(x[0] + send * er_out[0], x[1] + send * er_out[1]);
    st.diffuser.Process(burst, diff);
    internal::TankFrame tank_in;
    for (size_t i = 0; i < burst.size(); ++i) tank_in[i] = burst[i] * in_scale;
    const internal::TankFrame tail = st.tank.Process(tank_in, tank_size, wander_samps,
                                                     wander_step, damp_t, damp_t, smooth_a);
    float burst_l, burst_r, tail_l, tail_r;
    internal::Fold(burst, burst_l, burst_r);
    internal::Fold(tail, tail_l, tail_r);
    float late[2] = {kTankOut * (tail_l + kBurst * in_scale * burst_l),
                     kTankOut * (tail_r + kBurst * in_scale * burst_r)};
    for (int ch = 0; ch < 2; ++ch) {
      st.boost_lp[ch] =
          internal::FlushDenormal(st.boost_lp[ch] + boost_t * (late[ch] - st.boost_lp[ch]));
      late[ch] += boost_g * st.boost_lp[ch];
    }

    const float wet_l = wet_g * (early_g * er_out[0] + late_g * late[0]);
    const float wet_r = wet_g * (early_g * er_out[1] + late_g * late[1]);
    const float mid = 0.5f * (wet_l + wet_r);
    const float side = 0.5f * (wet_l - wet_r) * width;
    output[0][n] = dry_g * in_l + mid + side;
    output[1][n] = dry_g * in_r + mid - side;
  }
}

int RoomReverb::ParamCount() { return kParamCount; }

const RoomReverb::ParamInfo& RoomReverb::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float RoomReverb::GetParam(int index) const {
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
    case kDuck: return st.duck;
    default: return 0.0f;
  }
}

void RoomReverb::SetParam(int index, float value) {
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
    case kInLowCut: st.in_low_cut = std::clamp(value, 0.0f, 600.0f); break;
    case kLevel: st.level = std::clamp(value, 0.0f, 150.0f); break;
    case kDuck: st.duck = std::clamp(value, 0.0f, 100.0f); break;
    default: break;
  }
}

}  // namespace dsp
}  // namespace openaxe
