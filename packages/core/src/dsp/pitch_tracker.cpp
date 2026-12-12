#include "openaxe/dsp/pitch_tracker.h"

#include <algorithm>
#include <cmath>
#include <numbers>
#include <cstdint>
#include <vector>

namespace openaxe::dsp {

namespace {

struct ProfileSpec {
  float fmin;        // lowest fundamental searched, Hz
  float fmax;        // highest
  float hp_hz;       // high-pass ahead of everything
  float min_ioi_ms;  // shortest time between two attacks
  float click_hz;    // high-pass for the pick-transient detector
};

// Ranges with headroom past the instrument: drop tunings and the top frets.
constexpr ProfileSpec kSpecs[] = {
    {70.0f, 1400.0f, 45.0f, 35.0f, 3000.0f},  // guitar: D2 (drop D) .. F6
    {55.0f, 1100.0f, 35.0f, 40.0f, 2500.0f},  // baritone/7-string: A1 .. C#6
    {28.0f, 450.0f, 20.0f, 50.0f, 1200.0f},   // bass: A0 (drop A on a 5) .. A4
};

// Decisions are made once per hop.
constexpr double kHopMs = 1.0;
// Attack data allowed before the detected onset (the detector fires a
// fraction of a millisecond after the true attack).
constexpr double kPreRollMs = 1.0;
// Shortest window any period is read over. A few samples correlate by
// chance (an attack burst reads "periodic" at a lag of a handful of
// samples), so a short lag still needs this much signal.
constexpr double kMinWindowMs = 2.0;
constexpr float kPeakRatio = 0.90f;       // McLeod's k: first peak within 90% of the best
constexpr float kAcceptFast = 0.93f;      // clarity to open a note from the short window
constexpr float kAcceptSteady = 0.88f;    // clarity to trust the long window
constexpr float kOctaveBetter = 0.06f;    // long window: prefer 2x the lag if this much clearer
constexpr int kConfirmHops = 2;           // agreeing short-window readings to open a note
constexpr int kChangeHops = 3;            // agreeing readings to change the sounding note
constexpr int kOctaveChangeHops = 10;     // ... when the change is an octave
constexpr double kGiveUpMs = 120.0;       // an attack with no pitch by then is noise
constexpr double kOffHoldMs = 10.0;       // below the off threshold this long closes the note
constexpr float kOnsetRatio = 1.5f;       // fast envelope over slow envelope at an attack
constexpr float kClickRatio = 3.0f;       // pick-transient envelope over its slow envelope
constexpr float kClickFloor = 0.1f;       // ... and at least this fraction of the gate threshold
constexpr float kOffBelowPeak = 0.004f;   // -48 dB under the note's attack closes it
constexpr float kPitchEventCents = 2.0f;   // smallest change worth a kPitch event (bend/free)
// A pick on a string that is still ringing need not be louder than what it
// replaces, but for about a period it is not periodic: the short window's
// best clarity collapses. A hammer-on, bend or vibrato stays periodic.
constexpr float kBreakStable = 0.90f;     // clarity the note must have had
constexpr float kBreakDrop = 0.70f;       // ... and the collapse below it
constexpr double kBreakWithinMs = 15.0;   // collapse this soon after it was last clear
constexpr double kBreakStableMs = 15.0;   // how long the note was stable first
constexpr float kBreakLevel = 4.0f;       // signal over the gate threshold for a break to count
// Period prediction: while a note sounds, each sample is predicted from one
// period earlier. A string left alone predicts itself almost exactly; a pick
// on it (even at the same pitch and level) does not, from its first sample.
constexpr float kResidualRatio = 0.30f;   // residual energy over signal energy at an attack
constexpr double kResidualMs = 1.0;       // smoothing of both energies (at least half a period)
constexpr double kResidualBaseMs = 30.0;  // the residual's own recent level
constexpr float kResidualJump = 4.0f;     // ... which an attack must exceed this many times
constexpr float kResidualArmed = 0.05f;   // the predictor is trusted once its ratio stays under this
constexpr double kResidualArmMs = 3.0;    // ... for this long (a wrong period never gets there)
// A hammer-on or pull-off breaks the prediction like a pick does, but brings
// no pick transient and no new energy: an attack seen only by the predictor
// that lands on another note at no more than this level is a legato move.
constexpr float kLegatoLevel = 1.3f;
constexpr float kLegatoFloor = 0.75f;     // ... and no less: a quieter pick stops the old note first
// Weaker evidence of a pick than it takes to call an attack on its own, but
// enough to tell a predictor-seen attack from a legato move.
constexpr float kCueClickRatio = 1.6f;
constexpr float kCueRiseRatio = 1.15f;
// While a note sounds, a peak within this ratio of its period is followed
// first (bends, vibrato), before the whole lag range is searched.
constexpr float kNearRatio = 1.09f;       // 1.5 semitones

double MidiFromHz(double hz) { return 69.0 + 12.0 * std::log2(hz / 440.0); }

// RBJ biquad, transposed direct form II, double state.
struct Biquad {
  double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
  double z1 = 0, z2 = 0;

