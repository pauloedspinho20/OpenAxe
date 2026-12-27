#pragma once

namespace openaxe_vst3 {

// When to tell the host that the rig's latency changed (issue #723). A host restarts the
// plugin over it, so it is told once the figure has held for a moment and not at every
// step of loading a preset.
class LatencyReport {
 public:
  static constexpr int kSettleTicks = 15;  // about 0.3 s of iPlug2's idle timer

  // Call on every idle tick. True once for each figure that the host has to be told.
  bool Due(int latency) {
    if (latency != last_) {
      last_ = latency;
      ticks_ = 0;
    }
    if (latency == told_ || ++ticks_ < kSettleTicks) return false;
    told_ = latency;
    return true;
  }

 private:
  int told_ = 0;  // PLUG_LATENCY, what a host starts from
  int last_ = 0;
  int ticks_ = 0;
};

}  // namespace openaxe_vst3
