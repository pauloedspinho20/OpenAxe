#include "openaxe/dsp/equalizer.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <complex>

#include "Effects/Equalizer.h"
#include "internal/biquad.h"
#include "internal/dspark_wrapper.h"
#include "internal/smoothed_cut.h"

namespace openaxe::dsp {

namespace {

constexpr int kBandCount = 4;
constexpr int kFieldsPerBand = 3;  // frequency, gain, q
constexpr int kBandParamCount = kBandCount * kFieldsPerBand;
// Global low-cut (HPF) + high-cut (LPF) in series after the 4 bands (issue
// #373). Freq-only, fixed Butterworth Q - indices 12/13, after the band table.
constexpr int kLowCutParam = kBandParamCount;
constexpr int kHighCutParam = kBandParamCount + 1;
// Graphic mode (issue: Graphic EQ in the eq block): `mode` (0 parametric,
// 1 graphic) and ten fixed-frequency octave gains.
// Appended after the cuts so every existing parametric index is unchanged.
constexpr int kModeParam = kBandParamCount + 2;
constexpr int kGraphicBandCount = 10;
constexpr int kGraphicFirstParam = kModeParam + 1;
// Mix sits here for good: hosts address it by index, so what follows was added after it
// (#644). The engine applies Mix and the output level; this class only stores them.
constexpr int kMixParam = kGraphicFirstParam + kGraphicBandCount;
static_assert(kMixParam == Equalizer::kMixParam);
static_assert(kMixParam + 1 == Equalizer::kOutLevelParam);
constexpr int kLowSlopeParam = kMixParam + 2;   // 0 = 12 dB/oct, 1 = 24
constexpr int kHighSlopeParam = kMixParam + 3;
constexpr int kMidTypeFirstParam = kMixParam + 4;  // band1_type, band2_type
constexpr int kMidTypeCount = 2;
constexpr int kParamCount = kMidTypeFirstParam + kMidTypeCount;
// Parametric/graphic switch: both paths run for this long and crossfade.
constexpr float kModeFadeSeconds = 0.020f;
constexpr int kModeFadeChunk = 64;
// ISO octave centres. Constant-Q peaks (Q = sqrt(2)) so adjacent octaves
// overlap by a half-power point and a flat slider set sums to exactly 0 dB.
constexpr float kGraphicFreq[kGraphicBandCount] = {31.25f,  62.5f,   125.0f,  250.0f, 500.0f,
                                                    1000.0f, 2000.0f, 4000.0f, 8000.0f, 16000.0f};
constexpr float kGraphicQ = 1.41421356f;

// Guitar/bass-oriented band types, mirroring ParametricEQ.ts's DEFAULT_BANDS:
// low-shelf, two sweepable mids, high-shelf. The mids can be changed (kMidType).
const dspark::Equalizer<float, kBandCount>::BandType kBandType[kBandCount] = {
    dspark::Equalizer<float, kBandCount>::BandType::LowShelf,
    dspark::Equalizer<float, kBandCount>::BandType::Peak,
    dspark::Equalizer<float, kBandCount>::BandType::Peak,
    dspark::Equalizer<float, kBandCount>::BandType::HighShelf,
};

// A mid band's type param, in value order.
const dspark::Equalizer<float, kBandCount>::BandType kMidType[] = {
    dspark::Equalizer<float, kBandCount>::BandType::Peak,
    dspark::Equalizer<float, kBandCount>::BandType::LowShelf,
    dspark::Equalizer<float, kBandCount>::BandType::HighShelf,
    dspark::Equalizer<float, kBandCount>::BandType::Notch,
};

// Generated from packages/core/param_schema.json (issue #51) - run
// scripts/gen-param-schema.mjs after editing the schema.
const DsparkParamInfo kParamInfo[kParamCount] = {
#include "generated/equalizer_params.inc"
};

// Same frequencies as ParametricEQ.ts's DEFAULT_BANDS, plus the transparent
// cut defaults (schema range extremes - keep in sync with param_schema.json's
// eq low_cut min / high_cut max; the stages are skipped outright there).
constexpr float kDefaults[kParamCount] = {
    100.0f, 0.0f, 0.707f,  // band 0: low-shelf
    500.0f, 0.0f, 0.707f,  // band 1: mid peak
    2000.0f, 0.0f, 0.707f,  // band 2: mid peak
    6000.0f, 0.0f, 0.707f,  // band 3: high-shelf
    20.0f,                 // low_cut: HPF frequency, off at range min
    20000.0f,              // high_cut: LPF frequency, off at range max
    0.0f,                  // mode: parametric
    0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f,  // graphic gains, flat
    0.4f,                  // mix: the engine's default for this kind
    0.0f,                  // out_level: unity
    0.0f, 0.0f,            // low_slope, high_slope: 12 dB/oct
    0.0f, 0.0f,            // band1_type, band2_type: bell
};

using EqualizerProc = dspark::Equalizer<float, kBandCount>;

// One parametric band, from a full param array.
EqualizerProc::BandConfig BandConfigFor(const float* values, int band) {
  const int base = band * kFieldsPerBand;
  EqualizerProc::BandConfig cfg;
  cfg.frequency = values[base + 0];
  cfg.gain = values[base + 1];
  cfg.q = values[base + 2];
  cfg.type = kBandType[band];
  if (band >= 1 && band <= kMidTypeCount) {
    const float type = values[kMidTypeFirstParam + band - 1];
    cfg.type = kMidType[std::clamp(static_cast<int>(std::lround(type)), 0, 3)];
  }
  cfg.enabled = true;
  return cfg;
}

// RBJ peaking filter for one graphic band, gain in dB. Passes audio unchanged when
// the band is flat or too close to Nyquist to exist at this rate.
internal::Biquad GraphicBandFor(int band, float gain_db, float sample_rate) {
  internal::Biquad b;
  const float f = kGraphicFreq[band];
  if (gain_db == 0.0f || f >= sample_rate * 0.45f) return b;
  const float a = std::pow(10.0f, gain_db / 40.0f);
  const float w0 = 6.28318530718f * f / sample_rate;
  const float alpha = std::sin(w0) / (2.0f * kGraphicQ);
  const float cosw = std::cos(w0);
  const float a0 = 1.0f + alpha / a;
  b.b0 = (1.0f + alpha * a) / a0;
  b.b1 = (-2.0f * cosw) / a0;
  b.b2 = (1.0f - alpha * a) / a0;
  b.a1 = b.b1;
  b.a2 = (1.0f - alpha / a) / a0;
  return b;
}

// At the range extremes the cuts are out of the path entirely, which is what
// keeps default presets bit-identical.
bool LowCutEngaged(float hz) { return hz > kDefaults[kLowCutParam]; }
bool HighCutEngaged(float hz) { return hz < kDefaults[kHighCutParam]; }

// H(z) of a biquad at z^-1 = `z1`. Works on ours and on DSPark's.
template <typename Coeffs>
std::complex<double> TransferAt(const Coeffs& c, std::complex<double> z1) {
  const std::complex<double> z2 = z1 * z1;
  return (static_cast<double>(c.b0) + static_cast<double>(c.b1) * z1 + static_cast<double>(c.b2) * z2) /
         (1.0 + static_cast<double>(c.a1) * z1 + static_cast<double>(c.a2) * z2);
}

}  // namespace

// The policy DsparkEffect<> needs. The EQ is the reason Traits::Apply gets the
// whole param mirror rather than just the changed value: DSPark configures a
// band as one struct (frequency + gain + Q + type), so a single knob turn has
// to be re-expanded into its two siblings' current values.
struct EqualizerTraits {
  static constexpr int kParamCount = openaxe::dsp::kParamCount;
  static constexpr const DsparkParamInfo* kInfo = openaxe::dsp::kParamInfo;
  static constexpr const float* kDefaults = openaxe::dsp::kDefaults;