  void Design(bool highpass, double fc, double fs, double q) {
    const double w = 2.0 * std::numbers::pi * fc / fs;
    const double cw = std::cos(w), alpha = std::sin(w) / (2.0 * q);
    const double a0 = 1.0 + alpha;
    if (highpass) {
      b0 = (1.0 + cw) / 2.0 / a0;
      b1 = -(1.0 + cw) / a0;
    } else {
      b0 = (1.0 - cw) / 2.0 / a0;
      b1 = (1.0 - cw) / a0;
    }
    b2 = b0;
    a1 = -2.0 * cw / a0;
    a2 = (1.0 - alpha) / a0;
    z1 = z2 = 0.0;
  }

  double Run(double x) {
    const double y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    return y;
  }
};

struct Reading {
  float tau = 0.0f;  // interpolated lag, analysis samples; 0 = none
  float clarity = 0.0f;
};

}  // namespace

struct PitchTracker::Impl {
  PitchTrackerConfig cfg;
  ProfileSpec spec = kSpecs[0];
  double fs = 48000.0;
  int decim = 1;
  double fa = 48000.0;

  // Front end (full rate).
  Biquad hp;           // onset + analysis high-pass
  Biquad click_hp;     // pick-transient band
  Biquad lp1, lp2;     // anti-alias before decimation
  int decim_phase = 0;

  // Analysis ring and incremental NSDF terms (analysis rate).
  int tau_lo = 2, tau_min = 2, tau_max = 2;
  int ring_size = 0;
  int ring_mask = 0;
  int rev_pos = 0;
  std::vector<float> ring;
  std::vector<float> ring_rev; // 2 * ring_size reverse-indexed mirror for mask-free SIMD in Analyse()
  std::vector<double> cum;     // running sum of x^2 (prefix energy)
  std::vector<double> r_fast;  // per lag: cross term over the short window (win_fast)
  std::vector<double> r_slow;  // per lag: cross term over the long window (win_slow)
  std::vector<float> n_buf;    // scratch NSDF for one reading
  std::vector<int> win_fast;   // per lag: short window length (max(tau/2, min))
  std::vector<int> win_slow;   // per lag: long window length (max(tau, min))
  uint64_t t = 0;              // analysis samples written
  int hop = 1;
  int hop_count = 0;

  // Envelopes (full rate).
  float fast_env = 0.0f, slow_env = 0.0f;
  float fast_release = 0.0f, slow_attack = 0.0f, slow_release = 0.0f;
  // The pick transient: a string that is only ringing has lost its top
  // within a few periods, so a burst up there marks a new attack even when
  // it is quieter than the note before it.
  float click_fast = 0.0f, click_slow = 0.0f;
  float click_release = 0.0f, click_slow_attack = 0.0f, click_slow_release = 0.0f;
  float on_threshold = 0.0f;
  int64_t frames = 0;           // full-rate frames processed
  int64_t last_onset = -1000000;
  int min_ioi = 1;

  // State machine.
  enum class State { kIdle, kWaiting, kOn };
  State state = State::kIdle;
  bool sounding = false;       // a note is open (an attack can arrive while one is)
  int64_t onset_frame = 0;
  int64_t since_onset_a = 0;   // analysis samples since the attack (+ pre-roll)
  float attack_peak = 0.0f;
  float note_peak = 0.0f;
  int off_frames = 0;
  int confirm = 0;
  float confirm_pitch = 0.0f;
  float note = 0.0f;           // the sounding note, integer for quantize
  float onset_raw = 0.0f;      // raw pitch at the attack (bend mode reference)
  float out_pitch = 0.0f;      // last emitted pitch
  float raw_pitch = 0.0f;
  float clarity = 0.0f;
  int change_hops = 0;
  float change_target = 0.0f;
  int dropped = 0;
  // Full-rate history for the period predictor.
  std::vector<float> hist;
  int hist_mask = 0;
  float res_e = 0.0f, sig_e = 0.0f, res_coef = 0.0f;
  float res_base = 0.0f, res_base_coef = 0.0f;
  int res_good = 0;      // consecutive frames under kResidualArmed
  bool res_armed = false;
  // Attack classification (legato vs. a new note).
  bool break_attack = false;   // the attack was seen by the predictor alone
  bool attack_cue = false;     // a level rise or pick click came with it
  float pre_level = 0.0f, wait_peak = 0.0f;
  double wait_sum = 0.0;
  int wait_n = 0;
  float lvl_slow = 0.0f, lvl_slow_coef = 0.0f;
  float period = 0.0f;  // the sounding note's period, full-rate samples (0: none)
  int64_t stable_since = -1;   // start of the current clear run (-1: none)
  int64_t stable_until = -1;   // last clear frame of a run long enough to count

