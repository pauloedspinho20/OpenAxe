// extern "C" forwarders for the C++ SoundFont2 MIDI synthesizer.
// See the "Native C++ SoundFont2 MIDI synthesizer" section of api.h for the
// threading contract.
#include <new>

#include "openaxe/api.h"
#include "openaxe/midi_synth.h"

struct OpenAxeMidiSynth {
  openaxe::synth::MidiSynth synth;
};

namespace {
openaxe::synth::MidiSynth* S(OpenAxeMidiSynth* handle) {
  return handle != nullptr ? &handle->synth : nullptr;
}
}  // namespace

extern "C" {

OpenAxeMidiSynth* openaxe_synth_create(void) { return new OpenAxeMidiSynth(); }

void openaxe_synth_destroy(OpenAxeMidiSynth* synth) { delete synth; }

void openaxe_synth_reset(OpenAxeMidiSynth* synth, double sample_rate, int32_t max_block_size) {
  if (auto* s = S(synth)) s->Reset(sample_rate, max_block_size);
}

int32_t openaxe_synth_sf2_load_begin(OpenAxeMidiSynth* synth, int32_t total_bytes) {
  auto* s = S(synth);
  if (s == nullptr) return 0;
  try {
    return s->Sf2LoadBegin(total_bytes) ? 1 : 0;
  } catch (const std::bad_alloc&) {
    return 0;
  }
}

int32_t openaxe_synth_sf2_load_write(OpenAxeMidiSynth* synth, int32_t offset, const uint8_t* data,
                                     int32_t count) {
  auto* s = S(synth);
  return s != nullptr ? s->Sf2LoadWrite(offset, data, count) : 0;
}

int32_t openaxe_synth_sf2_load_end(OpenAxeMidiSynth* synth) {
  auto* s = S(synth);
  if (s == nullptr) return 0;
  try {
    return s->Sf2LoadEnd() ? 1 : 0;
  } catch (const std::bad_alloc&) {
    return 0;
  }
}

void openaxe_synth_sf2_unload(OpenAxeMidiSynth* synth) {
  if (auto* s = S(synth)) s->Sf2Unload();
}

int32_t openaxe_synth_has_sf2(OpenAxeMidiSynth* synth) {
  auto* s = S(synth);
  return s != nullptr && s->HasSf2() ? 1 : 0;
}

int32_t openaxe_synth_load_song(OpenAxeMidiSynth* synth, double duration_sec, int32_t track_count,
                                const int32_t* track_is_percussion, const double* event_times,
                                const int32_t* event_data, int32_t event_count,
                                const double* click_times, const int32_t* click_accents,
                                int32_t click_count) {
  auto* s = S(synth);
  if (s == nullptr) return 0;
  try {
    return s->LoadSong(duration_sec, track_count, track_is_percussion, event_times, event_data,
                       event_count, click_times, click_accents, click_count)
               ? 1
               : 0;
  } catch (const std::bad_alloc&) {
    return 0;
  }
}

void openaxe_synth_unload_song(OpenAxeMidiSynth* synth) {
  if (auto* s = S(synth)) s->UnloadSong();
}

int32_t openaxe_synth_has_song(OpenAxeMidiSynth* synth) {
  auto* s = S(synth);
  return s != nullptr && s->HasSong() ? 1 : 0;
}

double openaxe_synth_duration(OpenAxeMidiSynth* synth) {
  auto* s = S(synth);
  return s != nullptr ? s->DurationSeconds() : 0.0;
}

void openaxe_synth_play(OpenAxeMidiSynth* synth) {
  if (auto* s = S(synth)) s->Play();
}

void openaxe_synth_pause(OpenAxeMidiSynth* synth) {
  if (auto* s = S(synth)) s->Pause();
}

int32_t openaxe_synth_is_playing(OpenAxeMidiSynth* synth) {
  auto* s = S(synth);
  return s != nullptr && s->IsPlaying() ? 1 : 0;
}

void openaxe_synth_seek(OpenAxeMidiSynth* synth, double seconds) {
  if (auto* s = S(synth)) s->Seek(seconds);
}

double openaxe_synth_position(OpenAxeMidiSynth* synth) {
  auto* s = S(synth);
  return s != nullptr ? s->PositionSeconds() : 0.0;
}

void openaxe_synth_set_speed(OpenAxeMidiSynth* synth, float speed) {
  if (auto* s = S(synth)) s->SetSpeed(speed);
}

void openaxe_synth_set_semitones(OpenAxeMidiSynth* synth, int32_t semitones) {
  if (auto* s = S(synth)) s->SetSemitones(semitones);
}

void openaxe_synth_set_volume(OpenAxeMidiSynth* synth, float volume) {
  if (auto* s = S(synth)) s->SetVolume(volume);
}

void openaxe_synth_set_loop(OpenAxeMidiSynth* synth, double start_sec, double end_sec,
                            int32_t enabled) {
  if (auto* s = S(synth)) s->SetLoop(start_sec, end_sec, enabled != 0);
}

void openaxe_synth_set_count_in(OpenAxeMidiSynth* synth, int32_t clicks, float interval_seconds,
                                int32_t accent_every) {
  if (auto* s = S(synth)) s->SetCountIn(clicks, interval_seconds, accent_every);
}

int32_t openaxe_synth_is_counting(OpenAxeMidiSynth* synth) {
  auto* s = S(synth);
  return s != nullptr && s->IsCounting() ? 1 : 0;
}

void openaxe_synth_set_metronome(OpenAxeMidiSynth* synth, int32_t enabled, float volume) {
  if (auto* s = S(synth)) s->SetMetronome(enabled != 0, volume);
}

void openaxe_synth_set_track_mute(OpenAxeMidiSynth* synth, int32_t track, int32_t muted) {
  if (auto* s = S(synth)) s->SetTrackMute(track, muted != 0);
}

void openaxe_synth_set_track_solo(OpenAxeMidiSynth* synth, int32_t track, int32_t solo) {
  if (auto* s = S(synth)) s->SetTrackSolo(track, solo != 0);
}

void openaxe_synth_set_track_volume(OpenAxeMidiSynth* synth, int32_t track, float volume) {
  if (auto* s = S(synth)) s->SetTrackVolume(track, volume);
}

void openaxe_synth_set_track_pan(OpenAxeMidiSynth* synth, int32_t track, float pan) {
  if (auto* s = S(synth)) s->SetTrackPan(track, pan);
}

void openaxe_synth_set_track_program(OpenAxeMidiSynth* synth, int32_t track, int32_t program) {
  if (auto* s = S(synth)) s->SetTrackProgram(track, program);
}

void openaxe_synth_set_reverb_mix(OpenAxeMidiSynth* synth, float mix) {
  if (auto* s = S(synth)) s->SetReverbMix(mix);
}

void openaxe_synth_set_chorus_mix(OpenAxeMidiSynth* synth, float mix) {
  if (auto* s = S(synth)) s->SetChorusMix(mix);
}

float openaxe_synth_get_meter(OpenAxeMidiSynth* synth) {
  auto* s = S(synth);
  return s != nullptr ? s->Meter() : 0.0f;
}

void openaxe_synth_render(OpenAxeMidiSynth* synth, float* const* output, int32_t output_channels,
                          int32_t num_frames) {
  if (auto* s = S(synth)) s->Render(output, output_channels, num_frames);
}

}  // extern "C"
