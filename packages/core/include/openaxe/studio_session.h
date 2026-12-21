#pragma once

#include <array>
#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

#include "openaxe/engine.h"
#include "openaxe/metronome.h"

namespace openaxe::studio {

inline constexpr int kMaxTracks = 32;
inline constexpr int kMaxMidiEventsPerBlock = 256;
inline constexpr size_t kRecordRingCapacity = 48000 * 8;  // 8s headroom @ 48 kHz

enum class TrackKind : int32_t {
  kRig = 0,
  kAudio = 1,
  kMidi = 2,
};

enum class MidiTarget : int32_t {
  kSoundFont = 0,
  kSynthBlock = 1,
  kExternal = 2,
};

struct AudioClipData {
  int32_t id = 0;
  double source_rate = 48000.0;
  std::vector<float> l;
  std::vector<float> r;
};

struct ClipPlacement {
  int32_t placement_id = 0;
  int32_t clip_id = 0;
  int64_t start_frame = 0;
  int64_t offset_frame = 0;
  int64_t length_frames = 0;
  float gain = 1.0f;
  int32_t fade_in_frames = 0;
  int32_t fade_out_frames = 0;
  bool muted = false;
};

struct MidiNoteEvent {
  int64_t start_frame = 0;
  int64_t duration_frames = 0;
  uint8_t pitch = 60;
  uint8_t velocity = 100;
  uint8_t channel = 0;
};

struct QueuedMidiOut {
  uint8_t status = 0;
  uint8_t data1 = 0;
  uint8_t data2 = 0;
  int32_t sample_offset = 0;
};

// Lightweight built-in polyphonic synth voice for deterministic MIDI track
// playback & offline bounce when no external SoundFont2 is attached.
struct SimpleMidiVoice {
  bool active = false;
  uint8_t pitch = 0;
  uint8_t channel = 0;
  float velocity = 0.0f;
  float phase = 0.0f;
  float phase_inc = 0.0f;
  float env = 0.0f;
  bool releasing = false;
};

struct TrackState {
  int32_t id = 0;
  TrackKind kind = TrackKind::kAudio;
  MidiTarget midi_target = MidiTarget::kSoundFont;

  std::atomic<float> volume{1.0f};
  std::atomic<float> pan{0.0f};
  std::atomic<bool> mute{false};
  std::atomic<bool> solo{false};
  std::atomic<bool> armed{false};
  std::atomic<bool> frozen{false};
  std::atomic<int> input_port{0};
  std::atomic<int> output_port{0};
  std::atomic<float> meter{0.0f};
  int meter_hold = 0;

  // Clips arranged on this track (control thread mutates under Tier-2).
  std::vector<ClipPlacement> clips;
  // Frozen stem clip ID (0 = none).
  int32_t frozen_clip_id = 0;
  // MIDI notes arranged on this track (sorted by start_frame).
  std::vector<MidiNoteEvent> midi_notes;
  // Optional per-track live rig for TrackKind::kRig.
  std::unique_ptr<engine::AudioEngine> rig;
  // Built-in lightweight polyphonic fallback synth voices for MIDI tracks.
  std::array<SimpleMidiVoice, 16> voices{};
};

// Unified Mini-DAW multi-track session engine (Epic #701 M2-M6).
// Completely uninstantiated in VST3/CLAP/AU plugin shells.
class StudioSession {
 public:
  StudioSession();

  void Reset(double sample_rate, int max_block_size);

  // ── Transport (Tier 1 lock-free) ────────────────────────────────────
  void Play();
  void Pause();
  void Stop();
  void SetRecording(bool recording);
  bool IsPlaying() const;
  bool IsRecording() const;
  void Seek(int64_t frame);
  int64_t Position() const;
  void SetBpm(float bpm);
  float Bpm() const;
  void SetTimeSignature(int numerator, int denominator);
  void SetLoop(int64_t start_frame, int64_t end_frame, bool enabled);
  void SetRecordWet(bool wet);
  void SetRecordLatencyCompensation(int32_t samples);

  // ── Clips (Tier 2) ──────────────────────────────────────────────────
  // Registers or replaces a stereo/mono audio clip buffer. Returns 1 on success.
  int32_t PutClip(int32_t clip_id, const float* left, const float* right,
                  int32_t num_frames, double source_rate);
  void RemoveClip(int32_t clip_id);

