#include "openaxe/midi_synth.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "openaxe/generated/enabled_blocks.h"
#if OPENAXE_BLOCK_CHORUS_COMPILED
#include "openaxe/dsp/chorus.h"
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
#include "openaxe/dsp/room_reverb.h"
#endif

// TinySoundFont (MIT) — single-header SF2 synthesizer, compiled here only.
#if defined(__clang__) || defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#pragma GCC diagnostic ignored "-Wsign-conversion"
#pragma GCC diagnostic ignored "-Wconversion"
#pragma GCC diagnostic ignored "-Wdouble-promotion"
#endif
#define TSF_NO_STDIO
#define TSF_IMPLEMENTATION
#include "tsf.h"
#if defined(__clang__) || defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

namespace openaxe::synth {

namespace {

constexpr int kSubBlockFrames = 64;
constexpr float kPi = 3.14159265358979323846f;
constexpr int kMaxVoices = 128;

// RoomReverb parameter indices (see room_reverb.cpp).
constexpr int kRevDryLevel = 0;
constexpr int kRevEarlyLevel = 1;
constexpr int kRevEarlySend = 2;
constexpr int kRevLateLevel = 3;
constexpr int kRevSize = 4;
constexpr int kRevWidth = 5;
constexpr int kRevPredelay = 6;
constexpr int kRevDecay = 7;
constexpr int kRevDiffuse = 8;
constexpr int kRevInHighCut = 11;
constexpr int kRevEarlyDamp = 12;
constexpr int kRevLateDamp = 13;
constexpr int kRevWetLevel = 17;

// Chorus parameter indices (see chorus.cpp).
constexpr int kChorusRate = 0;
constexpr int kChorusDepth = 1;
constexpr int kChorusDelay = 2;
constexpr int kChorusFeedback = 3;
constexpr int kChorusStereo = 4;

inline float CcGainCurve(uint8_t cc7, uint8_t cc11) {
  const float norm = (static_cast<float>(cc7) / 127.0f) * (static_cast<float>(cc11) / 127.0f);
  return norm * norm * norm;
}

inline float SoftClip(float x) {
  const float ax = std::fabs(x);
  if (ax <= 0.95f) return x;
  return std::copysign(0.95f + 0.05f * std::tanh((ax - 0.95f) / 0.05f), x);
}

}  // namespace

class FxChain {
 public:
  void Reset(double sample_rate) {
#if OPENAXE_BLOCK_CHORUS_COMPILED
    chorus.Reset(sample_rate);
    chorus.SetParam(kChorusRate, 0.35f);
    chorus.SetParam(kChorusDepth, 1.2f);
    chorus.SetParam(kChorusDelay, 6.5f);
    chorus.SetParam(kChorusFeedback, 0.08f);
    chorus.SetParam(kChorusStereo, 1.0f);
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
    reverb.Reset(sample_rate);
    reverb.SetParam(kRevDryLevel, 0.0f);
    reverb.SetParam(kRevEarlyLevel, 45.0f);
    reverb.SetParam(kRevEarlySend, 40.0f);
    reverb.SetParam(kRevLateLevel, 65.0f);
    reverb.SetParam(kRevSize, 14.0f);
    reverb.SetParam(kRevWidth, 110.0f);
    reverb.SetParam(kRevPredelay, 8.0f);
    reverb.SetParam(kRevDecay, 0.95f);
    reverb.SetParam(kRevDiffuse, 75.0f);
    reverb.SetParam(kRevInHighCut, 10000.0f);
    reverb.SetParam(kRevEarlyDamp, 8000.0f);
    reverb.SetParam(kRevLateDamp, 5500.0f);
    reverb.SetParam(kRevWetLevel, 55.0f);  // keeps the bus at its pre-#618 loudness
#endif
    (void)sample_rate;
  }