  // One-time setup, run before the defaults are seeded (setNumBands resets
  // every band, so it must not run after them).
  //
  // setMatchedBells(false): DSPark 1.8 made analog-matched Peak bells the
  // default. They are more faithful near Nyquist (2.9 dB worst deviation from
  // the analog bell at 48 kHz vs 11 dB bilinear), but they change the sound of
  // every saved rig with a high mid bell - about +1 dB at 16 kHz in the
  // eq/bells golden. Pinned to the bilinear bells this EQ has always had;
  // adopting the matched design is a deliberate, re-blessed change of its own.
  static void Configure(EqualizerProc& proc) {
    proc.setNumBands(kBandCount);
    proc.setMatchedBells(false);
  }

  static void Apply(EqualizerProc& proc, const float* values, int index, float value) {
    (void)value;
    // The cuts live outside the dspark processor (see Equalizer::Impl) - the
    // wrapper still mirrors them, but there is no band to re-derive here.
    const bool is_type = index >= kMidTypeFirstParam;
    if (index >= kBandParamCount && !is_type) return;
    const int band = is_type ? index - kMidTypeFirstParam + 1 : index / kFieldsPerBand;
    // setBand re-derives the whole band from the three sibling mirror values
    // (`values`), so turning one knob never loses the other two's settings.
    proc.setBand(band, BandConfigFor(values, band));
  }
};

// Pimpl so the vendored dspark:: types stay out of the public header. The
// cuts run in series after either mode (issue #373) - fixed Butterworth Q,
// freq-only params.
struct Equalizer::Impl {
  DsparkEffect<EqualizerProc, EqualizerTraits> dsp;
  internal::SmoothedCut low_cut{internal::SmoothedCut::Type::kLowCut};
  internal::SmoothedCut high_cut{internal::SmoothedCut::Type::kHighCut};
  // Graphic mode: ten peaking biquads per channel, series. Bands at exactly
  // 0 dB are skipped, so a flat graphic EQ is bit-identical to a bypass.
  internal::Biquad graphic[2][kGraphicBandCount];
  double sample_rate = 48000.0;
  // 0 = parametric, 1 = graphic, in between while a mode switch crossfades.
  float mode_fade = 0.0f;
  bool mode_snap = true;