  // Output sink for one Process().
  TrackerEvent* out = nullptr;
  int out_cap = 0;
  int out_count = 0;

  void Emit(int offset, TrackerEvent::Type type, float pitch, float vel) {
    if (out_count >= out_cap) {
      ++dropped;
      return;
    }
    out[out_count++] = TrackerEvent{offset, type, pitch, vel};
  }

  void Rebuild() {
    spec = kSpecs[static_cast<int>(cfg.profile)];
    decim = std::max(1, static_cast<int>(std::floor(fs / (16.0 * spec.fmax))));
    fa = fs / decim;
    tau_min = std::max(2, static_cast<int>(std::floor(fa / (spec.fmax * 1.05))));
    tau_max = static_cast<int>(std::ceil(fa / (spec.fmin * 0.95)));
    tau_lo = std::max(1, tau_min / 3);  // to see the zero-lag lobe end
    int size = 1;
    const int min_win_a = std::max(4, static_cast<int>(std::lround(kMinWindowMs * 0.001 * fa)));
    while (size < 2 * tau_max + min_win_a + 8) size <<= 1;
    ring_size = size;
    ring_mask = size - 1;
    ring.assign(static_cast<size_t>(size), 0.0f);
    ring_rev.assign(static_cast<size_t>(2 * size), 0.0f);
    rev_pos = 0;
    cum.assign(static_cast<size_t>(size), 0.0);
    const size_t lags = static_cast<size_t>(tau_max - tau_lo + 1);
    r_fast.assign(lags, 0.0);
    r_slow.assign(lags, 0.0);
    n_buf.assign(lags, 0.0f);
    const int min_win = std::max(4, static_cast<int>(std::lround(kMinWindowMs * 0.001 * fa)));
    win_fast.resize(lags);
    win_slow.resize(lags);
    for (int tau = tau_lo; tau <= tau_max; ++tau) {
      win_fast[static_cast<size_t>(tau - tau_lo)] = std::max((tau + 1) / 2, min_win);
      win_slow[static_cast<size_t>(tau - tau_lo)] = std::max(tau, min_win);
    }
    t = static_cast<uint64_t>(size);  // keeps t - lag non-negative
    hop = std::max(1, static_cast<int>(std::lround(fa * kHopMs / 1000.0)));
    hop_count = 0;
    decim_phase = 0;

    int hsize = 1;
    while (hsize < static_cast<int>(fs / spec.fmin * 1.2) + 8) hsize <<= 1;
    hist.assign(static_cast<size_t>(hsize), 0.0f);
    hist_mask = hsize - 1;
    res_e = sig_e = 0.0f;
    res_coef = static_cast<float>(1.0 - std::exp(-1.0 / (kResidualMs * 0.001 * fs)));
    res_base_coef = static_cast<float>(1.0 - std::exp(-1.0 / (kResidualBaseMs * 0.001 * fs)));
    res_base = 0.0f;
    period = 0.0f;
    lvl_slow = 0.0f;
    lvl_slow_coef = static_cast<float>(1.0 - std::exp(-1.0 / (0.010 * fs)));
    hp.Design(true, spec.hp_hz, fs, 0.7071);
    click_hp.Design(true, std::min(static_cast<double>(spec.click_hz), 0.4 * fs), fs, 0.7071);
    // Low-pass well below the analysis Nyquist, not just under it: the NSDF
    // is read at whole-sample lags, and with harmonics near fa/2 a fraction
    // of a sample off the true period already costs most of the peak (a bass
    // note measured 0.88 at its period and 0.94 at twice it). At fa/8 the
    // peak is smooth enough for the parabola, and a string's first several
    // harmonics - what the period actually rests on - stay in.
    const double lp_hz = fa / 8.0;
    lp1.Design(false, lp_hz, fs, 0.5412);
    lp2.Design(false, lp_hz, fs, 1.3066);

    // The peak envelope has to hold across one period of the lowest note,
    // or every period of a peaky low string reads as a new attack.
    fast_release = static_cast<float>(std::exp(-1.0 / ((1.2 / spec.fmin) * fs)));
    slow_attack = static_cast<float>(1.0 - std::exp(-1.0 / (0.020 * fs)));
    slow_release = static_cast<float>(1.0 - std::exp(-1.0 / (0.100 * fs)));
    min_ioi = static_cast<int>(spec.min_ioi_ms * 0.001 * fs);
    click_release = static_cast<float>(std::exp(-1.0 / (0.003 * fs)));
    click_slow_attack = static_cast<float>(1.0 - std::exp(-1.0 / (0.010 * fs)));
    click_slow_release = static_cast<float>(1.0 - std::exp(-1.0 / (0.060 * fs)));
    fast_env = slow_env = 0.0f;
    click_fast = click_slow = 0.0f;
    state = State::kIdle;
    sounding = false;
    frames = 0;
    last_onset = -1000000;
  }

