#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

#include "Core/Interpolation.h"
#include "Core/SimdOps.h"

namespace openaxe::dsp::internal {

// The grain engine of GranularDelay: one stereo buffer, and up to kMaxGrains
// short windowed reads of it at a time. The caller writes one sample after each
// read, so it can put the grains' own output back in and every repeat is shifted
// again.
//
// Everything about a grain is decided when it starts. Moving a control changes
// the next grain and lets the playing ones finish, which is why nothing clicks.
class GrainCloud {
 public:
  struct Settings {
    double distance = 0.0;  // how far back a grain starts, in samples
    double length = 0.0;    // of a grain, in samples
    double overlap = 2.0;   // grains playing at once, on average
    double rate = 1.0;      // read speed: 2 is an octave up
    float jitter = 0.0f;    // 0-1, scatter of the start around `distance`
    float spread = 0.0f;    // 0-1, panning
    bool freeze = false;
  };

  struct Frame {
    float l = 0.0f, r = 0.0f;            // panned, to listen to
    float loop_l = 0.0f, loop_r = 0.0f;  // not panned, to feed back
  };

  // Allocates. `max_distance_s` is the largest Settings::distance, before jitter.
  void Prepare(double sample_rate, double max_distance_s, double max_length_s) {
    sr_ = sample_rate;
    decimation_ = std::max(1, static_cast<int>(std::lround(sr_ / kSearchRate)));
    // Jitter doubles the distance, and a grain an octave down ends half its
    // length further back than it started.
    const double longest = 2.0 * max_distance_s + 2.0 * max_length_s + 0.1;
    size_t size = 1;
    while (static_cast<double>(size) < longest * sr_) size <<= 1;
    mask_ = static_cast<int64_t>(size) - 1;
    for (auto& ring : ring_) ring.assign(size, 0.0f);
    size_t coarse = 1;
    while (coarse < size / static_cast<size_t>(decimation_) + 1) coarse <<= 1;
    coarse_mask_ = static_cast<int64_t>(coarse) - 1;
    coarse_.assign(coarse, 0.0f);

    const auto scratch = static_cast<size_t>(Seconds(2.0 * kSearchSeconds + kMatchSeconds)) + 64;
    compare_.assign(scratch, 0.0f);
    search_.assign(scratch, 0.0f);

    edge_ = Seconds(kEdgeSeconds);
    settle_ = Seconds(2.0 * max_length_s) + edge_;
    follow_ = static_cast<float>(1.0 - std::exp(-1.0 / (kFollowSeconds * sr_)));
    // Well into the buffer, so that no position is ever negative.
    write_ = mask_ + 1;
    coarse_sum_ = 0.0f;
    for (auto& g : grains_) g.active = false;
    newest_ = -1;
    due_ = 1.0;
    due_at_ = 1.0;
    wanted_ = got_ = 0.0f;
    rng_ = 0x9E3779B9u;
    heard_ = 0;
    holding_ = false;
    hold_end_ = 0;
    record_ = 1.0f;
    scan_ = 0.0;
  }

  // One sample of the cloud. Call Write() after it.
  Frame Read(const Settings& s) {
    UpdateHold(s);
    due_ += std::min(s.overlap, kMaxOverlap) / std::max(Length(s), 1.0);
    if (due_ >= due_at_) {
      due_ = 0.0;
      due_at_ = 1.0 + 0.5 * static_cast<double>(s.jitter) * Random();
      Start(s);
    }

    float raw_l = 0.0f, raw_r = 0.0f;
    Frame out;
    float weight = 0.0f, weight_sq = 0.0f, power = 0.0f;
    for (int i = 0; i < high_; ++i) {
      Grain& g = grains_[static_cast<size_t>(i)];
      if (!g.active) continue;
      float l, r;
      ReadGrain(g, l, r);
      const float w = g.Window();
      weight += w;
      weight_sq += w * w;
      power += w * (l * l + r * r);
      raw_l += w * l;
      raw_r += w * r;
      out.l += w * l * g.pan_l;
      out.r += w * r * g.pan_r;
      g.pos += g.rate;
      if (++g.age >= g.length) g.active = false;
    }
    while (high_ > 0 && !grains_[static_cast<size_t>(high_ - 1)].active) --high_;

    // Keep the cloud as loud as the sound in it. Dividing by the windows is
    // exact while the grains agree with each other. Where they do not, they
    // partly cancel, and by how much depends on the music: so measure it.
    const float sum = AtLeastOne(weight);
    const float shape = std::min(1.0f, weight);
    const float level_sq = (raw_l * raw_l + raw_r * raw_r) / (sum * sum);
    const float wanted = weight > 0.0f ? shape * shape * power / weight : 0.0f;
    got_ += follow_ * (level_sq - got_);
    wanted_ += follow_ * (wanted - wanted_);
    const float most = kMostGain * sum / std::max(1.0f, std::sqrt(weight_sq));
    const float gain =
        std::clamp(std::sqrt((wanted_ + kFloor) / (got_ + kFloor)), 1.0f, most) / sum;
    out.l *= gain;
    out.r *= gain;
    out.loop_l = raw_l * gain;
    out.loop_r = raw_r * gain;
    return out;
  }

