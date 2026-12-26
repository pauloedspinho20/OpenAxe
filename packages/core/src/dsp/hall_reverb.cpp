#include "openaxe/dsp/hall_reverb.h"

// 16-line FDN hall reverb (issue #618); the tank is internal/fdn_tank.h.
//
// Preserves the original 18 parameters and their order (so presets and
// plugin automation keep working) and appends `wet_level` and `duck`.
//
// Topology:
//   1. `low_cut` (12 dB/oct) + `high_cut` -> `predelay`.
//   2. 8 early-reflection taps per side, spaced by `size`, heard directly and
//      (`early_send`) fed to the late field.
//   3. A 16-channel diffuser (`diffuse`) that turns each hit into a dense
//      burst, heard directly until the tank has built up.
//   4. A 16-line feedback delay network with 3-band decay (`low_xo`/`low_mult`,
//      `high_xo`/`high_mult`) and slow independent movement in half its lines
//      (`spin` sets the speed, `wander` x `modulation` the depth).
//   5. `width`, `wet_level` and `duck`.
//
// RT rules: Process() allocates nothing, every knob is smoothed or crossfaded
// per frame, and every recursive state flushes denormals.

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

constexpr int kParamCount = 20;

constexpr int kDryLevel = 0;
constexpr int kEarlyLevel = 1;
constexpr int kLateLevel = 2;
constexpr int kSize = 3;
constexpr int kWidth = 4;
constexpr int kPredelay = 5;  // symbol "delay"
constexpr int kDiffuse = 6;
constexpr int kLowCut = 7;
constexpr int kLowXo = 8;
constexpr int kLowMult = 9;
constexpr int kHighCut = 10;
constexpr int kHighXo = 11;
constexpr int kHighMult = 12;
constexpr int kSpin = 13;
constexpr int kWander = 14;
constexpr int kDecay = 15;
constexpr int kEarlySend = 16;
constexpr int kModulation = 17;
constexpr int kLevel = 18;  // scales the whole wet signal, never the dry
constexpr int kDuck = 19;

const HallReverb::ParamInfo kParamInfo[kParamCount] = {
#include "generated/hall_reverb_params.inc"
};

constexpr int kErTaps = 8;

// Tank line lengths (ms) at nominal size = 30 m, in near-equal left/right pairs
// that take turns leading, so neither side of the tail arrives first. Their sum
// (1.13 s) sets how many resonances share the spectrum: too few and it rings.
constexpr internal::TankFrame kLineMs = {43.1f, 44.3f, 49.9f, 48.7f, 55.1f, 56.3f, 64.1f, 62.9f,
                                         70.9f, 72.7f, 82.3f, 80.5f, 92.1f, 93.7f, 107.3f, 105.1f};
constexpr std::array<float, 3> kDiffuserMs = {7.0f, 17.0f, 37.0f};
constexpr uint32_t kDiffuserSeed = 139;  // picked so both sides build up together

// Early-reflection taps (ms) at nominal size = 30 m. The first lands on both
// sides at once, the rest take turns leading, so a mono source stays centred.
constexpr float kErMs[2][kErTaps] = {
    {3.7f, 10.7f, 14.3f, 23.3f, 27.4f, 38.9f, 43.8f, 56.1f},
    {3.7f, 8.9f, 16.9f, 20.1f, 30.8f, 35.1f, 47.2f, 52.6f},
};
constexpr float kErGains[kErTaps] = {0.58f, -0.49f, 0.43f, -0.37f, 0.32f, -0.27f, 0.23f, -0.19f};

constexpr float kMaxSize = 2.0f;  // 60 m
constexpr float kMaxPredelayMs = 105.0f;
constexpr float kMaxErMs = 130.0f;
constexpr float kSmoothTauS = 0.020f;

// The diffused input heard directly: fills the gap before the tank builds up.
constexpr float kBurst = 0.60f;
constexpr float kTankOut = 2.8f;  // unit power through the tank

// Brings the wet signal level with the spring tank, so switching algorithm
// doesn't change how much reverb there is.
constexpr float kWetMakeup = 1.52f;

// The tank grows more slowly than the room: at 10 m a straight scale would
// leave it too short to be smooth.
inline float TankSize(float size) { return std::pow(size, 0.5f); }

}  // namespace

struct HallReverb::Impl {
  float dry = 100.0f, early = 60.0f, late = 65.0f;
  float size = 30.0f, width = 100.0f, predelay = 0.0f, diffuse = 65.0f;
  float low_cut = 0.0f, low_xo = 300.0f, low_mult = 1.0f;
  float high_cut = 8000.0f, high_xo = 8000.0f, high_mult = 1.0f;
  float spin = 0.5f, wander = 5.0f, decay = 2.5f, early_send = 50.0f, modulation = 50.0f;
  float level = 100.0f, duck = 0.0f;