  float Threshold() const {
    const float s = std::clamp(cfg.sensitivity, 0.0f, 1.0f);
    return std::pow(10.0f, (-24.0f - 48.0f * s) / 20.0f);
  }

  // One analysis-rate sample: update the ring, prefix energy and every lag's
  // running cross terms. `ring_rev` mirrors the last `ring_size` samples in
  // forward lag order (`rp[ut]` == `ring[(t - ut) & m]`), eliminating per-lag
  // modulo masks in the hot loop (both native SIMD and WASM).
  void Analyse(float x) {
    const uint64_t m = static_cast<uint64_t>(ring_mask);
    ring[t & m] = x;
    cum[t & m] = cum[(t - 1) & m] + static_cast<double>(x) * x;
    rev_pos = (rev_pos == 0 ? ring_size : rev_pos) - 1;
    ring_rev[static_cast<size_t>(rev_pos)] = x;
    ring_rev[static_cast<size_t>(rev_pos + ring_size)] = x;

    const float* __restrict rp = ring_rev.data() + rev_pos;
    double* __restrict rf = r_fast.data();
    double* __restrict rs = r_slow.data();
    const int* __restrict wf = win_fast.data();
    const int* __restrict ws = win_slow.data();
    const double xt = x;
    const size_t n_lags = static_cast<size_t>(tau_max - tau_lo + 1);
    const size_t ut0 = static_cast<size_t>(tau_lo);
    for (size_t k = 0; k < n_lags; ++k) {
      const size_t ut = ut0 + k;
      const size_t lf = static_cast<size_t>(wf[k]);
      const size_t ls = static_cast<size_t>(ws[k]);
      const double add = xt * static_cast<double>(rp[ut]);
      rf[k] += add - static_cast<double>(rp[lf]) * rp[lf + ut];
      rs[k] += add - static_cast<double>(rp[ls]) * rp[ls + ut];
    }
    ++t;
  }

  double Energy(uint64_t end, uint64_t len) const {  // samples (end-len, end]
    const uint64_t m = static_cast<uint64_t>(ring_mask);
    return cum[end & m] - cum[(end - len) & m];
  }

  // Reads the NSDF for one window over every lag whose window fits in the
  // `since` samples of valid data, and picks the period.
  Reading Read(bool slow, int64_t since) {
    Reading r;
    const std::vector<int>& win = slow ? win_slow : win_fast;
    int hi = tau_lo - 1;
    while (hi < tau_max && hi + 1 + win[static_cast<size_t>(hi + 1 - tau_lo)] <= since) ++hi;
    if (hi < tau_min) return r;
    const uint64_t now = t - 1;
    for (int tau = tau_lo; tau <= hi; ++tau) {
      const size_t k = static_cast<size_t>(tau - tau_lo);
      const uint64_t len = static_cast<uint64_t>(win[k]);
      const double den = Energy(now, len) + Energy(now - static_cast<uint64_t>(tau), len);
      const double num = 2.0 * (slow ? r_slow[k] : r_fast[k]);
      n_buf[k] = den > 1e-12 ? static_cast<float>(num / den) : 0.0f;
    }
    // McLeod picking: skip the zero-lag lobe, then the max of every positive
    // region; a region still rising at the edge of the valid lags is not a
    // peak yet.
    const int count = hi - tau_lo + 1;
    int i = 0;
    while (i < count && n_buf[static_cast<size_t>(i)] > 0.0f) ++i;  // zero-lag lobe
    struct Peak {
      int idx;
      float val;
    };
    Peak peaks[64];
    int np = 0;
    float best = 0.0f;
    while (i < count) {
      while (i < count && n_buf[static_cast<size_t>(i)] <= 0.0f) ++i;
      if (i >= count) break;
      int arg = i;
      while (i < count && n_buf[static_cast<size_t>(i)] > 0.0f) {
        if (n_buf[static_cast<size_t>(i)] > n_buf[static_cast<size_t>(arg)]) arg = i;
        ++i;
      }
      if (arg >= count - 1) break;  // still rising at the edge
      if (arg + tau_lo < tau_min) continue;
      if (np < 64) peaks[np++] = {arg, n_buf[static_cast<size_t>(arg)]};
      best = std::max(best, n_buf[static_cast<size_t>(arg)]);
    }
    if (np == 0) return r;
    int pick = 0;
    while (pick < np && peaks[pick].val < kPeakRatio * best) ++pick;
    if (slow) {
      // An octave below that is clearly better (weak fundamental on a low
      // string reads strongest at half the period).
      const int want = 2 * (peaks[pick].idx + tau_lo) - tau_lo;
      for (int q = pick + 1; q < np; ++q) {
        if (std::abs(peaks[q].idx - want) <= std::max(2, want / 30) &&
            peaks[q].val > peaks[pick].val + kOctaveBetter) {
          pick = q;
          break;
        }
      }
    }
    const int a = peaks[pick].idx;
    double offset = 0.0;
    if (a > 0 && a < count - 1) {
      const double y0 = n_buf[static_cast<size_t>(a - 1)], y1 = n_buf[static_cast<size_t>(a)],
                   y2 = n_buf[static_cast<size_t>(a + 1)];
      const double d = y0 - 2.0 * y1 + y2;
      if (d < 0.0) offset = std::clamp(0.5 * (y0 - y2) / d, -0.5, 0.5);
    }
    r.tau = static_cast<float>(a + tau_lo + offset);
    r.clarity = peaks[pick].val;
    return r;
  }