  // While the cloud is held this records a fade to silence, for the grains that
  // were reading near the end, and then nothing.
  void Write(float l, float r) {
    if (heard_ > 0 || std::fabs(l) + std::fabs(r) > kHeard) heard_ = std::min(heard_ + 1, mask_);
    const float step = 1.0f / static_cast<float>(edge_);
    record_ = holding_ ? std::max(0.0f, record_ - step) : std::min(1.0f, record_ + step);
    if (holding_ && write_ - hold_end_ > settle_) return;
    const auto at = static_cast<size_t>(write_ & mask_);
    ring_[0][at] = l * record_;
    ring_[1][at] = r * record_;
    coarse_sum_ += ring_[0][at] + ring_[1][at];
    if ((write_ + 1) % decimation_ == 0) {
      coarse_[static_cast<size_t>((write_ / decimation_) & coarse_mask_)] = coarse_sum_;
      coarse_sum_ = 0.0f;
    }
    ++write_;
  }

 private:
  static constexpr int kMaxGrains = 24;
  // A cloud sounds no thicker with more at once, and every one costs the same.
  static constexpr double kMaxOverlap = 12.0;
  static constexpr double kSearchRate = 12000.0;
  // How far a grain may move to line up with the one before, either way: over
  // half a period of the lowest note this covers (62 Hz).
  static constexpr double kSearchSeconds = 0.008;
  static constexpr double kMatchSeconds = 0.016;  // how much of them is compared
  static constexpr double kMinMatchSeconds = 0.003;
  static constexpr double kEdgeSeconds = 0.010;    // recording fade around a hold
  static constexpr double kFollowSeconds = 0.030;  // of the level match
  static constexpr double kMinFadeSeconds = 0.003;
  static constexpr double kMinGrainSeconds = 0.005;
  // A hold scans back and forth over this much sound, so that it does not buzz
  // at the grain rate. It follows the distance, between these.
  static constexpr double kMinHoldSeconds = 0.100;
  static constexpr double kMaxHoldSeconds = 0.600;
  static constexpr double kScanSpeed = 0.3;  // of real time
  static constexpr double kHoldScatterSeconds = 0.010;
  static constexpr float kMostGain = 1.5f;  // over what unrelated grains need
  static constexpr float kFloor = 1e-12f;
  static constexpr float kHeard = 1e-4f;  // -80 dBFS

  struct Grain {
    bool active = false;
    double pos = 0.0;  // sample number, counted from the start of the stream
    double rate = 1.0;
    int step = -1;  // StretchedSincReader's, above a rate of 1
    bool whole = false;  // rate 1 at whole samples: no interpolation
    int age = 0, length = 0;
    float inv_fade = 1.0f;
    float pan_l = 1.0f, pan_r = 1.0f;

    // Flat with smoothstep ends. Ends that overlap add up to exactly 1.
    float Window() const {
      const float x = static_cast<float>(std::min(age, length - age)) * inv_fade;
      return x >= 1.0f ? 1.0f : x * x * (3.0f - 2.0f * x);
    }
  };

  // max(1, x) with its corner rounded: the corner itself can be heard.
  static float AtLeastOne(float x) {
    constexpr float kKnee = 0.15f;
    const float over = x - 1.0f + kKnee;
    if (over <= 0.0f) return 1.0f;
    return over >= 2.0f * kKnee ? x : 1.0f + over * over / (4.0f * kKnee);
  }

  int64_t Seconds(double s) const { return static_cast<int64_t>(std::lround(s * sr_)); }

  double Random() {  // [-1, 1)
    rng_ = rng_ * 1664525u + 1013904223u;
    return static_cast<double>(rng_ >> 8) / 8388608.0 - 1.0;
  }

  // Samples a reader needs past its position.
  double Margin(double rate) const {
    if (rate == 1.0) return 1.0;
    if (rate < 1.0) return dspark::SincInterpolator<float>::kAfter + 2.0;
    return fast_.reach(dspark::StretchedSincReader<float>::stepFor(rate)) + 2.0;
  }