  void RefreshGraphicBand(int band) {
    const internal::Biquad design = GraphicBandFor(
        band, dsp.GetParam(kGraphicFirstParam + band), static_cast<float>(sample_rate));
    for (auto& channel : graphic) {
      internal::Biquad& b = channel[band];
      const float z1 = b.z1;
      const float z2 = b.z2;
      b = design;
      // A flat band is skipped from here on: it holds no audio for its return.
      if (design.b1 == 0.0f && design.a1 == 0.0f) continue;
      b.z1 = z1;
      b.z2 = z2;
    }
  }
  void RefreshAllGraphic() {
    for (int band = 0; band < kGraphicBandCount; ++band) RefreshGraphicBand(band);
  }
  bool GraphicActive(int band) const { return dsp.GetParam(kGraphicFirstParam + band) != 0.0f; }

  void RefreshCuts() {
    const float low = dsp.GetParam(kLowCutParam);
    const float high = dsp.GetParam(kHighCutParam);
    low_cut.SetTarget(low, LowCutEngaged(low), dsp.GetParam(kLowSlopeParam) >= 0.5f);
    high_cut.SetTarget(high, HighCutEngaged(high), dsp.GetParam(kHighSlopeParam) >= 0.5f);
  }

  void ClearGraphic() {
    for (auto& ch : graphic)
      for (auto& band : ch) band.Reset();
  }