  // The NSDF peak near analysis lag `tau` (within kNearRatio), over the
  // longest window the data since the attack allows. No reading if the
  // best lag there is not a local maximum.
  Reading ReadNear(double tau, int64_t since) {
    Reading r;
    const int lo = std::max(tau_min, static_cast<int>(std::floor(tau / kNearRatio)));
    const int hi = std::min(tau_max - 1, static_cast<int>(std::ceil(tau * kNearRatio)));
    if (hi - lo < 2 || lo - 1 < tau_lo) return r;
    const bool slow = hi + 1 + win_slow[static_cast<size_t>(hi + 1 - tau_lo)] <= since;
    if (!slow && hi + 1 + win_fast[static_cast<size_t>(hi + 1 - tau_lo)] > since) return r;
    const std::vector<int>& win = slow ? win_slow : win_fast;
    const std::vector<double>& rr = slow ? r_slow : r_fast;
    const uint64_t now = t - 1;
    for (int l = lo - 1; l <= hi + 1; ++l) {
      const size_t k = static_cast<size_t>(l - tau_lo);
      const uint64_t len = static_cast<uint64_t>(win[k]);
      const double den = Energy(now, len) + Energy(now - static_cast<uint64_t>(l), len);
      n_buf[k] = den > 1e-12 ? static_cast<float>(2.0 * rr[k] / den) : 0.0f;
    }
    int arg = lo;
    for (int l = lo + 1; l <= hi; ++l)
      if (n_buf[static_cast<size_t>(l - tau_lo)] > n_buf[static_cast<size_t>(arg - tau_lo)]) arg = l;
    const size_t k = static_cast<size_t>(arg - tau_lo);
    const float best = n_buf[k];
    if (n_buf[k - 1] > best || n_buf[k + 1] > best) return r;  // still rising at the edge
    const double y0 = n_buf[k - 1], y1 = best, y2 = n_buf[k + 1];
    const double d = y0 - 2.0 * y1 + y2;
    const double off = d < 0.0 ? std::clamp(0.5 * (y0 - y2) / d, -0.5, 0.5) : 0.0;
    r.tau = static_cast<float>(arg + off);
    r.clarity = best;
    return r;
  }

  float PitchOf(const Reading& r) const { return static_cast<float>(MidiFromHz(fa / r.tau)); }

  float Quantized(float raw) const {
    const float ref = cfg.tune_cents * 0.01f;
    return std::round(raw - ref);
  }

  float Mapped(float raw) const {
    switch (cfg.pitch_mode) {
      case TrackerPitchMode::kQuantize: return note;
      case TrackerPitchMode::kBend: return note + (raw - onset_raw);
      case TrackerPitchMode::kFree: return raw;
    }
    return raw;
  }

  void SetPeriod(float midi) {
    period = static_cast<float>(fs / (440.0 * std::exp2((midi - 69.0) / 12.0)));
    const double tc = std::max(kResidualMs * 0.001 * fs, 0.5 * static_cast<double>(period));
    res_coef = static_cast<float>(1.0 - std::exp(-1.0 / tc));
  }

  // Prediction error of the last `w` samples at full-rate period `p`.
  double PredictionError(double p, int w) const {
    const uint64_t hm = static_cast<uint64_t>(hist_mask);
    // The current frame is already in the history (Decide runs after it).
    const uint64_t now = static_cast<uint64_t>(frames) + static_cast<uint64_t>(hist.size());
    const double ip = std::floor(p);
    const float fp = static_cast<float>(p - ip);
    double e = 0.0;
    for (int j = 0; j < w; ++j) {
      const uint64_t at = now - static_cast<uint64_t>(j);
      const uint64_t back = at - static_cast<uint64_t>(ip);
      const float pred = hist[back & hm] * (1.0f - fp) + hist[(back - 1) & hm] * fp;
      const float d = hist[at & hm] - pred;
      e += static_cast<double>(d) * d;
    }
    return e;
  }

