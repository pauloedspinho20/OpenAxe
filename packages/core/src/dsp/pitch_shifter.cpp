#include "openaxe/dsp/pitch_shifter.h"

#include <algorithm>
#include <array>
#include <cmath>

#include "signalsmith-stretch/signalsmith-stretch.h"

namespace openaxe::dsp {

namespace {
constexpr int kModeParam = 0;
constexpr int kPitchParam = 1;
constexpr int kDetuneParam = 2;
constexpr int kParamCount = 3;

// Phase-vocoder shifter (issue #320): Signalsmith Stretch (MIT, header-only,
// already vendored for the backing-track player) in place of the old
// single-grain crossfading delay line. A 40 ms analysis block with a 10 ms hop
// is the shortest that still holds a guitar's low E (82 Hz, a 12 ms period)
// as a clean tone, and it costs 40 ms of latency - the old shifter's grain was
// 30 ms, the dspark shifter #320 measured was 85. The latency is reported
// through LatencySamples() so the engine can line parallel paths and the dry
// side of the block's own mix up with it.
constexpr double kBlockSeconds = 0.040;
constexpr double kIntervalSeconds = 0.010;

// Process() works through its buffer in pieces of at most this many frames so
// the copies in and out of the shifter live in fixed member arrays, never on
// the heap. 128 is the render quantum; larger host blocks just loop.
constexpr int kChunk = 256;

const PitchShifter::ParamInfo kParamInfo[kParamCount] = {
#include "generated/pitch_shifter_params.inc"
};

using Stretch = signalsmith::stretch::SignalsmithStretch<float>;
}  // namespace

struct PitchShifter::Impl {
  float mode = 1;  // 0 detune, 1 whammy
  float pitch = 0;  // semitones
  float detune_cents = 5;

  // Explicit seeds: the default constructor seeds from std::random_device,
  // which in WASM needs `crypto` - absent in AudioWorkletGlobalScope, where it
  // throws and takes the whole rig worklet down. Fixed seeds also keep renders
  // deterministic for tests. Voice 1 only runs in detune mode.
  Stretch voice[2] = {Stretch(0x0A7E5EEDL), Stretch(0x0B0B0B0BL)};
  bool configured = false;
  int latency = 0;
  int running_mode = -1;  // the mode the voices' state belongs to

  std::array<std::array<float, kChunk>, 2> in{};
  std::array<std::array<float, kChunk>, 2> wet0{};
  std::array<std::array<float, kChunk>, 2> wet1{};

  void Configure(double sample_rate) {
    const int block = std::max(64, static_cast<int>(std::lround(sample_rate * kBlockSeconds)));
    const int interval =
        std::max(16, static_cast<int>(std::lround(sample_rate * kIntervalSeconds)));
#if defined(__EMSCRIPTEN__)
    // Spread each hop's FFT work over the following blocks so the worst
    // 128-frame render quantum stays small next to the amp models. Costs one
    // extra interval of latency, which LatencySamples() reports.
    constexpr bool kSplit = true;
#else
    constexpr bool kSplit = false;
#endif
    for (Stretch& v : voice) {
      v.configure(2, block, interval, kSplit);
      v.reset();
    }
    latency = voice[0].inputLatency() + voice[0].outputLatency();
    configured = true;
    running_mode = -1;
  }
};

PitchShifter::PitchShifter() : impl_(std::make_unique<Impl>()) { impl_->Configure(48000.0); }
PitchShifter::~PitchShifter() = default;

void PitchShifter::Reset(double sample_rate) { impl_->Configure(sample_rate); }

int PitchShifter::LatencySamples() const { return impl_->latency; }

void PitchShifter::Process(const float* const* input, float* const* output, int num_frames) {
  Impl& s = *impl_;
  const int mode = static_cast<int>(s.mode);
  const int voices = (mode == 0) ? 2 : 1;

  // The two modes use the voices differently, so state built for one is
  // meaningless to the other. Start clean on a switch rather than let a stale
  // voice 1 leak a half-finished grain.
  if (s.running_mode != mode) {
    for (Stretch& v : s.voice) v.reset();
    s.running_mode = mode;
  }

  if (mode == 0) {
    // Detune: two voices a genuine +/- offset apart, which is what makes it
    // thicken rather than wobble (a modulated delay would only chorus).
    const float semis = s.detune_cents / 100.0f;
    s.voice[0].setTransposeSemitones(semis);
    s.voice[1].setTransposeSemitones(-semis);
  } else {
    s.voice[0].setTransposeSemitones(s.pitch);
  }

  for (int done = 0; done < num_frames; done += kChunk) {
    const int n = std::min(kChunk, num_frames - done);
    for (int c = 0; c < 2; ++c) {
      std::copy_n(input[c] + done, n, s.in[static_cast<size_t>(c)].begin());
    }
    float* const in_ptrs[2] = {s.in[0].data(), s.in[1].data()};
    float* const wet0_ptrs[2] = {s.wet0[0].data(), s.wet0[1].data()};
    s.voice[0].process(in_ptrs, n, wet0_ptrs, n);
    if (voices == 2) {
      float* const wet1_ptrs[2] = {s.wet1[0].data(), s.wet1[1].data()};
      s.voice[1].process(in_ptrs, n, wet1_ptrs, n);
      for (int c = 0; c < 2; ++c) {
        for (int i = 0; i < n; ++i) {
          // Two voices sum to roughly unity.
          output[c][done + i] = 0.5f * (s.wet0[static_cast<size_t>(c)][static_cast<size_t>(i)] +
                                        s.wet1[static_cast<size_t>(c)][static_cast<size_t>(i)]);
        }
      }
    } else {
      for (int c = 0; c < 2; ++c) {
        std::copy_n(s.wet0[static_cast<size_t>(c)].begin(), n, output[c] + done);
      }
    }
  }
}

int PitchShifter::ParamCount() { return kParamCount; }
const PitchShifter::ParamInfo& PitchShifter::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}
float PitchShifter::GetParam(int index) const {
  switch (index) {
    case kModeParam: return impl_->mode;
    case kPitchParam: return impl_->pitch;
    case kDetuneParam: return impl_->detune_cents;
    default: return 0;
  }
}
void PitchShifter::SetParam(int index, float value) {
  switch (index) {
    case kModeParam: impl_->mode = std::clamp(std::round(value), 0.0f, 1.0f); break;
    case kPitchParam: impl_->pitch = std::clamp(value, -12.0f, 12.0f); break;
    case kDetuneParam: impl_->detune_cents = std::clamp(value, -15.0f, 15.0f); break;
    default: break;
  }
}

}  // namespace openaxe::dsp
