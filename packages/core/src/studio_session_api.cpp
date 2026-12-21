#include <cstring>
#include <vector>

#include "openaxe/api.h"
#include "openaxe/studio_session.h"

struct OpenAxeSession {
  openaxe::studio::StudioSession impl;
};

extern "C" {

OpenAxeSession* openaxe_session_create(void) { return new OpenAxeSession(); }

void openaxe_session_destroy(OpenAxeSession* session) { delete session; }

void openaxe_session_reset(OpenAxeSession* session, double sample_rate, int32_t max_block_size) {
  if (session) session->impl.Reset(sample_rate, max_block_size);
}

void openaxe_session_play(OpenAxeSession* session) {
  if (session) session->impl.Play();
}

void openaxe_session_pause(OpenAxeSession* session) {
  if (session) session->impl.Pause();
}

void openaxe_session_stop(OpenAxeSession* session) {
  if (session) session->impl.Stop();
}

void openaxe_session_set_recording(OpenAxeSession* session, int32_t recording) {
  if (session) session->impl.SetRecording(recording != 0);
}

int32_t openaxe_session_is_playing(OpenAxeSession* session) {
  return session && session->impl.IsPlaying() ? 1 : 0;
}

int32_t openaxe_session_is_recording(OpenAxeSession* session) {
  return session && session->impl.IsRecording() ? 1 : 0;
}

void openaxe_session_seek(OpenAxeSession* session, int64_t frame) {
  if (session) session->impl.Seek(frame);
}

int64_t openaxe_session_position(OpenAxeSession* session) {
  return session ? session->impl.Position() : 0;
}

void openaxe_session_set_bpm(OpenAxeSession* session, float bpm) {
  if (session) session->impl.SetBpm(bpm);
}

void openaxe_session_set_time_signature(OpenAxeSession* session, int32_t numerator,
                                        int32_t denominator) {
  if (session) session->impl.SetTimeSignature(numerator, denominator);
}

void openaxe_session_set_loop(OpenAxeSession* session, int64_t start_frame, int64_t end_frame,
                              int32_t enabled) {
  if (session) session->impl.SetLoop(start_frame, end_frame, enabled != 0);
}

int32_t openaxe_session_put_clip(OpenAxeSession* session, int32_t clip_id,
                                 const float* left, const float* right,
                                 int32_t num_frames, double source_rate) {
  return session ? session->impl.PutClip(clip_id, left, right, num_frames, source_rate) : 0;
}

void openaxe_session_remove_clip(OpenAxeSession* session, int32_t clip_id) {
  if (session) session->impl.RemoveClip(clip_id);
}

int32_t openaxe_session_add_track(OpenAxeSession* session, int32_t kind) {
  if (!session) return -1;
  return session->impl.AddTrack(static_cast<openaxe::studio::TrackKind>(kind));
}

void openaxe_session_remove_track(OpenAxeSession* session, int32_t track_id) {
  if (session) session->impl.RemoveTrack(track_id);
}

void openaxe_session_clear_tracks(OpenAxeSession* session) {
  if (session) session->impl.ClearTracks();
}

void openaxe_session_set_track_volume(OpenAxeSession* session, int32_t track_id, float volume) {
  if (session) session->impl.SetTrackVolume(track_id, volume);
}

void openaxe_session_set_track_pan(OpenAxeSession* session, int32_t track_id, float pan) {
  if (session) session->impl.SetTrackPan(track_id, pan);
}

void openaxe_session_set_track_mute(OpenAxeSession* session, int32_t track_id, int32_t muted) {
  if (session) session->impl.SetTrackMute(track_id, muted != 0);
}

void openaxe_session_set_track_solo(OpenAxeSession* session, int32_t track_id, int32_t solo) {
  if (session) session->impl.SetTrackSolo(track_id, solo != 0);
}

void openaxe_session_set_track_armed(OpenAxeSession* session, int32_t track_id, int32_t armed) {
  if (session) session->impl.SetTrackArmed(track_id, armed != 0);
}

void openaxe_session_set_track_frozen(OpenAxeSession* session, int32_t track_id, int32_t frozen,
                                      int32_t frozen_clip_id) {
  if (session) session->impl.SetTrackFrozen(track_id, frozen != 0, frozen_clip_id);
}

void openaxe_session_set_track_midi_target(OpenAxeSession* session, int32_t track_id,
                                           int32_t target) {
  if (session) {
    session->impl.SetTrackMidiTarget(track_id, static_cast<openaxe::studio::MidiTarget>(target));
  }
}

float openaxe_session_get_track_meter(OpenAxeSession* session, int32_t track_id) {
  return session ? session->impl.GetTrackMeter(track_id) : 0.0f;
}

void openaxe_session_set_track_clips(OpenAxeSession* session, int32_t track_id,
                                     const OpenAxeStudioClipPlacement* clips, int32_t count) {
  if (!session) return;
  std::vector<openaxe::studio::ClipPlacement> vec;
  if (clips && count > 0) {
    vec.reserve(static_cast<size_t>(count));
    for (int32_t i = 0; i < count; ++i) {
      openaxe::studio::ClipPlacement p;
      p.placement_id = clips[i].placement_id;
      p.clip_id = clips[i].clip_id;
      p.start_frame = clips[i].start_frame;
      p.offset_frame = clips[i].offset_frame;
      p.length_frames = clips[i].length_frames;
      p.gain = clips[i].gain;
      p.fade_in_frames = clips[i].fade_in_frames;
      p.fade_out_frames = clips[i].fade_out_frames;
      p.muted = clips[i].muted != 0;
      vec.push_back(p);
    }
  }
  session->impl.SetTrackClips(track_id, std::move(vec));
}

void openaxe_session_set_track_midi_notes(OpenAxeSession* session, int32_t track_id,
                                          const OpenAxeStudioMidiNote* notes, int32_t count) {
  if (!session) return;
  std::vector<openaxe::studio::MidiNoteEvent> vec;
  if (notes && count > 0) {
    vec.reserve(static_cast<size_t>(count));
    for (int32_t i = 0; i < count; ++i) {
      openaxe::studio::MidiNoteEvent n;
      n.start_frame = notes[i].start_frame;
      n.duration_frames = notes[i].duration_frames;
      n.pitch = static_cast<uint8_t>(notes[i].pitch & 0x7F);
      n.velocity = static_cast<uint8_t>(notes[i].velocity & 0x7F);
      n.channel = static_cast<uint8_t>(notes[i].channel & 0x0F);
      vec.push_back(n);
    }
  }
  session->impl.SetTrackMidiNotes(track_id, std::move(vec));
}

int32_t openaxe_session_track_load_rig_state(OpenAxeSession* session, int32_t track_id,
                                             const char* json) {
  return session ? session->impl.LoadTrackRigState(track_id, json) : 0;
}

void openaxe_session_process(OpenAxeSession* session,
                             const float* in_l, const float* in_r,
                             float* out_l, float* out_r, int32_t num_frames) {
  if (session) session->impl.Process(in_l, in_r, out_l, out_r, num_frames);
}

int32_t openaxe_session_drain_recorded(OpenAxeSession* session,
                                       float* out_l, float* out_r, int32_t max_frames) {
  return session ? session->impl.DrainRecorded(out_l, out_r, max_frames) : 0;
}

int32_t openaxe_session_drain_midi_out(OpenAxeSession* session,
                                       uint8_t* out_packed_bytes, int32_t max_events) {
  if (!session || !out_packed_bytes || max_events <= 0) return 0;
  std::vector<openaxe::studio::QueuedMidiOut> tmp(static_cast<size_t>(max_events));
  const int32_t n = session->impl.DrainMidiOut(tmp.data(), max_events);
  for (int32_t i = 0; i < n; ++i) {
    out_packed_bytes[i * 3 + 0] = tmp[static_cast<size_t>(i)].status;
    out_packed_bytes[i * 3 + 1] = tmp[static_cast<size_t>(i)].data1;
    out_packed_bytes[i * 3 + 2] = tmp[static_cast<size_t>(i)].data2;
  }
  return n;
}

int32_t openaxe_session_render_offline(OpenAxeSession* session, int64_t start_frame,
                                       int32_t num_frames, int32_t track_filter,
                                       int32_t include_metronome,
                                       float* out_l, float* out_r) {
  if (!session) return 0;
  return session->impl.RenderOffline(start_frame, num_frames, track_filter,
                                     include_metronome != 0, out_l, out_r);
}

int32_t openaxe_encode_stereo_wav(const float* left, const float* right,
                                  int32_t num_frames, double sample_rate,
                                  int32_t bit_depth, int32_t normalize,
                                  uint8_t* out_bytes, int32_t capacity) {
  const auto wav = openaxe::studio::EncodeStereoWav(left, right, num_frames, sample_rate,
                                                    bit_depth, normalize != 0);
  const int32_t needed = static_cast<int32_t>(wav.size());
  if (!out_bytes) return needed;
  if (capacity < needed) return -1;
  if (needed > 0) std::memcpy(out_bytes, wav.data(), static_cast<size_t>(needed));
  return needed;
}

}  // extern "C"