  // The analysis reads the period to a fraction of an analysis sample, which
  // on a low profile (8 kHz) is a percent; the predictor needs it to a
  // fraction of a full-rate sample. Each hop, refine it on the full-rate
  // history: the period whose prediction error over the last period is least.
  void RefinePeriod() {
    if (period <= 2.0f) return;
    const double p0 = period;
    const int w = std::min(static_cast<int>(p0), 512);
    const double step = 0.004 * p0;
    double e[5];
    for (int k = 0; k < 5; ++k) e[k] = PredictionError(p0 + (k - 2) * step, w);
    int best = 0;
    for (int k = 1; k < 5; ++k)
      if (e[k] < e[best]) best = k;
    double p = p0 + (best - 2) * step;
    if (best > 0 && best < 4) {
      const double d = e[best - 1] - 2.0 * e[best] + e[best + 1];
      if (d > 0.0) p += std::clamp(0.5 * (e[best - 1] - e[best + 1]) / d, -0.5, 0.5) * step;
    }
    period = static_cast<float>(p);
  }
  float PeriodPitch() const {
    return period > 0.0f ? static_cast<float>(69.0 + 12.0 * std::log2(fs / period / 440.0)) : -100.0f;
  }

  float Velocity() const {
    const float db = 20.0f * std::log10(std::max(attack_peak, 1e-6f));
    return std::clamp((db + 48.0f) / 42.0f, 0.05f, 1.0f);
  }

  void Rearm() {
    res_e = 0.0f;
    res_base = kResidualArmed;
    res_good = 0;
    res_armed = false;
  }

  void Open(int offset, float raw) {
    const float wait_mean = wait_n > 0 ? static_cast<float>(wait_sum / wait_n) : 0.0f;
    if (sounding && break_attack && !attack_cue && wait_peak <= kLegatoLevel * pre_level &&
        wait_mean >= kLegatoFloor * pre_level && Quantized(raw) != note) {
      // Legato: the same note moves to a new pitch, no retrigger.
      note = Quantized(raw);
      onset_raw = raw;
      raw_pitch = raw;
      out_pitch = Mapped(raw);
      Emit(offset, TrackerEvent::kPitch, out_pitch, 0.0f);
      state = State::kOn;
      change_hops = 0;
      SetPeriod(raw);
      Rearm();
      return;
    }
    if (sounding) Emit(offset, TrackerEvent::kNoteOff, out_pitch, 0.0f);
    note = Quantized(raw);
    onset_raw = raw;
    raw_pitch = raw;
    out_pitch = Mapped(raw);
    note_peak = attack_peak;
    Emit(offset, TrackerEvent::kNoteOn, out_pitch, Velocity());
    sounding = true;
    state = State::kOn;
    change_hops = 0;
    off_frames = 0;
    SetPeriod(raw);
    Rearm();
  }

  void Close(int offset) {
    if (sounding) Emit(offset, TrackerEvent::kNoteOff, out_pitch, 0.0f);
    sounding = false;
    state = State::kIdle;
    period = 0.0f;
  }

