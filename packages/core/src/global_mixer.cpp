#include "openaxe/global_mixer.h"

#include <algorithm>
#include <cmath>

#include "Effects/Limiter.h"

namespace openaxe::core {
namespace {

constexpr float kHalfPi = 1.57079632679489661923f;
constexpr float kSmoothTimeSeconds = 0.005f;
constexpr double kMeterHoldSeconds = 0.12;

constexpr float kLimiterCeilingDb = -1.0f;
// The shortest that reads between the samples. The slow release makes up for it: a longer
// lookahead distorts no less, and everything played through it would come later.
constexpr float kLimiterLookaheadMs = 1.0f;
constexpr float kLimiterReleaseMs = 200.0f;
constexpr double kLimiterFadeSeconds = 0.01;

// Equal-power stereo balance/pan law: -1 = L100, 0 = C (unity on both), +1 = R100.
void EqualPowerBalance(float pan, float& gain_l, float& gain_r) {
  const float p = std::clamp(pan, -1.0f, 1.0f);
  // Normalize so center (p=0) is exact 1.0 on both L and R, matching MixerPanel.
  const float angle = (p + 1.0f) * 0.5f * kHalfPi;
  constexpr float kInvCenter = 1.4142135623730950488f;  // sqrt(2)
  gain_l = std::min(1.0f, std::cos(angle) * kInvCenter);
  gain_r = std::min(1.0f, std::sin(angle) * kInvCenter);
}

void RaisePeak(float& peak, float sample) { peak = std::max(peak, std::abs(sample)); }

}  // namespace

// The limiter of issue #723, one for each output. They fade in and out together, and rest
// while the switch is off or their output is silent.
struct GlobalMixer::Limiter {
  static constexpr int kChunk = 128;

  struct Port {
    dspark::Limiter<float> dsp;
    int silent_frames = 0;
  };
  std::array<Port, graph::kMaxRailOutputs> ports;
  int latency = 0;
  int filling = 0;  // frames until the limiters put out what they are given
  bool running = false;
  float mix = 0.0f;
  float fade_step = 1.0f;

  void Prepare(double sample_rate, bool on) {
    for (Port& port : ports) {
      port.dsp.setTruePeak(true);
      port.dsp.setCeiling(kLimiterCeilingDb);
      port.dsp.setLookahead(kLimiterLookaheadMs);
      port.dsp.setRelease(kLimiterReleaseMs);
      port.dsp.prepare(sample_rate, 2);
    }
    latency = ports[0].dsp.getLatency();
    fade_step = static_cast<float>(1.0 / std::max(1.0, kLimiterFadeSeconds * sample_rate));
    Empty();
    running = on;
    mix = on ? 1.0f : 0.0f;
  }

  void Empty() {
    for (Port& port : ports) {
      port.dsp.reset();
      port.silent_frames = 0;
    }
    filling = latency;
  }

  // False: nothing to do, the outputs are as they were. RT-safe.
  bool Process(bool on, float* const* left, float* const* right, int num_frames) {
    if (!on && mix == 0.0f) running = false;
    if (!on && !running) return false;
    if (!running) Empty();
    running = true;
    for (int at = 0; at < num_frames; at += kChunk) {
      const int n = std::min(kChunk, num_frames - at);
      const bool fading = !on || mix < 1.0f;
      std::array<float, kChunk> wet;
      for (int i = 0; fading && i < n; ++i) {
        if (on && filling > 0) {
          --filling;
        } else {
          mix = std::clamp(mix + (on ? fade_step : -fade_step), 0.0f, 1.0f);
        }
        wet[static_cast<size_t>(i)] = mix;
      }
      for (size_t p = 0; p < ports.size(); ++p) {
        if (left[p] && right[p]) Run(ports[p], left[p] + at, right[p] + at, n, fading ? wet.data() : nullptr);
      }
    }
    return true;
  }

