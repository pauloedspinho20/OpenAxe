#pragma once

#include <array>
#include <atomic>
#include <cstdint>
#include <memory>

#include "openaxe/grid_config.h"

namespace openaxe::core {

// Global mixing console for Rig, Metronome, Player, and Tabs plus Master
// (issues #700, #697). Supports up to kMaxRailOutputs (4) stereo
// output buses so Metronome, Player, and Tabs can be cue-routed to OUT 1..4.
//
// Threading contract:
//   Tier 1 (lock-free atomics, safe from any thread): all Set*/Get* methods
//     and ResetParams.
//   Tier 2 (suspend audio around it): Reset.
class GlobalMixer {
 public:
  static constexpr int kChannelRig = 0;
  static constexpr int kChannelMetronome = 1;
  static constexpr int kChannelPlayer = 2;
  static constexpr int kChannelTabs = 3;
  static constexpr int kChannelCount = 4;

  GlobalMixer();
  ~GlobalMixer();

  void Reset(double sample_rate);
  void ResetParams();

  void SetChannelLevel(int channel, float level);
  void SetChannelPan(int channel, float pan);
  void SetChannelMute(int channel, bool muted);
  void SetChannelSolo(int channel, bool solo);
  void SetChannelOutputPort(int channel, int port);

  void SetMasterLevel(float level);
  void SetMasterMute(bool muted);
  void SetLimiter(bool enabled) { limiter_on_.store(enabled, std::memory_order_relaxed); }

  // Post-fader peak of one side: 0 = left, 1 = right.
  float GetChannelMeter(int channel, int side) const;
  float GetMasterMeter(int side) const;

  // Single stereo output convenience mix (OUT 1 only). Any input pointer may
  // be null (treated as silence). Real-time safe, zero allocations.
  void Process(const float* rig_l, const float* rig_r,
               const float* met_l, const float* met_r,
               const float* plr_l, const float* plr_r,
               const float* tab_l, const float* tab_r,
               float* out_l, float* out_r, int num_frames);

  // Full 4-port mixdown (OUT 1..4) with cue routing for Metronome, Player,
  // and Tabs. Master level scales OUT 1; Master mute panics all 4 outputs.
  // Any entry in rig_*_ports / out_*_ports may be null. Real-time safe.
  // The limiter works on every output that has both sides.
  void ProcessMulti(const float* const rig_l_ports[graph::kMaxRailOutputs],
                    const float* const rig_r_ports[graph::kMaxRailOutputs],
                    const float* met_l, const float* met_r,
                    const float* plr_l, const float* plr_r,
                    const float* tab_l, const float* tab_r,
                    float* const out_l_ports[graph::kMaxRailOutputs],
                    float* const out_r_ports[graph::kMaxRailOutputs],
                    int num_frames);

 private:
  // One side's peak, held so that a slow reader still sees a short one.
  struct PeakHold {
    std::atomic<float> value{0.0f};
    int held_frames = 0;

    void Reset();
    void Update(float peak, int num_frames, int window);
  };

  struct ChannelParams {
    std::atomic<float> level{1.0f};
    std::atomic<float> pan{0.0f};
    std::atomic<bool> mute{false};
    std::atomic<bool> solo{false};
    std::atomic<int> output_port{0};
    std::array<PeakHold, 2> meter;
  };

  struct ChannelState {
    float smooth_l = 1.0f;
    float smooth_r = 1.0f;
  };

  double sample_rate_ = 48000.0;
  float smooth_coeff_ = 0.004f;

  std::array<ChannelParams, kChannelCount> channels_;
  std::array<ChannelState, kChannelCount> ch_state_;

  std::atomic<float> master_level_{1.0f};
  std::atomic<bool> master_mute_{false};
  std::atomic<bool> limiter_on_{false};
  std::array<PeakHold, 2> master_meter_;

  struct Limiter;
  std::unique_ptr<Limiter> limiter_;

  float smooth_master_ = 1.0f;
  float smooth_master_unmuted_ = 1.0f;
};

}  // namespace openaxe::core
