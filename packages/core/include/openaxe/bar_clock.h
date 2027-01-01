#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace openaxe::core {

// Where the bar is (issue #718). One per audio stream, owned by its Metronome, which
// moves it on after each buffer. The metronome or a plugin's host drives it; while
// neither does, the Looper can start it and hold it, so that a metronome turned on
// later joins the loop instead of starting anywhere.
//
// Audio thread only. Frames are counted from the start of the current buffer. A bar
// line falls on the first frame at or after its exact time, as the clicks do.
class BarClock {
 public:
  // ── What the Looper uses, while a buffer is processed ──
  // The metronome or the host drives it: do not move it, follow it.
  bool External() const { return external_; }
  bool Host() const { return host_playing_; }
  double BeatFrames() const { return beat_frames_; }
  // The tempo, known whether or not anything drives the clock.
  double QuarterFrames() const { return beat_frames_ * unit_ / 4.0; }
  double BarFrames() const { return beat_frames_ * beats_; }
  int Beats() const { return beats_; }
  int BeatUnit() const { return unit_; }
  // The first bar line at or after `frame`. Counts back too: lines before it are
  // whole bars apart.
  int64_t BarLine(int64_t frame) const {
    const double bar = BarFrames();
    const double next = NextBar();
    // Frame() rounds up, so the exact time may be up to a frame before `frame`.
    const double k = std::floor((static_cast<double>(frame) - 1.0 - next) / bar);
    int64_t line = Frame(next + k * bar);
    for (int n = 1; line < frame; ++n) line = Frame(next + (k + n) * bar);
    return line;
  }
  // Start it with a bar line at `frame`.
  void StartAt(int frame) {
    until_ = frame;
    next_ = 0;
    running_ = held_ = true;
  }
  // Keep it running through this buffer and into the next.
  void Hold() { held_ = true; }
  // Make beats from frame `from` up to `to` audible, metronome or not.
  void Count(int from, int to) {
    count_from_ = from;
    count_to_ = to;
  }
  // The loop starts over at `frame`. Its length is a whole number of frames, which a
  // bar need not be: what is left over is taken out here, before it adds up.
  void SnapBar(int64_t frame) {
    const double bar = BarFrames();
    double off = static_cast<double>(frame) - NextBar();
    off -= bar * std::round(off / bar);
    if (std::fabs(off) <= kSnapFrames) until_ += off;
  }

  // ── What the Metronome uses ──
  void Reset(double sample_rate) {
    sample_rate_ = sample_rate;
    until_ = 0.0;
    next_ = 0;
    running_ = external_ = held_ = was_held_ = host_playing_ = driven_ = false;
    count_from_ = count_to_ = 0;
  }
  // A new tempo keeps the place in the beat.
  void SetMeter(double bpm, int beats, int unit) {
    const double frames = 60.0 / std::clamp(bpm, 10.0, 1000.0) * 4.0 / unit * sample_rate_;
    if (frames != beat_frames_) until_ *= frames / beat_frames_;
    beat_frames_ = frames;
    beats_ = beats;
    unit_ = unit;
    next_ %= beats;
  }
  // The host's transport at the start of this buffer, `quarters` into the bar.
  void SetHost(bool playing, double quarters) {
    host_playing_ = playing;
    external_ = playing || driven_;
    running_ = external_ || was_held_;
    if (!playing) return;
    const double bar = BarFrames();
    double into = quarters * unit_ / 4.0 * beat_frames_;
    into -= bar * std::floor(into / bar);
    // Hosts round: move only when it is really somewhere else, or a bar line at the
    // edge of a buffer could be passed twice or not at all.
    double off = (bar - into) - NextBar();
    off -= bar * std::round(off / bar);
    if (std::fabs(off) <= 0.5) return;
    const double beat = std::ceil(into / beat_frames_ - 1e-6);
    until_ = std::max(0.0, beat * beat_frames_ - into);
    next_ = static_cast<int>(beat) % beats_;
  }
  bool Running() const { return running_; }
  bool Counts(int frame) const { return frame >= count_from_ && frame < count_to_; }
  // Moves on by a frame. 0: nothing starts on it, 1: a beat, 2: a bar.
  int Tick() {
    int starts = 0;
    if (until_ <= kSlack) {
      starts = next_ == 0 ? 2 : 1;
      next_ = (next_ + 1) % beats_;
      until_ += beat_frames_;
    }
    until_ -= 1.0;
    return starts;
  }
  void EndBuffer(bool driven) {
    driven_ = driven;
    external_ = driven || host_playing_;
    running_ = external_ || held_;
    was_held_ = held_;
    held_ = false;
    count_from_ = count_to_ = 0;
  }

 private:
  // Frames; more than what rounding adds up to, less than anybody hears.
  static constexpr double kSlack = 0.01;
  static constexpr double kSnapFrames = 2.0;

  static int64_t Frame(double at) { return static_cast<int64_t>(std::ceil(at - kSlack)); }
  double NextBar() const { return until_ + ((beats_ - next_) % beats_) * beat_frames_; }

  double sample_rate_ = 48000.0;
  double beat_frames_ = 24000.0;
  int beats_ = 4;
  int unit_ = 4;
  double until_ = 0.0;  // frames to the next beat...
  int next_ = 0;        // ...and which beat of the bar that is
  bool running_ = false;
  bool external_ = false;
  bool host_playing_ = false;
  bool driven_ = false;  // by the metronome, in the last buffer
  bool held_ = false;
  bool was_held_ = false;
  int count_from_ = 0;
  int count_to_ = 0;
};

}  // namespace openaxe::core
