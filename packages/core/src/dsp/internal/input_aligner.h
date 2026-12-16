#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <vector>

#include "biquad.h"

namespace openaxe::dsp::internal {

// Finds the delay and polarity that make a mixer's inputs add up best, by listening to
// them while the player plays (issue #644).
//
// For each pair it looks for the lag with the largest cross-correlation of either sign:
// that is the lag at which the sum of the two carries the most energy. Near-ties, which a
// sustained note produces at every period, go to the smaller move.
//
// Unlike AnalyzeCapturePair it never runs a multi-second FFT in one go: on the web the
// analysis shares a thread with the audio, so Step() does about a millisecond at a time.
class InputAligner {
 public:
  static constexpr int kInputs = 4;
  static constexpr float kMaxLagMs = 10.0f;

  enum class State {
    kIdle = 0,
    kListening = 1,  // waiting for sound on two inputs
    kMeasuring = 2,
    kDone = 3,
    kSilent = 4,   // two inputs never sounded together
    kNoMatch = 5,  // they did, but have too little in common to line up
  };
  struct Input {
    bool aligned = false;
    float delay_ms = 0.0f;
    bool inverted = false;  // against `reference`
    float correlation = 0.0f;
  };
  struct Result {
    State state = State::kIdle;
    int reference = -1;
    std::array<Input, kInputs> inputs;
  };

  // Control thread, with audio paused: allocates.
  void Start(double sample_rate) {
    sample_rate_ = sample_rate;
    length_ = static_cast<int>(kRecordSeconds * sample_rate);
    max_lag_ = static_cast<int>(kMaxLagMs * 0.001 * sample_rate);
    decimation_ = std::max(1, static_cast<int>(std::lround(sample_rate / kCoarseRate)));
    for (auto& take : takes_) take.assign(static_cast<size_t>(length_), 0.0f);
    for (auto& take : coarse_) take.assign(static_cast<size_t>(length_ / decimation_), 0.0f);
    position_ = 0;
    waited_ = 0;
    heard_ = (1u << kInputs) - 1;
    next_ = 0;
    candidate_count_ = candidate_ = 0;
    result_ = Result{};
    phase_.store(Phase::kListening, std::memory_order_release);
  }
  void Cancel() {
    phase_.store(Phase::kIdle, std::memory_order_release);
    result_ = Result{};
  }

  bool Recording() const {
    const Phase phase = phase_.load(std::memory_order_acquire);
    return phase == Phase::kListening || phase == Phase::kRecording;
  }

  // Audio thread, while Recording(): the inputs before any of the strip's controls.
  void Record(const std::vector<std::vector<float>>& left,
              const std::vector<std::vector<float>>& right, uint32_t wired, int num_frames) {
    if (phase_.load(std::memory_order_relaxed) == Phase::kListening) {
      int sounding = 0;
      for (size_t p = 0; p < kInputs; ++p) {
        if (!(wired >> p & 1u)) continue;
        float peak = 0.0f;
        for (int i = 0; i < num_frames; ++i) {
          peak = std::max(peak, std::fabs(left[p][static_cast<size_t>(i)] + right[p][static_cast<size_t>(i)]));
        }
        sounding += 0.5f * peak > kTriggerLevel;
      }
      if (sounding < 2) {
        waited_ += num_frames;
        if (waited_ > kPatienceSeconds * sample_rate_) {
          phase_.store(Phase::kGaveUp, std::memory_order_release);
        }
        return;
      }
      phase_.store(Phase::kRecording, std::memory_order_release);
    }
    heard_ &= wired;
    const int n = std::min(num_frames, length_ - position_);
    for (size_t p = 0; p < kInputs; ++p) {
      float* const take = takes_[p].data() + position_;
      for (int i = 0; i < n; ++i) {
        const float x = 0.5f * (left[p][static_cast<size_t>(i)] + right[p][static_cast<size_t>(i)]);
        take[i] = std::isfinite(x) ? x : 0.0f;
      }
    }
    position_ += n;
    if (position_ >= length_) phase_.store(Phase::kRecorded, std::memory_order_release);
  }

  // Control thread: does the next small piece of the analysis, if any is due.
  const Result& Step() {
    switch (phase_.load(std::memory_order_acquire)) {
      case Phase::kIdle: break;
      case Phase::kListening: result_.state = State::kListening; break;
      case Phase::kRecording: result_.state = State::kMeasuring; break;
      case Phase::kGaveUp:
        result_.state = State::kSilent;
        phase_.store(Phase::kIdle, std::memory_order_relaxed);
        break;
      case Phase::kRecorded:
        result_.state = State::kMeasuring;
        Analyse();
        break;
    }
    return result_;
  }

