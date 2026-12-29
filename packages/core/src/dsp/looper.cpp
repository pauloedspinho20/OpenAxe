#include "openaxe/dsp/looper.h"

#include <algorithm>
#include <cmath>
#include <new>

namespace openaxe::dsp {

namespace {

constexpr int kLevelParam = 0;
constexpr int kSyncParam = 1;
constexpr int kCountInParam = 2;
constexpr int kParamCount = 3;

const Looper::ParamInfo kParamInfo[kParamCount] = {
#include "generated/looper_params.inc"
};

}  // namespace

Looper::Looper() {
  // Half speed needs the value midway between two frames: a windowed sinc.
  constexpr double kPi = 3.14159265358979323846;
  double sum = 0.0;
  std::array<double, kHalfTaps> taps{};
  for (int k = 0; k < kHalfTaps; ++k) {
    const double x = k + 0.5;
    const double window = 0.42 + 0.5 * std::cos(kPi * x / kHalfTaps) + 0.08 * std::cos(2.0 * kPi * x / kHalfTaps);
    taps[static_cast<size_t>(k)] = std::sin(kPi * x) / (kPi * x) * window;
    sum += 2.0 * taps[static_cast<size_t>(k)];
  }
  for (size_t k = 0; k < taps.size(); ++k) half_taps_[k] = static_cast<float>(taps[k] / sum);
}

// ── Memory ──────────────────────────────────────────────────────────────

void Looper::Reset(double sample_rate) {
  if (sample_rate == sample_rate_ && capacity_ > 0) {
    SettleForReset();
    return;
  }
  // Take the loop out before its memory goes.
  Buffer kept;
  int64_t kept_length = 0;
  const bool kept_half = half_, kept_reverse = reverse_, kept_stereo = loop_stereo_;
  const int kept_take = Content();
  int64_t frames = std::llround(kMaxSeconds * sample_rate);
#ifdef __EMSCRIPTEN__
  // A page never gets its memory back, so a fast interface shortens the loop instead.
  frames = std::min<int64_t>(frames, std::llround(kMaxSeconds * 48000.0));
#endif
  if (capacity_ > 0 && sample_rate > 0.0) {
    SettleForReset();
    if (state_ == LooperState::kStopped) {
      kept_length = std::min<int64_t>(
          frames, std::llround(static_cast<double>(length_) * sample_rate / sample_rate_));
      kept = Resampled(kept_length);
    }
  }
  sample_rate_ = sample_rate;
  fade_ = std::max(1, static_cast<int>(std::lround(kFadeSeconds * sample_rate)));
  min_length_ = std::max<int64_t>(2 * fade_, std::llround(kMinSeconds * sample_rate));
  state_ = LooperState::kEmpty;
  length_ = recorded_ = layer_length_ = 0;
  cleared_ = undone_ = layering_ = half_ = reverse_ = false;
  layer_faded_ = 0;
  seam_ = -1;
  capacity_ = 0;
  reading_ = Reading::kNone;
  loading_ = 0;
  bar_frames_ = 0.0;
  SettleForReset();

  for (Buffer& buffer : buffers_) buffer.reset();
  // Left as it comes: nothing is read before it was written, and on the web
  // clearing it would hold up the audio.
  const size_t bytes = static_cast<size_t>(frames) * sizeof(Frame);
  for (Buffer& buffer : buffers_) buffer.reset(static_cast<Frame*>(std::malloc(bytes)));
  if (!buffers_[0] || !buffers_[1]) {
    for (Buffer& buffer : buffers_) buffer.reset();
    return;
  }
#ifndef __EMSCRIPTEN__
  // Take the memory from the system now rather than on the audio thread.
  for (Buffer& buffer : buffers_) {
    volatile char* const raw = reinterpret_cast<volatile char*>(buffer.get());
    for (size_t i = 0; i < bytes; i += 4096) raw[i] = 0;
  }
#endif
  pages_.assign(static_cast<size_t>((frames + kPageFrames - 1) >> kPageBits), 0);
  capacity_ = frames;
  if (kept && kept_length >= min_length_) {
    std::copy(kept.get(), kept.get() + kept_length, buffers_[0].get());
    length_ = kept_length;
    half_ = kept_half;
    reverse_ = kept_reverse;
    loop_stereo_ = kept_stereo;
    with_layer_ = kept_take;
    state_ = LooperState::kStopped;
  }
}

// The loop as it plays, stretched to `frames` at the new sample rate.
Looper::Buffer Looper::Resampled(int64_t frames) {
  const auto take = [](int64_t count) {
    return Buffer(static_cast<Frame*>(std::malloc(static_cast<size_t>(count) * sizeof(Frame))));
  };
  if (frames <= 0) return nullptr;
  Buffer out = take(frames);
  Buffer in = take(length_);
  if (!out || !in) return nullptr;
  for (int64_t i = 0; i < length_; ++i) in[static_cast<size_t>(i)] = ReadFrame(i, undone_);
  ResampleLoop(&in[0].l, length_, frames, 0, &out[0].l, frames);
  return out;
}

void ResampleLoop(const float* in, int64_t in_frames, int64_t out_frames, int64_t from, float* out, int64_t count) {
  if (!in || !out || in_frames <= 0 || out_frames <= 0 || from < 0 || count <= 0) return;
  constexpr double kPi = 3.14159265358979323846;
  constexpr int kPhases = 512;
  constexpr double kZeros = 16.0;
  constexpr int kMaxSide = 4096;
  const double step = static_cast<double>(in_frames) / static_cast<double>(out_frames);
  const double cutoff = std::min(1.0, 1.0 / step);
  const double raw_side = std::ceil(kZeros / cutoff);
  const int side = (!std::isfinite(raw_side) || raw_side > kMaxSide) ? kMaxSide : std::max(1, static_cast<int>(raw_side));
  // kernel[phase][k] weighs the frame k - side + 1 away from the one before the read point.
  const size_t taps = static_cast<size_t>(2 * side);
  std::vector<float> kernel(taps * (kPhases + 1));
  for (int phase = 0; phase <= kPhases; ++phase) {
    float* row = &kernel[taps * static_cast<size_t>(phase)];
    double sum = 0.0;
    std::vector<double> exact(taps);
    for (size_t k = 0; k < taps; ++k) {
      const double x = (static_cast<double>(k) - side + 1 - static_cast<double>(phase) / kPhases) * cutoff;
      const double edge = std::min(1.0, std::fabs(x) / kZeros);
      const double window = 0.42 + 0.5 * std::cos(kPi * edge) + 0.08 * std::cos(2.0 * kPi * edge);
      exact[k] = (std::fabs(x) < 1e-9 ? 1.0 : std::sin(kPi * x) / (kPi * x)) * window;
      sum += exact[k];
    }
    for (size_t k = 0; k < taps; ++k) row[k] = static_cast<float>(exact[k] / sum);
  }
  for (int64_t i = 0; i < count; ++i) {
    const double at = static_cast<double>(from + i) * step;
    const double floored = std::floor(at);
    const int64_t before = static_cast<int64_t>(floored);
    const double phase = std::clamp((at - floored) * kPhases, 0.0, static_cast<double>(kPhases - 1e-6));
    const size_t row = std::min(static_cast<size_t>(phase), static_cast<size_t>(kPhases - 1));
    const float between = static_cast<float>(phase - static_cast<double>(row));
    const float* a = &kernel[taps * row];
    const float* b = a + taps;
    int64_t p = (before - side + 1) % in_frames;
    if (p < 0) p += in_frames;
    float left = 0.0f;
    float right = 0.0f;
    for (size_t k = 0; k < taps; ++k) {
      const float w = a[k] + between * (b[k] - a[k]);
      left += w * in[2 * p];
      right += w * in[2 * p + 1];
      if (++p == in_frames) p = 0;
    }
    out[2 * i] = left;
    out[2 * i + 1] = right;
  }
}

// The audio was interrupted: stop, and leave no edge where it was cut.
void Looper::SettleForReset() {
  for (Voice& voice : voices_) voice.active = false;
  voice_ = -1;
  incoming_count_ = queue_count_ = 0;
  cycle_down_ = cycle_recent_ = false;
  first_press_ = FirstPress::kNone;
  unmuted_ = muted_ ? 0 : fade_;
  Disarm();
  closing_ = false;
  if (state_ == LooperState::kRecording) {
    loop_bars_ = 0;  // cut anywhere
    if (recorded_ >= min_length_) {
      length_ = recorded_;
      seam_ = 0;
      state_ = LooperState::kStopped;
      for (int i = 0; i < fade_; ++i) {
        Frame& f = Current(length_ - 1 - i);
        f.l *= Smooth(i);
        f.r *= Smooth(i);
      }
    } else {
      length_ = 0;
      state_ = LooperState::kEmpty;
    }
  }
  while (seam_ >= 0) {
    Frame& f = Current(seam_);
    const float w = Smooth(static_cast<int>(seam_));
    f.l *= w;
    f.r *= w;
    if (++seam_ >= fade_) seam_ = -1;
  }
  if (layer_faded_ > 0) {
    for (int i = 0; i < std::min<int64_t>(fade_, layer_length_); ++i) {
      const int64_t p = (layer_at_ - 1 - i + length_) % length_;
      Frame& f = Current(p);
      const Frame& before = Previous(p);
      f.l = before.l + (f.l - before.l) * Smooth(i);
      f.r = before.r + (f.r - before.r) * Smooth(i);
    }
  }
  layering_ = false;
  layer_faded_ = 0;
  if (state_ == LooperState::kPlaying || state_ == LooperState::kOverdubbing) state_ = LooperState::kStopped;
}

// ── Reading ─────────────────────────────────────────────────────────────

// An S-shaped fade: 0 at step 0, 1 at step fade_, and mirrored, so that the two
// halves of a crossfade always add up to 1.
float Looper::Smooth(int step) const {
  const float t = static_cast<float>(step) / static_cast<float>(fade_);
  return t * t * (3.0f - 2.0f * t);
}

bool Looper::InLayer(int64_t p) const {
  int64_t from = p - layer_start_;
  if (from < 0) from += length_;
  return from < layer_length_;
}

Looper::Frame Looper::ReadFrame(int64_t p, bool undone) {
  return undone && InLayer(p) ? Previous(p) : Current(p);
}

Looper::Frame Looper::ReadVoice(const Voice& voice) {
  const int64_t p = voice.at >> 1;
  if ((voice.at & 1) == 0) return ReadFrame(p, voice.undone);
  Frame out{0.0f, 0.0f};
  for (int k = 0; k < kHalfTaps; ++k) {
    int64_t before = p - k;
    if (before < 0) before += length_;
    int64_t after = p + 1 + k;
    if (after >= length_) after -= length_;
    const Frame a = ReadFrame(before, voice.undone);
    const Frame b = ReadFrame(after, voice.undone);
    out.l += half_taps_[static_cast<size_t>(k)] * (a.l + b.l);
    out.r += half_taps_[static_cast<size_t>(k)] * (a.r + b.r);
  }
  return out;
}

bool Looper::AnyVoice() const {
  return std::any_of(voices_.begin(), voices_.end(), [](const Voice& v) { return v.active; });
}

// ── Commands ────────────────────────────────────────────────────────────

void Looper::Command(int offset, LooperCommand command) {
  if (incoming_count_ == kQueue) return;
  int at = incoming_count_++;
  for (; at > 0 && incoming_[static_cast<size_t>(at - 1)].offset > offset; --at) {
    incoming_[static_cast<size_t>(at)] = incoming_[static_cast<size_t>(at - 1)];
  }
  incoming_[static_cast<size_t>(at)] = {offset, command};
}

void Looper::RunQueue() {
  int done = 0;
  while (done < queue_count_ && Ready(queue_[static_cast<size_t>(done)])) {
    Apply(queue_[static_cast<size_t>(done++)]);
  }
  if (done == 0) return;
  std::copy(queue_.begin() + done, queue_.begin() + queue_count_, queue_.begin());
  queue_count_ -= done;
}

// Whether a command can act now. The few that would write over audio still fading
// out wait for it, 10 ms at most; closing a loop waits for its shortest length.
bool Looper::Ready(LooperCommand command) const {
  const bool too_short = state_ == LooperState::kRecording && recorded_ < min_length_;
  switch (command) {
    case LooperCommand::kRecord:
      if (state_ == LooperState::kEmpty) return !AnyVoice() && layer_faded_ == 0 && seam_ < 0;
      return !too_short;
    case LooperCommand::kPlay:
    case LooperCommand::kStop: return !too_short;
    case LooperCommand::kOverdub:
      if (half_ || reverse_ || state_ == LooperState::kEmpty || state_ == LooperState::kOverdubbing) return true;
      return state_ == LooperState::kRecording ? !too_short : ReadyForLayer();
    case LooperCommand::kCyclePress: {
      if (IsDoublePress()) return true;
      bool acts = false;
      const LooperCommand action = CycleAction(acts);
      return !acts || Ready(action);
    }
    default: return true;
  }
}

// The last layer has to be finished, and no head may still be playing the other
// side of an undo, before a new layer takes the undo buffer.
bool Looper::ReadyForLayer() const {
  if (layer_faded_ > 0) return false;
  return std::none_of(voices_.begin(), voices_.end(),
                      [this](const Voice& v) { return v.active && v.undone != undone_; });
}

void Looper::Apply(LooperCommand command) {
  if (capacity_ == 0) return;
  if (loading_ > 0) {
    if (command == LooperCommand::kClear) loading_ = 0;
    return;
  }
  using S = LooperState;
  if (armed_ && (command == LooperCommand::kStop || command == LooperCommand::kUndo ||
                 (command == LooperCommand::kOverdub && state_ == S::kPlaying))) {
    Disarm();
    // Where nothing plays yet, that was all there was to stop.
    if (state_ == S::kEmpty || state_ == S::kStopped) return;
  }
  switch (command) {
    case LooperCommand::kRecord:
      if (state_ == S::kRecording) {
        Close(command);
      } else if (state_ == S::kEmpty && !armed_) {
        Record();
      }
      break;
    case LooperCommand::kPlay:
      if (state_ == S::kEmpty) break;
      if (state_ == S::kRecording) {
        Close(command);
      } else if (state_ == S::kOverdubbing) {
        EndLayer();
      } else {
        PlayFromTop(command);
      }
      break;
    case LooperCommand::kOverdub:
      if (state_ == S::kEmpty) break;
      if (state_ == S::kOverdubbing) {
        EndLayer();
        break;
      }
      if (half_ || reverse_) break;
      if (state_ == S::kRecording) {
        Close(command);
      } else if (state_ == S::kStopped) {
        PlayFromTop(command);
      } else {
        StartLayer();
      }
      break;
    case LooperCommand::kStop:
      if (state_ == S::kEmpty || state_ == S::kStopped) break;
      if (state_ == S::kRecording) {
        Close(command);
        break;
      }
      if (state_ == S::kOverdubbing) EndLayer();
      StopVoices();
      state_ = S::kStopped;
      break;
    case LooperCommand::kUndo:
      if (state_ == S::kEmpty) {
        if (cleared_) state_ = S::kStopped;
        cleared_ = false;
      } else if (state_ == S::kRecording) {
        ClearLoop();
      } else {
        if (state_ == S::kOverdubbing) EndLayer();
        ToggleUndo();
      }
      break;
    case LooperCommand::kClear: ClearLoop(); break;
    case LooperCommand::kHalfSpeed:
    case LooperCommand::kReverse:
      if (state_ == S::kEmpty || state_ == S::kRecording) break;
      if (state_ == S::kOverdubbing) EndLayer();
      if (command == LooperCommand::kHalfSpeed) {
        half_ = !half_;
      } else {
        reverse_ = !reverse_;
      }
      SwitchVoice();
      break;
    case LooperCommand::kOnce: once_ = !once_; break;
    case LooperCommand::kCyclePress: ApplyCyclePress(); break;
    case LooperCommand::kCycleRelease:
      if (cycle_down_ && first_press_ == FirstPress::kPlaysOnRelease) Apply(LooperCommand::kPlay);
      cycle_down_ = false;
      break;
  }
}

// What the first press of the Cycle switch does. Nothing yet when stopped: it
// plays on release, so that holding the switch to clear stays silent.
LooperCommand Looper::CycleAction(bool& acts) const {
  acts = state_ != LooperState::kStopped;
  switch (state_) {
    case LooperState::kEmpty: return LooperCommand::kRecord;
    case LooperState::kRecording: return LooperCommand::kPlay;
    default: return LooperCommand::kOverdub;
  }
}

bool Looper::IsDoublePress() const {
  return cycle_recent_ && now_ - cycle_at_ <= static_cast<int64_t>(kDoublePressSeconds * sample_rate_);
}

void Looper::ApplyCyclePress() {
  if (IsDoublePress()) {
    cycle_recent_ = cycle_down_ = false;
    // Take back what the first press began, then stop.
    if (first_press_ == FirstPress::kStartedRecording &&
        (state_ == LooperState::kRecording || (state_ == LooperState::kEmpty && armed_))) {
      ClearLoop();
      return;
    }
    if (first_press_ == FirstPress::kStartedLayer && state_ == LooperState::kOverdubbing) {
      Apply(LooperCommand::kUndo);
    }
    Apply(LooperCommand::kStop);
    return;
  }
  cycle_recent_ = cycle_down_ = true;
  cycle_at_ = now_;
  bool acts = false;
  const LooperCommand action = CycleAction(acts);
  const LooperState before = state_;
  if (acts) Apply(action);
  const bool armed_recording = armed_ && state_ == LooperState::kEmpty;
  first_press_ = !acts                                          ? FirstPress::kPlaysOnRelease
                 : armed_recording                              ? FirstPress::kStartedRecording
                 : before == state_                             ? FirstPress::kNone
                 : state_ == LooperState::kRecording            ? FirstPress::kStartedRecording
                 : state_ == LooperState::kOverdubbing          ? FirstPress::kStartedLayer
                                                                : FirstPress::kNone;
}

// ── Transport ───────────────────────────────────────────────────────────

void Looper::StartRecording() {
  state_ = LooperState::kRecording;
  length_ = recorded_ = 0;
  layer_length_ = 0;
  cleared_ = undone_ = half_ = reverse_ = false;
  loop_stereo_ = false;
  reading_ = Reading::kNone;
  with_layer_ = ++take_;
  std::fill(pages_.begin(), pages_.end(), uint8_t{0});
  loop_bars_ = 0;
  bar_frames_ = 0.0;
  record_limit_ = capacity_;
  at_limit_ = LooperCommand::kRecord;
  closing_ = false;
}

// The press that ends the recording. In time with a bar it is moved to the nearest
// bar line: one still to come is waited for, one that has passed cuts the loop there.
void Looper::Close(LooperCommand then) {
  if (bar_frames_ <= 0.0) {
    FinishRecording(then, recorded_);
    return;
  }
  const double least = std::ceil(static_cast<double>(min_length_) / bar_frames_);
  const double most = std::floor(static_cast<double>(capacity_) / bar_frames_);
  const double bars = std::clamp(std::round(static_cast<double>(recorded_) / bar_frames_), least, most);
  // A second press while waiting changes what happens at the line, not which line.
  if (!closing_) record_limit_ = std::llround(bars * bar_frames_);
  at_limit_ = then;
  closing_ = true;
  if (record_limit_ <= recorded_) FinishRecording(then, record_limit_);
}

// The loop is the first `length` frames; what was recorded after them only blends its
// seam, and is how far playback already is.
void Looper::FinishRecording(LooperCommand then, int64_t length) {
  const int64_t late = recorded_ - length;
  length_ = length;
  if (bar_frames_ > 0.0) loop_bars_ = static_cast<int>(std::lround(static_cast<double>(length) / bar_frames_));
  closing_ = false;
  seam_ = 0;
  for (; seam_ < std::min<int64_t>(late, fade_); ++seam_) {
    Frame& f = Current(seam_);
    const Frame& after = Current(length + seam_);
    const float w = Smooth(static_cast<int>(seam_) + 1);
    f.l = after.l + w * (f.l - after.l);
    f.r = after.r + w * (f.r - after.r);
  }
  if (seam_ >= fade_) seam_ = -1;
  if (then == LooperCommand::kStop) {
    state_ = LooperState::kStopped;
    return;
  }
  state_ = LooperState::kPlaying;
  StartVoice(2 * late);
  if (then == LooperCommand::kOverdub) StartLayer();
}

// ── Tempo sync ──────────────────────────────────────────────────────────

bool Looper::OnGrid() const {
  if (!SyncOn() || loop_bars_ == 0) return false;
  // Each end of the loop is rounded to a frame, and so is a new sample rate.
  return std::fabs(static_cast<double>(length_) - loop_bars_ * clock_->BarFrames()) <= 2.0;
}

void Looper::Record() {
  // A bar longer than the memory cannot be recorded, so nothing is rounded to it.
  if (!SyncOn() || clock_->BarFrames() > static_cast<double>(capacity_)) {
    StartRecording();
    return;
  }
  // A song that plays is its own count-in. Otherwise the bars are counted from here,
  // or, when the metronome is on, from its next bar line.
  if (!clock_->External()) clock_->StartAt(frame_);
  Arm(LooperCommand::kRecord, clock_->Host() ? 0 : static_cast<int>(std::lround(count_in_)));
  counting_ = !clock_->Host();
  count_from_ = frame_;
}

// Play and Overdub from the top: on the bar when there is one to follow.
void Looper::PlayFromTop(LooperCommand command) {
  Disarm();
  if (!SyncOn() || !clock_->External()) {
    StartPlaying(command, 0);
    return;
  }
  const int64_t next = clock_->BarLine(frame_);
  const int64_t late = next == frame_ ? 0 : frame_ - (next - std::llround(clock_->BarFrames()));
  if (static_cast<double>(late) <= kLateBeats * clock_->BeatFrames()) {
    StartPlaying(command, late);
  } else {
    Arm(command, 0);
  }
}

void Looper::StartPlaying(LooperCommand command, int64_t late) {
  const int64_t ahead = late * (half_ ? 1 : 2) % (2 * length_);
  state_ = LooperState::kPlaying;
  StartVoice(reverse_ ? (Top() - ahead + 2 * length_) % (2 * length_) : ahead);
  // The bar starts where the loop does, for a metronome that is turned on later.
  if (OnGrid() && !clock_->External()) clock_->StartAt(frame_);
  if (command == LooperCommand::kOverdub && !half_ && !reverse_) StartLayer();
}

void Looper::Arm(LooperCommand command, int bars) {
  armed_ = true;
  armed_for_ = command;
  bars_to_wait_ = bars;
  next_bar_ = clock_->BarLine(frame_);
}

void Looper::Disarm() {
  if (counting_ && clock_) clock_->Count(count_from_, frame_);
  armed_ = counting_ = false;
}

void Looper::WaitForBar() {
  if (frame_ < next_bar_) return;
  next_bar_ = clock_->BarLine(int64_t{frame_} + 1);
  if (bars_to_wait_-- > 0) return;
  Disarm();
  if (armed_for_ != LooperCommand::kRecord) {
    StartPlaying(armed_for_, 0);
    return;
  }
  StartRecording();
  bar_frames_ = clock_->BarFrames();
  loop_beats_ = clock_->Beats();
  loop_beat_unit_ = clock_->BeatUnit();
  record_limit_ = std::llround(std::floor(static_cast<double>(capacity_) / bar_frames_) * bar_frames_);
}

void Looper::StartLayer() {
  // What plays now is what will be left without the new layer. The other side of the
  // last undo goes, and with it a loop being read from there.
  if (reading_ != Reading::kNone) {
    const bool kept = layer_length_ == 0 || (reading_ == Reading::kBefore) == undone_;
    reading_ = kept ? Reading::kBefore : Reading::kNone;
  }
  without_layer_ = Content();
  with_layer_ = ++take_;
  DropUndoneLayer();
  layer_start_ = layer_at_ = voices_[static_cast<size_t>(voice_)].at >> 1;
  layer_length_ = 0;
  layering_ = true;
  state_ = LooperState::kOverdubbing;
}

void Looper::EndLayer() {
  layering_ = false;
  state_ = LooperState::kPlaying;
}

// The undone layer can no longer be brought back: what plays without it becomes
// the loop. Whole pages change sides; only the ends of the layer are copied.
void Looper::DropUndoneLayer() {
  if (!undone_) return;
  undone_ = false;
  for (Voice& voice : voices_) voice.undone = false;
  const auto settle = [this](int64_t from, int64_t to) {
    while (from < to) {
      const int64_t page_end = std::min(length_, ((from >> kPageBits) + 1) << kPageBits);
      if ((from & (kPageFrames - 1)) == 0 && to >= page_end) {
        pages_[static_cast<size_t>(from >> kPageBits)] ^= 1;
        from = page_end;
        continue;
      }
      for (const int64_t end = std::min(to, page_end); from < end; ++from) Current(from) = Previous(from);
    }
  };
  settle(layer_start_, std::min(length_, layer_start_ + layer_length_));
  settle(0, layer_start_ + layer_length_ - length_);
}

void Looper::ToggleUndo() {
  if (layer_length_ == 0) return;
  undone_ = !undone_;
  SwitchVoice();
}

void Looper::ClearLoop() {
  Disarm();
  closing_ = false;
  if (state_ == LooperState::kEmpty) return;
  cleared_ = state_ != LooperState::kRecording;
  layering_ = false;
  StopVoices();
  half_ = reverse_ = false;
  state_ = LooperState::kEmpty;
}

int64_t Looper::Top() const { return reverse_ ? 2 * length_ - 2 : 0; }

void Looper::StopVoices() {
  for (Voice& voice : voices_) voice.rising = false;
  voice_ = -1;
}

// Play from `at`, fading out whatever plays now.
void Looper::StartVoice(int64_t at) {
  StopVoices();
  int pick = 0;
  for (int i = 0; i < kVoices; ++i) {
    const Voice& voice = voices_[static_cast<size_t>(i)];
    if (!voice.active) {
      pick = i;
      break;
    }
    if (voice.faded < voices_[static_cast<size_t>(pick)].faded) pick = i;
  }
  Voice& voice = voices_[static_cast<size_t>(pick)];
  voice.active = voice.rising = true;
  voice.undone = undone_;
  voice.step = (half_ ? 1 : 2) * (reverse_ ? -1 : 1);
  voice.at = half_ ? at : at & ~int64_t{1};  // back on a frame, where the loop plays as recorded
  voice.faded = 0;
  voice_ = pick;
}

// Carry on from the same place with the settings as they are now.
void Looper::SwitchVoice() {
  if (voice_ >= 0) StartVoice(voices_[static_cast<size_t>(voice_)].at);
}

// ── Saving and loading ──────────────────────────────────────────────────

int Looper::BeginRead() {
  if (capacity_ == 0 || loading_ > 0) return 0;
  if (state_ == LooperState::kEmpty || state_ == LooperState::kRecording) return 0;
  // The last frames of the loop or of its last layer are still being written.
  if (seam_ >= 0 || (!layering_ && layer_faded_ > 0)) return kLoopTransferBusy;
  const bool before = layering_ || undone_;
  reading_ = before ? Reading::kBefore : Reading::kCurrent;
  reading_take_ = before ? without_layer_ : with_layer_;
  return static_cast<int>(length_);
}

int Looper::BeginLoad(int64_t frames, bool now) {
  if (frames < min_length_ || frames > capacity_) return 0;
  ClearLoop();
  cleared_ = false;
  loading_ = frames;
  if (now) {
    for (Voice& voice : voices_) voice.active = false;
    layer_faded_ = 0;
    seam_ = -1;
  }
  // Its memory is free once nothing plays from it any more.
  if (AnyVoice() || layer_faded_ > 0 || seam_ >= 0) return kLoopTransferBusy;
  reading_ = Reading::kNone;
  undone_ = loop_stereo_ = false;
  length_ = recorded_ = layer_length_ = 0;
  std::fill(pages_.begin(), pages_.end(), uint8_t{0});
  return 1;
}

int Looper::Transfer(LoopTransfer op, int offset, float* audio, int frames) {
  const auto fits = [&](int64_t length) {
    return audio && offset >= 0 && frames >= 0 && int64_t{offset} + frames <= length;
  };
  switch (op) {
    case LoopTransfer::kReadBegin: return BeginRead();
    case LoopTransfer::kRead:
      if (reading_ == Reading::kNone || !fits(length_)) return 0;
      for (int i = 0; i < frames; ++i) {
        const Frame f = ReadFrame(offset + i, reading_ == Reading::kBefore);
        audio[2 * i] = f.l;
        audio[2 * i + 1] = f.r;
      }
      return frames;
    case LoopTransfer::kReadEnd:
      reading_ = Reading::kNone;
      if (offset == 1) saved_ = reading_take_;
      return 1;
    case LoopTransfer::kLoadBegin: return BeginLoad(frames, offset == 1);
    case LoopTransfer::kLoadWrite:
      if (loading_ == 0 || !fits(loading_)) return 0;
      for (int i = 0; i < frames; ++i) {
        const Frame f{audio[2 * i], audio[2 * i + 1]};
        buffers_[0][static_cast<size_t>(offset + i)] = f;
        loop_stereo_ = loop_stereo_ || f.l != f.r;
      }
      return frames;
    case LoopTransfer::kLoadEnd:
      if (loading_ == 0) return 0;
      length_ = loading_;
      loading_ = 0;
      with_layer_ = saved_ = ++take_;
      loop_bars_ = std::max(offset, 0);
      loop_beats_ = frames >> 8;
      loop_beat_unit_ = frames & 0xFF;
      state_ = LooperState::kStopped;
      return 1;
    case LoopTransfer::kLoadCancel: loading_ = 0; return 1;
  }
  return 0;
}

// ── Audio ───────────────────────────────────────────────────────────────

void Looper::Tick(float in_l, float in_r, float& loop_l, float& loop_r) {
  if (cycle_down_ && now_ - cycle_at_ >= static_cast<int64_t>(kHoldSeconds * sample_rate_)) {
    cycle_down_ = cycle_recent_ = false;
    // The layer that this same press began was not meant.
    if (first_press_ == FirstPress::kStartedLayer && state_ == LooperState::kOverdubbing) {
      Apply(LooperCommand::kUndo);
    }
    ClearLoop();
  }
  ++now_;

  // Once: be silent by the end of the loop.
  if (once_ && state_ == LooperState::kPlaying && voice_ >= 0) {
    const Voice& voice = voices_[static_cast<size_t>(voice_)];
    const int64_t left = voice.step > 0 ? (2 * length_ - voice.at) / voice.step : voice.at / -voice.step + 1;
    if (left <= fade_) {
      StopVoices();
      state_ = LooperState::kStopped;
    }
  }

  for (int v = 0; v < kVoices; ++v) {
    Voice& voice = voices_[static_cast<size_t>(v)];
    if (!voice.active) continue;
    voice.faded = voice.rising ? std::min(voice.faded + 1, fade_) : voice.faded - 1;
    if (voice.faded <= 0) {
      voice.active = false;
      continue;
    }
    const Frame f = ReadVoice(voice);
    const float gain = voice.faded == fade_ ? 1.0f : Smooth(voice.faded);
    loop_l += f.l * gain;
    loop_r += f.r * gain;
    voice.at += voice.step;
    if (voice.at >= 0 && voice.at < 2 * length_) continue;
    voice.at += voice.at < 0 ? 2 * length_ : -2 * length_;
    if (v == voice_ && OnGrid() && !clock_->Host()) clock_->SnapBar(int64_t{frame_} + 1);
  }

  if (state_ == LooperState::kRecording) {
    Current(recorded_) = {in_l, in_r};
    loop_stereo_ = loop_stereo_ || stereo_input_;
    if (++recorded_ == record_limit_) FinishRecording(at_limit_, recorded_);
    return;
  }
  // After the heads, so that the first pass starts from what was recorded.
  if (seam_ >= 0) {
    Frame& f = Current(seam_);
    const float w = Smooth(static_cast<int>(seam_) + 1);
    f.l = in_l + w * (f.l - in_l);
    f.r = in_r + w * (f.r - in_r);
    if (++seam_ >= fade_) seam_ = -1;
  }
  if (layering_ || layer_faded_ > 0) {
    layer_faded_ = layering_ ? std::min(layer_faded_ + 1, fade_) : layer_faded_ - 1;
    const float gain = layer_faded_ == fade_ ? 1.0f : Smooth(layer_faded_);
    if (layer_length_ < length_) {
      Previous(layer_at_) = Current(layer_at_);
      ++layer_length_;
    }
    Frame& f = Current(layer_at_);
    f.l += in_l * gain;
    f.r += in_r * gain;
    loop_stereo_ = loop_stereo_ || stereo_input_;
    if (++layer_at_ == length_) layer_at_ = 0;
  }
}

void Looper::Process(const float* const* input, float* const* output, int num_frames) {
  const float level_step = num_frames > 0 ? (level_ - played_level_) / static_cast<float>(num_frames) : 0.0f;
  int next = 0;
  count_from_ = 0;
  if (armed_) {
    if (clock_) {
      next_bar_ = clock_->BarLine(0);
    } else {
      Disarm();
    }
  }
  for (int i = 0; i < num_frames; ++i) {
    frame_ = i;
    while (next < incoming_count_ && incoming_[static_cast<size_t>(next)].offset <= i) {
      if (queue_count_ < kQueue) {
        queue_[static_cast<size_t>(queue_count_++)] = incoming_[static_cast<size_t>(next)].command;
      }
      ++next;
    }
    if (queue_count_ > 0) RunQueue();
    if (armed_) WaitForBar();

    const float in_l = input[0][i];
    const float in_r = input[1][i];
    float loop_l = 0.0f;
    float loop_r = 0.0f;
    if (capacity_ > 0) Tick(in_l, in_r, loop_l, loop_r);
    unmuted_ = muted_ ? std::max(unmuted_ - 1, 0) : std::min(unmuted_ + 1, fade_);
    const float gain = (played_level_ + level_step * static_cast<float>(i + 1)) *
                       (unmuted_ == fade_ ? 1.0f : Smooth(unmuted_));
    output[0][i] = in_l + loop_l * gain;
    output[1][i] = in_r + loop_r * gain;
  }
  played_level_ = level_;
  frame_ = num_frames;
  if (clock_) {
    if (counting_) clock_->Count(count_from_, num_frames);
    if (armed_ || (state_ == LooperState::kRecording && bar_frames_ > 0.0) || (voice_ >= 0 && OnGrid())) {
      clock_->Hold();
    }
  }
  std::copy(incoming_.begin() + next, incoming_.begin() + incoming_count_, incoming_.begin());
  incoming_count_ -= next;
  for (int k = 0; k < incoming_count_; ++k) incoming_[static_cast<size_t>(k)].offset -= num_frames;
}

LooperStatus Looper::Status() const {
  LooperStatus s;
  s.state = state_;
  s.max_length = capacity_;
  s.half_speed = half_;
  s.reverse = reverse_;
  s.once = once_;
  s.unsaved = state_ != LooperState::kEmpty && Content() != saved_;
  if (state_ == LooperState::kRecording) {
    s.position = s.length = recorded_;
    s.can_undo = true;
  } else if (state_ == LooperState::kEmpty) {
    s.can_undo = cleared_;
  } else {
    s.length = length_;
    if (voice_ >= 0) s.position = voices_[static_cast<size_t>(voice_)].at >> 1;
    s.can_undo = layer_length_ > 0 && !undone_;
    s.can_redo = layer_length_ > 0 && undone_;
  }
  double wait = 0.0;
  if (armed_) {
    wait = static_cast<double>(next_bar_ - frame_) + bars_to_wait_ * clock_->BarFrames();
    if (state_ == LooperState::kEmpty || state_ == LooperState::kStopped) {
      s.state = LooperState::kArmed;
      s.can_undo = true;
      s.can_redo = false;
    }
  } else if (closing_) {
    wait = static_cast<double>(record_limit_ - recorded_);
  }
  if (clock_ && (armed_ || closing_)) {
    s.beats_left = std::max(1, static_cast<int>(std::ceil(wait / clock_->BeatFrames() - 1e-3)));
  }
  if (loop_bars_ > 0 && s.length > 0 && state_ != LooperState::kRecording) {
    s.bars = loop_bars_;
    s.beats = loop_beats_;
    s.beat_unit = loop_beat_unit_;
    s.off_grid = SyncOn() && !OnGrid();
  }
  return s;
}

// ── Params ──────────────────────────────────────────────────────────────

int Looper::ParamCount() { return kParamCount; }

const Looper::ParamInfo& Looper::GetParamInfo(int index) {
  return kParamInfo[std::clamp(index, 0, kParamCount - 1)];
}

float Looper::GetParam(int index) const {
  switch (index) {
    case kLevelParam: return level_;
    case kSyncParam: return sync_;
    case kCountInParam: return count_in_;
    default: return 0.0f;
  }
}

void Looper::SetParam(int index, float value) {
  if (index < 0 || index >= kParamCount || !std::isfinite(value)) return;
  value = std::clamp(value, kParamInfo[index].min_value, kParamInfo[index].max_value);
  switch (index) {
    case kLevelParam: level_ = value; break;
    case kSyncParam: sync_ = value; break;
    case kCountInParam: count_in_ = value; break;
  }
}

}  // namespace openaxe::dsp
