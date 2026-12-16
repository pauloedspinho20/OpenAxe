#pragma once

#include <cstdint>
#include <vector>

namespace openaxe::dsp {

// Diagnostics and alignment metrics computed from a dry reference input and
// recorded hardware output pair (issue #503).
struct CaptureAnalysis {
  // Sample lag d such that output[t + d] aligns with input[t].
  // Positive when hardware output lags the reference input.
  int32_t delay_samples = 0;
  // Delay measured near the tail of the recording to expose clock drift.
  int32_t end_delay_samples = 0;
  // end_delay_samples - delay_samples.
  int32_t clock_drift_samples = 0;
  // Where drift was measured, as input sample positions: the lag grew by
  // clock_drift_samples between input index drift_anchor_samples and
  // drift_anchor_samples + drift_span_samples. 0 span = not measured.
  int32_t drift_anchor_samples = 0;
  int32_t drift_span_samples = 0;
  // 1 when the input is our reference sweep (its calibration bursts were
  // found), so delay_samples marks the gear's onset. On any other signal it
  // is a cross-correlation peak, which through distortion or a cab lands
  // after the onset: removing it would ask the model to predict the future.
  int32_t reference_detected = 0;
  // Count of samples whose magnitude reaches >= 0.999f.
  int32_t input_clipped_samples = 0;
  int32_t output_clipped_samples = 0;
  // Overlapping sample count after shifting by delay_samples.
  int32_t aligned_length = 0;
  // True when the strongest cross-correlation peak is negative.
  bool polarity_inverted = false;
  bool valid = false;

  float delay_ms = 0.0f;
  // Magnitude of peak normalized cross-correlation in [0, 1].
  float peak_correlation = 0.0f;
  float input_peak_db = -120.0f;
  float output_peak_db = -120.0f;
  // 10th-percentile 50 ms windowed RMS of the output, in dBFS.
  float noise_floor_db = -120.0f;
  // 90th-percentile minus 10th-percentile 50 ms windowed RMS of the output, in dB.
  float snr_db = 0.0f;
  // ITU-R BS.1770 K-weighted integrated loudness of the output, in LUFS.
  float loudness_db = -120.0f;
};

// Analyze a mono capture pair for round-trip delay, clock drift, polarity,
// clipping, noise floor/SNR, and K-weighted loudness.
// Not real-time safe (allocates FFT scratch buffers).
CaptureAnalysis AnalyzeCapturePair(const float* input, int32_t input_len,
                                     const float* output, int32_t output_len,
                                     double sample_rate,
                                     int32_t max_lag_samples = 0);

// Slice and optionally invert polarity so out_aligned_input[i] pairs with
// out_aligned_output[i] for i in [0, aligned_length).
void ApplyCaptureAlignment(const float* input, int32_t input_len,
                           const float* output, int32_t output_len,
                           int32_t delay_samples, bool invert_polarity,
                           std::vector<float>& out_aligned_input,
                           std::vector<float>& out_aligned_output);

// Generate a deterministic, copyright-free profiling test signal containing
// start/end calibration blip bursts, a logarithmic chirp, multi-level broadband
// excitation bursts, and dynamic guitar-like harmonic envelope passages.
std::vector<float> GenerateReferenceSweep(double sample_rate,
                                          double duration_seconds);

// Short multi-tone (220/440/880 Hz) safety probe with 50 ms lead and 200 ms
// tail silence, Hann-windowed and peak-normalised to 0.9. Unlike the sweep it
// has no 1.2 s minimum, so a hardware-level check can stay under a second.
// Single source of truth for desktop and web (via openaxe_capture_generate_probe).
std::vector<float> GenerateProbeTone(double sample_rate, double duration_seconds);

// Compute Error-to-Signal Ratio: sum((target - pred)^2) / (sum(target^2) + 1e-5).
float ComputeEsr(const float* target, const float* prediction,
                 int32_t num_samples);

}  // namespace openaxe::dsp
