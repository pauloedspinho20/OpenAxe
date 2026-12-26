#pragma once

// The Looper block (issue #715, docs/plans/looper-block.md): records what passes
// through it, repeats it, and stacks layers on top. The live signal always passes
// at unity gain, with no latency; the loop is added to it.
//
// Memory: two buffers as long as the longest loop. One holds what plays, the other
// what was there before the last layer, which is what makes undo and redo exact.
// Which is which is kept per page, so that starting a layer over an undone one
// never copies the loop.
//
// Threads: Reset allocates and must not run together with Process. Command,
// Process, the other setters and Transfer belong to the audio thread, which never
// allocates, locks or frees.

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <memory>
#include <vector>

#include "openaxe/bar_clock.h"

namespace openaxe::dsp {

enum class LooperCommand : uint8_t {
  kRecord,
  kPlay,
  kOverdub,
  kStop,
  kUndo,  // and redo
  kClear,
  kHalfSpeed,
  kReverse,
  kOnce,
  // One footswitch for everything: a press, and when it is let go.
  kCyclePress,
  kCycleRelease,
};
inline constexpr int kLooperCommandCount = 11;

// kArmed is only ever reported: Empty or Stopped, waiting for a bar line to start at.
enum class LooperState : uint8_t { kEmpty, kRecording, kPlaying, kOverdubbing, kStopped, kArmed };

struct LooperStatus {
  LooperState state = LooperState::kEmpty;
  int64_t position = 0;    // frames into the loop (the frames recorded so far, while recording)
  int64_t length = 0;      // frames, 0 when empty
  int64_t max_length = 0;  // frames; 0 when the memory for a loop could not be reserved
  bool half_speed = false;
  bool reverse = false;
  bool once = false;
  bool can_undo = false;  // a press of Undo takes something back (a layer, or a Clear)
  bool can_redo = false;  // ...or brings the last layer back
  bool unsaved = false;   // holds audio that was neither saved nor loaded
  // Tempo sync (issue #718).
  int beats_left = 0;  // to the bar line something waits for; 0 when nothing does
  int bars = 0;        // in the loop; 0 when it was not recorded with Sync
  int beats = 0;       // its meter
  int beat_unit = 0;
  bool off_grid = false;  // those bars are no longer as long as the loop
};

// Moving a loop out of and into a Looper, a piece at a time (issue #717). Audio is
// interleaved stereo at the Looper's own rate.
enum class LoopTransfer : uint8_t {
  // Starts reading the loop as it is now, without a layer still being played, and
  // returns its length. What is played or undone meanwhile does not change what is
  // read, up to the start of a second layer.
  kReadBegin,
  kRead,     // copies `frames` from `offset`; 0 once the loop read from is gone
  kReadEnd,  // done; `offset` 1 when the loop is now saved
  // Fades out and discards the loop, for one of `frames` to come. `offset` 1 cuts it
  // off instead, for when no audio is running. Until kLoadEnd only Clear does anything.
  kLoadBegin,
  kLoadWrite,  // copies `frames` to `offset`; 0 when the load was given up
  kLoadEnd,    // the loop is there, stopped at the top; `offset` its bars, `frames` its meter
  kLoadCancel,
};
inline constexpr int kLoopTransferCount = 7;
// kReadBegin and kLoadBegin: a fade is still running, ask again in a moment.
inline constexpr int kLoopTransferBusy = -1;

// Frames [from, from + count) of the `frames` long loop `in` stretched to `out_frames`
// (both interleaved stereo): a windowed sinc that reads across the seam, so the loop
// stays seamless. Not real-time safe.
void ResampleLoop(const float* in, int64_t frames, int64_t out_frames, int64_t from, float* out, int64_t count);

class Looper {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  static constexpr double kMaxSeconds = 120.0;
  // A press that would close a shorter loop waits until it is this long.
  static constexpr double kMinSeconds = 0.05;
  // Every start, stop and switch, and the loop's own seam, is a crossfade this long.
  static constexpr double kFadeSeconds = 0.010;
  static constexpr double kDoublePressSeconds = 0.4;
  static constexpr double kHoldSeconds = 1.0;
  // Play this soon after a bar line still means that one, and joins in time.
  static constexpr double kLateBeats = 0.25;