 private:
  enum class Phase { kIdle, kListening, kRecording, kRecorded, kGaveUp };
  struct Match {
    int lag = 0;
    float correlation = 0.0f;  // signed
  };

  static constexpr double kRecordSeconds = 1.0;
  static constexpr double kPatienceSeconds = 10.0;
  static constexpr double kCoarseRate = 8000.0;
  static constexpr float kTriggerLevel = 0.01f;   // -40 dBFS
  static constexpr float kMinRms = 0.001f;        // -60 dBFS
  static constexpr float kMinCorrelation = 0.3f;
  // How much better a match must be to justify the longest delay, or a flip.
  static constexpr float kDelayBias = 0.02f;
  static constexpr float kInvertBias = 0.02f;
  static constexpr int kMaxCandidates = 6;

  static float Dot(const float* a, const float* b, int n) {
    float s0 = 0.0f, s1 = 0.0f, s2 = 0.0f, s3 = 0.0f;
    int i = 0;
    for (; i + 4 <= n; i += 4) {
      s0 += a[i] * b[i];
      s1 += a[i + 1] * b[i + 1];
      s2 += a[i + 2] * b[i + 2];
      s3 += a[i + 3] * b[i + 3];
    }
    for (; i < n; ++i) s0 += a[i] * b[i];
    return s0 + s1 + s2 + s3;
  }

  // Correlation of `y`, each lag later, with the part of `x` every lag can reach.
  template <typename Fn>
  static void EachLag(const std::vector<float>& x, const std::vector<float>& y, int from, int to,
                      int max_lag, Fn fn) {
    const int n = static_cast<int>(x.size()) - 2 * max_lag;
    if (n <= 0) return;
    const float* const a = x.data() + max_lag;
    const double energy_x = Dot(a, a, n);
    const float* b = y.data() + max_lag + from;
    double energy_y = Dot(b, b, n);
    for (int lag = from; lag <= to; ++lag, ++b) {
      const double energy = energy_x * energy_y;
      fn(Match{lag, energy > 1e-12 ? static_cast<float>(Dot(a, b, n) / std::sqrt(energy)) : 0.0f});
      if (lag < to) energy_y += static_cast<double>(b[n]) * b[n] - static_cast<double>(b[0]) * b[0];
    }
  }

  static float Score(const Match& m, int max_lag) {
    return std::fabs(m.correlation) -
           kDelayBias * static_cast<float>(std::abs(m.lag)) / static_cast<float>(max_lag) -
           (m.correlation < 0.0f ? kInvertBias : 0.0f);
  }

  void Analyse() {
    if (next_ < kInputs) return Prepare(next_++);
    const int input = next_ - kInputs;
    if (input >= kInputs) return Finish();
    const bool skip = result_.reference < 0 || input == result_.reference || !(heard_ >> input & 1u);
    if (skip) {
      ++next_;
    } else if (candidate_count_ == 0) {
      FindCandidates(input);
      best_ = Match{};
      best_score_ = -1.0f;
      candidate_ = 0;
      if (candidate_count_ == 0) ++next_;
    } else {
      Refine(input, candidates_[static_cast<size_t>(candidate_++)]);
      if (candidate_ < candidate_count_) return;
      candidate_count_ = 0;
      matches_[static_cast<size_t>(input)] = best_;
      ++next_;
    }
  }

  // Takes out DC and rumble, and makes the low-rate copy the first search runs on. Every
  // input gets the same filters, so none of this moves one against another.
  void Prepare(int input) {
    std::vector<float>& take = takes_[static_cast<size_t>(input)];
    matches_[static_cast<size_t>(input)] = Match{};
    Biquad rumble, lowpass[2];
    const float sr = static_cast<float>(sample_rate_);
    rumble.SetHighpass(40.0f, 0.707f, sr);
    for (Biquad& f : lowpass) f.SetLowpass(0.35f * sr / static_cast<float>(decimation_), 0.707f, sr);
    std::vector<float>& coarse = coarse_[static_cast<size_t>(input)];
    for (int i = 0; i < length_; ++i) {
      float& x = take[static_cast<size_t>(i)];
      x = rumble.Process(x);
      const float low = lowpass[1].Process(lowpass[0].Process(x));
      const size_t slot = static_cast<size_t>(i / decimation_);
      if (i % decimation_ == 0 && slot < coarse.size()) coarse[slot] = low;
    }
    const float rms = std::sqrt(Dot(take.data(), take.data(), length_) / static_cast<float>(length_));
    if (rms < kMinRms) heard_ &= ~(1u << input);
    if (heard_ >> input & 1u && result_.reference < 0) result_.reference = input;
  }