  // A fast grain catches up with the newest sample, so a short distance leaves
  // room for a short grain only. The distance is what the player set, so it is
  // the grain that gives way. Held sound does not move: any length fits.
  double Length(const Settings& s) const {
    if (s.rate <= 1.0 || holding_) return s.length;
    const double room = (s.distance - Margin(s.rate)) / (s.rate - 1.0);
    return std::clamp(room, std::min(kMinGrainSeconds * sr_, s.length), s.length);
  }

  double HoldSpan(const Settings& s) const {
    return std::clamp(s.distance, kMinHoldSeconds * sr_, kMaxHoldSeconds * sr_);
  }
  double HoldLead(const Settings& s) const {
    return s.length * s.rate + Margin(s.rate) + static_cast<double>(edge_);
  }

  void UpdateHold(const Settings& s) {
    if (!s.freeze) {
      // What was held is over: a new hold needs new sound.
      if (holding_) heard_ = 0;
      holding_ = false;
      return;
    }
    if (!holding_) {
      // Nothing to hold yet, as in a preset saved frozen: record first.
      if (static_cast<double>(heard_) < HoldSpan(s) + HoldLead(s)) return;
      holding_ = true;
      hold_end_ = write_;
      scan_ = 0.0;
    }
    scan_ += kScanSpeed / (2.0 * HoldSpan(s));
    if (scan_ >= 1.0) scan_ -= 1.0;
  }

  void Start(const Settings& s) {
    int slot = 0;
    while (slot < kMaxGrains && grains_[static_cast<size_t>(slot)].active) ++slot;
    if (slot == kMaxGrains) return;
    Grain& g = grains_[static_cast<size_t>(slot)];

    const double length = std::max(Length(s), 2.0);
    double target, latest;  // where it would start, and the last place it can
    if (holding_) {
      const double span = HoldSpan(s);
      const double scatter =
          std::max(kHoldScatterSeconds * sr_, 0.5 * static_cast<double>(s.jitter) * span);
      const double back = span * (1.0 - std::fabs(2.0 * scan_ - 1.0)) + scatter * Random();
      latest = static_cast<double>(hold_end_) - HoldLead(s);
      target = latest - std::clamp(back, 0.0, span);
    } else {
      const double lead = std::max(0.0, length * (s.rate - 1.0)) + Margin(s.rate);
      latest = static_cast<double>(write_) - lead;
      const double scatter =
          s.jitter > 0.0f ? static_cast<double>(s.jitter) * Random() : 0.0;
      target = std::min(static_cast<double>(write_) - s.distance * (1.0 + scatter), latest);
    }

    double start = std::floor(target + 0.5);
    if (newest_ >= 0 && grains_[static_cast<size_t>(newest_)].active) {
      const double reach = kSearchSeconds * sr_ * (1.0 - static_cast<double>(s.jitter));
      start = LineUp(start, latest, reach, grains_[static_cast<size_t>(newest_)].pos);
    }

    g.active = true;
    g.pos = start;
    g.rate = s.rate;
    g.step = s.rate > 1.0 ? dspark::StretchedSincReader<float>::stepFor(s.rate) : -1;
    g.whole = s.rate == 1.0 && start == std::floor(start);
    g.age = 0;
    g.length = static_cast<int>(length);
    // Neighbours' fades meet: over the whole grain from two at a time up, and
    // over what they share below that.
    const double shared = 1.0 - 1.0 / std::max(s.overlap, 1.0);
    const double fade = std::max(length * std::clamp(shared, 0.1, 0.5), kMinFadeSeconds * sr_);
    g.inv_fade = static_cast<float>(1.0 / std::min(fade, 0.5 * length));
    const double pan = 0.25 * 3.14159265358979323846 * (1.0 + static_cast<double>(s.spread) * Random());
    g.pan_l = static_cast<float>(1.41421356237309505 * std::cos(pan));
    g.pan_r = static_cast<float>(1.41421356237309505 * std::sin(pan));
    newest_ = slot;
    high_ = std::max(high_, slot + 1);
  }