  Looper();
  Looper(const Looper&) = delete;
  Looper& operator=(const Looper&) = delete;

  // Reserves the memory. A loop is kept, stopped, and resampled when the rate has
  // changed; its last layer can then no longer be undone.
  void Reset(double sample_rate);

  // Act `offset` frames into the next Process call.
  void Command(int offset, LooperCommand command);
  // Silence the loop without stopping it (the block is bypassed).
  void SetMuted(bool muted) { muted_ = muted; }
  // Whether the input is stereo right now; see PlaysStereo.
  void SetStereoInput(bool stereo) { stereo_input_ = stereo; }
  // The bar to follow while Sync is on, before each Process. Null: Sync does nothing.
  void SetClock(core::BarClock* clock) { clock_ = clock; }
  // Whether the loop being played was recorded from a stereo signal.
  bool PlaysStereo() const { return loop_stereo_ && AnyVoice(); }

  void Process(const float* const* input, float* const* output, int num_frames);
  LooperStatus Status() const;
  // Returns what LoopTransfer says, or 0 when it cannot be done.
  int Transfer(LoopTransfer op, int offset, float* audio, int frames);

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);

 private:
  struct Frame {
    float l;
    float r;
  };
  struct Free {
    void operator()(void* p) const { std::free(p); }
  };
  using Buffer = std::unique_ptr<Frame[], Free>;

  // One reading head. A switch fades a new one in while the old fades out.
  struct Voice {
    bool active = false;
    bool rising = false;
    bool undone = false;  // plays the loop without its last layer
    int step = 2;         // half frames per frame: 2, 1, -1 or -2
    int64_t at = 0;       // half frames into the loop, so half speed stays exact
    int faded = 0;        // 0 silent .. fade_ full
  };
  static constexpr int kVoices = 8;
  static constexpr int kHalfTaps = 8;  // per side of the half-speed interpolator
  static constexpr int kPageBits = 8;
  static constexpr int kPageFrames = 1 << kPageBits;
  static constexpr int kQueue = 32;

  struct TimedCommand {
    int offset;
    LooperCommand command;
  };

  float Smooth(int step) const;
  Frame& Current(int64_t p) { return buffers_[pages_[static_cast<size_t>(p >> kPageBits)]][p]; }
  Frame& Previous(int64_t p) { return buffers_[pages_[static_cast<size_t>(p >> kPageBits)] ^ 1][p]; }
  bool InLayer(int64_t p) const;
  Frame ReadFrame(int64_t p, bool undone);
  Frame ReadVoice(const Voice& voice);
  bool AnyVoice() const;

  void RunQueue();
  bool Ready(LooperCommand command) const;
  bool ReadyForLayer() const;
  void Apply(LooperCommand command);
  void ApplyCyclePress();
  LooperCommand CycleAction(bool& acts) const;
  bool IsDoublePress() const;
  void StartRecording();
  void Record();
  void Close(LooperCommand then);
  void FinishRecording(LooperCommand then, int64_t length);
  // Tempo sync.
  bool SyncOn() const { return sync_ >= 0.5f && clock_ != nullptr; }
  bool OnGrid() const;
  void PlayFromTop(LooperCommand command);
  void StartPlaying(LooperCommand command, int64_t late);
  void Arm(LooperCommand command, int bars);
  void Disarm();
  void WaitForBar();
  void StartLayer();
  void EndLayer();
  void DropUndoneLayer();
  void ToggleUndo();
  void ClearLoop();
  void StartVoice(int64_t at);
  void StopVoices();
  void SwitchVoice();
  int64_t Top() const;
  void Tick(float in_l, float in_r, float& loop_l, float& loop_r);
  void SettleForReset();
  Buffer Resampled(int64_t frames);
  int BeginRead();
  int BeginLoad(int64_t frames, bool now);

