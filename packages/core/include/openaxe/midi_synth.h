#pragma once

// Real-time C++20 SoundFont2 MIDI synthesizer for tab playback (issue #205
// follow-up). Compiled into packages/core so both Web (AudioWorklet WASM) and
// Desktop (miniaudio) share one studio-quality synth with instant zero-rerender
// per-track mute, solo, volume, pan, program, metronome, reverb, and chorus.
//
// Threading follows api.h's two tiers:
//   Tier 2 (not concurrently with Render):
//     Reset, Sf2LoadBegin, Sf2LoadEnd, Sf2Unload, LoadSong, UnloadSong.
//     Sf2LoadWrite writes into an unpublished staging buffer between
//     Sf2LoadBegin and Sf2LoadEnd.
//   Tier 1 (any thread, lock-free atomics):
//     Everything else (Play/Pause/Seek, speed, semitones, master volume, loop,
//     count-in, metronome, per-track mute/solo/volume/pan/program, reverb/
//     chorus mixes, meter/position queries).

#include <array>
#include <atomic>
#include <cstdint>
#include <memory>
#include <vector>

struct tsf;

namespace openaxe::synth {

inline constexpr int kMaxTracks = 64;
inline constexpr int32_t kMaxSf2Bytes = 128 * 1024 * 1024;
inline constexpr float kMinSpeed = 0.25f;
inline constexpr float kMaxSpeed = 2.0f;
inline constexpr float kMaxVolume = 2.0f;
inline constexpr int kEventStride = 5;  // track, channel, type, data1, data2

enum EventType : int32_t {
  kEventNoteOn = 1,
  kEventNoteOff = 2,
  kEventControlChange = 3,
  kEventProgramChange = 4,
  kEventPitchBend = 5,
};

struct MidiEvent {
  double time_sec = 0.0;
  int32_t track = 0;
  int32_t channel = 0;
  int32_t type = 0;
  int32_t data1 = 0;
  int32_t data2 = 0;
};

struct MetronomeClick {
  double time_sec = 0.0;
  int32_t accent = 0;
};

class FxChain;  // pimpl around optional DragonflyRoomReverb + Chorus

class MidiSynth {
 public:
  MidiSynth();
  ~MidiSynth();
  MidiSynth(const MidiSynth&) = delete;
  MidiSynth& operator=(const MidiSynth&) = delete;

  // ── Tier 2 (control thread, audio suspended / not concurrent with Render) ──
  void Reset(double sample_rate, int max_block_size);

  bool Sf2LoadBegin(int32_t total_bytes);
  int32_t Sf2LoadWrite(int32_t offset, const uint8_t* data, int32_t count);
  bool Sf2LoadEnd();
  void Sf2Unload();
  bool HasSf2() const { return sf2_ready_.load(std::memory_order_acquire); }

  bool LoadSong(double duration_sec, int32_t track_count, const int32_t* track_is_percussion,
                const double* event_times, const int32_t* event_data, int32_t event_count,
                const double* click_times, const int32_t* click_accents, int32_t click_count);
  void UnloadSong();
  bool HasSong() const { return song_ready_.load(std::memory_order_acquire); }
  double DurationSeconds() const {
    return song_ready_.load(std::memory_order_acquire) ? duration_sec_ : 0.0;
  }

  // ── Tier 1 (any thread, lock-free) ─────────────────────────────────────
  void Play();
  void Pause();
  bool IsPlaying() const { return playing_.load(std::memory_order_relaxed); }
  void Seek(double seconds);
  double PositionSeconds() const { return position_sec_.load(std::memory_order_relaxed); }

  void SetSpeed(float speed);
  float Speed() const { return speed_.load(std::memory_order_relaxed); }
  void SetSemitones(int32_t semitones);
  int32_t Semitones() const { return semitones_.load(std::memory_order_relaxed); }
  void SetVolume(float volume);
  float Volume() const { return volume_.load(std::memory_order_relaxed); }

  void SetLoop(double start_sec, double end_sec, bool enabled);
  bool LoopEnabled() const { return loop_enabled_.load(std::memory_order_relaxed); }

  void SetCountIn(int clicks, float interval_seconds, int accent_every);
  bool IsCounting() const { return counting_flag_.load(std::memory_order_relaxed); }

  void SetMetronome(bool enabled, float volume);