  // Overlapping grains that start at unrelated points of a note's waveform cancel
  // and pull it out of tune. So start where the sound best continues the newest
  // grain's, at most `reach` from `target` (WSOLA). Both are read at the same
  // speed, so what is compared is the recording itself.
  double LineUp(double target, double latest, double reach, double playing) {
    const auto centre = static_cast<int64_t>(target);
    const auto ref = static_cast<int64_t>(std::floor(playing));
    const double frac = playing - static_cast<double>(ref);
    const int64_t lo = centre - static_cast<int64_t>(reach);
    const int64_t hi = std::min(centre + static_cast<int64_t>(reach),
                                static_cast<int64_t>(std::floor(latest - frac)));
    if (hi < lo) return target;
    // Already there, as every grain is at the recorded pitch.
    if (ref == centre && ref <= hi) return playing;
    const int64_t match = std::min(Seconds(kMatchSeconds), write_ - 1 - std::max(hi, ref));
    if (match < Seconds(kMinMatchSeconds)) return target;

    // Coarse first, then sample by sample around the best place.
    const int d = decimation_;
    const int count = static_cast<int>(match / d) - 1;
    const int places = static_cast<int>(hi / d - lo / d) + 1;
    Copy(coarse_, coarse_mask_, ref / d, count, compare_);
    Copy(coarse_, coarse_mask_, lo / d, count + places, search_);
    const float ref_energy = dspark::simd::dotProductT(compare_.data(), compare_.data(), count);
    if (ref_energy < 1e-9f) return target;
    float best_score = 0.0f;
    int64_t best = centre;
    for (int k = 0; k < places; ++k) {
      const float* x = search_.data() + k;
      const float energy = dspark::simd::dotProductT(x, x, count) + 1e-9f;
      const float alike = dspark::simd::dotProductT(x, compare_.data(), count) / std::sqrt(energy * ref_energy);
      const int64_t place = (lo / d + k) * d + ref % d;
      // A note repeats, so several places are as good: prefer the nearest.
      const double away = std::fabs(static_cast<double>(place - centre)) / std::max(reach, 1.0);
      const float score = alike * static_cast<float>(1.0 - 0.1 * away);
      if (score > best_score) {
        best_score = score;
        best = place;
      }
    }
    if (best_score <= 0.0f) return target;

    const int64_t from = std::clamp(best - d, lo, hi);
    const int near = static_cast<int>(std::clamp(best + d, lo, hi) - from) + 1;
    const int size = static_cast<int>(match);
    CopySum(ref, size, compare_);
    CopySum(from, size + near, search_);
    float fine_score = -1e30f;
    int64_t fine = from;
    for (int k = 0; k < near; ++k) {
      const float* x = search_.data() + k;
      const float energy = dspark::simd::dotProductT(x, x, size) + 1e-12f;
      const float score = dspark::simd::dotProductT(x, compare_.data(), size) / std::sqrt(energy);
      if (score > fine_score) {
        fine_score = score;
        fine = from + k;
      }
    }
    return static_cast<double>(fine) + frac;
  }

  static void Copy(const std::vector<float>& ring, int64_t mask, int64_t from, int count,
                   std::vector<float>& to) {
    for (int i = 0; i < count; ++i) to[static_cast<size_t>(i)] = ring[static_cast<size_t>((from + i) & mask)];
  }
  void CopySum(int64_t from, int count, std::vector<float>& to) const {
    for (int i = 0; i < count; ++i) {
      const auto at = static_cast<size_t>((from + i) & mask_);
      to[static_cast<size_t>(i)] = ring_[0][at] + ring_[1][at];
    }
  }

  void ReadGrain(const Grain& g, float& l, float& r) const {
    const auto i = static_cast<int64_t>(g.pos);
    if (g.whole) {
      const auto at = static_cast<size_t>(i & mask_);
      l = ring_[0][at];
      r = ring_[1][at];
      return;
    }
    const double frac = g.pos - static_cast<double>(i);
    if (g.step < 0) {
      l = slow_.readRing(ring_[0].data(), mask_, i, frac);
      r = slow_.readRing(ring_[1].data(), mask_, i, frac);
    } else {
      l = fast_.readRing(ring_[0].data(), mask_, i, frac, g.step);
      r = fast_.readRing(ring_[1].data(), mask_, i, frac, g.step);
    }
  }

  dspark::SincInterpolator<float> slow_;     // rates up to 1
  dspark::StretchedSincReader<float> fast_;  // above: nothing folds back

  double sr_ = 48000.0;
  std::array<std::vector<float>, 2> ring_;
  int64_t mask_ = 0;
  int64_t write_ = 0;  // number of the next sample to record
  // Both channels summed, at about kSearchRate, to search in.
  std::vector<float> coarse_;
  int64_t coarse_mask_ = 0;
  int decimation_ = 4;
  float coarse_sum_ = 0.0f;
  std::vector<float> compare_, search_;  // LineUp's scratch

  std::array<Grain, kMaxGrains> grains_;
  int high_ = 0;     // one past the last grain playing
  int newest_ = -1;
  double due_ = 1.0, due_at_ = 1.0;  // a grain starts when the first reaches the second
  float wanted_ = 0.0f, got_ = 0.0f, follow_ = 0.0f;
  uint32_t rng_ = 0;

  int64_t edge_ = 0, settle_ = 0;
  int64_t heard_ = 0;  // samples recorded since the first sound
  bool holding_ = false;
  int64_t hold_end_ = 0;
  float record_ = 1.0f;
  double scan_ = 0.0;
};

}  // namespace openaxe::dsp::internal