  std::array<Buffer, 2> buffers_;
  std::vector<uint8_t> pages_;  // which buffer is current, per page
  int64_t capacity_ = 0;        // frames; 0 without memory
  double sample_rate_ = 0.0;
  int fade_ = 1;
  int64_t min_length_ = 1;

  LooperState state_ = LooperState::kEmpty;
  int64_t length_ = 0;  // of the loop, also while it can still be brought back after Clear
  int64_t recorded_ = 0;
  bool cleared_ = false;
  bool half_ = false;
  bool reverse_ = false;
  bool once_ = false;
  bool stereo_input_ = false;
  bool loop_stereo_ = false;

  std::array<Voice, kVoices> voices_{};
  int voice_ = -1;  // the head that plays the loop, -1 when stopped

  // Tempo sync. What waits for a bar line, and how many to let pass first.
  core::BarClock* clock_ = nullptr;
  bool armed_ = false;
  LooperCommand armed_for_ = LooperCommand::kRecord;
  int bars_to_wait_ = 0;
  int64_t next_bar_ = 0;  // in frames of this buffer, as frame_
  int frame_ = 0;
  bool counting_ = false;  // the count-in clicks...
  int count_from_ = 0;     // ...from this frame of the buffer
  // The recording closes by itself at this length, with this command.
  int64_t record_limit_ = 0;
  LooperCommand at_limit_ = LooperCommand::kRecord;
  bool closing_ = false;       // it was asked to
  double bar_frames_ = 0.0;    // of the recording; 0 when it is not in time with anything
  int loop_bars_ = 0;
  int loop_beats_ = 0;
  int loop_beat_unit_ = 0;

  // The start of the loop is blended with what was played right after its end.
  int64_t seam_ = -1;

  // The last layer: what was recorded from layer_start_ on, up to a full loop.
  int64_t layer_start_ = 0;
  int64_t layer_length_ = 0;
  bool undone_ = false;
  bool layering_ = false;  // still being played
  int layer_faded_ = 0;
  int64_t layer_at_ = 0;  // the writing head

  // Every recording and layer has a number, to tell whether what is here was saved.
  int take_ = 0;         // the last number given
  int with_layer_ = 0;   // the loop with its last layer...
  int without_layer_ = 0;  // ...and without
  int saved_ = 0;
  int Content() const { return undone_ ? without_layer_ : with_layer_; }

  // The loop being read out: kCurrent as it is in Current, kBefore without its last layer.
  enum class Reading : uint8_t { kNone, kCurrent, kBefore };
  Reading reading_ = Reading::kNone;
  int reading_take_ = 0;
  int64_t loading_ = 0;  // length of the loop on its way in, 0 for none

  // Cycle switch.
  enum class FirstPress : uint8_t { kNone, kStartedRecording, kStartedLayer, kPlaysOnRelease };
  int64_t now_ = 0;
  bool cycle_down_ = false;
  bool cycle_recent_ = false;
  int64_t cycle_at_ = 0;
  FirstPress first_press_ = FirstPress::kNone;

  std::array<TimedCommand, kQueue> incoming_{};
  int incoming_count_ = 0;
  // Commands whose turn has come. One can wait a few milliseconds for a fade.
  std::array<LooperCommand, kQueue> queue_{};
  int queue_count_ = 0;

  bool muted_ = false;
  int unmuted_ = 0;      // 0 muted .. fade_
  float level_ = 1.0f;   // the Loop Level param
  float played_level_ = 1.0f;
  float sync_ = 0.0f;
  float count_in_ = 1.0f;
  std::array<float, kHalfTaps> half_taps_{};
};

}  // namespace openaxe::dsp