  // The peaks of the low-rate correlation worth a closer look, best first.
  void FindCandidates(int input) {
    const auto& x = coarse_[static_cast<size_t>(result_.reference)];
    const auto& y = coarse_[static_cast<size_t>(input)];
    const int reach = max_lag_ / decimation_;
    std::vector<Match> peaks;
    Match before, here;
    const auto visit = [&](const Match& after) {
      if (after.lag > -reach && std::fabs(here.correlation) >= std::fabs(before.correlation) &&
          std::fabs(here.correlation) >= std::fabs(after.correlation)) {
        peaks.push_back(here);
      }
      before = here;
      here = after;
    };
    EachLag(x, y, -reach, reach, reach, visit);
    visit(Match{reach + 1, 0.0f});
    std::sort(peaks.begin(), peaks.end(),
              [&](const Match& a, const Match& b) { return Score(a, reach) > Score(b, reach); });
    candidate_count_ = std::min(kMaxCandidates, static_cast<int>(peaks.size()));
    for (int i = 0; i < candidate_count_; ++i) {
      candidates_[static_cast<size_t>(i)] = peaks[static_cast<size_t>(i)].lag * decimation_;
      // The low rate blurs the peaks a little; anything further behind cannot win.
      if (Score(peaks[static_cast<size_t>(i)], reach) < Score(peaks[0], reach) - 0.15f) {
        candidate_count_ = i;
        break;
      }
    }
  }

  // Full-rate search around one low-rate peak.
  void Refine(int input, int centre) {
    const auto& x = takes_[static_cast<size_t>(result_.reference)];
    const auto& y = takes_[static_cast<size_t>(input)];
    Match top;
    EachLag(x, y, std::max(-max_lag_, centre - decimation_),
            std::min(max_lag_, centre + decimation_), max_lag_, [&](const Match& m) {
              if (std::fabs(m.correlation) > std::fabs(top.correlation)) top = m;
            });
    const float score = Score(top, max_lag_);
    if (score > best_score_) {
      best_score_ = score;
      best_ = top;
    }
  }

  // Turns the lags into delays: the slowest path gets none, the rest wait for it.
  void Finish() {
    phase_.store(Phase::kIdle, std::memory_order_relaxed);
    result_.state = State::kNoMatch;
    if (result_.reference < 0) return;
    matches_[static_cast<size_t>(result_.reference)] = Match{0, 1.0f};
    int earliest = 0, latest = 0, aligned = 0;
    for (int i = 0; i < kInputs; ++i) {
      const Match& m = matches_[static_cast<size_t>(i)];
      Input& out = result_.inputs[static_cast<size_t>(i)];
      out.correlation = std::fabs(m.correlation);
      const int first = std::min(earliest, m.lag);
      const int last = std::max(latest, m.lag);
      // Leave out an input that would need more delay than the knobs reach.
      if (out.correlation < kMinCorrelation || last - first > max_lag_) continue;
      earliest = first;
      latest = last;
      out.aligned = true;
      out.inverted = m.correlation < 0.0f;
      ++aligned;
    }
    if (aligned < 2) {
      result_.inputs = {};
      return;
    }
    for (int i = 0; i < kInputs; ++i) {
      Input& out = result_.inputs[static_cast<size_t>(i)];
      if (!out.aligned) continue;
      out.delay_ms = static_cast<float>(
          (latest - matches_[static_cast<size_t>(i)].lag) * 1000.0 / sample_rate_);
    }
    result_.state = State::kDone;
  }

  std::atomic<Phase> phase_{Phase::kIdle};
  double sample_rate_ = 48000.0;
  int length_ = 0;
  int max_lag_ = 0;
  int decimation_ = 1;
  // Written by the audio thread until kRecorded, by the control thread after it.
  std::array<std::vector<float>, kInputs> takes_;
  std::array<std::vector<float>, kInputs> coarse_;
  int position_ = 0;
  int waited_ = 0;
  uint32_t heard_ = 0;
  // Progress of the analysis.
  int next_ = 0;
  std::array<int, kMaxCandidates> candidates_{};
  int candidate_count_ = 0;
  int candidate_ = 0;
  Match best_;
  float best_score_ = -1.0f;
  std::array<Match, kInputs> matches_{};
  Result result_;
};

}  // namespace openaxe::dsp::internal
