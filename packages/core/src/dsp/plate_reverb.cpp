#include "openaxe/dsp/plate_reverb.h"

// Dattorro figure-8 stereo plate reverb (issue #618).
//
// Preserves the original 9 parameters and their order (so presets and
// plugin automation keep working) and appends `wet_level` and `duck`.
//
// Topology (Jon Dattorro, 1997 "Effect Design, Part 1: Reverberator and Other
// Filters"):
//   1. Input HPF (`low_cut`) + independent input bandwidth LPF (`high_cut`) ->
//      smooth `predelay`.
//   2. 4 cascaded input diffusion allpasses (gains voiced by `algorithm`:
//      0 = Steel/bright, 1 = Warm, 2 = Dark).
//      A 16-channel diffuser then spreads that into a dense burst, one side of
//      it for each tank half.
//   3. Cross-coupled figure-8 stereo tank (two halves L/R):
//      Each half: [Modulated Decay AP1] -> [Delay1] -> [In-loop Damping LPF
//      driven by `early_damp` (decoupled from `high_cut`!)] -> [Decay Gain] ->
//      [Decay AP2] -> [Delay2] -> cross-feeds into the opposite half.
//   4. Subtle internal quadrature LFO (~0.75 Hz, ~0.45 ms) modulates AP1 in
//      both halves so sustained guitar notes shimmer instead of ringing.
//   5. 7-tap decorrelated stereo readout from the tank delay lines and
//      diffusers, plus RT60 energy normalization and full per-frame smoothing.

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

constexpr int kParamCount = 11;

constexpr int kDryLevel = 0;
constexpr int kEarlyLevel = 1;  // wet level
constexpr int kAlgorithm = 2;
constexpr int kWidth = 3;
constexpr int kPredelay = 4;
constexpr int kDecay = 5;
constexpr int kLowCut = 6;
constexpr int kHighCut = 7;
constexpr int kEarlyDamp = 8;
constexpr int kLevel = 9;  // scales the whole wet signal, never the dry
constexpr int kDuck = 10;

const PlateReverb::ParamInfo kParamInfo[kParamCount] = {
#include "generated/plate_reverb_params.inc"
};

// Classic Dattorro input diffusion times converted to milliseconds (from 29.761 kHz).
constexpr float kInDiffMs[4] = {4.771f, 3.595f, 12.735f, 9.307f};

// Tank half delay/allpass times (ms): Left half (0) and Right half (1).
constexpr float kTankAp1Ms[2] = {22.58f, 30.51f};
constexpr float kTankDel1Ms[2] = {149.63f, 141.70f};
constexpr float kTankAp2Ms[2] = {60.48f, 89.24f};
constexpr float kTankDel2Ms[2] = {124.99f, 106.28f};

// Loop time each application of the decay gain has to account for. A half takes
// ~0.36 s but applies the gain twice (before AP2 and at the cross-feed), and
// the allpasses smear it a little; 0.19 s is what makes the measured RT60 land
// on the `decay` knob (see reverb_quality_test.cpp).
constexpr float kDecayGainSeconds = 0.19f;

// Subtle internal plate modulation so sustained chords never ring metallically.
constexpr float kPlateModHz = 0.73f;
constexpr float kPlateModMs = 0.45f;

// Short dense burst ahead of the tank: a struck plate answers with thousands of
// reflections at once, which the four series allpasses alone take 200 ms to
// build. Each tank half gets its own side of it.
constexpr float kFullMix = 0.7853982f;  // pi/4, see Mix16
constexpr std::array<float, 3> kBurstMs = {3.0f, 8.0f, 17.0f};
constexpr uint32_t kBurstSeed = 117;  // picked so both sides build up together
constexpr float kStrikeGain = 2.8f;  // unit power through it

constexpr float kMaxPredelayMs = 105.0f;
constexpr float kMaxInDiffMs = 20.0f;
constexpr float kMaxTankApMs = 100.0f;
constexpr float kMaxTankDelMs = 165.0f;
constexpr float kSmoothTauS = 0.020f;

