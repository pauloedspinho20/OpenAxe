#include "openaxe/dsp/capture_align.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <vector>

namespace openaxe::dsp {

namespace {

constexpr double kTwoPi = 6.28318530717958647692;
constexpr float kClipThreshold = 0.999f;
constexpr float kMinDb = -120.0f;
constexpr double kEsrEps = 1e-5;

struct Complex {
  double re = 0.0;
  double im = 0.0;
  Complex() = default;
  Complex(double r, double i) : re(r), im(i) {}
  Complex operator+(const Complex& o) const { return {re + o.re, im + o.im}; }
  Complex operator-(const Complex& o) const { return {re - o.re, im - o.im}; }
  Complex operator*(const Complex& o) const {
    return {re * o.re - im * o.im, re * o.im + im * o.re};
  }
  Complex& operator*=(const Complex& o) {
    const double nr = re * o.re - im * o.im;
    const double ni = re * o.im + im * o.re;
    re = nr;
    im = ni;
    return *this;
  }
};

void Fft(std::vector<Complex>& data, bool inverse) {
  const int n = static_cast<int>(data.size());
  for (int i = 1, j = 0; i < n; ++i) {
    int bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) std::swap(data[i], data[j]);
  }
  for (int len = 2; len <= n; len <<= 1) {
    const double ang = kTwoPi / len * (inverse ? -1.0 : 1.0);
    const Complex wlen(std::cos(ang), std::sin(ang));
    for (int i = 0; i < n; i += len) {
      Complex w(1.0, 0.0);
      for (int j = 0; j < len / 2; ++j) {
        const Complex u = data[i + j];
        const Complex v = data[i + j + len / 2] * w;
        data[i + j] = u + v;
        data[i + j + len / 2] = u - v;
        w *= wlen;
      }
    }
  }
  if (inverse) {
    for (auto& c : data) {
      c.re /= n;
      c.im /= n;
    }
  }
}

int NextPow2(int n) {
  int p = 1;
  while (p < n) p <<= 1;
  return p;
}

float LinearToDb(double amp) {
  if (amp <= 1e-6) return kMinDb;
  const float db = static_cast<float>(20.0 * std::log10(amp));
  return std::max(db, kMinDb);
}

struct Biquad {
  double b0 = 1.0, b1 = 0.0, b2 = 0.0;
  double a1 = 0.0, a2 = 0.0;
  double z1 = 0.0, z2 = 0.0;