  float sr = 48000.0f;

  internal::Predelay pre;
  std::array<internal::VariableDelay, 2> er_line;
  internal::Crossfade er_size;
  internal::Diffuser16 diffuser;
  internal::FdnTank tank;
  std::array<internal::LowCut, 2> low_cut_f;
  float in_lp[2] = {0.0f, 0.0f};
  internal::Ducker ducker;

  // Per-frame smoothers.
  internal::SmoothValue sm_dry, sm_early, sm_late, sm_level, sm_duck, sm_wander;
  internal::SmoothValue sm_width, sm_diff, sm_send, sm_in_scale;
  internal::SmoothValue sm_low_t, sm_high_t, sm_hp, sm_lp_t;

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
    in_lp[0] = in_lp[1] = 0.0f;
    ducker.Reset();
    for (auto* s : {&sm_dry, &sm_early, &sm_late, &sm_level, &sm_duck, &sm_wander, &sm_width,
                    &sm_diff, &sm_send, &sm_in_scale, &sm_low_t, &sm_high_t, &sm_hp, &sm_lp_t})
      s->Reset();
  }
};

HallReverb::HallReverb() : impl_(std::make_unique<Impl>()) {
  impl_->Resize(48000.0f);
}

HallReverb::~HallReverb() = default;

void HallReverb::Reset(double sample_rate) {
  impl_->Resize(static_cast<float>(sample_rate));
}

void HallReverb::Mute() { impl_->Silence(); }

void HallReverb::Process(const float* const* input, float* const* output,
                                  int num_frames) {
  if (num_frames <= 0) return;
  Impl& st = *impl_;
  const float sr = st.sr;
  const float ms_to_samps = sr / 1000.0f;
  const float smooth_a = internal::SmoothCoeff(kSmoothTauS, sr);

  const float dry_tgt = std::clamp(st.dry, 0.0f, 100.0f) / 100.0f;
  const float early_tgt = std::clamp(st.early, 0.0f, 100.0f) / 100.0f;
  const float late_tgt = std::clamp(st.late, 0.0f, 100.0f) / 100.0f;
  const float level_tgt = std::clamp(st.level, 0.0f, 150.0f) / 100.0f * kWetMakeup;
  const float size_tgt = std::clamp(st.size, 10.0f, 60.0f) / 30.0f;
  const float width_tgt = std::clamp(st.width, 50.0f, 150.0f) / 100.0f;
  const float predelay_tgt = std::clamp(st.predelay, 0.0f, 100.0f) * ms_to_samps;
  // Mixing angle of the diffuser: 45 degrees is fully dense.
  const float diff_tgt = 0.7853982f * std::clamp(st.diffuse * 0.01f, 0.0f, 1.0f);
  const float duck_tgt = std::clamp(st.duck, 0.0f, 100.0f) / 100.0f;
  const float send_tgt = std::clamp(st.early_send, 0.0f, 100.0f) / 100.0f;

  const float hp_tgt = internal::LowCut::Coeff(st.low_cut, sr);
  const float high_cut = std::clamp(st.high_cut, 1000.0f, 16000.0f);
  const float lp_t_tgt = high_cut < 15950.0f ? internal::OnePoleCoeff(high_cut, sr) : 1.0f;

  // Crossover frequencies for 3-band decay shaping. Keep high_xo > low_xo.
  const float low_xo = std::clamp(st.low_xo, 200.0f, 1200.0f);
  const float high_xo = std::max(std::clamp(st.high_xo, 1000.0f, 16000.0f), low_xo + 200.0f);
  const float low_t_tgt = internal::OnePoleCoeff(low_xo, sr);
  const float high_t_tgt = internal::OnePoleCoeff(high_xo, sr);

  const float decay = std::max(st.decay, 0.1f);
  const float low_decay = std::max(decay * std::clamp(st.low_mult, 0.5f, 2.5f), 0.05f);
  const float high_decay = std::max(decay * std::clamp(st.high_mult, 0.2f, 1.2f), 0.05f);

  const float tank_size = TankSize(size_tgt);
  st.tank.SetDecay(tank_size, low_decay, decay, high_decay);
  const float in_scale_tgt = st.tank.input_gain;

  const float spin = std::clamp(st.spin, 0.0f, 10.0f);
  const float mod_scale = std::clamp(st.modulation, 0.0f, 100.0f) / 100.0f;
  const float wander_tgt =
      internal::WanderDepthMs(std::clamp(st.wander, 0.0f, 40.0f) * 0.2f * mod_scale, spin) *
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
    const float low_t = st.sm_low_t.Step(low_t_tgt, smooth_a);
    const float high_t = st.sm_high_t.Step(high_t_tgt, smooth_a);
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
      er_out[ch] = 0.30f * (st.er_size.Fading()
                              ? st.er_size.Blend(taps(st.er_size.from), taps(st.er_size.to))
                              : taps(st.er_size.to));
    }

    internal::TankFrame burst = internal::Spread(x[0] + send * er_out[0], x[1] + send * er_out[1]);
    st.diffuser.Process(burst, diff);
    internal::TankFrame tank_in;
    for (size_t i = 0; i < burst.size(); ++i) tank_in[i] = burst[i] * in_scale;
    const internal::TankFrame tail = st.tank.Process(tank_in, tank_size, wander_samps,
                                                     wander_step, low_t, high_t, smooth_a);
    float burst_l, burst_r, tail_l, tail_r;
    internal::Fold(burst, burst_l, burst_r);
    internal::Fold(tail, tail_l, tail_r);
    const float late_l = kTankOut * (tail_l + kBurst * in_scale * burst_l);
    const float late_r = kTankOut * (tail_r + kBurst * in_scale * burst_r);

    const float wet_l = wet_g * (early_g * er_out[0] + late_g * late_l);
    const float wet_r = wet_g * (early_g * er_out[1] + late_g * late_r);
    const float mid = 0.5f * (wet_l + wet_r);
    const float side = 0.5f * (wet_l - wet_r) * width;
    output[0][n] = dry_g * in_l + mid + side;
    output[1][n] = dry_g * in_r + mid - side;
  }
}