  // ── Tracks (Tier 2 for structural, Tier 1 for strip params) ─────────
  int32_t AddTrack(TrackKind kind);
  void RemoveTrack(int32_t track_id);
  void ClearTracks();
  void SetTrackVolume(int32_t track_id, float volume);
  void SetTrackPan(int32_t track_id, float pan);
  void SetTrackMute(int32_t track_id, bool muted);
  void SetTrackSolo(int32_t track_id, bool solo);
  void SetTrackArmed(int32_t track_id, bool armed);
  void SetTrackFrozen(int32_t track_id, bool frozen, int32_t frozen_clip_id);
  void SetTrackMidiTarget(int32_t track_id, MidiTarget target);
  float GetTrackMeter(int32_t track_id) const;

  // Replace all clip placements on a track (Tier 2).
  void SetTrackClips(int32_t track_id, std::vector<ClipPlacement> clips);
  // Replace all MIDI notes on a track (Tier 2).
  void SetTrackMidiNotes(int32_t track_id, std::vector<MidiNoteEvent> notes);
  // Load a serialized rig state JSON onto a Rig track (Tier 2).
  int32_t LoadTrackRigState(int32_t track_id, const char* json);

  // ── Real-time audio processing (zero allocation, lock-free) ─────────
  // Renders all active Studio tracks into out_l/out_r (adds or overwrites)
  // and captures armed input into the lock-free recording ring buffer.
  void Process(const float* in_l, const float* in_r,
               float* out_l, float* out_r, int num_frames);

  // Control thread drains recorded stereo audio from the SPSC ring buffer.
  int32_t DrainRecorded(float* out_l, float* out_r, int32_t max_frames);

  // Control thread drains queued external MIDI events emitted during playback.
  int32_t DrainMidiOut(QueuedMidiOut* out_events, int32_t max_events);

  // ── Deterministic Offline Bounce (Control thread, faster-than-realtime) ─
  // track_filter == -1 renders master mixdown; >= 0 renders isolated stem.
  int32_t RenderOffline(int64_t start_frame, int32_t num_frames,
                        int32_t track_filter, bool include_metronome,
                        float* out_l, float* out_r);

 private:
  TrackState* FindTrack(int32_t track_id);
  const TrackState* FindTrack(int32_t track_id) const;

  void RenderAudioClips(const TrackState& track, int64_t block_start,
                        float* buf_l, float* buf_r, int num_frames) const;
  void RenderMidiTrack(TrackState& track, int64_t block_start,
                       float* buf_l, float* buf_r, int num_frames,
                       bool emit_external);
  void PushRecordFrames(const float* l, const float* r, int num_frames);
  void PushMidiOut(uint8_t status, uint8_t d1, uint8_t d2, int32_t offset);

  double sample_rate_ = 48000.0;
  int max_block_size_ = 256;

  std::atomic<bool> playing_{false};
  std::atomic<bool> recording_{false};
  std::atomic<bool> loop_enabled_{false};
  std::atomic<bool> record_wet_{false};
  std::atomic<int64_t> position_frames_{0};
  std::atomic<int64_t> loop_start_frames_{0};
  std::atomic<int64_t> loop_end_frames_{0};
  std::atomic<float> bpm_{120.0f};
  std::atomic<int> numerator_{4};
  std::atomic<int> denominator_{4};
  std::atomic<int32_t> record_latency_comp_{0};

  int32_t next_track_id_ = 1;
  std::vector<std::unique_ptr<TrackState>> tracks_;
  std::unordered_map<int32_t, AudioClipData> clips_;

  // Pre-allocated audio-thread scratch buffers.
  std::vector<float> track_buf_l_;
  std::vector<float> track_buf_r_;
  std::vector<float> rig_out_l_;
  std::vector<float> rig_out_r_;

  // Lock-free SPSC recording ring buffer.
  std::vector<float> rec_ring_l_;
  std::vector<float> rec_ring_r_;
  std::atomic<size_t> rec_write_pos_{0};
  std::atomic<size_t> rec_read_pos_{0};

  // Lock-free SPSC external MIDI out queue.
  std::array<QueuedMidiOut, 1024> midi_out_ring_{};
  std::atomic<size_t> midi_out_write_{0};
  std::atomic<size_t> midi_out_read_{0};
};

// Encode stereo float audio as RIFF/WAVE (bit_depth: 16, 24, or 32 float).
// Optional peak normalization to -0.3 dBFS.
std::vector<uint8_t> EncodeStereoWav(const float* left, const float* right,
                                     int32_t num_frames, double sample_rate,
                                     int32_t bit_depth, bool normalize);

}  // namespace openaxe::studio