  double Process(double x) {
    const double y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    return y;
  }
};

// ITU-R BS.1770-4 K-weighting: pre-filter high-shelf + RLB high-pass.
float ComputeKWeightedLoudness(const float* samples, int32_t len, double sample_rate) {
  if (!samples || len <= 0 || sample_rate <= 0.0) return kMinDb;

  // Stage 1: +4 dB high-shelf at ~1681.97 Hz.
  const double f1 = 1681.974450955533;
  const double q1 = 0.7071752369554196;
  const double vh = 1.584864701130855;  // 10^(3.999843853973347 / 20)
  const double vb = std::pow(vh, 0.4996667741545416);
  const double k1 = std::tan(3.14159265358979323846 * f1 / sample_rate);
  const double a0_1 = 1.0 + k1 / q1 + k1 * k1;
  Biquad shelf;
  shelf.b0 = (vh + vb * k1 / q1 + k1 * k1) / a0_1;
  shelf.b1 = 2.0 * (k1 * k1 - vh) / a0_1;
  shelf.b2 = (vh - vb * k1 / q1 + k1 * k1) / a0_1;
  shelf.a1 = 2.0 * (k1 * k1 - 1.0) / a0_1;
  shelf.a2 = (1.0 - k1 / q1 + k1 * k1) / a0_1;

  // Stage 2: RLB 2nd-order high-pass at ~38.135 Hz.
  const double f2 = 38.13547087602444;
  const double q2 = 0.5003270373238773;
  const double k2 = std::tan(3.14159265358979323846 * f2 / sample_rate);
  const double a0_2 = 1.0 + k2 / q2 + k2 * k2;
  Biquad rlb;
  rlb.b0 = 1.0 / a0_2;
  rlb.b1 = -2.0 / a0_2;
  rlb.b2 = 1.0 / a0_2;
  rlb.a1 = 2.0 * (k2 * k2 - 1.0) / a0_2;
  rlb.a2 = (1.0 - k2 / q2 + k2 * k2) / a0_2;

  double sum_sq = 0.0;
  for (int32_t i = 0; i < len; ++i) {
    const double s = rlb.Process(shelf.Process(static_cast<double>(samples[i])));
    sum_sq += s * s;
  }
  const double mean_sq = sum_sq / static_cast<double>(len);
  if (mean_sq <= 1e-12) return kMinDb;
  return std::max(static_cast<float>(-0.691 + 10.0 * std::log10(mean_sq)), kMinDb);
}

// Compute normalized cross-correlation peak lag for y[t + lag] ~ x[t].
// Searches lags in [min_lag, max_lag] where lag = 0 means x[0] aligns with y[0].
struct CorrelationPeak {
  int32_t lag = 0;
  float signed_corr = 0.0f;
};

CorrelationPeak FindBestLag(const float* x, int32_t x_len,
                              const float* y, int32_t y_len,
                              int32_t min_lag, int32_t max_lag) {
  const int32_t fft_size = NextPow2(x_len + y_len);
  std::vector<Complex> x_fft(fft_size);
  std::vector<Complex> y_fft(fft_size);
  for (int32_t i = 0; i < x_len; ++i) x_fft[i].re = static_cast<double>(x[i]);
  for (int32_t i = 0; i < y_len; ++i) y_fft[i].re = static_cast<double>(y[i]);

  Fft(x_fft, false);
  Fft(y_fft, false);
  for (int32_t i = 0; i < fft_size; ++i) {
    const Complex xc(x_fft[i].re, -x_fft[i].im);
    x_fft[i] = xc * y_fft[i];
  }
  Fft(x_fft, true);

  std::vector<double> px(x_len + 1, 0.0);
  std::vector<double> py(y_len + 1, 0.0);
  for (int32_t i = 0; i < x_len; ++i) {
    px[i + 1] = px[i] + static_cast<double>(x[i]) * x[i];
  }
  for (int32_t i = 0; i < y_len; ++i) {
    py[i + 1] = py[i] + static_cast<double>(y[i]) * y[i];
  }

  CorrelationPeak best;
  double best_abs = -1.0;

  for (int32_t lag = min_lag; lag <= max_lag; ++lag) {
    const int32_t x_start = std::max<int32_t>(0, -lag);
    const int32_t y_start = std::max<int32_t>(0, lag);
    const int32_t overlap = std::min(x_len - x_start, y_len - y_start);
    if (overlap < 64) continue;

    const double ex = px[x_start + overlap] - px[x_start];
    const double ey = py[y_start + overlap] - py[y_start];
    const double denom = std::sqrt(ex * ey);
    if (denom <= 1e-12) continue;

    const int32_t bin = (lag >= 0) ? lag : (fft_size + lag);
    const double corr = x_fft[bin].re / denom;
    const double abs_corr = std::fabs(corr);
    if (abs_corr > best_abs) {
      best_abs = abs_corr;
      best.lag = lag;
      best.signed_corr = static_cast<float>(std::clamp(corr, -1.0, 1.0));
    }
  }
  return best;
}

uint32_t NextXorShift(uint32_t& state) {
  state ^= state << 13;
  state ^= state >> 17;
  state ^= state << 5;
  return state;
}

float UniformFloat(uint32_t& state) {
  return static_cast<float>(NextXorShift(state) & 0x00FFFFFFu) / 16777216.0f * 2.0f - 1.0f;
}

void WriteCalibrationBursts(std::vector<float>& buf, int32_t start_idx, double sample_rate) {
  // Three broadband/sinc pulses spaced 150 ms apart for sharp cross-correlation.
  const int32_t spacing = static_cast<int32_t>(0.15 * sample_rate);
  const int32_t half_width = std::max<int32_t>(8, static_cast<int32_t>(0.004 * sample_rate));
  for (int b = 0; b < 3; ++b) {
    const int32_t center = start_idx + b * spacing;
    const float polarity = (b == 1) ? -1.0f : 1.0f;
    for (int32_t offset = -half_width; offset <= half_width; ++offset) {
      const int32_t idx = center + offset;
      if (idx < 0 || idx >= static_cast<int32_t>(buf.size())) continue;
      const double x = static_cast<double>(offset) * 0.45;
      const double sinc = (offset == 0) ? 1.0 : std::sin(3.14159265358979323846 * x) /
                                                  (3.14159265358979323846 * x);
      const double win = 0.5 * (1.0 + std::cos(3.14159265358979323846 * offset / half_width));
      buf[idx] += polarity * 0.75f * static_cast<float>(sinc * win);
    }
  }
}

// Where GenerateReferenceSweep puts its two calibration burst trains, as
// offsets of the first burst's centre. Shared by the generator and by drift
// measurement so the two can't disagree.
constexpr double kRefLeadSilenceSec = 0.2;
// Tail silence: long enough for the largest round-trip delay
// AnalyzeCapturePair searches (0.5 s) plus 0.2 s of decay, so a take
// recorded for exactly the sweep's length still holds the end bursts and the
// gear's tail after the last note. Sweeps under 3 s keep the old 0.2 s so
// they still have room for content.
constexpr double kRefTailSilenceSec = 0.7;
constexpr double kRefShortTailSilenceSec = 0.2;
constexpr double kRefLongTailMinSec = 3.0;

int32_t RefTailSilence(double sample_rate, int32_t total) {
  const bool long_tail = total >= static_cast<int32_t>(sample_rate * kRefLongTailMinSec);
  return static_cast<int32_t>(sample_rate *
                              (long_tail ? kRefTailSilenceSec : kRefShortTailSilenceSec));
}
constexpr double kRefBurstSpanSec = 0.4;
constexpr double kRefHeadBurstOffsetSec = 0.05;  // after the lead silence
constexpr double kRefTailBurstOffsetSec = 0.35;  // before the tail silence

struct BurstWindows {
  int32_t head_start = 0;
  int32_t tail_start = 0;
  int32_t len = 0;
};

// The input windows that hold the start and end burst trains (three bursts
// 150 ms apart plus margin), if `input` is our reference sweep: each window
// must match a regenerated burst train almost exactly. Both trains are
// identical, so the delay measured on each sees the same filtering, and
// their difference is pure clock drift. Comparing the head with a later,
// spectrally different passage instead (low plucks vs. broadband bursts)
// reads a filter's phase delay as drift.
bool FindReferenceBurstWindows(const float* input, int32_t input_len, double sample_rate,
                               BurstWindows& out) {
  const int32_t lead = static_cast<int32_t>(sample_rate * kRefLeadSilenceSec);
  const int32_t tail = RefTailSilence(sample_rate, input_len);
  const int32_t span = static_cast<int32_t>(sample_rate * kRefBurstSpanSec);
  if (input_len <= lead + tail + span * 2) return false;

  const int32_t margin = static_cast<int32_t>(sample_rate * 0.02);
  const int32_t len = static_cast<int32_t>(sample_rate * 0.30) + 2 * margin;
  const int32_t head_first = lead + static_cast<int32_t>(sample_rate * kRefHeadBurstOffsetSec);
  const int32_t tail_first =
      input_len - tail - static_cast<int32_t>(sample_rate * kRefTailBurstOffsetSec);
  out.head_start = head_first - margin;
  out.tail_start = tail_first - margin;
  out.len = len;
  if (out.head_start < 0 || out.tail_start + len > input_len) return false;

  std::vector<float> burst(static_cast<size_t>(len), 0.0f);
  WriteCalibrationBursts(burst, margin, sample_rate);
  const auto matches = [&](int32_t start) {
    double dot = 0.0, ee = 0.0, eb = 0.0;
    for (int32_t i = 0; i < len; ++i) {
      const double x = input[start + i];
      const double b = burst[static_cast<size_t>(i)];
      dot += x * b;
      ee += x * x;
      eb += b * b;
    }
    return ee > 1e-9 && dot / std::sqrt(ee * eb) > 0.98;
  };
  return matches(out.head_start) && matches(out.tail_start);
}

// Lag of output against input[x_start, x_start + len) within
// [center - radius, center + radius]. False when the output is too short
// to cover the search.
bool LocalLag(const float* input, int32_t x_start, int32_t len, const float* output,
              int32_t output_len, int32_t center, int32_t radius, int32_t& lag_out) {
  const int32_t y_base = x_start + center - radius;
  const int32_t y_len = len + 2 * radius;
  if (y_base < 0 || y_base + y_len > output_len) return false;
  const CorrelationPeak p = FindBestLag(input + x_start, len, output + y_base, y_len, 0, 2 * radius);
  lag_out = center - radius + p.lag;
  return true;
}

}  // namespace

