#include "openaxe/studio_session.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "serialization/rig_state.h"

namespace openaxe::studio {
namespace {

constexpr float kTwoPi = 6.28318530717958647692f;
constexpr float kHalfPi = 1.57079632679489661923f;
constexpr double kMeterHoldSeconds = 0.12;

void EqualPowerBalance(float pan, float& gl, float& gr) {
  const float p = std::clamp(pan, -1.0f, 1.0f);
  const float angle = (p + 1.0f) * 0.5f * kHalfPi;
  constexpr float kInvCenter = 1.4142135623730950488f;
  gl = std::min(1.0f, std::cos(angle) * kInvCenter);
  gr = std::min(1.0f, std::sin(angle) * kInvCenter);
}

float MidiNoteToHz(uint8_t note) {
  return 440.0f * std::pow(2.0f, (static_cast<float>(note) - 69.0f) / 12.0f);
}

}  // namespace

StudioSession::StudioSession() {
  rec_ring_l_.assign(kRecordRingCapacity, 0.0f);
  rec_ring_r_.assign(kRecordRingCapacity, 0.0f);
  Reset(48000.0, 256);
}

void StudioSession::Reset(double sample_rate, int max_block_size) {
  sample_rate_ = sample_rate > 0.0 ? sample_rate : 48000.0;
  max_block_size_ = std::max(64, max_block_size);
  track_buf_l_.assign(static_cast<size_t>(max_block_size_), 0.0f);
  track_buf_r_.assign(static_cast<size_t>(max_block_size_), 0.0f);
  rig_out_l_.assign(static_cast<size_t>(max_block_size_), 0.0f);
  rig_out_r_.assign(static_cast<size_t>(max_block_size_), 0.0f);
  for (auto& t : tracks_) {
    if (t->rig) t->rig->Reset(sample_rate_, max_block_size_);
    t->meter_hold = 0;
    t->meter.store(0.0f, std::memory_order_relaxed);
    for (auto& v : t->voices) v.active = false;
  }
}

void StudioSession::Play() { playing_.store(true, std::memory_order_relaxed); }

void StudioSession::Pause() {
  playing_.store(false, std::memory_order_relaxed);
  recording_.store(false, std::memory_order_relaxed);
}

void StudioSession::Stop() {
  playing_.store(false, std::memory_order_relaxed);
  recording_.store(false, std::memory_order_relaxed);
  position_frames_.store(0, std::memory_order_relaxed);
}

void StudioSession::SetRecording(bool recording) {
  recording_.store(recording, std::memory_order_relaxed);
}

bool StudioSession::IsPlaying() const { return playing_.load(std::memory_order_relaxed); }

bool StudioSession::IsRecording() const { return recording_.load(std::memory_order_relaxed); }

void StudioSession::Seek(int64_t frame) {
  position_frames_.store(std::max<int64_t>(0, frame), std::memory_order_relaxed);
}

int64_t StudioSession::Position() const { return position_frames_.load(std::memory_order_relaxed); }

void StudioSession::SetBpm(float bpm) {
  if (!std::isfinite(bpm)) bpm = 120.0f;
  bpm_.store(std::clamp(bpm, 30.0f, 300.0f), std::memory_order_relaxed);
}

float StudioSession::Bpm() const { return bpm_.load(std::memory_order_relaxed); }

void StudioSession::SetTimeSignature(int numerator, int denominator) {
  numerator_.store(std::clamp(numerator, 1, 64), std::memory_order_relaxed);
  denominator_.store(std::clamp(denominator, 1, 64), std::memory_order_relaxed);
}

void StudioSession::SetLoop(int64_t start_frame, int64_t end_frame, bool enabled) {
  const int64_t s = std::max<int64_t>(0, start_frame);
  const int64_t e = std::max(s, end_frame);
  loop_start_frames_.store(s, std::memory_order_relaxed);
  loop_end_frames_.store(e, std::memory_order_relaxed);
  loop_enabled_.store(enabled && e > s, std::memory_order_relaxed);
}

void StudioSession::SetRecordWet(bool wet) { record_wet_.store(wet, std::memory_order_relaxed); }

void StudioSession::SetRecordLatencyCompensation(int32_t samples) {
  record_latency_comp_.store(std::max(0, samples), std::memory_order_relaxed);
}

int32_t StudioSession::PutClip(int32_t clip_id, const float* left, const float* right,
                               int32_t num_frames, double source_rate) {
  if (clip_id <= 0 || !left || num_frames <= 0 || source_rate <= 0.0) return 0;
  AudioClipData data;
  data.id = clip_id;
  data.source_rate = source_rate;
  data.l.assign(left, left + num_frames);
  if (right) {
    data.r.assign(right, right + num_frames);
  } else {
    data.r = data.l;
  }
  clips_[clip_id] = std::move(data);
  return 1;
}

void StudioSession::RemoveClip(int32_t clip_id) { clips_.erase(clip_id); }

int32_t StudioSession::AddTrack(TrackKind kind) {
  if (static_cast<int>(tracks_.size()) >= kMaxTracks) return -1;
  auto track = std::make_unique<TrackState>();
  track->id = next_track_id_++;
  track->kind = kind;
  if (kind == TrackKind::kRig) {
    track->rig = std::make_unique<engine::AudioEngine>();
    track->rig->Reset(sample_rate_, max_block_size_);
  }
  const int32_t id = track->id;
  tracks_.push_back(std::move(track));
  return id;
}

void StudioSession::RemoveTrack(int32_t track_id) {
  tracks_.erase(
      std::remove_if(tracks_.begin(), tracks_.end(),
                     [track_id](const auto& t) { return t->id == track_id; }),
      tracks_.end());
}

void StudioSession::ClearTracks() { tracks_.clear(); }

TrackState* StudioSession::FindTrack(int32_t track_id) {
  for (auto& t : tracks_) {
    if (t->id == track_id) return t.get();
  }
  return nullptr;
}

const TrackState* StudioSession::FindTrack(int32_t track_id) const {
  for (const auto& t : tracks_) {
    if (t->id == track_id) return t.get();
  }
  return nullptr;
}

void StudioSession::SetTrackVolume(int32_t track_id, float volume) {
  if (auto* t = FindTrack(track_id)) {
    t->volume.store(std::clamp(volume, 0.0f, 1.5f), std::memory_order_relaxed);
  }
}

void StudioSession::SetTrackPan(int32_t track_id, float pan) {
  if (auto* t = FindTrack(track_id)) {
    t->pan.store(std::clamp(pan, -1.0f, 1.0f), std::memory_order_relaxed);
  }
}

void StudioSession::SetTrackMute(int32_t track_id, bool muted) {
  if (auto* t = FindTrack(track_id)) t->mute.store(muted, std::memory_order_relaxed);
}

void StudioSession::SetTrackSolo(int32_t track_id, bool solo) {
  if (auto* t = FindTrack(track_id)) t->solo.store(solo, std::memory_order_relaxed);
}

void StudioSession::SetTrackArmed(int32_t track_id, bool armed) {
  if (auto* t = FindTrack(track_id)) t->armed.store(armed, std::memory_order_relaxed);
}

void StudioSession::SetTrackFrozen(int32_t track_id, bool frozen, int32_t frozen_clip_id) {
  if (auto* t = FindTrack(track_id)) {
    t->frozen_clip_id = frozen_clip_id;
    t->frozen.store(frozen, std::memory_order_relaxed);
  }
}

void StudioSession::SetTrackMidiTarget(int32_t track_id, MidiTarget target) {
  if (auto* t = FindTrack(track_id)) t->midi_target = target;
}

float StudioSession::GetTrackMeter(int32_t track_id) const {
  const auto* t = FindTrack(track_id);
  return t ? t->meter.load(std::memory_order_relaxed) : 0.0f;
}

void StudioSession::SetTrackClips(int32_t track_id, std::vector<ClipPlacement> clips) {
  if (auto* t = FindTrack(track_id)) t->clips = std::move(clips);
}

void StudioSession::SetTrackMidiNotes(int32_t track_id, std::vector<MidiNoteEvent> notes) {
  if (auto* t = FindTrack(track_id)) {
    std::sort(notes.begin(), notes.end(),
              [](const MidiNoteEvent& a, const MidiNoteEvent& b) {
                return a.start_frame < b.start_frame;
              });
    t->midi_notes = std::move(notes);
  }
}

int32_t StudioSession::LoadTrackRigState(int32_t track_id, const char* json) {
  auto* t = FindTrack(track_id);
  if (!t || !json) return 0;
  if (!t->rig) {
    t->rig = std::make_unique<engine::AudioEngine>();
    t->rig->Reset(sample_rate_, max_block_size_);
  }
  const auto outcome = openaxe::state::LoadState(*t->rig, json);
  if (outcome.error != openaxe::state::LoadError::kNone) return 0;
  t->rig->Reset(sample_rate_, max_block_size_);
  return 1;
}

void StudioSession::RenderAudioClips(const TrackState& track, int64_t block_start,
                                     float* buf_l, float* buf_r, int num_frames) const {
  std::fill_n(buf_l, num_frames, 0.0f);
  std::fill_n(buf_r, num_frames, 0.0f);

  // If track is frozen and has a frozen clip, play that single stem from frame 0.
  if (track.frozen.load(std::memory_order_relaxed) && track.frozen_clip_id > 0) {
    auto it = clips_.find(track.frozen_clip_id);
    if (it == clips_.end()) return;
    const auto& clip = it->second;
    const int64_t clip_len = static_cast<int64_t>(clip.l.size());
    for (int i = 0; i < num_frames; ++i) {
      const int64_t f = block_start + i;
      if (f >= 0 && f < clip_len) {
        buf_l[i] = clip.l[static_cast<size_t>(f)];
        buf_r[i] = clip.r[static_cast<size_t>(f)];
      }
    }
    return;
  }

  const int64_t block_end = block_start + num_frames;
  for (const auto& p : track.clips) {
    if (p.muted || p.length_frames <= 0) continue;
    const int64_t p_end = p.start_frame + p.length_frames;
    if (p_end <= block_start || p.start_frame >= block_end) continue;

    auto it = clips_.find(p.clip_id);
    if (it == clips_.end()) continue;
    const auto& clip = it->second;
    const int64_t src_len = static_cast<int64_t>(clip.l.size());

    const int64_t seg_start = std::max(block_start, p.start_frame);
    const int64_t seg_end = std::min(block_end, p_end);
    for (int64_t f = seg_start; f < seg_end; ++f) {
      const int64_t rel = f - p.start_frame;
      const int64_t src_idx = p.offset_frame + rel;
      if (src_idx < 0 || src_idx >= src_len) continue;

      float env = p.gain;
      if (p.fade_in_frames > 0 && rel < p.fade_in_frames) {
        env *= static_cast<float>(rel) / static_cast<float>(p.fade_in_frames);
      }
      const int64_t dist_end = p.length_frames - rel;
      if (p.fade_out_frames > 0 && dist_end < p.fade_out_frames) {
        env *= static_cast<float>(dist_end) / static_cast<float>(p.fade_out_frames);
      }

      const int out_i = static_cast<int>(f - block_start);
      buf_l[out_i] += clip.l[static_cast<size_t>(src_idx)] * env;
      buf_r[out_i] += clip.r[static_cast<size_t>(src_idx)] * env;
    }
  }
}

void StudioSession::RenderMidiTrack(TrackState& track, int64_t block_start,
                                    float* buf_l, float* buf_r, int num_frames,
                                    bool emit_external) {
  std::fill_n(buf_l, num_frames, 0.0f);
  std::fill_n(buf_r, num_frames, 0.0f);
  const int64_t block_end = block_start + num_frames;

  // Trigger NoteOn / NoteOff events falling inside [block_start, block_end).
  for (const auto& note : track.midi_notes) {
    if (note.start_frame >= block_start && note.start_frame < block_end) {
      const int32_t offset = static_cast<int32_t>(note.start_frame - block_start);
      if (emit_external && track.midi_target == MidiTarget::kExternal) {
        PushMidiOut(static_cast<uint8_t>(0x90 | (note.channel & 0x0F)),
                    note.pitch, note.velocity, offset);
      } else {
        // Allocate voice in built-in poly synth.
        SimpleMidiVoice* slot = &track.voices[0];
        for (auto& v : track.voices) {
          if (!v.active) {
            slot = &v;
            break;
          }
        }
        slot->active = true;
        slot->pitch = note.pitch;
        slot->channel = note.channel;
        slot->velocity = static_cast<float>(note.velocity) / 127.0f;
        slot->phase = 0.0f;
        slot->phase_inc = kTwoPi * MidiNoteToHz(note.pitch) / static_cast<float>(sample_rate_);
        slot->env = 0.0f;
        slot->releasing = false;
      }
    }
    const int64_t note_end = note.start_frame + std::max<int64_t>(1, note.duration_frames);
    if (note_end >= block_start && note_end < block_end) {
      const int32_t offset = static_cast<int32_t>(note_end - block_start);
      if (emit_external && track.midi_target == MidiTarget::kExternal) {
        PushMidiOut(static_cast<uint8_t>(0x80 | (note.channel & 0x0F)),
                    note.pitch, 0, offset);
      } else {
        for (auto& v : track.voices) {
          if (v.active && v.pitch == note.pitch && v.channel == note.channel) {
            v.releasing = true;
          }
        }
      }
    }
  }

  if (track.midi_target == MidiTarget::kExternal) return;

  const float attack = 1.0f / std::max(1.0f, static_cast<float>(0.004 * sample_rate_));
  const float release = 1.0f / std::max(1.0f, static_cast<float>(0.080 * sample_rate_));

  for (int i = 0; i < num_frames; ++i) {
    float mix = 0.0f;
    for (auto& v : track.voices) {
      if (!v.active) continue;
      if (v.releasing) {
        v.env -= release;
        if (v.env <= 0.0f) {
          v.active = false;
          continue;
        }
      } else {
        v.env = std::min(1.0f, v.env + attack);
      }
      // Warm electric-piano/synth harmonic blend (fundamental + soft 2nd harmonic).
      const float s = (0.75f * std::sin(v.phase) + 0.25f * std::sin(2.0f * v.phase)) *
                      v.env * v.velocity * 0.22f;
      mix += s;
      v.phase += v.phase_inc;
      if (v.phase >= kTwoPi) v.phase -= kTwoPi;
    }
    buf_l[i] = mix;
    buf_r[i] = mix;
  }
}

void StudioSession::PushRecordFrames(const float* l, const float* r, int num_frames) {
  size_t w = rec_write_pos_.load(std::memory_order_relaxed);
  const size_t rd = rec_read_pos_.load(std::memory_order_acquire);
  for (int i = 0; i < num_frames; ++i) {
    const size_t next_w = (w + 1) % kRecordRingCapacity;
    if (next_w == rd) break;  // ring full — drop newest rather than blocking
    rec_ring_l_[w] = l ? l[i] : 0.0f;
    rec_ring_r_[w] = r ? r[i] : (l ? l[i] : 0.0f);
    w = next_w;
  }
  rec_write_pos_.store(w, std::memory_order_release);
}

int32_t StudioSession::DrainRecorded(float* out_l, float* out_r, int32_t max_frames) {
  if (max_frames <= 0) return 0;
  size_t r = rec_read_pos_.load(std::memory_order_relaxed);
  const size_t w = rec_write_pos_.load(std::memory_order_acquire);
  int32_t count = 0;
  while (r != w && count < max_frames) {
    if (out_l) out_l[count] = rec_ring_l_[r];
    if (out_r) out_r[count] = rec_ring_r_[r];
    r = (r + 1) % kRecordRingCapacity;
    ++count;
  }
  rec_read_pos_.store(r, std::memory_order_release);
  return count;
}

void StudioSession::PushMidiOut(uint8_t status, uint8_t d1, uint8_t d2, int32_t offset) {
  const size_t cap = midi_out_ring_.size();
  const size_t w = midi_out_write_.load(std::memory_order_relaxed);
  const size_t next_w = (w + 1) % cap;
  if (next_w == midi_out_read_.load(std::memory_order_acquire)) return;
  midi_out_ring_[w] = {status, d1, d2, offset};
  midi_out_write_.store(next_w, std::memory_order_release);
}

int32_t StudioSession::DrainMidiOut(QueuedMidiOut* out_events, int32_t max_events) {
  if (!out_events || max_events <= 0) return 0;
  const size_t cap = midi_out_ring_.size();
  size_t r = midi_out_read_.load(std::memory_order_relaxed);
  const size_t w = midi_out_write_.load(std::memory_order_acquire);
  int32_t count = 0;
  while (r != w && count < max_events) {
    out_events[count++] = midi_out_ring_[r];
    r = (r + 1) % cap;
  }
  midi_out_read_.store(r, std::memory_order_release);
  return count;
}

void StudioSession::Process(const float* in_l, const float* in_r,
                            float* out_l, float* out_r, int num_frames) {
  if (num_frames <= 0) return;
  const int n = std::min(num_frames, max_block_size_);
  if (out_l) std::fill_n(out_l, n, 0.0f);
  if (out_r) std::fill_n(out_r, n, 0.0f);

  if (!playing_.load(std::memory_order_relaxed)) return;

  const int64_t pos = position_frames_.load(std::memory_order_relaxed);
  const bool rec = recording_.load(std::memory_order_relaxed);
  if (rec && in_l) {
    PushRecordFrames(in_l, in_r, n);
  }

  bool any_solo = false;
  for (const auto& t : tracks_) {
    any_solo |= t->solo.load(std::memory_order_relaxed);
  }

  const int meter_window = static_cast<int>(kMeterHoldSeconds * sample_rate_);

  for (auto& t : tracks_) {
    const bool muted = t->mute.load(std::memory_order_relaxed);
    const bool solo = t->solo.load(std::memory_order_relaxed);
    const bool audible = !muted && (!any_solo || solo);
    if (!audible) {
      t->meter.store(0.0f, std::memory_order_relaxed);
      continue;
    }

    if (t->kind == TrackKind::kMidi) {
      RenderMidiTrack(*t, pos, track_buf_l_.data(), track_buf_r_.data(), n, true);
    } else {
      RenderAudioClips(*t, pos, track_buf_l_.data(), track_buf_r_.data(), n);
      // For live Rig tracks (not frozen), run dry DI clip audio through the track's OpenAxeGraph.
      if (t->kind == TrackKind::kRig && !t->frozen.load(std::memory_order_relaxed) && t->rig) {
        const float* rig_in[2] = {track_buf_l_.data(), track_buf_r_.data()};
        float* rig_out[2] = {rig_out_l_.data(), rig_out_r_.data()};
        t->rig->Process(rig_in, 2, rig_out, 2, n);
        std::memcpy(track_buf_l_.data(), rig_out_l_.data(), static_cast<size_t>(n) * sizeof(float));
        std::memcpy(track_buf_r_.data(), rig_out_r_.data(), static_cast<size_t>(n) * sizeof(float));
      }
    }

    const float vol = t->volume.load(std::memory_order_relaxed);
    float gl = 1.0f, gr = 1.0f;
    EqualPowerBalance(t->pan.load(std::memory_order_relaxed), gl, gr);
    const float gain_l = vol * gl;
    const float gain_r = vol * gr;

    float peak = 0.0f;
    for (int i = 0; i < n; ++i) {
      const float sl = track_buf_l_[static_cast<size_t>(i)] * gain_l;
      const float sr = track_buf_r_[static_cast<size_t>(i)] * gain_r;
      if (out_l) out_l[i] += sl;
      if (out_r) out_r[i] += sr;
      const float m = std::max(std::abs(sl), std::abs(sr));
      if (m > peak) peak = m;
    }

    const float held = t->meter.load(std::memory_order_relaxed);
    if (peak >= held || t->meter_hold >= meter_window) {
      t->meter.store(peak, std::memory_order_relaxed);
      t->meter_hold = 0;
    } else {
      t->meter_hold += n;
    }
  }

  int64_t next_pos = pos + n;
  if (loop_enabled_.load(std::memory_order_relaxed)) {
    const int64_t ls = loop_start_frames_.load(std::memory_order_relaxed);
    const int64_t le = loop_end_frames_.load(std::memory_order_relaxed);
    if (le > ls && next_pos >= le) {
      next_pos = ls + (next_pos - le) % (le - ls);
    }
  }
  position_frames_.store(next_pos, std::memory_order_relaxed);
}

int32_t StudioSession::RenderOffline(int64_t start_frame, int32_t num_frames,
                                     int32_t track_filter, bool include_metronome,
                                     float* out_l, float* out_r) {
  if (!out_l || !out_r || num_frames <= 0) return 0;
  std::fill_n(out_l, num_frames, 0.0f);
  std::fill_n(out_r, num_frames, 0.0f);

  const int chunk_cap = std::min(256, max_block_size_);
  std::vector<float> tmp_l(static_cast<size_t>(chunk_cap), 0.0f);
  std::vector<float> tmp_r(static_cast<size_t>(chunk_cap), 0.0f);
  std::vector<float> rig_l(static_cast<size_t>(chunk_cap), 0.0f);
  std::vector<float> rig_r(static_cast<size_t>(chunk_cap), 0.0f);

  core::Metronome click;
  if (include_metronome) {
    click.Reset(sample_rate_);
    click.SetBpm(bpm_.load(std::memory_order_relaxed));
    click.SetTimeSignature(numerator_.load(std::memory_order_relaxed),
                           denominator_.load(std::memory_order_relaxed));
    click.SetVolume(0.5f);
    click.SetEnabled(true);
  }

  bool any_solo = false;
  if (track_filter < 0) {
    for (const auto& t : tracks_) {
      any_solo |= t->solo.load(std::memory_order_relaxed);
    }
  }

  for (auto& t : tracks_) {
    for (auto& v : t->voices) v.active = false;
  }

  int32_t done = 0;
  while (done < num_frames) {
    const int n = std::min(chunk_cap, num_frames - done);
    const int64_t cur = start_frame + done;

    for (auto& t : tracks_) {
      if (track_filter >= 0) {
        if (t->id != track_filter) continue;
      } else {
        const bool muted = t->mute.load(std::memory_order_relaxed);
        const bool solo = t->solo.load(std::memory_order_relaxed);
        if (muted || (any_solo && !solo)) continue;
      }

      if (t->kind == TrackKind::kMidi) {
        RenderMidiTrack(*t, cur, tmp_l.data(), tmp_r.data(), n, false);
      } else {
        RenderAudioClips(*t, cur, tmp_l.data(), tmp_r.data(), n);
        if (t->kind == TrackKind::kRig && !t->frozen.load(std::memory_order_relaxed) && t->rig) {
          const float* in_ptrs[2] = {tmp_l.data(), tmp_r.data()};
          float* out_ptrs[2] = {rig_l.data(), rig_r.data()};
          t->rig->Process(in_ptrs, 2, out_ptrs, 2, n);
          std::memcpy(tmp_l.data(), rig_l.data(), static_cast<size_t>(n) * sizeof(float));
          std::memcpy(tmp_r.data(), rig_r.data(), static_cast<size_t>(n) * sizeof(float));
        }
      }

      const float vol = t->volume.load(std::memory_order_relaxed);
      float gl = 1.0f, gr = 1.0f;
      EqualPowerBalance(t->pan.load(std::memory_order_relaxed), gl, gr);
      const float gain_l = vol * gl;
      const float gain_r = vol * gr;
      for (int i = 0; i < n; ++i) {
        out_l[done + i] += tmp_l[static_cast<size_t>(i)] * gain_l;
        out_r[done + i] += tmp_r[static_cast<size_t>(i)] * gain_r;
      }
    }

    if (include_metronome) {
      click.Render(tmp_l.data(), tmp_r.data(), n);
      for (int i = 0; i < n; ++i) {
        out_l[done + i] += tmp_l[static_cast<size_t>(i)];
        out_r[done + i] += tmp_r[static_cast<size_t>(i)];
      }
    }

    done += n;
  }

  return num_frames;
}

std::vector<uint8_t> EncodeStereoWav(const float* left, const float* right,
                                     int32_t num_frames, double sample_rate,
                                     int32_t bit_depth, bool normalize) {
  if (!left || !right || num_frames <= 0 || sample_rate <= 0.0) return {};
  const int32_t bits = (bit_depth == 16 || bit_depth == 24 || bit_depth == 32) ? bit_depth : 24;
  const uint16_t audio_fmt = (bits == 32) ? 3 : 1;  // 3 = IEEE float, 1 = PCM
  const uint16_t channels = 2;
  const uint32_t sr = static_cast<uint32_t>(std::llround(sample_rate));
  const uint16_t bytes_per_sample = static_cast<uint16_t>(bits / 8);
  const uint16_t block_align = static_cast<uint16_t>(channels * bytes_per_sample);
  const uint32_t byte_rate = sr * block_align;
  const uint32_t data_bytes = static_cast<uint32_t>(num_frames) * block_align;
  const uint32_t riff_size = 36u + data_bytes;

  float scale = 1.0f;
  if (normalize) {
    float peak = 0.0f;
    for (int32_t i = 0; i < num_frames; ++i) {
      peak = std::max(peak, std::max(std::abs(left[i]), std::abs(right[i])));
    }
    if (peak > 1e-6f) {
      scale = 0.96605f / peak;  // -0.3 dBFS
    }
  }

  std::vector<uint8_t> wav;
  wav.reserve(44u + data_bytes);
  auto push_u16 = [&](uint16_t v) {
    wav.push_back(static_cast<uint8_t>(v & 0xFF));
    wav.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
  };
  auto push_u32 = [&](uint32_t v) {
    wav.push_back(static_cast<uint8_t>(v & 0xFF));
    wav.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
    wav.push_back(static_cast<uint8_t>((v >> 16) & 0xFF));
    wav.push_back(static_cast<uint8_t>((v >> 24) & 0xFF));
  };
  auto push_tag = [&](const char tag[4]) {
    for (int i = 0; i < 4; ++i) wav.push_back(static_cast<uint8_t>(tag[i]));
  };

  push_tag("RIFF");
  push_u32(riff_size);
  push_tag("WAVE");
  push_tag("fmt ");
  push_u32(16);
  push_u16(audio_fmt);
  push_u16(channels);
  push_u32(sr);
  push_u32(byte_rate);
  push_u16(block_align);
  push_u16(static_cast<uint16_t>(bits));
  push_tag("data");
  push_u32(data_bytes);

  auto write_sample = [&](float s) {
    const float v = std::clamp(s * scale, -1.0f, 1.0f);
    if (bits == 16) {
      const int16_t q = static_cast<int16_t>(std::lrintf(v * 32767.0f));
      push_u16(static_cast<uint16_t>(q));
    } else if (bits == 24) {
      const int32_t q = static_cast<int32_t>(std::lrintf(v * 8388607.0f));
      wav.push_back(static_cast<uint8_t>(q & 0xFF));
      wav.push_back(static_cast<uint8_t>((q >> 8) & 0xFF));
      wav.push_back(static_cast<uint8_t>((q >> 16) & 0xFF));
    } else {
      uint32_t raw = 0;
      std::memcpy(&raw, &v, sizeof(float));
      push_u32(raw);
    }
  };

  for (int32_t i = 0; i < num_frames; ++i) {
    write_sample(left[i]);
    write_sample(right[i]);
  }
  return wav;
}

}  // namespace openaxe::studio