  void SetTrackMute(int32_t track, bool muted);
  void SetTrackSolo(int32_t track, bool solo);
  void SetTrackVolume(int32_t track, float volume);
  void SetTrackPan(int32_t track, float pan);
  void SetTrackProgram(int32_t track, int32_t program);

  void SetReverbMix(float mix);
  void SetChorusMix(float mix);
  float Meter() const { return meter_.load(std::memory_order_relaxed); }

  // Real-time safe. ADDS synthesized audio + metronome into `output` (1 or 2 channels).
  void Render(float* const* output, int output_channels, int num_frames);

 private:
  void InitChannels();
  void ResetSongState();
  void ApplyEvent(const MidiEvent& ev);
  void SyncLiveTrackState(bool force);
  void SeekInternal(double target_sec);
  bool RenderCountIn(int num_frames);
  void TriggerMetronomeClick(bool accent);
  void RenderMetronomeClicks(int num_frames);

  tsf* tsf_ = nullptr;
  std::vector<uint8_t> sf2_staging_;
  int32_t sf2_expected_bytes_ = 0;
  bool sf2_loading_ = false;
  std::atomic<bool> sf2_ready_{false};

  std::vector<MidiEvent> events_;
  std::vector<MetronomeClick> clicks_;
  std::array<bool, kMaxTracks> track_percussion_{};
  int32_t track_count_ = 0;
  double duration_sec_ = 0.0;
  std::atomic<bool> song_ready_{false};

  double sample_rate_ = 48000.0;
  int max_block_ = 0;
  std::unique_ptr<FxChain> fx_;
  std::vector<float> dry_unweaved_;  // 2 * max_block_ (L then R for TSF_STEREO_UNWEAVED)
  std::vector<float> wet_l_;
  std::vector<float> wet_r_;
  std::vector<float> click_buf_;

  // Playback cursor (audio thread only after LoadSong).
  double song_time_ = 0.0;
  size_t event_cursor_ = 0;
  size_t click_cursor_ = 0;
  bool was_playing_ = false;
  bool click_active_ = false;
  bool click_accent_ = false;
  int64_t click_sample_pos_ = 0;

  // Per-track cached MIDI state for mute/solo/override restoration.
  std::array<uint8_t, kMaxTracks> cc7_val_{};
  std::array<uint8_t, kMaxTracks> cc11_val_{};
  std::array<float, kMaxTracks> cc_gain_{};
  std::array<float, kMaxTracks> cc_pan_{};
  std::array<int32_t, kMaxTracks> cc_program_{};
  std::array<bool, kMaxTracks> track_audible_{};
  std::array<float, kMaxTracks> applied_vol_override_{};
  std::array<float, kMaxTracks> applied_pan_override_{};
  std::array<int32_t, kMaxTracks> applied_prog_override_{};
  int32_t applied_semitones_ = 0;
  int64_t tail_frames_ = 0;

  // Count-in state (audio thread).
  int count_total_ = 0;
  int count_accent_every_ = 4;
  int64_t count_interval_samples_ = 24000;
  int64_t count_elapsed_ = 0;
  bool counting_ = false;

  // Tier-1 atomic controls.
  std::atomic<bool> playing_{false};
  std::atomic<double> position_sec_{0.0};
  std::atomic<double> seek_request_{-1.0};
  std::atomic<float> speed_{1.0f};
  std::atomic<int32_t> semitones_{0};
  std::atomic<float> volume_{1.0f};
  std::atomic<double> loop_start_{0.0};
  std::atomic<double> loop_end_{0.0};
  std::atomic<bool> loop_enabled_{false};
  std::atomic<bool> metronome_enabled_{false};
  std::atomic<float> metronome_volume_{1.0f};
  std::atomic<float> reverb_mix_{0.22f};
  std::atomic<float> chorus_mix_{0.10f};
  std::atomic<float> meter_{0.0f};

  std::atomic<int> count_clicks_{0};
  std::atomic<float> count_interval_{0.5f};
  std::atomic<int> count_accent_{4};
  std::atomic<bool> count_request_{false};
  std::atomic<bool> counting_flag_{false};

  std::atomic<uint64_t> muted_mask_{0};
  std::atomic<uint64_t> solo_mask_{0};
  std::array<std::atomic<float>, kMaxTracks> track_vol_override_;
  std::array<std::atomic<float>, kMaxTracks> track_pan_override_;
  std::array<std::atomic<int32_t>, kMaxTracks> track_prog_override_;
};

}  // namespace openaxe::synth