CaptureAnalysis AnalyzeCapturePair(const float* input, int32_t input_len,
                                     const float* output, int32_t output_len,
                                     double sample_rate,
                                     int32_t max_lag_samples) {
  CaptureAnalysis result;
  if (!input || !output || input_len <= 64 || output_len <= 64 || sample_rate <= 0.0) {
    return result;
  }

  const int32_t min_len = std::min(input_len, output_len);
  if (max_lag_samples <= 0) {
    max_lag_samples = std::min(static_cast<int32_t>(sample_rate * 0.5), min_len / 4);
  }
  max_lag_samples = std::max<int32_t>(1, std::min(max_lag_samples, min_len - 64));

  // Head-window cross-correlation (up to ~5.4 s at 48 kHz keeps FFT fast).
  const int32_t head_len = std::min<int32_t>(min_len, 262144);
  const CorrelationPeak head_peak =
      FindBestLag(input, head_len, output, head_len, -max_lag_samples, max_lag_samples);

  result.delay_samples = head_peak.lag;
  result.end_delay_samples = head_peak.lag;
  result.clock_drift_samples = 0;
  result.polarity_inverted = head_peak.signed_corr < 0.0f;
  result.peak_correlation = std::fabs(head_peak.signed_corr);
  result.delay_ms = static_cast<float>(static_cast<double>(result.delay_samples) * 1000.0 / sample_rate);

  // Clock drift. On our reference sweep, compare the delay of the start and
  // end calibration bursts (same content, so filtering cancels out).
  constexpr int32_t kDriftSearchRadius = 256;
  BurstWindows bursts;
  int32_t head_burst_lag = 0;
  int32_t tail_burst_lag = 0;
  const bool is_reference = FindReferenceBurstWindows(input, input_len, sample_rate, bursts);
  result.reference_detected = is_reference ? 1 : 0;
  const bool used_bursts =
      is_reference &&
      LocalLag(input, bursts.head_start, bursts.len, output, output_len, head_peak.lag,
               kDriftSearchRadius, head_burst_lag) &&
      LocalLag(input, bursts.tail_start, bursts.len, output, output_len, head_burst_lag,
               kDriftSearchRadius, tail_burst_lag);
  if (used_bursts) {
    result.clock_drift_samples = tail_burst_lag - head_burst_lag;
    result.end_delay_samples = result.delay_samples + result.clock_drift_samples;
    result.drift_anchor_samples = bursts.head_start + bursts.len / 2;
    result.drift_span_samples = bursts.tail_start - bursts.head_start;
  }

  // Otherwise (any other signal), a tail-window check when the recording is
  // long enough (>= 65536 samples). Approximate: a filter whose phase delay
  // differs between the head and tail content reads as a few samples. Both
  // windows must correlate strongly: through distortion the peaks wander by
  // tens of samples (a DI/amp song pair at 36% read -92 with no drift).
  const int32_t tail_len = std::min<int32_t>(min_len / 4, 131072);
  if (!used_bursts && min_len >= 65536 && tail_len >= 4096) {
    const int32_t max_x_for_y = output_len - tail_len - head_peak.lag - kDriftSearchRadius;
    const int32_t bounded_x_start = std::min(input_len - tail_len, max_x_for_y);
    const int32_t y_base = bounded_x_start + head_peak.lag - kDriftSearchRadius;
    const int32_t y_window_len = tail_len + 2 * kDriftSearchRadius;
    if (bounded_x_start >= 0 && y_base >= 0 && y_base + y_window_len <= output_len) {
      const CorrelationPeak tail_peak = FindBestLag(
          input + bounded_x_start, tail_len,
          output + y_base, y_window_len,
          0, 2 * kDriftSearchRadius);
      constexpr float kMinDriftCorrelation = 0.9f;
      if (std::fabs(head_peak.signed_corr) >= kMinDriftCorrelation &&
          std::fabs(tail_peak.signed_corr) >= kMinDriftCorrelation) {
        // Global coordinate frame: output[bounded_x_start + t + end_delay] ~ input[bounded_x_start + t]
        result.end_delay_samples = head_peak.lag - kDriftSearchRadius + tail_peak.lag;
        result.clock_drift_samples = result.end_delay_samples - result.delay_samples;
        // Each lag is an average over its window; take the window centres.
        result.drift_anchor_samples = head_len / 2;
        result.drift_span_samples = bounded_x_start + tail_len / 2 - head_len / 2;
      }
    }
  }

  // Peak & clipping diagnostics.
  float in_peak = 0.0f;
  for (int32_t i = 0; i < input_len; ++i) {
    const float a = std::fabs(input[i]);
    if (a > in_peak) in_peak = a;
    if (a >= kClipThreshold) ++result.input_clipped_samples;
  }
  float out_peak = 0.0f;
  for (int32_t i = 0; i < output_len; ++i) {
    const float a = std::fabs(output[i]);
    if (a > out_peak) out_peak = a;
    if (a >= kClipThreshold) ++result.output_clipped_samples;
  }
  result.input_peak_db = LinearToDb(in_peak);
  result.output_peak_db = LinearToDb(out_peak);

  // 50 ms RMS window percentiles for noise floor & SNR.
  const int32_t win_len = std::max<int32_t>(64, static_cast<int32_t>(sample_rate * 0.05));
  std::vector<float> win_dbs;
  for (int32_t pos = 0; pos + win_len <= output_len; pos += win_len) {
    double sum_sq = 0.0;
    for (int32_t i = 0; i < win_len; ++i) {
      const double v = static_cast<double>(output[pos + i]);
      sum_sq += v * v;
    }
    const double rms = std::sqrt(sum_sq / static_cast<double>(win_len));
    win_dbs.push_back(LinearToDb(rms));
  }
  if (!win_dbs.empty()) {
    std::sort(win_dbs.begin(), win_dbs.end());
    const size_t idx10 = (win_dbs.size() - 1) * 10 / 100;
    const size_t idx90 = (win_dbs.size() - 1) * 90 / 100;
    result.noise_floor_db = win_dbs[idx10];
    result.snr_db = std::max(0.0f, win_dbs[idx90] - win_dbs[idx10]);
  }

  result.loudness_db = ComputeKWeightedLoudness(output, output_len, sample_rate);

  if (result.delay_samples >= 0) {
    result.aligned_length = std::max<int32_t>(0, std::min(input_len, output_len - result.delay_samples));
  } else {
    result.aligned_length = std::max<int32_t>(0, std::min(input_len + result.delay_samples, output_len));
  }
  result.valid = result.aligned_length > 0;
  return result;
}