  void Run(Port& port, float* left, float* right, int n, const float* wet) {
    const auto silent = [n](const float* x) { return std::all_of(x, x + n, [](float s) { return s == 0.0f; }); };
    if (silent(left) && silent(right)) {
      if (port.silent_frames > latency) return;  // it is empty
      port.silent_frames += n;
    } else {
      port.silent_frames = 0;
    }
    std::array<float, kChunk> dry_l;
    std::array<float, kChunk> dry_r;
    if (wet) {
      std::copy_n(left, n, dry_l.begin());
      std::copy_n(right, n, dry_r.begin());
    }
    float* sides[2] = {left, right};
    port.dsp.processBlock(dspark::AudioBufferView<float>(sides, 2, n));
    if (port.silent_frames > latency) port.dsp.reset();  // the next note starts at its own level
    for (int i = 0; wet && i < n; ++i) {
      const auto k = static_cast<size_t>(i);
      left[i] = dry_l[k] + wet[i] * (left[i] - dry_l[k]);
      right[i] = dry_r[k] + wet[i] * (right[i] - dry_r[k]);
    }
  }
};

void GlobalMixer::PeakHold::Reset() {
  value.store(0.0f, std::memory_order_relaxed);
  held_frames = 0;
}

void GlobalMixer::PeakHold::Update(float peak, int num_frames, int window) {
  // The margin keeps both sides of a mono signal in step when their gains differ by a
  // rounding error, so they never read as stereo.
  constexpr float kSamePeak = 0.9999f;
  if (peak >= value.load(std::memory_order_relaxed) * kSamePeak || held_frames >= window) {
    value.store(peak, std::memory_order_relaxed);
    held_frames = 0;
  } else {
    held_frames += num_frames;
  }
}

GlobalMixer::GlobalMixer() : limiter_(std::make_unique<Limiter>()) { Reset(48000.0); }
GlobalMixer::~GlobalMixer() = default;

void GlobalMixer::Reset(double sample_rate) {
  sample_rate_ = sample_rate > 0.0 ? sample_rate : 48000.0;
  const double tau = std::max(1.0, static_cast<double>(kSmoothTimeSeconds) * sample_rate_);
  smooth_coeff_ = static_cast<float>(1.0 - std::exp(-1.0 / tau));

  bool any_solo = false;
  for (int c = 0; c < kChannelCount; ++c) {
    any_solo |= channels_[static_cast<size_t>(c)].solo.load(std::memory_order_relaxed);
  }
  for (int c = 0; c < kChannelCount; ++c) {
    const auto& ch = channels_[static_cast<size_t>(c)];
    const bool muted = ch.mute.load(std::memory_order_relaxed);
    const bool solo = ch.solo.load(std::memory_order_relaxed);
    const bool audible = !muted && (!any_solo || solo);
    const float level = audible ? ch.level.load(std::memory_order_relaxed) : 0.0f;
    float gl = 1.0f, gr = 1.0f;
    EqualPowerBalance(ch.pan.load(std::memory_order_relaxed), gl, gr);
    ch_state_[static_cast<size_t>(c)].smooth_l = level * gl;
    ch_state_[static_cast<size_t>(c)].smooth_r = level * gr;
    for (auto& side : channels_[static_cast<size_t>(c)].meter) side.Reset();
  }

  const bool m_mute = master_mute_.load(std::memory_order_relaxed);
  smooth_master_ = m_mute ? 0.0f : master_level_.load(std::memory_order_relaxed);
  smooth_master_unmuted_ = m_mute ? 0.0f : 1.0f;
  for (auto& side : master_meter_) side.Reset();
  limiter_->Prepare(sample_rate_, limiter_on_.load(std::memory_order_relaxed));
}

void GlobalMixer::ResetParams() {
  for (int c = 0; c < kChannelCount; ++c) {
    auto& ch = channels_[static_cast<size_t>(c)];
    ch.level.store(1.0f, std::memory_order_relaxed);
    ch.pan.store(0.0f, std::memory_order_relaxed);
    ch.mute.store(false, std::memory_order_relaxed);
    ch.solo.store(false, std::memory_order_relaxed);
    ch.output_port.store(0, std::memory_order_relaxed);
  }
  master_level_.store(1.0f, std::memory_order_relaxed);
  master_mute_.store(false, std::memory_order_relaxed);
  SetLimiter(false);
}

void GlobalMixer::SetChannelLevel(int channel, float level) {
  if (channel < 0 || channel >= kChannelCount) return;
  if (!std::isfinite(level)) level = 1.0f;
  channels_[static_cast<size_t>(channel)].level.store(std::clamp(level, 0.0f, 1.5f),
                                                      std::memory_order_relaxed);
}

void GlobalMixer::SetChannelPan(int channel, float pan) {
  if (channel < 0 || channel >= kChannelCount) return;
  if (!std::isfinite(pan)) pan = 0.0f;
  channels_[static_cast<size_t>(channel)].pan.store(std::clamp(pan, -1.0f, 1.0f),
                                                    std::memory_order_relaxed);
}

void GlobalMixer::SetChannelMute(int channel, bool muted) {
  if (channel < 0 || channel >= kChannelCount) return;
  channels_[static_cast<size_t>(channel)].mute.store(muted, std::memory_order_relaxed);
}

void GlobalMixer::SetChannelSolo(int channel, bool solo) {
  if (channel < 0 || channel >= kChannelCount) return;
  channels_[static_cast<size_t>(channel)].solo.store(solo, std::memory_order_relaxed);
}

void GlobalMixer::SetChannelOutputPort(int channel, int port) {
  if (channel < 0 || channel >= kChannelCount) return;
  channels_[static_cast<size_t>(channel)].output_port.store(
      std::clamp(port, 0, graph::kMaxRailOutputs - 1), std::memory_order_relaxed);
}

void GlobalMixer::SetMasterLevel(float level) {
  if (!std::isfinite(level)) level = 1.0f;
  master_level_.store(std::clamp(level, 0.0f, 1.5f), std::memory_order_relaxed);
}

void GlobalMixer::SetMasterMute(bool muted) {
  master_mute_.store(muted, std::memory_order_relaxed);
}

float GlobalMixer::GetChannelMeter(int channel, int side) const {
  if (channel < 0 || channel >= kChannelCount || side < 0 || side > 1) return 0.0f;
  return channels_[static_cast<size_t>(channel)].meter[static_cast<size_t>(side)].value.load(
      std::memory_order_relaxed);
}

float GlobalMixer::GetMasterMeter(int side) const {
  if (side < 0 || side > 1) return 0.0f;
  return master_meter_[static_cast<size_t>(side)].value.load(std::memory_order_relaxed);
}

void GlobalMixer::Process(const float* rig_l, const float* rig_r,
                          const float* met_l, const float* met_r,
                          const float* plr_l, const float* plr_r,
                          const float* tab_l, const float* tab_r,
                          float* out_l, float* out_r, int num_frames) {
  const float* rig_l_ports[graph::kMaxRailOutputs] = {rig_l, nullptr, nullptr, nullptr};
  const float* rig_r_ports[graph::kMaxRailOutputs] = {rig_r, nullptr, nullptr, nullptr};
  float* out_l_ports[graph::kMaxRailOutputs] = {out_l, nullptr, nullptr, nullptr};
  float* out_r_ports[graph::kMaxRailOutputs] = {out_r, nullptr, nullptr, nullptr};
  ProcessMulti(rig_l_ports, rig_r_ports, met_l, met_r, plr_l, plr_r, tab_l, tab_r,
               out_l_ports, out_r_ports, num_frames);
}

void GlobalMixer::ProcessMulti(const float* const rig_l_ports[graph::kMaxRailOutputs],
                               const float* const rig_r_ports[graph::kMaxRailOutputs],
                               const float* met_l, const float* met_r,
                               const float* plr_l, const float* plr_r,
                               const float* tab_l, const float* tab_r,
                               float* const out_l_ports[graph::kMaxRailOutputs],
                               float* const out_r_ports[graph::kMaxRailOutputs],
                               int num_frames) {
  if (num_frames <= 0) return;

  bool any_solo = false;
  for (int c = 0; c < kChannelCount; ++c) {
    any_solo |= channels_[static_cast<size_t>(c)].solo.load(std::memory_order_relaxed);
  }

  std::array<float, kChannelCount> target_l{};
  std::array<float, kChannelCount> target_r{};
  std::array<int, kChannelCount> dest_port{};
  for (int c = 0; c < kChannelCount; ++c) {
    const auto& ch = channels_[static_cast<size_t>(c)];
    const bool muted = ch.mute.load(std::memory_order_relaxed);
    const bool solo = ch.solo.load(std::memory_order_relaxed);
    const bool audible = !muted && (!any_solo || solo);
    const float level = audible ? ch.level.load(std::memory_order_relaxed) : 0.0f;
    float gl = 1.0f, gr = 1.0f;
    EqualPowerBalance(ch.pan.load(std::memory_order_relaxed), gl, gr);
    target_l[static_cast<size_t>(c)] = level * gl;
    target_r[static_cast<size_t>(c)] = level * gr;
    dest_port[static_cast<size_t>(c)] =
        std::clamp(ch.output_port.load(std::memory_order_relaxed), 0, graph::kMaxRailOutputs - 1);
  }

  const bool m_mute = master_mute_.load(std::memory_order_relaxed);
  const float target_master = m_mute ? 0.0f : master_level_.load(std::memory_order_relaxed);
  const float target_unmuted = m_mute ? 0.0f : 1.0f;
  const float coeff = smooth_coeff_;

  std::array<std::array<float, 2>, kChannelCount> ch_peak{};
  std::array<float, 2> master_peak{};

  for (int i = 0; i < num_frames; ++i) {
    for (int c = 0; c < kChannelCount; ++c) {
      auto& st = ch_state_[static_cast<size_t>(c)];
      st.smooth_l += coeff * (target_l[static_cast<size_t>(c)] - st.smooth_l);
      st.smooth_r += coeff * (target_r[static_cast<size_t>(c)] - st.smooth_r);
    }
    smooth_master_ += coeff * (target_master - smooth_master_);
    smooth_master_unmuted_ += coeff * (target_unmuted - smooth_master_unmuted_);

    std::array<float, graph::kMaxRailOutputs> sum_l{};
    std::array<float, graph::kMaxRailOutputs> sum_r{};

    // Channel 0: Rig (all 4 output ports, scaled by Rig bus gain/pan/mute/solo).
    const float rig_gl = ch_state_[kChannelRig].smooth_l;
    const float rig_gr = ch_state_[kChannelRig].smooth_r;
    for (int p = 0; p < graph::kMaxRailOutputs; ++p) {
      const float rl = (rig_l_ports && rig_l_ports[p]) ? rig_l_ports[p][i] * rig_gl : 0.0f;
      const float rr = (rig_r_ports && rig_r_ports[p]) ? rig_r_ports[p][i] * rig_gr : 0.0f;
      sum_l[static_cast<size_t>(p)] += rl;
      sum_r[static_cast<size_t>(p)] += rr;
      if (p == 0) {
        RaisePeak(ch_peak[kChannelRig][0], rl);
        RaisePeak(ch_peak[kChannelRig][1], rr);
      }
    }

    // Channel 1: Metronome (routed to dest_port[kChannelMetronome]).
    {
      const float ml = (met_l ? met_l[i] : 0.0f) * ch_state_[kChannelMetronome].smooth_l;
      const float mr = (met_r ? met_r[i] : 0.0f) * ch_state_[kChannelMetronome].smooth_r;
      const int dp = dest_port[kChannelMetronome];
      sum_l[static_cast<size_t>(dp)] += ml;
      sum_r[static_cast<size_t>(dp)] += mr;
      RaisePeak(ch_peak[kChannelMetronome][0], ml);
      RaisePeak(ch_peak[kChannelMetronome][1], mr);
    }

    // Channel 2: Player (routed to dest_port[kChannelPlayer]).
    {
      const float pl = (plr_l ? plr_l[i] : 0.0f) * ch_state_[kChannelPlayer].smooth_l;
      const float pr = (plr_r ? plr_r[i] : 0.0f) * ch_state_[kChannelPlayer].smooth_r;
      const int dp = dest_port[kChannelPlayer];
      sum_l[static_cast<size_t>(dp)] += pl;
      sum_r[static_cast<size_t>(dp)] += pr;
      RaisePeak(ch_peak[kChannelPlayer][0], pl);
      RaisePeak(ch_peak[kChannelPlayer][1], pr);
    }

    // Channel 3: Tabs (routed to dest_port[kChannelTabs]).
    {
      const float tl = (tab_l ? tab_l[i] : 0.0f) * ch_state_[kChannelTabs].smooth_l;
      const float tr = (tab_r ? tab_r[i] : 0.0f) * ch_state_[kChannelTabs].smooth_r;
      const int dp = dest_port[kChannelTabs];
      sum_l[static_cast<size_t>(dp)] += tl;
      sum_r[static_cast<size_t>(dp)] += tr;
      RaisePeak(ch_peak[kChannelTabs][0], tl);
      RaisePeak(ch_peak[kChannelTabs][1], tr);
    }

    // Output port 0 (Main OUT 1): scaled by Master level & mute.
    {
      const float ol = sum_l[0] * smooth_master_;
      const float or_ = sum_r[0] * smooth_master_;
      if (out_l_ports && out_l_ports[0]) out_l_ports[0][i] = ol;
      if (out_r_ports && out_r_ports[0]) out_r_ports[0][i] = or_;
      RaisePeak(master_peak[0], ol);
      RaisePeak(master_peak[1], or_);
    }

    // Output ports 1..3 (Aux / Cue OUT 2..4): scaled by Master mute (panic).
    for (int p = 1; p < graph::kMaxRailOutputs; ++p) {
      const float ol = sum_l[static_cast<size_t>(p)] * smooth_master_unmuted_;
      const float or_ = sum_r[static_cast<size_t>(p)] * smooth_master_unmuted_;
      if (out_l_ports && out_l_ports[p]) out_l_ports[p][i] = ol;
      if (out_r_ports && out_r_ports[p]) out_r_ports[p][i] = or_;
    }
  }

  if (out_l_ports && out_r_ports &&
      limiter_->Process(limiter_on_.load(std::memory_order_relaxed), out_l_ports, out_r_ports, num_frames) &&
      out_l_ports[0] && out_r_ports[0]) {
    master_peak = {};
    for (int i = 0; i < num_frames; ++i) {
      RaisePeak(master_peak[0], out_l_ports[0][i]);
      RaisePeak(master_peak[1], out_r_ports[0][i]);
    }
  }

  const int meter_window = static_cast<int>(kMeterHoldSeconds * sample_rate_);
  for (size_t side = 0; side < 2; ++side) {
    for (size_t c = 0; c < static_cast<size_t>(kChannelCount); ++c) {
      channels_[c].meter[side].Update(ch_peak[c][side], num_frames, meter_window);
    }
    master_meter_[side].Update(master_peak[side], num_frames, meter_window);
  }
}

}  // namespace openaxe::core
