#pragma once

// Just enough of iPlug2 to compile vst_bridge.cpp in a test without the SDK.
namespace iplug {
struct InstanceInfo {};
class Plugin {
 public:
  virtual ~Plugin() = default;
  double GetSampleRate() const { return 48000.0; }
  int GetBlockSize() const { return 128; }
  virtual void OnUIClose() {}
};
}  // namespace iplug