void ApplyCaptureAlignment(const float* input, int32_t input_len,
                           const float* output, int32_t output_len,
                           int32_t delay_samples, bool invert_polarity,
                           std::vector<float>& out_aligned_input,
                           std::vector<float>& out_aligned_output) {
  out_aligned_input.clear();
  out_aligned_output.clear();
  if (!input || !output || input_len <= 0 || output_len <= 0) return;

  const int32_t in_start = delay_samples < 0 ? -delay_samples : 0;
  const int32_t out_start = delay_samples >= 0 ? delay_samples : 0;
  if (in_start >= input_len || out_start >= output_len) return;

  const int32_t len = std::min(input_len - in_start, output_len - out_start);
  if (len <= 0) return;

  out_aligned_input.assign(input + in_start, input + in_start + len);
  out_aligned_output.resize(static_cast<size_t>(len));
  const float sign = invert_polarity ? -1.0f : 1.0f;
  for (int32_t i = 0; i < len; ++i) {
    out_aligned_output[static_cast<size_t>(i)] = sign * output[out_start + i];
  }
}

std::vector<float> GenerateReferenceSweep(double sample_rate,
                                          double duration_seconds) {
  if (sample_rate <= 0.0 || duration_seconds <= 0.0) return {};
  const int32_t total = std::max<int32_t>(
      static_cast<int32_t>(sample_rate * 1.0),
      static_cast<int32_t>(std::llround(sample_rate * duration_seconds)));
  std::vector<float> buf(static_cast<size_t>(total), 0.0f);

  const int32_t lead_silence = static_cast<int32_t>(sample_rate * kRefLeadSilenceSec);
  const int32_t tail_silence = RefTailSilence(sample_rate, total);
  const int32_t burst_span = static_cast<int32_t>(sample_rate * kRefBurstSpanSec);

  if (total > lead_silence + tail_silence + burst_span * 2) {
    WriteCalibrationBursts(
        buf, lead_silence + static_cast<int32_t>(sample_rate * kRefHeadBurstOffsetSec),
        sample_rate);
    WriteCalibrationBursts(
        buf, total - tail_silence - static_cast<int32_t>(sample_rate * kRefTailBurstOffsetSec),
        sample_rate);
  }

  const int32_t body_start = std::min(total, lead_silence + burst_span);
  const int32_t body_end = std::max(body_start, total - tail_silence - burst_span);
  const int32_t body_len = body_end - body_start;
  if (body_len <= 0) return buf;

  uint32_t rng = 0x5A17C93Du;
  double pink_b0 = 0.0, pink_b1 = 0.0, pink_b2 = 0.0;
  double phase_chirp = 0.0;

  // Divide body into: 25% log chirp, 25% stepped noise, 50% dynamic harmonic plucks.
  const int32_t chirp_end = body_len / 4;
  const int32_t noise_end = body_len / 2;

  for (int32_t i = 0; i < body_len; ++i) {
    const double frac = static_cast<double>(i) / static_cast<double>(body_len);
    float sample = 0.0f;

    if (i < chirp_end) {
      const double u = static_cast<double>(i) / std::max<int32_t>(1, chirp_end);
      const double freq = 45.0 * std::pow(12000.0 / 45.0, u);
      phase_chirp += kTwoPi * freq / sample_rate;
      const double env = std::min(1.0, std::min(i, chirp_end - i) / (0.02 * sample_rate + 1.0));
      sample = static_cast<float>(0.6 * env * std::sin(phase_chirp));
    } else if (i < noise_end) {
      const double u = static_cast<double>(i - chirp_end) / std::max<int32_t>(1, noise_end - chirp_end);
      const double white = static_cast<double>(UniformFloat(rng));
      pink_b0 = 0.99765 * pink_b0 + white * 0.0990460;
      pink_b1 = 0.96300 * pink_b1 + white * 0.2965164;
      pink_b2 = 0.57000 * pink_b2 + white * 1.0526913;
      const double pink = (pink_b0 + pink_b1 + pink_b2 + white * 0.1848) * 0.14;
      // Stepped gain envelope (quiet, medium, hot) to probe compression & saturation.
      const double step_gain = (u < 0.33) ? 0.2 : ((u < 0.66) ? 0.5 : 0.85);
      const double edge = std::min(1.0, std::min(i - chirp_end, noise_end - i) / (0.015 * sample_rate + 1.0));
      sample = static_cast<float>(pink * step_gain * edge);
    } else {
      // Plucked multi-harmonic chords across varying dynamics.
      const int32_t local = i - noise_end;
      const int32_t note_len = std::max<int32_t>(1, static_cast<int32_t>(sample_rate * 0.35));
      const int32_t note_idx = local / note_len;
      const int32_t note_pos = local % note_len;
      const double t_note = static_cast<double>(note_pos) / sample_rate;
      static constexpr double kRootFreqs[] = {82.41, 110.0, 146.83, 196.0, 246.94, 329.63, 98.0, 130.81};
      const double f0 = kRootFreqs[note_idx % 8];
      const double vel = 0.25 + 0.65 * ((note_idx % 4) / 3.0);
      const double attack = std::min(1.0, t_note / 0.006);
      const double decay = std::exp(-t_note * 5.2);
      const double sig = 0.52 * std::sin(kTwoPi * f0 * t_note) +
                         0.28 * std::sin(kTwoPi * f0 * 1.498 * t_note) +
                         0.18 * std::sin(kTwoPi * f0 * 2.0 * t_note) +
                         0.10 * std::sin(kTwoPi * f0 * 3.0 * t_note);
      const double fade_out = std::min(1.0, (body_len - i) / (0.02 * sample_rate + 1.0));
      sample = static_cast<float>(vel * attack * decay * sig * fade_out);
    }

    (void)frac;
    buf[static_cast<size_t>(body_start + i)] = std::clamp(sample, -0.95f, 0.95f);
  }

  return buf;
}