  void ProcessGraphic(const float* const* input, float* const* output, int num_frames) {
    for (int ch = 0; ch < 2; ++ch) {
      float* out = output[ch];
      // Non-finite input would stay in the bands' feedback forever. The
      // parametric path needs no copy of this: DSPark scrubs its own input.
      for (int i = 0; i < num_frames; ++i) {
        out[i] = std::isfinite(input[ch][i]) ? input[ch][i] : 0.0f;
      }
      for (int band = 0; band < kGraphicBandCount; ++band) {
        if (!GraphicActive(band)) continue;
        internal::Biquad& f = graphic[ch][band];
        for (int i = 0; i < num_frames; ++i) out[i] = f.Process(out[i]);
        if (!std::isfinite(f.z1) || !std::isfinite(f.z2)) f.Reset();
      }
    }
  }

  // Runs the selected mode, or both while a switch crossfades between them. The
  // mode that drops out forgets its audio, so it comes back silent.
  void ProcessBands(const float* const* input, float* const* output, int num_frames) {
    const float target = dsp.GetParam(kModeParam) >= 0.5f ? 1.0f : 0.0f;
    if (mode_snap) {
      mode_snap = false;
      mode_fade = target;
    }
    const float step = 1.0f / std::max(1.0f, kModeFadeSeconds * static_cast<float>(sample_rate));
    int start = 0;
    while (start < num_frames && mode_fade != target) {
      const int n = std::min(kModeFadeChunk, num_frames - start);
      float graphic_l[kModeFadeChunk], graphic_r[kModeFadeChunk];
      const float* in[2] = {input[0] + start, input[1] + start};
      float* out[2] = {output[0] + start, output[1] + start};
      float* graphic_out[2] = {graphic_l, graphic_r};
      ProcessGraphic(in, graphic_out, n);  // first: output may alias input
      dsp.Process(in, out, n);
      for (int i = 0; i < n; ++i) {
        mode_fade = target > mode_fade ? std::min(target, mode_fade + step)
                                       : std::max(target, mode_fade - step);
        const float g = mode_fade * mode_fade * (3.0f - 2.0f * mode_fade);
        out[0][i] += g * (graphic_l[i] - out[0][i]);
        out[1][i] += g * (graphic_r[i] - out[1][i]);
      }
      start += n;
      if (mode_fade == target) {
        if (target >= 0.5f) {
          dsp.ClearMemory();
        } else {
          ClearGraphic();
        }
      }
    }
    if (start >= num_frames) return;
    const float* in[2] = {input[0] + start, input[1] + start};
    float* out[2] = {output[0] + start, output[1] + start};
    if (target >= 0.5f) {
      ProcessGraphic(in, out, num_frames - start);
    } else {
      dsp.Process(in, out, num_frames - start);
    }
  }
};

Equalizer::Equalizer() : impl_(std::make_unique<Impl>()) {}
Equalizer::~Equalizer() = default;

// Re-prepare for a new sample rate - every biquad's coefficients depend on it -
// and re-seed every param. Allocates; not real-time safe.
void Equalizer::Reset(double sample_rate) {
  impl_->sample_rate = sample_rate;
  impl_->dsp.Reset(sample_rate);
  impl_->low_cut.Reset(sample_rate);
  impl_->high_cut.Reset(sample_rate);
  impl_->ClearGraphic();
  impl_->mode_snap = true;
  impl_->RefreshCuts();
  impl_->RefreshAllGraphic();
}

// Four biquad bands in series (low shelf, two sweepable peaks, high shelf), or
// the ten graphic bands, followed by the global cuts. Real-time safe.
void Equalizer::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  impl_->ProcessBands(input, output, num_frames);
  impl_->low_cut.Process(output[0], output[1], num_frames);
  impl_->high_cut.Process(output[0], output[1], num_frames);
}

// Param surface: 4 bands x (frequency Hz, gain dB, Q), in band order - so
// index / 3 is the band and index % 3 the field, which is what Apply relies
// on - followed by low_cut (HPF Hz) and high_cut (LPF Hz), then the graphic
// mode: mode, graphic0_gain..graphic9_gain, then mix, out_level, the cuts' slopes and
// the two mid bands' types.
int Equalizer::ParamCount() { return DsparkEffect<EqualizerProc, EqualizerTraits>::ParamCount(); }