  // Once per hop. `offset` is the input frame the hop completed on.
  void Decide(int offset) {
    if (state == State::kOn) {
      RefinePeriod();
      // Periodicity break: a new attack that did not raise the level.
      const Reading now = Read(false, INT64_MAX);
      if (now.clarity >= kBreakStable) {
        if (stable_since < 0) stable_since = frames;
        if (static_cast<double>(frames - stable_since) * 1000.0 / fs >= kBreakStableMs) stable_until = frames;
      } else {
        stable_since = -1;
        if (now.clarity < kBreakDrop && stable_until >= 0 &&
            static_cast<double>(frames - stable_until) * 1000.0 / fs <= kBreakWithinMs &&
            fast_env > kBreakLevel * on_threshold && frames - last_onset >= min_ioi) {
          stable_until = -1;
          // The burst began a few ms ago; analyse from about there.
          Attack();
          since_onset_a = static_cast<int64_t>(0.004 * fa);
          return;
        }
      }
    } else {
      stable_since = stable_until = -1;
    }
    if (state == State::kIdle) return;
    const Reading steady = Read(true, since_onset_a);
    const Reading quick = steady.clarity >= kAcceptSteady ? steady : Read(false, since_onset_a);

    if (state == State::kWaiting) {
      const double waited_ms = static_cast<double>(frames - onset_frame) * 1000.0 / fs;
      if (steady.tau > 0.0f && steady.clarity >= kAcceptSteady) {
        Open(offset, PitchOf(steady));
        clarity = steady.clarity;
        return;
      }
      if (quick.tau > 0.0f && quick.clarity >= kAcceptFast) {
        const float p = PitchOf(quick);
        if (confirm > 0 && std::fabs(p - confirm_pitch) < 0.3f)
          ++confirm;
        else
          confirm = 1;
        confirm_pitch = p;
        if (confirm >= kConfirmHops) {
          Open(offset, p);
          clarity = quick.clarity;
          return;
        }
      } else {
        confirm = 0;
      }
      // No guessing: a note opens only on a pitch the analysis can defend.
      // (A hold-timeout guess was measured: 10 ms after the attack of a low
      // string its period is not yet in the window, and the best candidate
      // was a wrong note far more often than the right one.)
      if (waited_ms >= kGiveUpMs) {
        // Noise, a scrape, or a chord: no note. A note that was already
        // sounding keeps going.
        state = sounding ? State::kOn : State::kIdle;
      }
      return;
    }

    // kOn: follow the pitch, near the sounding note's period first.
    Reading r = period > 0.0f ? ReadNear(period / decim, since_onset_a) : Reading{};
    if (r.clarity >= kAcceptSteady) {
      const float p = r.tau * static_cast<float>(decim);
      if (std::fabs(p - period) > 0.01f * period) period = p;  // a fast bend outran the refinement
    } else {
      r = steady.clarity >= kAcceptSteady ? steady : quick;
    }
    if (r.tau <= 0.0f || r.clarity < kAcceptSteady) return;
    clarity = r.clarity;
    const float raw = PitchOf(r);
    raw_pitch = raw;
    // The predictor follows small moves itself (RefinePeriod); a jump is
    // taken only once the note change is confirmed below, so one stray
    // reading at a harmonic cannot point it at the wrong period.
    if (cfg.pitch_mode == TrackerPitchMode::kQuantize) {
      const float q = Quantized(raw);
      if (q == note) {
        change_hops = 0;
        return;
      }
      if (q != change_target) {
        change_target = q;
        change_hops = 0;
      }
      const int need = std::fabs(q - note) >= 11.5f ? kOctaveChangeHops : kChangeHops;
      if (++change_hops >= need) {
        SetPeriod(raw);
        Rearm();
        note = q;
        out_pitch = note;
        change_hops = 0;
        Emit(offset, TrackerEvent::kPitch, out_pitch, 0.0f);
      }
      return;
    }
    if (std::fabs(raw - PeriodPitch()) >= 0.6f && ++change_hops >= kChangeHops) {
      SetPeriod(raw);
      Rearm();
      change_hops = 0;
    }
    const float mapped = Mapped(raw);
    if (std::fabs(mapped - out_pitch) * 100.0f >= kPitchEventCents) {
      out_pitch = mapped;
      Emit(offset, TrackerEvent::kPitch, out_pitch, 0.0f);
    }
  }

