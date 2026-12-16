// C++ SoundFont2 MIDI synthesizer unit tests (exercised through api.h).
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

#include "openaxe/api.h"
#include "openaxe/midi_synth.h"
#include "test_harness.h"

namespace {

constexpr int kBlock = 128;
constexpr double kRate = 48000.0;

void AppendU8(std::vector<uint8_t>& out, uint8_t v) { out.push_back(v); }

void AppendU16(std::vector<uint8_t>& out, uint16_t v) {
  out.push_back(static_cast<uint8_t>(v & 0xFF));
  out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
}

void AppendU32(std::vector<uint8_t>& out, uint32_t v) {
  out.push_back(static_cast<uint8_t>(v & 0xFF));
  out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
  out.push_back(static_cast<uint8_t>((v >> 16) & 0xFF));
  out.push_back(static_cast<uint8_t>((v >> 24) & 0xFF));
}

void AppendFourCC(std::vector<uint8_t>& out, const char tag[4]) {
  out.insert(out.end(), tag, tag + 4);
}

void AppendFixedStr(std::vector<uint8_t>& out, const char* str, size_t len) {
  const size_t start = out.size();
  out.resize(start + len, 0);
  const size_t n = std::min(len, std::strlen(str));
  std::memcpy(out.data() + start, str, n);
}

void AppendChunk(std::vector<uint8_t>& out, const char tag[4], const std::vector<uint8_t>& body) {
  AppendFourCC(out, tag);
  AppendU32(out, static_cast<uint32_t>(body.size()));
  out.insert(out.end(), body.begin(), body.end());
}

void AppendPhdr(std::vector<uint8_t>& out, const char* name, uint16_t preset, uint16_t bank,
                uint16_t bag_ndx) {
  AppendFixedStr(out, name, 20);
  AppendU16(out, preset);
  AppendU16(out, bank);
  AppendU16(out, bag_ndx);
  AppendU32(out, 0);  // library
  AppendU32(out, 0);  // genre
  AppendU32(out, 0);  // morphology
}

void AppendShdr(std::vector<uint8_t>& out, const char* name, uint32_t start, uint32_t end,
                uint32_t start_loop, uint32_t end_loop, uint32_t sample_rate,
                uint8_t original_pitch, uint16_t sample_type) {
  AppendFixedStr(out, name, 20);
  AppendU32(out, start);
  AppendU32(out, end);
  AppendU32(out, start_loop);
  AppendU32(out, end_loop);
  AppendU32(out, sample_rate);
  AppendU8(out, original_pitch);
  AppendU8(out, 0);  // pitchCorrection
  AppendU16(out, 0);  // sampleLink
  AppendU16(out, sample_type);
}

// Builds a self-contained SF2 bank in memory (melodic bank 0 + percussion bank 128)
// so core C++ tests never depend on gitignored web soundfont assets.
std::vector<uint8_t> BuildMinimalTestSf2() {
  constexpr uint32_t kLoopSamples = 400;  // 4 cycles of 441 Hz at 44100 Hz
  constexpr uint32_t kTotalSamples = kLoopSamples + 46;
  constexpr double kTwoPi = 6.28318530717958647692;

  std::vector<uint8_t> smpl;
  smpl.reserve(kTotalSamples * 2);
  for (uint32_t i = 0; i < kTotalSamples; ++i) {
    int16_t sample = 0;
    if (i < kLoopSamples) {
      const double phase = kTwoPi * 441.0 * static_cast<double>(i) / 44100.0;
      sample = static_cast<int16_t>(std::lrint(24000.0 * std::sin(phase)));
    }
    AppendU16(smpl, static_cast<uint16_t>(sample));
  }

  std::vector<uint8_t> sdta_body;
  AppendFourCC(sdta_body, "sdta");
  AppendChunk(sdta_body, "smpl", smpl);

  std::vector<uint8_t> phdr;
  AppendPhdr(phdr, "TestPiano", 0, 0, 0);
  AppendPhdr(phdr, "TestDrums", 0, 128, 1);
  AppendPhdr(phdr, "EOP", 0, 0, 2);

  std::vector<uint8_t> pbag;
  AppendU16(pbag, 0);
  AppendU16(pbag, 0);
  AppendU16(pbag, 1);
  AppendU16(pbag, 0);
  AppendU16(pbag, 2);
  AppendU16(pbag, 0);

  std::vector<uint8_t> pmod(10, 0);

  std::vector<uint8_t> pgen;
  AppendU16(pgen, 41);  // GenInstrument
  AppendU16(pgen, 0);
  AppendU16(pgen, 41);  // GenInstrument
  AppendU16(pgen, 0);
  AppendU16(pgen, 0);
  AppendU16(pgen, 0);

  std::vector<uint8_t> inst;
  AppendFixedStr(inst, "TestInst", 20);
  AppendU16(inst, 0);
  AppendFixedStr(inst, "EOI", 20);
  AppendU16(inst, 1);

  std::vector<uint8_t> ibag;
  AppendU16(ibag, 0);
  AppendU16(ibag, 0);
  AppendU16(ibag, 2);
  AppendU16(ibag, 0);

  std::vector<uint8_t> imod(10, 0);

  std::vector<uint8_t> igen;
  AppendU16(igen, 54);  // GenSampleModes
  AppendU16(igen, 1);   // TSF_LOOPMODE_CONTINUOUS
  AppendU16(igen, 53);  // GenSampleID (must be last generator in zone)
  AppendU16(igen, 0);
  AppendU16(igen, 0);
  AppendU16(igen, 0);

  std::vector<uint8_t> shdr;
  AppendShdr(shdr, "Sine441", 0, kLoopSamples, 0, kLoopSamples, 44100, 69, 1);
  AppendShdr(shdr, "EOS", 0, 0, 0, 0, 0, 0, 0);

  std::vector<uint8_t> pdta_body;
  AppendFourCC(pdta_body, "pdta");
  AppendChunk(pdta_body, "phdr", phdr);
  AppendChunk(pdta_body, "pbag", pbag);
  AppendChunk(pdta_body, "pmod", pmod);
  AppendChunk(pdta_body, "pgen", pgen);
  AppendChunk(pdta_body, "inst", inst);
  AppendChunk(pdta_body, "ibag", ibag);
  AppendChunk(pdta_body, "imod", imod);
  AppendChunk(pdta_body, "igen", igen);
  AppendChunk(pdta_body, "shdr", shdr);

  std::vector<uint8_t> sfbk_body;
  AppendFourCC(sfbk_body, "sfbk");
  AppendChunk(sfbk_body, "LIST", sdta_body);
  AppendChunk(sfbk_body, "LIST", pdta_body);

  std::vector<uint8_t> out;
  out.reserve(8 + sfbk_body.size());
  AppendChunk(out, "RIFF", sfbk_body);
  return out;
}

OpenAxeMidiSynth* CreateWithTestSf2(const std::vector<uint8_t>& sf2) {
  OpenAxeMidiSynth* s = openaxe_synth_create();
  openaxe_synth_reset(s, kRate, kBlock);
  const int32_t total = static_cast<int32_t>(sf2.size());
  OPENAXE_EXPECT(openaxe_synth_sf2_load_begin(s, total) == 1);
  int32_t off = 0;
  while (off < total) {
    const int32_t n = std::min<int32_t>(32768, total - off);
    OPENAXE_EXPECT(openaxe_synth_sf2_load_write(s, off, sf2.data() + off, n) == n);
    off += n;
  }
  OPENAXE_EXPECT(openaxe_synth_sf2_load_end(s) == 1);
  OPENAXE_EXPECT(openaxe_synth_has_sf2(s) == 1);
  return s;
}

struct Rendered {
  std::vector<float> l;
  std::vector<float> r;
};

Rendered RenderBlocks(OpenAxeMidiSynth* s, int blocks) {
  Rendered out;
  out.l.assign(static_cast<size_t>(blocks * kBlock), 0.0f);
  out.r.assign(static_cast<size_t>(blocks * kBlock), 0.0f);
  std::vector<float> bl(kBlock), br(kBlock);
  for (int b = 0; b < blocks; ++b) {
    std::fill(bl.begin(), bl.end(), 0.0f);
    std::fill(br.begin(), br.end(), 0.0f);
    float* ptrs[2] = {bl.data(), br.data()};
    openaxe_synth_render(s, ptrs, 2, kBlock);
    std::copy(bl.begin(), bl.end(), out.l.begin() + b * kBlock);
    std::copy(br.begin(), br.end(), out.r.begin() + b * kBlock);
  }
  return out;
}

double Rms(const std::vector<float>& x) {
  double sum = 0.0;
  for (float v : x) sum += static_cast<double>(v) * static_cast<double>(v);
  return x.empty() ? 0.0 : std::sqrt(sum / static_cast<double>(x.size()));
}

void LoadTwoTrackSong(OpenAxeMidiSynth* s) {
  // Track 0: melodic piano (channel 0); Track 1: percussion (channel 9).
  const int32_t is_perc[2] = {0, 1};
  const double times[6] = {0.0, 0.0, 0.0, 0.0, 0.0, 1.5};
  const int32_t data[6 * openaxe::synth::kEventStride] = {
      0, 0, openaxe::synth::kEventProgramChange, 0,  0,
      0, 0, openaxe::synth::kEventNoteOn,        60, 110,
      1, 9, openaxe::synth::kEventNoteOn,        36, 110,
      0, 0, openaxe::synth::kEventNoteOn,        67, 100,
      1, 9, openaxe::synth::kEventNoteOn,        42, 90,
      0, 0, openaxe::synth::kEventNoteOff,       60, 0,
  };
  const double click_t[2] = {0.0, 0.5};
  const int32_t click_a[2] = {1, 0};
  OPENAXE_EXPECT(openaxe_synth_load_song(s, 2.0, 2, is_perc, times, data, 6, click_t, click_a, 2) ==
                 1);
  OPENAXE_EXPECT(openaxe_synth_has_song(s) == 1);
}

void TestSf2LoadRejectsBadInput(const std::vector<uint8_t>& sf2) {
  OpenAxeMidiSynth* s = openaxe_synth_create();
  openaxe_synth_reset(s, kRate, kBlock);
  OPENAXE_EXPECT(openaxe_synth_sf2_load_begin(s, 0) == 0);
  OPENAXE_EXPECT(openaxe_synth_sf2_load_begin(s, openaxe::synth::kMaxSf2Bytes + 1) == 0);

  // Invalid bytes fail cleanly on LoadEnd.
  const uint8_t junk[16] = {1, 2, 3, 4};
  OPENAXE_EXPECT(openaxe_synth_sf2_load_begin(s, 16) == 1);
  OPENAXE_EXPECT(openaxe_synth_sf2_load_write(s, 0, junk, 16) == 16);
  OPENAXE_EXPECT(openaxe_synth_sf2_load_end(s) == 0);
  OPENAXE_EXPECT(openaxe_synth_has_sf2(s) == 0);
  openaxe_synth_destroy(s);

  OpenAxeMidiSynth* ok = CreateWithTestSf2(sf2);
  openaxe_synth_sf2_unload(ok);
  OPENAXE_EXPECT(openaxe_synth_has_sf2(ok) == 0);
  openaxe_synth_destroy(ok);
}

void TestPlayMuteSoloAndMetronome(const std::vector<uint8_t>& sf2) {
  OpenAxeMidiSynth* s = CreateWithTestSf2(sf2);
  LoadTwoTrackSong(s);
  openaxe_synth_set_reverb_mix(s, 0.0f);
  openaxe_synth_set_chorus_mix(s, 0.0f);

  openaxe_synth_play(s);
  OPENAXE_EXPECT(openaxe_synth_is_playing(s) == 1);
  const Rendered audible = RenderBlocks(s, 40);
  OPENAXE_EXPECT(Rms(audible.l) > 0.005);
  OPENAXE_EXPECT(openaxe_synth_position(s) > 0.05);

  // Mute both tracks -> silence (beyond voice release).
  openaxe_synth_set_track_mute(s, 0, 1);
  openaxe_synth_set_track_mute(s, 1, 1);
  RenderBlocks(s, 10);
  const Rendered muted = RenderBlocks(s, 20);
  OPENAXE_EXPECT(Rms(muted.l) < 0.0005);

  // Solo track 1 overrides mute on track 1.
  openaxe_synth_set_track_solo(s, 1, 1);
  openaxe_synth_seek(s, 0.0);
  const Rendered solo_drums = RenderBlocks(s, 30);
  OPENAXE_EXPECT(Rms(solo_drums.l) > 0.002);

  // Even when all tracks are muted, metronome click at t=0.0 makes energy.
  openaxe_synth_set_track_solo(s, 1, 0);
  openaxe_synth_set_metronome(s, 1, 1.0f);
  openaxe_synth_seek(s, 0.0);
  const Rendered click_only = RenderBlocks(s, 12);
  OPENAXE_EXPECT(Rms(click_only.l) > 0.01);

  openaxe_synth_destroy(s);
}

void TestSpeedLoopSeekAndReverb(const std::vector<uint8_t>& sf2) {
  OpenAxeMidiSynth* s = CreateWithTestSf2(sf2);
  LoadTwoTrackSong(s);
  openaxe_synth_set_semitones(s, 5);
  openaxe_synth_set_speed(s, 2.0f);
  openaxe_synth_play(s);
  // 75 blocks * 128 = 9600 frames = 0.2s wall time -> 0.4s song time at 2x.
  RenderBlocks(s, 75);
  const double pos = openaxe_synth_position(s);
  OPENAXE_EXPECT(pos > 0.35 && pos < 0.45);

  // Loop [0.25, 0.50] wraps back inside the region.
  openaxe_synth_set_speed(s, 1.0f);
  openaxe_synth_set_loop(s, 0.25, 0.50, 1);
  openaxe_synth_seek(s, 0.35);
  RenderBlocks(s, 120);  // 0.32s > 0.15s remaining -> wraps at least once
  const double looped_pos = openaxe_synth_position(s);
  OPENAXE_EXPECT(looped_pos >= 0.25 && looped_pos <= 0.50);

  // Reverb tail adds measurable energy after dry signal.
  openaxe_synth_set_loop(s, 0.0, 0.0, 0);
  openaxe_synth_set_reverb_mix(s, 0.8f);
  openaxe_synth_seek(s, 0.0);
  const Rendered with_rev = RenderBlocks(s, 40);
  OPENAXE_EXPECT(Rms(with_rev.l) > 0.005);

  openaxe_synth_destroy(s);
}

}  // namespace

int main() {
  const std::vector<uint8_t> sf2 = BuildMinimalTestSf2();
  OPENAXE_EXPECT(!sf2.empty());
  if (!sf2.empty()) {
    TestSf2LoadRejectsBadInput(sf2);
    TestPlayMuteSoloAndMetronome(sf2);
    TestSpeedLoopSeekAndReverb(sf2);
  }
  if (openaxe::test::g_failures != 0) {
    std::fprintf(stderr, "%d failure(s)\n", openaxe::test::g_failures);
    return 1;
  }
  std::printf("midi_synth_test: all passed\n");
  return 0;
}