  void Mute() {
#if OPENAXE_BLOCK_REVERB_COMPILED
    reverb.Mute();
#endif
  }

#if OPENAXE_BLOCK_CHORUS_COMPILED
  openaxe::dsp::Chorus chorus;
#endif
#if OPENAXE_BLOCK_REVERB_COMPILED
  openaxe::dsp::RoomReverb reverb;
#endif
};

MidiSynth::MidiSynth() : fx_(std::make_unique<FxChain>()) {
  for (int i = 0; i < kMaxTracks; ++i) {
    track_vol_override_[i].store(-1.0f, std::memory_order_relaxed);
    track_pan_override_[i].store(-2.0f, std::memory_order_relaxed);
    track_prog_override_[i].store(-1, std::memory_order_relaxed);
  }
  ResetSongState();
}

MidiSynth::~MidiSynth() {
  if (tsf_ != nullptr) {
    tsf_close(tsf_);
    tsf_ = nullptr;
  }
}

void MidiSynth::Reset(double sample_rate, int max_block_size) {
  if (!(sample_rate > 0.0) || max_block_size <= 0) return;
  sample_rate_ = sample_rate;
  max_block_ = max_block_size;
  dry_unweaved_.assign(static_cast<size_t>(max_block_size) * 2, 0.0f);
  wet_l_.assign(static_cast<size_t>(max_block_size), 0.0f);
  wet_r_.assign(static_cast<size_t>(max_block_size), 0.0f);
  click_buf_.assign(static_cast<size_t>(max_block_size), 0.0f);
  if (tsf_ != nullptr) {
    tsf_set_output(tsf_, TSF_STEREO_UNWEAVED, static_cast<int>(std::lrint(sample_rate_)), -3.0f);
  }
  fx_->Reset(sample_rate_);
  click_active_ = false;
  click_sample_pos_ = 0;
  tail_frames_ = 0;
}

bool MidiSynth::Sf2LoadBegin(int32_t total_bytes) {
  if (total_bytes <= 0 || total_bytes > kMaxSf2Bytes) return false;
  sf2_ready_.store(false, std::memory_order_release);
  playing_.store(false, std::memory_order_relaxed);
  if (tsf_ != nullptr) {
    tsf_close(tsf_);
    tsf_ = nullptr;
  }
  sf2_staging_.assign(static_cast<size_t>(total_bytes), 0);
  sf2_expected_bytes_ = total_bytes;
  sf2_loading_ = true;
  return true;
}

int32_t MidiSynth::Sf2LoadWrite(int32_t offset, const uint8_t* data, int32_t count) {
  if (!sf2_loading_ || data == nullptr || offset < 0 || count <= 0 ||
      offset >= sf2_expected_bytes_) {
    return 0;
  }
  const int32_t n = std::min(count, sf2_expected_bytes_ - offset);
  std::memcpy(sf2_staging_.data() + offset, data, static_cast<size_t>(n));
  return n;
}

bool MidiSynth::Sf2LoadEnd() {
  if (!sf2_loading_) return false;
  sf2_loading_ = false;
  tsf* parsed =
      tsf_load_memory(sf2_staging_.data(), static_cast<int>(sf2_staging_.size()));
  std::vector<uint8_t>().swap(sf2_staging_);
  sf2_expected_bytes_ = 0;
  if (parsed == nullptr) return false;

  tsf_ = parsed;
  tsf_set_output(tsf_, TSF_STEREO_UNWEAVED, static_cast<int>(std::lrint(sample_rate_)), -3.0f);
  tsf_set_max_voices(tsf_, kMaxVoices);
  InitChannels();
  sf2_ready_.store(true, std::memory_order_release);
  if (song_ready_.load(std::memory_order_acquire)) {
    SeekInternal(position_sec_.load(std::memory_order_relaxed));
  }
  return true;
}

void MidiSynth::Sf2Unload() {
  sf2_ready_.store(false, std::memory_order_release);
  playing_.store(false, std::memory_order_relaxed);
  sf2_loading_ = false;
  sf2_expected_bytes_ = 0;
  std::vector<uint8_t>().swap(sf2_staging_);
  if (tsf_ != nullptr) {
    tsf_close(tsf_);
    tsf_ = nullptr;
  }
  meter_.store(0.0f, std::memory_order_relaxed);
}

bool MidiSynth::LoadSong(double duration_sec, int32_t track_count,
                         const int32_t* track_is_percussion, const double* event_times,
                         const int32_t* event_data, int32_t event_count,
                         const double* click_times, const int32_t* click_accents,
                         int32_t click_count) {
  if (!(duration_sec >= 0.0) || track_count <= 0 || track_count > kMaxTracks ||
      track_is_percussion == nullptr || event_count < 0 || click_count < 0 ||
      (event_count > 0 && (event_times == nullptr || event_data == nullptr)) ||
      (click_count > 0 && (click_times == nullptr || click_accents == nullptr))) {
    return false;
  }
  song_ready_.store(false, std::memory_order_release);
  playing_.store(false, std::memory_order_relaxed);

  track_count_ = track_count;
  duration_sec_ = duration_sec;
  track_percussion_.fill(false);
  for (int32_t i = 0; i < track_count; ++i) {
    track_percussion_[static_cast<size_t>(i)] = track_is_percussion[i] != 0;
  }

  events_.resize(static_cast<size_t>(event_count));
  for (int32_t i = 0; i < event_count; ++i) {
    const int32_t* d = event_data + i * kEventStride;
    events_[static_cast<size_t>(i)] = MidiEvent{
        .time_sec = event_times[i],
        .track = std::clamp(d[0], 0, track_count - 1),
        .channel = d[1],
        .type = d[2],
        .data1 = d[3],
        .data2 = d[4],
    };
  }
  std::stable_sort(events_.begin(), events_.end(), [](const MidiEvent& a, const MidiEvent& b) {
    if (a.time_sec != b.time_sec) return a.time_sec < b.time_sec;
    // Order at identical timestamp: ProgramChange / CC / PitchBend -> NoteOff -> NoteOn.
    auto rank = [](int32_t type) {
      if (type == kEventProgramChange) return 0;
      if (type == kEventControlChange) return 1;
      if (type == kEventPitchBend) return 2;
      if (type == kEventNoteOff) return 3;
      return 4;
    };
    return rank(a.type) < rank(b.type);
  });

  clicks_.resize(static_cast<size_t>(click_count));
  for (int32_t i = 0; i < click_count; ++i) {
    clicks_[static_cast<size_t>(i)] = MetronomeClick{
        .time_sec = click_times[i],
        .accent = click_accents[i],
    };
  }
  std::stable_sort(clicks_.begin(), clicks_.end(),
                   [](const MetronomeClick& a, const MetronomeClick& b) {
                     return a.time_sec < b.time_sec;
                   });

  for (int i = 0; i < kMaxTracks; ++i) {
    track_vol_override_[i].store(-1.0f, std::memory_order_relaxed);
    track_pan_override_[i].store(-2.0f, std::memory_order_relaxed);
    track_prog_override_[i].store(-1, std::memory_order_relaxed);
  }
  muted_mask_.store(0, std::memory_order_relaxed);
  solo_mask_.store(0, std::memory_order_relaxed);
  loop_enabled_.store(false, std::memory_order_relaxed);
  loop_start_.store(0.0, std::memory_order_relaxed);
  loop_end_.store(0.0, std::memory_order_relaxed);

  ResetSongState();
  InitChannels();
  song_time_ = 0.0;
  event_cursor_ = 0;
  click_cursor_ = 0;
  position_sec_.store(0.0, std::memory_order_relaxed);
  seek_request_.store(-1.0, std::memory_order_relaxed);
  was_playing_ = false;
  click_active_ = false;
  tail_frames_ = 0;
  song_ready_.store(true, std::memory_order_release);
  return true;
}

void MidiSynth::UnloadSong() {
  song_ready_.store(false, std::memory_order_release);
  playing_.store(false, std::memory_order_relaxed);
  events_.clear();
  clicks_.clear();
  track_count_ = 0;
  duration_sec_ = 0.0;
  song_time_ = 0.0;
  event_cursor_ = 0;
  click_cursor_ = 0;
  position_sec_.store(0.0, std::memory_order_relaxed);
  meter_.store(0.0f, std::memory_order_relaxed);
  if (tsf_ != nullptr) tsf_reset(tsf_);
  fx_->Mute();
}

void MidiSynth::ResetSongState() {
  cc7_val_.fill(127);
  cc11_val_.fill(127);
  cc_gain_.fill(1.0f);
  cc_pan_.fill(0.5f);
  cc_program_.fill(0);
  track_audible_.fill(true);
  applied_vol_override_.fill(-1.0f);
  applied_pan_override_.fill(-2.0f);
  applied_prog_override_.fill(-1);
  applied_semitones_ = 0;
}

void MidiSynth::InitChannels() {
  if (tsf_ == nullptr || track_count_ <= 0) return;
  for (int32_t t = 0; t < track_count_; ++t) {
    const int is_drums = track_percussion_[static_cast<size_t>(t)] ? 1 : 0;
    tsf_channel_set_presetnumber(tsf_, t, 0, is_drums);
    tsf_channel_set_pitchrange(tsf_, t, 12.0f);
    tsf_channel_set_pitchwheel(tsf_, t, 8192);
    tsf_channel_set_sustain(tsf_, t, 0);
  }
  SyncLiveTrackState(true);
}

void MidiSynth::Play() {
  if (!HasSf2() || !HasSong()) return;
  if (PositionSeconds() >= duration_sec_ && !LoopEnabled()) Seek(0.0);
  if (count_clicks_.load(std::memory_order_relaxed) > 0 && !IsPlaying()) {
    count_request_.store(true, std::memory_order_relaxed);
    counting_flag_.store(true, std::memory_order_relaxed);
  }
  playing_.store(true, std::memory_order_relaxed);
}

void MidiSynth::Pause() {
  playing_.store(false, std::memory_order_relaxed);
  count_request_.store(false, std::memory_order_relaxed);
  counting_flag_.store(false, std::memory_order_relaxed);
}

void MidiSynth::Seek(double seconds) {
  const double dur = DurationSeconds();
  const double clamped = std::clamp(seconds, 0.0, std::max(0.0, dur));
  position_sec_.store(clamped, std::memory_order_relaxed);
  seek_request_.store(clamped, std::memory_order_relaxed);
}

void MidiSynth::SetSpeed(float speed) {
  if (!std::isfinite(speed)) return;
  speed_.store(std::clamp(speed, kMinSpeed, kMaxSpeed), std::memory_order_relaxed);
}

void MidiSynth::SetSemitones(int32_t semitones) {
  semitones_.store(std::clamp(semitones, -12, 12), std::memory_order_relaxed);
}

void MidiSynth::SetVolume(float volume) {
  if (!std::isfinite(volume)) return;
  volume_.store(std::clamp(volume, 0.0f, kMaxVolume), std::memory_order_relaxed);
}

void MidiSynth::SetLoop(double start_sec, double end_sec, bool enabled) {
  loop_start_.store(std::max(0.0, start_sec), std::memory_order_relaxed);
  loop_end_.store(std::max(0.0, end_sec), std::memory_order_relaxed);
  loop_enabled_.store(enabled, std::memory_order_relaxed);
}

void MidiSynth::SetCountIn(int clicks, float interval_seconds, int accent_every) {
  if (!std::isfinite(interval_seconds)) return;
  count_clicks_.store(std::clamp(clicks, 0, 32), std::memory_order_relaxed);
  count_interval_.store(std::clamp(interval_seconds, 0.05f, 4.0f), std::memory_order_relaxed);
  count_accent_.store(std::clamp(accent_every, 1, 32), std::memory_order_relaxed);
}

void MidiSynth::SetMetronome(bool enabled, float volume) {
  metronome_enabled_.store(enabled, std::memory_order_relaxed);
  if (std::isfinite(volume)) {
    metronome_volume_.store(std::clamp(volume, 0.0f, 2.0f), std::memory_order_relaxed);
  }
}

void MidiSynth::SetTrackMute(int32_t track, bool muted) {
  if (track < 0 || track >= kMaxTracks) return;
  const uint64_t bit = uint64_t{1} << track;
  uint64_t prev = muted_mask_.load(std::memory_order_relaxed);
  while (true) {
    const uint64_t next = muted ? (prev | bit) : (prev & ~bit);
    if (muted_mask_.compare_exchange_weak(prev, next, std::memory_order_relaxed)) break;
  }
}

void MidiSynth::SetTrackSolo(int32_t track, bool solo) {
  if (track < 0 || track >= kMaxTracks) return;
  const uint64_t bit = uint64_t{1} << track;
  uint64_t prev = solo_mask_.load(std::memory_order_relaxed);
  while (true) {
    const uint64_t next = solo ? (prev | bit) : (prev & ~bit);
    if (solo_mask_.compare_exchange_weak(prev, next, std::memory_order_relaxed)) break;
  }
}

void MidiSynth::SetTrackVolume(int32_t track, float volume) {
  if (track < 0 || track >= kMaxTracks || !std::isfinite(volume)) return;
  const float v = volume < 0.0f ? -1.0f : std::clamp(volume, 0.0f, kMaxVolume);
  track_vol_override_[static_cast<size_t>(track)].store(v, std::memory_order_relaxed);
}

void MidiSynth::SetTrackPan(int32_t track, float pan) {
  if (track < 0 || track >= kMaxTracks || !std::isfinite(pan)) return;
  const float p = pan < -1.5f ? -2.0f : std::clamp(pan, -1.0f, 1.0f);
  track_pan_override_[static_cast<size_t>(track)].store(p, std::memory_order_relaxed);
}

void MidiSynth::SetTrackProgram(int32_t track, int32_t program) {
  if (track < 0 || track >= kMaxTracks) return;
  const int32_t p = program < 0 ? -1 : std::clamp(program, 0, 127);
  track_prog_override_[static_cast<size_t>(track)].store(p, std::memory_order_relaxed);
}

void MidiSynth::SetReverbMix(float mix) {
  if (!std::isfinite(mix)) return;
  reverb_mix_.store(std::clamp(mix, 0.0f, 1.0f), std::memory_order_relaxed);
}

void MidiSynth::SetChorusMix(float mix) {
  if (!std::isfinite(mix)) return;
  chorus_mix_.store(std::clamp(mix, 0.0f, 1.0f), std::memory_order_relaxed);
}

void MidiSynth::SyncLiveTrackState(bool force) {
  if (tsf_ == nullptr || track_count_ <= 0) return;
  const uint64_t muted = muted_mask_.load(std::memory_order_relaxed);
  const uint64_t solo = solo_mask_.load(std::memory_order_relaxed);
  const int32_t st = semitones_.load(std::memory_order_relaxed);
  const bool st_changed = force || (st != applied_semitones_);
  applied_semitones_ = st;

  for (int32_t t = 0; t < track_count_; ++t) {
    const size_t idx = static_cast<size_t>(t);
    const uint64_t bit = uint64_t{1} << t;
    const bool audible = solo != 0 ? ((solo & bit) != 0) : ((muted & bit) == 0);
    const float vol_ovr = track_vol_override_[idx].load(std::memory_order_relaxed);
    const float pan_ovr = track_pan_override_[idx].load(std::memory_order_relaxed);
    const int32_t prog_ovr = track_prog_override_[idx].load(std::memory_order_relaxed);

    if (force || audible != track_audible_[idx] || vol_ovr != applied_vol_override_[idx]) {
      if (!audible && (track_audible_[idx] || force)) {
        tsf_channel_note_off_all(tsf_, t);
      }
      track_audible_[idx] = audible;
      applied_vol_override_[idx] = vol_ovr;
      const float target_vol = audible ? (vol_ovr >= 0.0f ? vol_ovr : cc_gain_[idx]) : 0.0f;
      tsf_channel_set_volume(tsf_, t, target_vol);
    }

    if (force || pan_ovr != applied_pan_override_[idx]) {
      applied_pan_override_[idx] = pan_ovr;
      const float target_pan = pan_ovr >= -1.5f ? (0.5f + 0.5f * pan_ovr) : cc_pan_[idx];
      tsf_channel_set_pan(tsf_, t, target_pan);
    }

    if (force || prog_ovr != applied_prog_override_[idx]) {
      applied_prog_override_[idx] = prog_ovr;
      const int32_t target_prog = prog_ovr >= 0 ? prog_ovr : cc_program_[idx];
      tsf_channel_set_presetnumber(tsf_, t, target_prog, track_percussion_[idx] ? 1 : 0);
    }

    if (st_changed) {
      tsf_channel_set_tuning(tsf_, t, track_percussion_[idx] ? 0.0f : static_cast<float>(st));
    }
  }
}

void MidiSynth::ApplyEvent(const MidiEvent& ev) {
  if (tsf_ == nullptr || ev.track < 0 || ev.track >= track_count_) return;
  const int32_t t = ev.track;
  const size_t idx = static_cast<size_t>(t);
  const int is_drums = track_percussion_[idx] ? 1 : 0;

  switch (ev.type) {
    case kEventNoteOn: {
      if (!track_audible_[idx]) return;
      const float vel = std::clamp(static_cast<float>(ev.data2) / 127.0f, 0.0f, 1.0f);
      if (vel <= 0.0f) {
        tsf_channel_note_off(tsf_, t, ev.data1);
      } else {
        tsf_channel_note_on(tsf_, t, ev.data1, vel);
      }
      break;
    }
    case kEventNoteOff:
      tsf_channel_note_off(tsf_, t, ev.data1);
      break;
    case kEventControlChange: {
      const int cc = ev.data1;
      const int val = std::clamp(ev.data2, 0, 127);
      if (is_drums && (cc == 0 || cc == 32)) break;
      if (cc == 7 || cc == 11) {
        if (cc == 7) cc7_val_[idx] = static_cast<uint8_t>(val);
        else cc11_val_[idx] = static_cast<uint8_t>(val);
        cc_gain_[idx] = CcGainCurve(cc7_val_[idx], cc11_val_[idx]);
        if (track_audible_[idx] && applied_vol_override_[idx] < 0.0f) {
          tsf_channel_set_volume(tsf_, t, cc_gain_[idx]);
        }
        break;
      }
      if (cc == 10) {
        cc_pan_[idx] = static_cast<float>(val) / 127.0f;
        if (applied_pan_override_[idx] < -1.5f) {
          tsf_channel_set_pan(tsf_, t, cc_pan_[idx]);
        }
        break;
      }
      if (cc == 121) {
        cc7_val_[idx] = 127;
        cc11_val_[idx] = 127;
        cc_gain_[idx] = 1.0f;
        cc_pan_[idx] = 0.5f;
        tsf_channel_midi_control(tsf_, t, cc, val);
        SyncLiveTrackState(true);
        break;
      }
      tsf_channel_midi_control(tsf_, t, cc, val);
      break;
    }
    case kEventProgramChange:
      cc_program_[idx] = std::clamp(ev.data1, 0, 127);
      if (applied_prog_override_[idx] < 0) {
        tsf_channel_set_presetnumber(tsf_, t, cc_program_[idx], is_drums);
      }
      break;
    case kEventPitchBend:
      tsf_channel_set_pitchwheel(tsf_, t, std::clamp(ev.data1, 0, 16383));
      break;
    default:
      break;
  }
}

void MidiSynth::SeekInternal(double target_sec) {
  song_time_ = std::clamp(target_sec, 0.0, duration_sec_);
  if (tsf_ != nullptr) tsf_reset(tsf_);
  ResetSongState();
  InitChannels();
  fx_->Mute();

  // Replay non-note state events strictly before target_sec so instruments, pan,
  // pitch range, and automations are in place while keeping NoteOn/state events
  // at >= target_sec (including t == 0.0) queued at event_cursor_.
  size_t i = 0;
  while (i < events_.size() && events_[i].time_sec < song_time_) {
    const MidiEvent& ev = events_[i];
    if (ev.type != kEventNoteOn && ev.type != kEventNoteOff) {
      if (ev.type == kEventControlChange && ev.data1 == 64) {
        // Ignore stale sustain pedals from before the seek point.
      } else {
        ApplyEvent(ev);
      }
    }
    ++i;
  }
  event_cursor_ = i;
  SyncLiveTrackState(true);

  size_t c = 0;
  while (c < clicks_.size() && clicks_[c].time_sec < song_time_) ++c;
  click_cursor_ = c;
  click_active_ = false;
  position_sec_.store(song_time_, std::memory_order_relaxed);
}

bool MidiSynth::RenderCountIn(int num_frames) {
  const double decay = 1.0 / (0.025 * sample_rate_);
  const int64_t click_len = static_cast<int64_t>(0.06 * sample_rate_);
  for (int i = 0; i < num_frames; ++i) {
    const int64_t t = count_elapsed_ + i;
    const int64_t index = t / count_interval_samples_;
    float v = 0.0f;
    if (index < count_total_) {
      const int64_t in_click = t - index * count_interval_samples_;
      if (in_click < click_len) {
        const bool accent = (index % count_accent_every_) == 0;
        const double freq = accent ? 2000.0 : 1400.0;
        const double amp = accent ? 0.55 : 0.40;
        v = static_cast<float>(amp * std::exp(-in_click * decay) *
                               std::sin(2.0 * kPi * freq * in_click / sample_rate_));
      }
    }
    click_buf_[static_cast<size_t>(i)] = v;
  }
  count_elapsed_ += num_frames;
  return count_elapsed_ < static_cast<int64_t>(count_total_) * count_interval_samples_;
}

void MidiSynth::TriggerMetronomeClick(bool accent) {
  click_active_ = true;
  click_accent_ = accent;
  click_sample_pos_ = 0;
}

void MidiSynth::RenderMetronomeClicks(int num_frames) {
  if (!click_active_) return;
  const float met_vol = metronome_volume_.load(std::memory_order_relaxed);
  const double decay = 1.0 / (0.020 * sample_rate_);
  const int64_t click_len = static_cast<int64_t>(0.05 * sample_rate_);
  const double freq = click_accent_ ? 1800.0 : 1200.0;
  const float amp = (click_accent_ ? 0.50f : 0.34f) * met_vol;
  for (int i = 0; i < num_frames; ++i) {
    if (click_sample_pos_ >= click_len) {
      click_active_ = false;
      break;
    }
    const float env = static_cast<float>(std::exp(-click_sample_pos_ * decay));
    const float s = amp * env *
                    std::sin(2.0f * kPi * static_cast<float>(freq) *
                             static_cast<float>(click_sample_pos_) /
                             static_cast<float>(sample_rate_));
    click_buf_[static_cast<size_t>(i)] += s;
    ++click_sample_pos_;
  }
}

void MidiSynth::Render(float* const* output, int output_channels, int num_frames) {
  if (output == nullptr || output_channels <= 0 || num_frames <= 0 || num_frames > max_block_) {
    return;
  }
  if (!HasSf2() || !HasSong() || tsf_ == nullptr) {
    meter_.store(0.0f, std::memory_order_relaxed);
    return;
  }

  const double req = seek_request_.exchange(-1.0, std::memory_order_relaxed);
  if (req >= 0.0) {
    SeekInternal(req);
  }

  if (count_request_.exchange(false, std::memory_order_relaxed)) {
    const int clicks = count_clicks_.load(std::memory_order_relaxed);
    if (clicks > 0) {
      count_total_ = clicks;
      count_accent_every_ = std::max(1, count_accent_.load(std::memory_order_relaxed));
      count_interval_samples_ = std::max<int64_t>(
          1, static_cast<int64_t>(std::llround(
                 static_cast<double>(count_interval_.load(std::memory_order_relaxed)) *
                 sample_rate_)));
      count_elapsed_ = 0;
      counting_ = true;
      counting_flag_.store(true, std::memory_order_relaxed);
    }
  }

  const bool playing = playing_.load(std::memory_order_relaxed);
  if (!playing) {
    if (was_playing_) {
      tsf_note_off_all(tsf_);
      was_playing_ = false;
      tail_frames_ = static_cast<int64_t>(sample_rate_);
    }
    counting_ = false;
    counting_flag_.store(false, std::memory_order_relaxed);
    if (tail_frames_ <= 0 && tsf_active_voice_count(tsf_) == 0) {
      meter_.store(0.0f, std::memory_order_relaxed);
      return;
    }
  } else {
    was_playing_ = true;
    tail_frames_ = static_cast<int64_t>(sample_rate_);
  }

  const size_t nf = static_cast<size_t>(num_frames);
  std::fill_n(click_buf_.begin(), nf, 0.0f);

  if (playing && counting_) {
    const bool still = RenderCountIn(num_frames);
    if (!still) {
      counting_ = false;
      counting_flag_.store(false, std::memory_order_relaxed);
    }
    const float vol = volume_.load(std::memory_order_relaxed);
    float peak = 0.0f;
    for (size_t i = 0; i < nf; ++i) {
      const float s = click_buf_[i] * vol;
      peak = std::max(peak, std::fabs(s));
      output[0][i] += s;
      if (output_channels >= 2 && output[1] != nullptr) output[1][i] += s;
    }
    meter_.store(peak, std::memory_order_relaxed);
    return;
  }

  SyncLiveTrackState(false);

  float* dry_l = dry_unweaved_.data();
  float* dry_r = dry_unweaved_.data() + nf;

  if (!playing) {
    tsf_render_float(tsf_, dry_unweaved_.data(), num_frames, 0);
    tail_frames_ = std::max<int64_t>(0, tail_frames_ - num_frames);
  } else {
    const double speed = static_cast<double>(speed_.load(std::memory_order_relaxed));
    const bool loop_on = loop_enabled_.load(std::memory_order_relaxed);
    const double ls = loop_start_.load(std::memory_order_relaxed);
    const double le = std::min(loop_end_.load(std::memory_order_relaxed), duration_sec_);
    const bool looping = loop_on && le > ls;
    const bool met_on = metronome_enabled_.load(std::memory_order_relaxed);

    int rendered = 0;
    while (rendered < num_frames) {
      const int chunk = std::min(kSubBlockFrames, num_frames - rendered);
      const double dt = (static_cast<double>(chunk) / sample_rate_) * speed;
      const double next_time = song_time_ + dt;

      if (looping && next_time >= le) {
        // Fire remaining events before loop end, then wrap back to loop start.
        while (event_cursor_ < events_.size() && events_[event_cursor_].time_sec < le) {
          ApplyEvent(events_[event_cursor_++]);
        }
        tsf_note_off_all(tsf_);
        // Render this sub-block into a scratch offset in dry_unweaved_.
        // Using temporary small stacks of size <= 64 keeps dry_unweaved_ planar.
        float sub_buf[kSubBlockFrames * 2];
        tsf_render_float(tsf_, sub_buf, chunk, 0);
        for (int i = 0; i < chunk; ++i) {
          dry_l[rendered + i] = sub_buf[i];
          dry_r[rendered + i] = sub_buf[chunk + i];
        }
        if (met_on) {
          while (click_cursor_ < clicks_.size() && clicks_[click_cursor_].time_sec < le) {
            TriggerMetronomeClick(clicks_[click_cursor_++].accent != 0);
          }
        }
        // Wrap back to loop start and replay non-note state events strictly before ls.
        song_time_ = ls;
        ResetSongState();
        InitChannels();
        size_t i = 0;
        while (i < events_.size() && events_[i].time_sec < ls) {
          const MidiEvent& ev = events_[i];
          if (ev.type != kEventNoteOn && ev.type != kEventNoteOff &&
              !(ev.type == kEventControlChange && ev.data1 == 64)) {
            ApplyEvent(ev);
          }
          ++i;
        }
        event_cursor_ = i;
        SyncLiveTrackState(true);
        size_t c = 0;
        while (c < clicks_.size() && clicks_[c].time_sec < ls) ++c;
        click_cursor_ = c;
      } else {
        while (event_cursor_ < events_.size() && events_[event_cursor_].time_sec <= next_time) {
          ApplyEvent(events_[event_cursor_++]);
        }
        if (met_on) {
          while (click_cursor_ < clicks_.size() && clicks_[click_cursor_].time_sec <= next_time) {
            TriggerMetronomeClick(clicks_[click_cursor_++].accent != 0);
          }
        }
        float sub_buf[kSubBlockFrames * 2];
        tsf_render_float(tsf_, sub_buf, chunk, 0);
        for (int i = 0; i < chunk; ++i) {
          dry_l[rendered + i] = sub_buf[i];
          dry_r[rendered + i] = sub_buf[chunk + i];
        }
        song_time_ = next_time;
      }

      if (!looping && song_time_ >= duration_sec_) {
        song_time_ = duration_sec_;
        playing_.store(false, std::memory_order_relaxed);
        tsf_note_off_all(tsf_);
        was_playing_ = false;
        tail_frames_ = static_cast<int64_t>(sample_rate_);
        const int remaining = num_frames - (rendered + chunk);
        if (remaining > 0) {
          std::fill_n(dry_l + rendered + chunk, remaining, 0.0f);
          std::fill_n(dry_r + rendered + chunk, remaining, 0.0f);
        }
        break;
      }
      rendered += chunk;
    }

    if (met_on || click_active_) RenderMetronomeClicks(num_frames);
    position_sec_.store(song_time_, std::memory_order_relaxed);
  }

  // Optional stereo FX bus (Chorus -> Room Reverb) blended over the dry synth signal.
  const float ch_mix = chorus_mix_.load(std::memory_order_relaxed);
  const float rev_mix = reverb_mix_.load(std::memory_order_relaxed);
  float* dry_ptrs[2] = {dry_l, dry_r};
  float* wet_ptrs[2] = {wet_l_.data(), wet_r_.data()};

#if OPENAXE_BLOCK_CHORUS_COMPILED
  if (ch_mix > 0.001f) {
    fx_->chorus.Process(dry_ptrs, wet_ptrs, num_frames);
    for (size_t i = 0; i < nf; ++i) {
      dry_l[i] += ch_mix * wet_l_[i];
      dry_r[i] += ch_mix * wet_r_[i];
    }
  }
#else
  (void)ch_mix;
#endif

#if OPENAXE_BLOCK_REVERB_COMPILED
  if (rev_mix > 0.001f) {
    fx_->reverb.Process(dry_ptrs, wet_ptrs, num_frames);
    for (size_t i = 0; i < nf; ++i) {
      dry_l[i] += rev_mix * wet_l_[i];
      dry_r[i] += rev_mix * wet_r_[i];
    }
  }
#else
  (void)rev_mix;
  (void)wet_ptrs;
#endif

  const float vol = volume_.load(std::memory_order_relaxed);
  float peak = 0.0f;
  if (output_channels == 1) {
    for (size_t i = 0; i < nf; ++i) {
      const float s = SoftClip((0.5f * (dry_l[i] + dry_r[i]) + click_buf_[i]) * vol);
      peak = std::max(peak, std::fabs(s));
      output[0][i] += s;
    }
  } else {
    for (size_t i = 0; i < nf; ++i) {
      const float l = SoftClip((dry_l[i] + click_buf_[i]) * vol);
      const float r = SoftClip((dry_r[i] + click_buf_[i]) * vol);
      peak = std::max(peak, std::max(std::fabs(l), std::fabs(r)));
      output[0][i] += l;
      if (output[1] != nullptr) output[1][i] += r;
    }
  }
  meter_.store(peak, std::memory_order_relaxed);
}

}  // namespace openaxe::synth