int HallReverb::ParamCount() { return kParamCount; }

const HallReverb::ParamInfo& HallReverb::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float HallReverb::GetParam(int index) const {
  const Impl& st = *impl_;
  switch (index) {
    case kDryLevel: return st.dry;
    case kEarlyLevel: return st.early;
    case kLateLevel: return st.late;
    case kSize: return st.size;
    case kWidth: return st.width;
    case kPredelay: return st.predelay;
    case kDiffuse: return st.diffuse;
    case kLowCut: return st.low_cut;
    case kLowXo: return st.low_xo;
    case kLowMult: return st.low_mult;
    case kHighCut: return st.high_cut;
    case kHighXo: return st.high_xo;
    case kHighMult: return st.high_mult;
    case kSpin: return st.spin;
    case kWander: return st.wander;
    case kDecay: return st.decay;
    case kEarlySend: return st.early_send;
    case kModulation: return st.modulation;
    case kLevel: return st.level;
    case kDuck: return st.duck;
    default: return 0.0f;
  }
}

void HallReverb::SetParam(int index, float value) {
  Impl& st = *impl_;
  switch (index) {
    case kDryLevel: st.dry = std::clamp(value, 0.0f, 100.0f); break;
    case kEarlyLevel: st.early = std::clamp(value, 0.0f, 100.0f); break;
    case kLateLevel: st.late = std::clamp(value, 0.0f, 100.0f); break;
    case kSize: st.size = std::clamp(value, 10.0f, 60.0f); break;
    case kWidth: st.width = std::clamp(value, 50.0f, 150.0f); break;
    case kPredelay: st.predelay = std::clamp(value, 0.0f, 100.0f); break;
    case kDiffuse: st.diffuse = std::clamp(value, 0.0f, 100.0f); break;
    case kLowCut: st.low_cut = std::clamp(value, 0.0f, 600.0f); break;
    case kLowXo: st.low_xo = std::clamp(value, 200.0f, 1200.0f); break;
    case kLowMult: st.low_mult = std::clamp(value, 0.5f, 2.5f); break;
    case kHighCut: st.high_cut = std::clamp(value, 1000.0f, 16000.0f); break;
    case kHighXo: st.high_xo = std::clamp(value, 1000.0f, 16000.0f); break;
    case kHighMult: st.high_mult = std::clamp(value, 0.2f, 1.2f); break;
    case kSpin: st.spin = std::clamp(value, 0.0f, 10.0f); break;
    case kWander: st.wander = std::clamp(value, 0.0f, 40.0f); break;
    case kDecay: st.decay = std::clamp(value, 0.1f, 10.0f); break;
    case kEarlySend: st.early_send = std::clamp(value, 0.0f, 100.0f); break;
    case kModulation: st.modulation = std::clamp(value, 0.0f, 100.0f); break;
    case kLevel: st.level = std::clamp(value, 0.0f, 150.0f); break;
    case kDuck: st.duck = std::clamp(value, 0.0f, 100.0f); break;
    default: break;
  }
}

}  // namespace dsp
}  // namespace openaxe