// Level-matches the wet signal to the spring tank at the UI's default knobs.
constexpr float kWetMakeup = 3.9f;

struct TankHalf {
  internal::AllpassStage ap1;
  internal::VariableDelay del1;
  internal::AllpassStage ap2;
  internal::VariableDelay del2;
  float damp = 0.0f;
  float tail = 0.0f;  // output of del2 feeding the opposite half

  void Prepare(float sr) {
    ap1.Prepare(sr, kMaxTankApMs);
    del1.Prepare(sr, kMaxTankDelMs);
    ap2.Prepare(sr, kMaxTankApMs);
    del2.Prepare(sr, kMaxTankDelMs);
  }

  void Clear() {
    ap1.Reset();
    del1.Reset();
    ap2.Reset();
    del2.Reset();
    damp = 0.0f;
    tail = 0.0f;
  }
};

}  // namespace

struct PlateReverb::Impl {
  float dry = 100.0f, wet = 65.0f, algorithm = 0.0f;
  float width = 100.0f, predelay = 10.0f, decay = 2.0f;
  float low_cut = 0.0f, high_cut = 10000.0f, early_damp = 8000.0f;
  float level = 100.0f, duck = 0.0f;

  float sr = 48000.0f;
  internal::Predelay pre;
  std::array<internal::LowCut, 2> low_cut_f;
  internal::Ducker ducker;
  std::array<internal::AllpassStage, 4> in_diff;
  internal::Diffuser16 burst;
  std::array<TankHalf, 2> tank;

  float in_lp = 0.0f;
  internal::QuadLfo lfo;

  internal::SmoothValue sm_dry, sm_wet, sm_level, sm_duck, sm_width;
  internal::SmoothValue sm_hp, sm_in_lp_t, sm_damp_t;
  internal::SmoothValue sm_decay_g, sm_in_scale;
  internal::SmoothValue sm_in_diff1, sm_in_diff2, sm_tank_diff1, sm_tank_diff2;

  void Resize(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    pre.Prepare(sr, kMaxPredelayMs);
    ducker.Prepare(sr);
    burst.Prepare(sr, kBurstMs, kBurstSeed);
    for (auto& a : in_diff) a.Prepare(sr, kMaxInDiffMs);
    for (auto& h : tank) h.Prepare(sr);
    Silence();
  }

  void Silence() {
    pre.Reset();
    ducker.Reset();
    burst.Reset();
    for (auto& f : low_cut_f) f.Reset();
    for (auto& a : in_diff) a.Reset();
    for (auto& h : tank) h.Clear();
    in_lp = 0.0f;
    lfo.Reset(0.0f);
    sm_dry.Reset();
    sm_wet.Reset();
    sm_level.Reset();
    sm_width.Reset();
    sm_duck.Reset();
    sm_hp.Reset();
    sm_in_lp_t.Reset();
    sm_damp_t.Reset();
    sm_decay_g.Reset();
    sm_in_scale.Reset();
    sm_in_diff1.Reset();
    sm_in_diff2.Reset();
    sm_tank_diff1.Reset();
    sm_tank_diff2.Reset();
  }
};

PlateReverb::PlateReverb() : impl_(std::make_unique<Impl>()) {
  impl_->Resize(48000.0f);
}

PlateReverb::~PlateReverb() = default;

void PlateReverb::Reset(double sample_rate) {
  impl_->Resize(static_cast<float>(sample_rate));
}

void PlateReverb::Mute() { impl_->Silence(); }