  void Attack() {
    onset_frame = frames;
    last_onset = frames;
    since_onset_a = static_cast<int64_t>(kPreRollMs * 0.001 * fa);
    attack_peak = fast_env;
    confirm = 0;
    state = State::kWaiting;
  }
};

PitchTracker::PitchTracker() : impl_(std::make_unique<Impl>()) {}
PitchTracker::~PitchTracker() = default;

void PitchTracker::Reset(double sample_rate) {
  impl_->fs = sample_rate > 0.0 ? sample_rate : 48000.0;
  impl_->Rebuild();
}

void PitchTracker::SetConfig(const PitchTrackerConfig& config) {
  const bool rebuild = config.profile != impl_->cfg.profile;
  impl_->cfg = config;
  if (rebuild) impl_->Rebuild();
}

const PitchTrackerConfig& PitchTracker::Config() const { return impl_->cfg; }

int PitchTracker::Process(const float* input, int num_frames, TrackerEvent* events, int max_events) {
  Impl& m = *impl_;
  m.out = events;
  m.out_cap = events ? max_events : 0;
  m.out_count = 0;
  m.on_threshold = m.Threshold();
  const float off_floor = m.on_threshold * 0.5f;
  const int off_hold = static_cast<int>(kOffHoldMs * 0.001 * m.fs);

  for (int i = 0; i < num_frames; ++i) {
    const double x = m.hp.Run(static_cast<double>(input[i]));

    // Envelopes and attacks, full rate.
    const float a = static_cast<float>(std::fabs(x));
    m.fast_env = std::max(a, m.fast_env * m.fast_release);
    m.slow_env += (m.fast_env > m.slow_env ? m.slow_attack : m.slow_release) * (m.fast_env - m.slow_env);
    const float c = static_cast<float>(std::fabs(m.click_hp.Run(x)));
    m.click_fast = std::max(c, m.click_fast * m.click_release);
    m.click_slow += (m.click_fast > m.click_slow ? m.click_slow_attack : m.click_slow_release) *
                    (m.click_fast - m.click_slow);
    const bool rise = m.fast_env > m.on_threshold && m.fast_env > kOnsetRatio * m.slow_env;
    const bool click = m.click_fast > kClickFloor * m.on_threshold && m.click_fast > kClickRatio * m.click_slow &&
                       m.fast_env > m.on_threshold;
    // Period prediction residual, on the band-limited signal (a period read
    // a few cents off still predicts the lower harmonics well), only while a
    // note with a known period sounds.
    const double y = m.lp2.Run(m.lp1.Run(x));
    const uint64_t hm = static_cast<uint64_t>(m.hist_mask);
    const uint64_t fr = static_cast<uint64_t>(m.frames) + static_cast<uint64_t>(m.hist.size());
    m.hist[fr & hm] = static_cast<float>(y);
    bool broke = false;
    m.sig_e += m.res_coef * (static_cast<float>(y * y) - m.sig_e);
    // Short-term level (peak-equivalent of the mean square over about half
    // a period): falls with the note, where the peak envelope holds.
    const float level = std::sqrt(2.0f * m.sig_e);
    if (m.period > 1.0f && m.state == Impl::State::kOn) {
      const float ip = std::floor(m.period);
      const float fp = m.period - ip;
      const uint64_t back = fr - static_cast<uint64_t>(ip);
      const float pred = m.hist[back & hm] * (1.0f - fp) + m.hist[(back - 1) & hm] * fp;
      const float e = static_cast<float>(y) - pred;
      m.res_e += m.res_coef * (e * e - m.res_e);
      const float ratio = m.res_e / std::max(m.sig_e, 1e-12f);
      if (m.res_armed) {
        broke = ratio > kResidualRatio && ratio > kResidualJump * m.res_base && level > m.on_threshold;
        m.res_base += m.res_base_coef * (std::min(ratio, 1.0f) - m.res_base);
      } else if (ratio < kResidualArmed) {
        m.res_armed = ++m.res_good >= static_cast<int>(kResidualArmMs * 0.001 * m.fs);
      } else {
        m.res_good = 0;
      }
    } else {
      m.res_e = 0.0f;
    }
    const bool attack = (rise || click || broke) && m.frames - m.last_onset >= m.min_ioi;
    if (attack) {
      m.Attack();
      m.break_attack = broke && !rise && !click;
      m.attack_cue = !m.break_attack || m.click_fast > kCueClickRatio * m.click_slow ||
                     m.fast_env > kCueRiseRatio * m.slow_env;
      m.pre_level = m.lvl_slow;
      m.wait_peak = level;
      m.wait_sum = 0.0;
      m.wait_n = 0;
    }
    m.lvl_slow += m.lvl_slow_coef * (level - m.lvl_slow);
    if (m.state == Impl::State::kWaiting) {
      if (m.click_fast > kCueClickRatio * m.click_slow || m.fast_env > kCueRiseRatio * m.slow_env)
        m.attack_cue = true;
      m.wait_peak = std::max(m.wait_peak, level);
      m.wait_sum += level;
      ++m.wait_n;
    }
    if (m.state == Impl::State::kWaiting && m.frames - m.onset_frame < static_cast<int64_t>(0.005 * m.fs))
      m.attack_peak = std::max(m.attack_peak, m.fast_env);

    // Note off: quiet for a while, relative to the attack and absolutely.
    if (m.sounding) {
      const float off_level = std::max(off_floor, m.note_peak * kOffBelowPeak);
      m.off_frames = level < off_level ? m.off_frames + 1 : 0;
      // Also while an attack waits for its pitch: a mute breaks the period
      // prediction too, but the level then falls away instead of holding.
      if (m.off_frames >= off_hold) m.Close(i);
    }

    // Decimate into the analysis.
    if (++m.decim_phase >= m.decim) {
      m.decim_phase = 0;
      m.Analyse(static_cast<float>(y));
      ++m.since_onset_a;
      if (++m.hop_count >= m.hop) {
        m.hop_count = 0;
        m.Decide(i);
      }
    }
    ++m.frames;
  }
  return m.out_count;
}

bool PitchTracker::Gate() const { return impl_->sounding; }
float PitchTracker::Pitch() const { return impl_->sounding ? impl_->out_pitch : 0.0f; }
float PitchTracker::RawPitch() const { return impl_->raw_pitch; }
float PitchTracker::Confidence() const { return impl_->clarity; }
int PitchTracker::DroppedEvents() const { return impl_->dropped; }
double PitchTracker::AnalysisRate() const { return impl_->fa; }

}  // namespace openaxe::dsp
