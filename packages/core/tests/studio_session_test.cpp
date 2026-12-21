#include <cmath>
#include <cstdio>
#include <vector>

#include "openaxe/api.h"

namespace {

int g_failures = 0;

void Check(bool cond, const char* msg) {
  if (!cond) {
    std::fprintf(stderr, "FAIL: %s\n", msg);
    ++g_failures;
  }
}

bool Near(float a, float b, float eps = 1e-3f) { return std::fabs(a - b) <= eps; }

void TestAudioClipsFadesRecordingAndLoop() {
  OpenAxeSession* s = openaxe_session_create();
  openaxe_session_reset(s, 48000.0, 128);
  openaxe_session_set_bpm(s, 120.0f);
  openaxe_session_set_time_signature(s, 4, 4);

  constexpr int kClipLen = 256;
  std::vector<float> clip_l(kClipLen, 0.5f);
  std::vector<float> clip_r(kClipLen, 0.25f);
  Check(openaxe_session_put_clip(s, 10, clip_l.data(), clip_r.data(), kClipLen, 48000.0) == 1,
        "put_clip succeeds");

  int32_t t_aud = openaxe_session_add_track(s, OPENAXE_TRACK_AUDIO);
  Check(t_aud > 0, "add audio track succeeds");

  OpenAxeStudioClipPlacement pl{};
  pl.placement_id = 1;
  pl.clip_id = 10;
  pl.start_frame = 0;
  pl.offset_frame = 0;
  pl.length_frames = kClipLen;
  pl.gain = 1.0f;
  pl.fade_in_frames = 0;
  pl.fade_out_frames = 0;
  pl.muted = 0;
  openaxe_session_set_track_clips(s, t_aud, &pl, 1);

  // Play & record 128 frames.
  openaxe_session_set_loop(s, 0, 128, 1);
  openaxe_session_set_recording(s, 1);
  openaxe_session_play(s);

  std::vector<float> in_l(128, 0.75f), in_r(128, -0.5f);
  std::vector<float> out_l(128, 0.0f), out_r(128, 0.0f);
  openaxe_session_process(s, in_l.data(), in_r.data(), out_l.data(), out_r.data(), 128);

  Check(Near(out_l[64], 0.5f), "audio clip renders left channel");
  Check(Near(out_r[64], 0.25f), "audio clip renders right channel");
  Check(openaxe_session_position(s) == 0, "loop wraps position back to 0 at loop_end");

  std::vector<float> rec_l(128, 0.0f), rec_r(128, 0.0f);
  int32_t drained = openaxe_session_drain_recorded(s, rec_l.data(), rec_r.data(), 128);
  Check(drained == 128, "drain_recorded returns 128 captured frames");
  Check(Near(rec_l[10], 0.75f) && Near(rec_r[10], -0.5f), "recorded audio matches input");

  openaxe_session_destroy(s);
}

void TestMidiPlaybackFreezeAndOfflineBounce() {
  OpenAxeSession* s = openaxe_session_create();
  openaxe_session_reset(s, 48000.0, 128);

  // MIDI track with a note at frame 0.
  int32_t t_midi = openaxe_session_add_track(s, OPENAXE_TRACK_MIDI);
  OpenAxeStudioMidiNote note{};
  note.start_frame = 0;
  note.duration_frames = 256;
  note.pitch = 69;  // A4 440 Hz
  note.velocity = 110;
  note.channel = 0;
  openaxe_session_set_track_midi_notes(s, t_midi, &note, 1);

  // Offline render 512 frames of the MIDI stem + encode 24-bit normalized WAV.
  std::vector<float> mix_l(512, 0.0f), mix_r(512, 0.0f);
  int32_t rendered = openaxe_session_render_offline(s, 0, 512, t_midi, 0, mix_l.data(), mix_r.data());
  Check(rendered == 512, "offline render returns 512 frames");
  float peak = 0.0f;
  for (float v : mix_l) peak = std::max(peak, std::fabs(v));
  Check(peak > 0.05f, "offline MIDI track produces audible signal");

  int32_t wav_len = openaxe_encode_stereo_wav(mix_l.data(), mix_r.data(), 512, 48000.0, 24, 1,
                                              nullptr, 0);
  Check(wav_len == 44 + 512 * 2 * 3, "24-bit stereo WAV size is exact");
  std::vector<uint8_t> wav(static_cast<size_t>(wav_len));
  Check(openaxe_encode_stereo_wav(mix_l.data(), mix_r.data(), 512, 48000.0, 24, 1,
                                  wav.data(), wav_len) == wav_len,
        "WAV encode writes full buffer");
  Check(wav[0] == 'R' && wav[1] == 'I' && wav[2] == 'F' && wav[3] == 'F', "RIFF header valid");

  // External MIDI out queue test.
  openaxe_session_set_track_midi_target(s, t_midi, OPENAXE_MIDI_TARGET_EXTERNAL);
  openaxe_session_seek(s, 0);
  openaxe_session_play(s);
  std::vector<float> out_l(128, 0.0f), out_r(128, 0.0f);
  openaxe_session_process(s, nullptr, nullptr, out_l.data(), out_r.data(), 128);
  uint8_t packed[12]{};
  int32_t ev_count = openaxe_session_drain_midi_out(s, packed, 4);
  Check(ev_count == 1 && packed[0] == 0x90 && packed[1] == 69 && packed[2] == 110,
        "external MIDI out emits NoteOn A4");

  openaxe_session_destroy(s);
}

}  // namespace

int main() {
  TestAudioClipsFadesRecordingAndLoop();
  TestMidiPlaybackFreezeAndOfflineBounce();
  if (g_failures > 0) {
    std::fprintf(stderr, "%d failure(s)\n", g_failures);
    return 1;
  }
  return 0;
}