void PlateReverb::Process(const float* const* input, float* const* output,
                                   int num_frames) {
  if (num_frames <= 0) return;
  Impl& st = *impl_;
  const float sr = st.sr;
  const float ms_to_samps = sr / 1000.0f;
  const float smooth_a = internal::SmoothCoeff(kSmoothTauS, sr);

  const float dry_tgt = std::clamp(st.dry, 0.0f, 100.0f) / 100.0f;
  const float wet_tgt = std::clamp(st.wet, 0.0f, 100.0f) / 100.0f;
  const float level_tgt = std::clamp(st.level, 0.0f, 150.0f) / 100.0f * kWetMakeup;
  const int algo = static_cast<int>(std::clamp(st.algorithm, 0.0f, 2.0f) + 0.5f);
  const float width_tgt = std::clamp(st.width, 50.0f, 150.0f) / 100.0f;
  const float predelay_tgt = std::clamp(st.predelay, 0.0f, 100.0f) * ms_to_samps;
  const float decay = std::max(st.decay, 0.1f);

  // Algorithm voicing: 0 = Steel (bright/dense), 1 = Warm, 2 = Dark/vintage.
  const float voice_damp = algo == 0 ? 1.0f : (algo == 1 ? 0.70f : 0.45f);
  const float in_diff1_tgt = algo == 0 ? 0.75f : (algo == 1 ? 0.68f : 0.60f);
  const float in_diff2_tgt = algo == 0 ? 0.625f : (algo == 1 ? 0.56f : 0.50f);
  const float tank_diff1_tgt = algo == 0 ? 0.70f : (algo == 1 ? 0.62f : 0.55f);

  const float duck_tgt = std::clamp(st.duck, 0.0f, 100.0f) / 100.0f;
  const float hp_tgt = internal::LowCut::Coeff(st.low_cut, sr);
  // Decoupled: `high_cut` shapes the input bandwidth; `early_damp` drives the
  // in-loop tank damping filter. Moving either knob has a distinct audible effect.
  const float hc = std::clamp(st.high_cut, 1000.0f, 16000.0f);
  const float in_lp_t_tgt = hc < 15950.0f ? internal::OnePoleCoeff(hc, sr) : 1.0f;
  const float damp_hz = std::clamp(st.early_damp * voice_damp, 600.0f, 16000.0f);
  const float damp_t_tgt = internal::OnePoleCoeff(damp_hz, sr);

  const float decay_g_tgt = std::pow(10.0f, -3.0f * kDecayGainSeconds / decay);
  // Dattorro recommends tank_diff2 coupled to decay gain for smooth tail build.
  const float tank_diff2_tgt = std::clamp(decay_g_tgt + 0.15f, 0.25f, 0.50f);
  const float in_scale_tgt = std::sqrt(std::max(1.0f - decay_g_tgt * decay_g_tgt, 0.015f)) * 0.78f;

  st.lfo.SetFreq(kPlateModHz, sr);
  const float mod_samps = kPlateModMs * ms_to_samps;
  const float fade_step = 1.0f / (internal::kDelayFadeS * sr);

  // Precompute static delay times in samples.
  const float in_ap_s[4] = {
      std::max(kInDiffMs[0] * ms_to_samps, 4.0f),
      std::max(kInDiffMs[1] * ms_to_samps, 4.0f),
      std::max(kInDiffMs[2] * ms_to_samps, 4.0f),
      std::max(kInDiffMs[3] * ms_to_samps, 4.0f),
  };
  const float ap1_s[2] = {std::max(kTankAp1Ms[0] * ms_to_samps, 6.0f),
                          std::max(kTankAp1Ms[1] * ms_to_samps, 6.0f)};
  const float del1_s[2] = {std::max(kTankDel1Ms[0] * ms_to_samps, 8.0f),
                           std::max(kTankDel1Ms[1] * ms_to_samps, 8.0f)};
  const float ap2_s[2] = {std::max(kTankAp2Ms[0] * ms_to_samps, 6.0f),
                          std::max(kTankAp2Ms[1] * ms_to_samps, 6.0f)};
  const float del2_s[2] = {std::max(kTankDel2Ms[0] * ms_to_samps, 8.0f),
                           std::max(kTankDel2Ms[1] * ms_to_samps, 8.0f)};

  // Dattorro multi-tap stereo readout positions (converted to samples).
  const float tap_l_del1_r1 = 8.94f * ms_to_samps;
  const float tap_l_del1_r2 = 99.93f * ms_to_samps;
  const float tap_l_ap2_r = 64.28f * ms_to_samps;
  const float tap_l_del2_r = 67.07f * ms_to_samps;
  const float tap_l_del1_l = 66.87f * ms_to_samps;
  const float tap_l_ap2_l = 6.28f * ms_to_samps;
  const float tap_l_del2_l = 35.82f * ms_to_samps;

  const float tap_r_del1_l1 = 8.94f * ms_to_samps;
  const float tap_r_del1_l2 = 121.87f * ms_to_samps;
  const float tap_r_ap2_l = 41.26f * ms_to_samps;
  const float tap_r_del2_l = 89.82f * ms_to_samps;
  const float tap_r_del1_r = 70.93f * ms_to_samps;
  const float tap_r_ap2_r = 11.26f * ms_to_samps;
  const float tap_r_del2_r = 4.06f * ms_to_samps;

  for (int n = 0; n < num_frames; ++n) {
    const float in_l = input[0][n];
    const float in_r = input[1][n];

    const float dry_g = st.sm_dry.Step(dry_tgt, smooth_a);
    const float wet_g =
        st.sm_wet.Step(wet_tgt, smooth_a) * st.sm_level.Step(level_tgt, smooth_a) *
        st.ducker.Process(in_l, in_r, st.sm_duck.Step(duck_tgt, smooth_a));
    const float width = st.sm_width.Step(width_tgt, smooth_a);
    const float hp_g = st.sm_hp.Step(hp_tgt, smooth_a);
    const float in_lp_t = st.sm_in_lp_t.Step(in_lp_t_tgt, smooth_a);
    const float damp_t = st.sm_damp_t.Step(damp_t_tgt, smooth_a);
    const float decay_g = st.sm_decay_g.Step(decay_g_tgt, smooth_a);
    const float in_scale = st.sm_in_scale.Step(in_scale_tgt, smooth_a);
    const float in_d1 = st.sm_in_diff1.Step(in_diff1_tgt, smooth_a);
    const float in_d2 = st.sm_in_diff2.Step(in_diff2_tgt, smooth_a);
    const float tk_d1 = st.sm_tank_diff1.Step(tank_diff1_tgt, smooth_a);
    const float tk_d2 = st.sm_tank_diff2.Step(tank_diff2_tgt, smooth_a);

    float x_l = st.low_cut_f[0].Process(in_l, hp_g);
    float x_r = st.low_cut_f[1].Process(in_r, hp_g);
    st.pre.Process(x_l, x_r, predelay_tgt, fade_step);

    // Mono plate excitation through input bandwidth LPF + 4 input diffusers.
    float exc = 0.5f * (x_l + x_r);
    if (in_lp_t < 0.9999f) {
      st.in_lp = internal::FlushDenormal(st.in_lp + in_lp_t * (exc - st.in_lp));
      exc = st.in_lp;
    }
    exc = st.in_diff[0].Process(exc, in_ap_s[0], in_d1);
    exc = st.in_diff[1].Process(exc, in_ap_s[1], in_d1);
    exc = st.in_diff[2].Process(exc, in_ap_s[2], in_d2);
    exc = st.in_diff[3].Process(exc, in_ap_s[3], in_d2);
    exc *= in_scale;
    internal::TankFrame dense = internal::Spread(exc, exc);
    st.burst.Process(dense, kFullMix);
    float strike[2];
    internal::Fold(dense, strike[0], strike[1]);
    strike[0] *= kStrikeGain;
    strike[1] *= kStrikeGain;

    // Cross-coupled figure-8 tank (read opposite tails before advancing).
    st.lfo.Step();
    const float prev_tail[2] = {st.tank[0].tail, st.tank[1].tail};
    const float mod[2] = {st.lfo.s * mod_samps, st.lfo.c * mod_samps};

    for (int h = 0; h < 2; ++h) {
      TankHalf& th = st.tank[h];
      const float x = strike[h] + decay_g * prev_tail[1 - h];
      const float y_ap1 = th.ap1.Process(x, std::max(ap1_s[h] + mod[h], 4.0f), -tk_d1);
      th.del1.Write(y_ap1);
      const float y_del1 = th.del1.ReadSamples(del1_s[h]);
      th.damp = internal::FlushDenormal(th.damp + damp_t * (y_del1 - th.damp));
      const float y_ap2 = th.ap2.Process(th.damp * decay_g, ap2_s[h], tk_d2);
      th.del2.Write(y_ap2);
      th.tail = th.del2.ReadSamples(del2_s[h]);
    }

    // 7-tap decorrelated stereo readout from both tank halves.
    const TankHalf& tl = st.tank[0];
    const TankHalf& tr = st.tank[1];
    float wet_l = tr.del1.ReadSamples(tap_l_del1_r1) + tr.del1.ReadSamples(tap_l_del1_r2) -
                  tr.ap2.line.ReadSamples(tap_l_ap2_r) + tr.del2.ReadSamples(tap_l_del2_r) -
                  tl.del1.ReadSamples(tap_l_del1_l) - tl.ap2.line.ReadSamples(tap_l_ap2_l) -
                  tl.del2.ReadSamples(tap_l_del2_l);
    float wet_r = tl.del1.ReadSamples(tap_r_del1_l1) + tl.del1.ReadSamples(tap_r_del1_l2) -
                  tl.ap2.line.ReadSamples(tap_r_ap2_l) + tl.del2.ReadSamples(tap_r_del2_l) -
                  tr.del1.ReadSamples(tap_r_del1_r) - tr.ap2.line.ReadSamples(tap_r_ap2_r) -
                  tr.del2.ReadSamples(tap_r_del2_r);
    wet_l *= 0.30f;
    wet_r *= 0.30f;

    const float mid = 0.5f * (wet_l + wet_r);
    const float side = 0.5f * (wet_l - wet_r) * width;
    output[0][n] = dry_g * in_l + wet_g * (mid + side);
    output[1][n] = dry_g * in_r + wet_g * (mid - side);
  }
}