// Name/symbol/range/unit for one param index (band0_frequency, band0_gain,
// band0_q, band1_frequency, ...).
const Equalizer::ParamInfo& Equalizer::GetParamInfo(int index) {
  return DsparkEffect<EqualizerProc, EqualizerTraits>::GetParamInfo(index);
}

// Current value of one param, from DsparkEffect's mirror.
float Equalizer::GetParam(int index) const { return impl_->dsp.GetParam(index); }

// Store one param and re-derive its whole band. Real-time safe: recomputing
// biquad coefficients is arithmetic, no allocation. Cut params re-derive the
// series HPF/LPF targets instead (Traits::Apply ignores them for the dspark bands).
void Equalizer::SetParam(int index, float value) {
  impl_->dsp.SetParam(index, value);
  if (index == kLowCutParam || index == kHighCutParam || index == kLowSlopeParam ||
      index == kHighSlopeParam) {
    impl_->RefreshCuts();
  }
  if (index >= kGraphicFirstParam && index < kGraphicFirstParam + kGraphicBandCount) {
    impl_->RefreshGraphicBand(index - kGraphicFirstParam);
  }
}

// The product of the same filters the audio path runs, so a drawn curve cannot
// drift from the sound. Complex, because Mix adds the dry signal back and the two
// partly cancel where the EQ shifts phase.
void Equalizer::ResponseDb(const float* params, double sample_rate,
                           const float* frequencies, float* out_db, int count) {
  const float sr = static_cast<float>(sample_rate);
  const bool graphic = params[kModeParam] >= 0.5f;
  internal::Biquad graphic_bands[kGraphicBandCount];
  dspark::BiquadCoeffs bands[kBandCount];
  if (graphic) {
    for (int b = 0; b < kGraphicBandCount; ++b) {
      graphic_bands[b] = GraphicBandFor(b, params[kGraphicFirstParam + b], sr);
    }
  } else {
    EqualizerProc design;
    EqualizerTraits::Configure(design);
    design.prepare(dspark::AudioSpec{sample_rate, kDsparkMaxBlock, kDsparkChannels});
    for (int b = 0; b < kBandCount; ++b) {
      dspark::BiquadCoeffs stages[8];
      design.buildBandStages(BandConfigFor(params, b), stages);
      bands[b] = stages[0];  // shelves and bells are a single section
    }
  }
  using Cut = internal::SmoothedCut;
  const float low = params[kLowCutParam];
  const float high = params[kHighCutParam];
  std::array<internal::Biquad, 2> low_cut, high_cut;
  if (LowCutEngaged(low)) {
    low_cut = Cut::Design(Cut::Type::kLowCut, low, params[kLowSlopeParam] >= 0.5f, sr);
  }
  if (HighCutEngaged(high)) {
    high_cut = Cut::Design(Cut::Type::kHighCut, high, params[kHighSlopeParam] >= 0.5f, sr);
  }

  const double wet = std::clamp(static_cast<double>(params[kMixParam]), 0.0, 1.0);
  for (int i = 0; i < count; ++i) {
    const double hz = std::clamp(static_cast<double>(frequencies[i]), 0.0, 0.5 * sample_rate);
    const std::complex<double> z1 = std::polar(1.0, -2.0 * 3.14159265358979323846 * hz / sample_rate);
    std::complex<double> h = 1.0;
    for (const auto& c : low_cut) h *= TransferAt(c, z1);
    for (const auto& c : high_cut) h *= TransferAt(c, z1);
    if (graphic) {
      for (const auto& b : graphic_bands) h *= TransferAt(b, z1);
    } else {
      for (const auto& b : bands) h *= TransferAt(b, z1);
    }
    h = (1.0 - wet) + wet * h;
    out_db[i] = static_cast<float>(20.0 * std::log10(std::max(std::abs(h), 1e-6)));
  }
}

}  // namespace openaxe::dsp