float ComputeEsr(const float* target, const float* prediction, int32_t num_samples) {
  if (!target || !prediction || num_samples <= 0) return 0.0f;
  double err_sq = 0.0;
  double target_sq = 0.0;
  for (int32_t i = 0; i < num_samples; ++i) {
    const double t = static_cast<double>(target[i]);
    const double p = static_cast<double>(prediction[i]);
    const double d = t - p;
    err_sq += d * d;
    target_sq += t * t;
  }
  return static_cast<float>(err_sq / (target_sq + kEsrEps));
}

}  // namespace openaxe::dsp

namespace openaxe::dsp {

std::vector<float> GenerateProbeTone(double sample_rate, double duration_seconds) {
  if (sample_rate <= 0.0 || duration_seconds <= 0.0) return {};
  const size_t total = std::max<size_t>(
      1, static_cast<size_t>(std::llround(sample_rate * duration_seconds)));
  std::vector<float> buf(total, 0.0f);
  const size_t lead = std::min(total, static_cast<size_t>(std::llround(sample_rate * 0.05)));
  const size_t tail =
      std::min(total - lead, static_cast<size_t>(std::llround(sample_rate * 0.2)));
  const size_t active = total - lead - tail;
  if (active <= 16) return buf;
  constexpr double kTwoPi = 6.28318530717958647692;
  float max_abs = 0.0f;
  for (size_t i = 0; i < active; ++i) {
    const double t = static_cast<double>(i) / sample_rate;
    const double win =
        0.5 * (1.0 - std::cos(kTwoPi * static_cast<double>(i) / static_cast<double>(active - 1)));
    const float raw = static_cast<float>(
        win * (0.45 * std::sin(kTwoPi * 220.0 * t) + 0.35 * std::sin(kTwoPi * 440.0 * t) +
               0.20 * std::sin(kTwoPi * 880.0 * t)));
    buf[lead + i] = raw;
    max_abs = std::max(max_abs, std::fabs(raw));
  }
  if (max_abs > 1e-6f) {
    const float scale = 0.9f / max_abs;
    for (size_t i = lead; i < lead + active; ++i) buf[i] *= scale;
  }
  return buf;
}

}  // namespace openaxe::dsp