int PlateReverb::ParamCount() { return kParamCount; }

const PlateReverb::ParamInfo& PlateReverb::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float PlateReverb::GetParam(int index) const {
  const Impl& st = *impl_;
  switch (index) {
    case kDryLevel: return st.dry;
    case kEarlyLevel: return st.wet;
    case kAlgorithm: return st.algorithm;
    case kWidth: return st.width;
    case kPredelay: return st.predelay;
    case kDecay: return st.decay;
    case kLowCut: return st.low_cut;
    case kHighCut: return st.high_cut;
    case kEarlyDamp: return st.early_damp;
    case kLevel: return st.level;
    case kDuck: return st.duck;
    default: return 0.0f;
  }
}

void PlateReverb::SetParam(int index, float value) {
  Impl& st = *impl_;
  switch (index) {
    case kDryLevel: st.dry = std::clamp(value, 0.0f, 100.0f); break;
    case kEarlyLevel: st.wet = std::clamp(value, 0.0f, 100.0f); break;
    case kAlgorithm: st.algorithm = std::clamp(value, 0.0f, 2.0f); break;
    case kWidth: st.width = std::clamp(value, 50.0f, 150.0f); break;
    case kPredelay: st.predelay = std::clamp(value, 0.0f, 100.0f); break;
    case kDecay: st.decay = std::clamp(value, 0.1f, 10.0f); break;
    case kLowCut: st.low_cut = std::clamp(value, 0.0f, 600.0f); break;
    case kHighCut: st.high_cut = std::clamp(value, 1000.0f, 16000.0f); break;
    case kEarlyDamp: st.early_damp = std::clamp(value, 1000.0f, 16000.0f); break;
    case kLevel: st.level = std::clamp(value, 0.0f, 150.0f); break;
    case kDuck: st.duck = std::clamp(value, 0.0f, 100.0f); break;
    default: break;
  }
}

}  // namespace dsp
}  // namespace openaxe
