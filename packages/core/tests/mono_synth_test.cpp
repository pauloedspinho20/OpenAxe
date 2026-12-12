// Mono Synth voice (issue #590): oscillator aliasing, self-oscillating
// filter tracking, contour timing, glide, key priority, legato, event timing,
// sustain pedal, tracked pitch, voices, blend, and no allocation on the audio
// path.

#include <atomic>
#include <cmath>
#include <complex>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <vector>

#include "openaxe/dsp/mono_synth.h"
#include "test_harness.h"

// ── Allocation counter (only counts while armed) ─────────────────────────
namespace {
std::atomic<bool> g_count_allocs{false};
std::atomic<int> g_allocs{0};
}  // namespace

void* operator new(std::size_t size) {
  if (g_count_allocs.load(std::memory_order_relaxed)) g_allocs.fetch_add(1, std::memory_order_relaxed);
  if (void* p = std::malloc(size == 0 ? 1 : size)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

namespace {

using openaxe::dsp::AmpSource;
using openaxe::dsp::KeyPriority;
using openaxe::dsp::MonoSynth;
using openaxe::dsp::MonoSynthParams;
using openaxe::dsp::OscRange;
using openaxe::dsp::SynthWave;

constexpr double kFs = 48000.0;
constexpr int kBlock = 128;

// A patch with everything neutral: one oscillator, filter wide open, flat
// contours, no character. Tests change what they measure.
MonoSynthParams Neutral() {
  MonoSynthParams p;
  p.osc_level[0] = 1.0f;
  p.osc_level[1] = 0.0f;
  p.osc_level[2] = 0.0f;
  p.osc2_detune = 0.0f;
  p.cutoff_hz = 20000.0f;
  p.emphasis = 0.0f;
  p.contour_amount = 0.0f;
  p.kbd_track = 0.0f;
  p.a_attack_ms = 1.0f;
  p.a_decay_ms = 4.0f;
  p.a_sustain = 1.0f;
  p.f_sustain = 0.0f;
  p.character = 0.0f;
  p.velocity_amount = 0.0f;
  return p;
}

// Runs the synth over `input` (silence if empty) for `frames`, returns L.
std::vector<float> Run(MonoSynth& s, int frames, const std::vector<float>& input = {}) {
  std::vector<float> out(static_cast<size_t>(frames));
  std::vector<float> r(kBlock);
  std::vector<float> zeros(kBlock, 0.0f);
  for (int pos = 0; pos < frames; pos += kBlock) {
    const int n = std::min(kBlock, frames - pos);
    float* ch[2] = {out.data() + pos, r.data()};
    const float* in = input.empty() ? zeros.data() : input.data() + pos;
    s.Process(in, ch, n);
  }
  return out;
}

// ── FFT (radix-2, in place) ───────────────────────────────────────────────
void Fft(std::vector<std::complex<double>>& a) {
  const size_t n = a.size();
  for (size_t i = 1, j = 0; i < n; ++i) {
    size_t bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) std::swap(a[i], a[j]);
  }
  for (size_t len = 2; len <= n; len <<= 1) {
    const double ang = -2.0 * M_PI / static_cast<double>(len);
    const std::complex<double> wl(std::cos(ang), std::sin(ang));
    for (size_t i = 0; i < n; i += len) {
      std::complex<double> w(1.0);
      for (size_t k = 0; k < len / 2; ++k) {
        const auto u = a[i + k], v = a[i + k + len / 2] * w;
        a[i + k] = u + v;
        a[i + k + len / 2] = u - v;
        w *= wl;
      }
    }
  }
}

// Energy outside the harmonics of a bin-centred fundamental, relative to the
// total, in dB, over 0-15 kHz. Aliases of a bin-centred tone land between its
// harmonics. Above 15 kHz the band-limited step and the 2x decimator both
// have their transition bands (inaudible, and present in the bare
// oscillator too), so that band would only measure filter design.
double InharmonicDb(const std::vector<float>& x, int fundamental_bin) {
  const size_t n = x.size();
  std::vector<std::complex<double>> a(n);
  for (size_t i = 0; i < n; ++i) {
    const double w = 0.5 - 0.5 * std::cos(2.0 * M_PI * static_cast<double>(i) / static_cast<double>(n));
    a[i] = x[i] * w;
  }
  Fft(a);
  double harm = 0.0, other = 0.0;
  const size_t top = static_cast<size_t>(15000.0 * static_cast<double>(n) / kFs);
  for (size_t b = 1; b < top; ++b) {
    const double e = std::norm(a[b]);
    const size_t r = b % static_cast<size_t>(fundamental_bin);
    const bool near_harmonic = r <= 3 || r >= static_cast<size_t>(fundamental_bin) - 3;
    (near_harmonic ? harm : other) += e;
  }
  return 10.0 * std::log10(other / (harm + other) + 1e-30);
}

// Frequency from rising zero crossings with linear interpolation.
double MeasureHz(const std::vector<float>& x, size_t from) {
  double first = -1.0, last = -1.0;
  int crossings = 0;
  for (size_t i = from + 1; i < x.size(); ++i) {
    if (x[i - 1] < 0.0f && x[i] >= 0.0f) {
      const double t = static_cast<double>(i - 1) + x[i - 1] / (x[i - 1] - x[i]);
      if (first < 0.0) first = t;
      last = t;
      ++crossings;
    }
  }
  if (crossings < 2) return 0.0;
  return (crossings - 1) * kFs / (last - first);
}

double Cents(double hz, double ref) { return 1200.0 * std::log2(hz / ref); }

void TestOscillatorAliasing() {
  const SynthWave waves[] = {SynthWave::kSaw, SynthWave::kSquare, SynthWave::kNarrowPulse,
                             SynthWave::kTriangle, SynthWave::kShark};
  const char* names[] = {"saw", "square", "narrow", "triangle", "shark"};
  // Bin-centred fundamentals at N = 16384: 88 Hz .. 7.0 kHz. (Lower ones put
  // every bin within the +/-3-bin harmonic guard, so they measure nothing.)
  const int bins[] = {30, 75, 300, 1200, 2400};
  constexpr int kN = 16384;

  // Control: a naive saw at 3.5 kHz must fail the same metric badly, or the
  // metric isn't measuring aliasing.
  {
    const double hz = 1200 * kFs / kN;
    std::vector<float> naive(kN);
    double ph = 0.0;
    for (auto& v : naive) {
      v = static_cast<float>(2.0 * ph - 1.0);
      ph += hz / kFs;
      if (ph >= 1.0) ph -= 1.0;
    }
    OPENAXE_EXPECT(InharmonicDb(naive, 1200) > -40.0);
  }
  for (int w = 0; w < 5; ++w) {
    for (int bin : bins) {
      const double hz = bin * kFs / kN;
      MonoSynth s;
      s.Reset(kFs, kBlock);
      MonoSynthParams p = Neutral();
      p.osc_wave[0] = waves[w];
      p.tune_cents = static_cast<float>(Cents(hz, 440.0 * std::pow(2.0, (60 - 69) / 12.0)));
      s.SetParams(p);
      s.NoteOn(0, 60, 1.0f);
      auto out = Run(s, kN + 4800);
      std::vector<float> tail(out.end() - kN, out.end());
      const double db = InharmonicDb(tail, bin);
      // Measured -90 dB or better for every shape here; -80 leaves margin.
      const double limit = -80.0;
      if (db > limit || std::getenv("MONO_SYNTH_VERBOSE"))
        std::fprintf(stderr, "  %s at %.1f Hz: inharmonic %.1f dB\n", names[w], hz, db);
      OPENAXE_EXPECT(db < limit);
    }
  }
}

void TestFilterSelfOscillationTracksKey() {
  // Emphasis at maximum, full keyboard tracking, a C4 cutoff at the pivot:
  // the filter alone must sing each played note within 5 cents.
  for (int note : {36, 48, 60, 72, 84}) {
    MonoSynth s;
    s.Reset(kFs, kBlock);
    MonoSynthParams p = Neutral();
    p.osc_level[0] = 0.0f;
    p.noise_level = 0.002f;  // a whisper to start the oscillation
    p.emphasis = 1.0f;
    p.kbd_track = 1.0f;
    p.cutoff_hz = static_cast<float>(440.0 * std::pow(2.0, (60 - 69) / 12.0));
    s.SetParams(p);
    s.NoteOn(0, note, 1.0f);
    auto out = Run(s, 48000);
    const double expected = 440.0 * std::pow(2.0, (note - 69) / 12.0);
    const double hz = MeasureHz(out, 24000);
    const double cents = Cents(hz, expected);
    if (std::fabs(cents) > 5.0) std::fprintf(stderr, "  note %d: %.2f Hz, %.1f cents\n", note, hz, cents);
    OPENAXE_EXPECT(std::fabs(cents) <= 5.0);
  }
}

// The contours read directly: a DC input through EXT, filter wide open.
MonoSynthParams DcProbe() {
  MonoSynthParams p = Neutral();
  p.osc_level[0] = 0.0f;
  p.ext_level = 1.0f;
  return p;
}

int FirstAtOrAbove(const std::vector<float>& x, float level, int from = 0) {
  for (int i = from; i < static_cast<int>(x.size()); ++i)
    if (x[i] >= level) return i;
  return -1;
}
int FirstAtOrBelow(const std::vector<float>& x, float level, int from) {
  for (int i = from; i < static_cast<int>(x.size()); ++i)
    if (x[i] <= level) return i;
  return -1;
}

void TestContourTiming() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  MonoSynthParams p = DcProbe();
  p.a_attack_ms = 50.0f;
  p.a_decay_ms = 200.0f;
  p.a_sustain = 0.5f;
  p.release_on_decay = true;
  s.SetParams(p);
  const int frames = 48000;
  std::vector<float> dc(frames, 1.0f);
  s.NoteOn(0, 60, 1.0f);
  auto out = Run(s, frames, dc);
  float peak = 0.0f;
  for (float v : out) peak = std::max(peak, v);
  const int attack_end = FirstAtOrAbove(out, peak * 0.999f);
  const double attack_ms = attack_end * 1000.0 / kFs;
  const int sustain_at = FirstAtOrBelow(out, peak * 0.501f, attack_end);
  const double decay_ms = (sustain_at - attack_end) * 1000.0 / kFs;
  if (std::fabs(attack_ms - 50.0) > 2.5 || std::fabs(decay_ms - 200.0) > 10.0)
    std::fprintf(stderr, "  attack %.1f ms, decay %.1f ms\n", attack_ms, decay_ms);
  OPENAXE_EXPECT(std::fabs(attack_ms - 50.0) <= 2.5);
  OPENAXE_EXPECT(std::fabs(decay_ms - 200.0) <= 10.0);

  // Release with the decay switch on: full scale to silence in the decay time.
  MonoSynth r;
  r.Reset(kFs, kBlock);
  p.a_sustain = 1.0f;
  r.SetParams(p);
  r.NoteOn(0, 60, 1.0f);
  Run(r, 4800, std::vector<float>(4800, 1.0f));
  r.NoteOff(0, 60);
  auto rel = Run(r, 24000, std::vector<float>(24000, 1.0f));
  const int gone = FirstAtOrBelow(rel, 1e-4f * peak, 0);
  const double release_ms = gone * 1000.0 / kFs;
  if (std::fabs(release_ms - 200.0) > 10.0) std::fprintf(stderr, "  release %.1f ms\n", release_ms);
  OPENAXE_EXPECT(std::fabs(release_ms - 200.0) <= 10.0);
  // And it is exactly silent afterwards: no denormal tail, nothing left.
  bool silent = true;
  for (size_t i = static_cast<size_t>(gone) + 2400; i < rel.size(); ++i) silent = silent && rel[i] == 0.0f;
  OPENAXE_EXPECT(silent);
}

void TestGlide() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  MonoSynthParams p = Neutral();
  p.glide_s = 0.1f;
  s.SetParams(p);
  s.NoteOn(0, 48, 1.0f);
  Run(s, kBlock);
  OPENAXE_EXPECT(std::fabs(s.VoicePitch(0) - 48.0f) < 0.01f);  // first note starts in place
  s.NoteOn(0, 60, 1.0f);
  Run(s, 4800);  // 0.1 s: one time constant
  const float expected = 48.0f + 12.0f * (1.0f - std::exp(-1.0f));
  if (std::fabs(s.VoicePitch(0) - expected) > 0.25f)
    std::fprintf(stderr, "  glide reached %.2f, expected %.2f\n", s.VoicePitch(0), expected);
  OPENAXE_EXPECT(std::fabs(s.VoicePitch(0) - expected) <= 0.25f);
}

void TestKeyPriority() {
  const auto play = [](KeyPriority k, std::initializer_list<int> keys) {
    MonoSynth s;
    s.Reset(kFs, kBlock);
    MonoSynthParams p = Neutral();
    p.key_priority = k;
    s.SetParams(p);
    for (int n : keys) s.NoteOn(0, n, 1.0f);
    Run(s, kBlock);
    return s.VoicePitch(0);
  };
  OPENAXE_EXPECT(play(KeyPriority::kLast, {60, 64, 55}) == 55.0f);
  OPENAXE_EXPECT(play(KeyPriority::kLow, {60, 64, 55, 67}) == 55.0f);
  OPENAXE_EXPECT(play(KeyPriority::kHigh, {60, 64, 55}) == 64.0f);

  // Releasing the sounding key returns to the one still held; releasing the
  // last key closes the gate.
  MonoSynth s;
  s.Reset(kFs, kBlock);
  s.SetParams(Neutral());
  s.NoteOn(0, 60, 1.0f);
  s.NoteOn(1, 64, 1.0f);
  Run(s, kBlock);
  OPENAXE_EXPECT(s.VoicePitch(0) == 64.0f);
  s.NoteOff(0, 64);
  Run(s, kBlock);
  OPENAXE_EXPECT(s.VoicePitch(0) == 60.0f && s.VoiceGate(0));
  s.NoteOff(0, 60);
  Run(s, kBlock);
  OPENAXE_EXPECT(!s.VoiceGate(0));
}

void TestLegatoVersusMultiTrigger() {
  for (bool multi : {false, true}) {
    MonoSynth s;
    s.Reset(kFs, kBlock);
    MonoSynthParams p = DcProbe();
    p.a_attack_ms = 2.0f;
    p.a_decay_ms = 20.0f;
    p.a_sustain = 0.4f;
    p.multi_trigger = multi;
    s.SetParams(p);
    std::vector<float> dc(9600, 1.0f);
    s.NoteOn(0, 60, 1.0f);
    Run(s, 4800, dc);  // settled at sustain
    s.NoteOn(0, 62, 1.0f);
    auto out = Run(s, 4800, dc);
    float peak = 0.0f;
    for (float v : out) peak = std::max(peak, v);
    // Single trigger stays at sustain; multi re-attacks to full scale.
    const float sustain_level = out.back();
    if (multi)
      OPENAXE_EXPECT(peak > sustain_level * 2.0f);
    else
      OPENAXE_EXPECT(peak < sustain_level * 1.01f);
  }
}

void TestSampleAccurateNoteOn() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  s.SetParams(DcProbe());
  std::vector<float> dc(kBlock * 2, 1.0f);
  s.NoteOn(100, 60, 1.0f);
  auto out = Run(s, kBlock * 2, dc);
  int first = -1;
  for (int i = 0; i < static_cast<int>(out.size()) && first < 0; ++i)
    if (std::fabs(out[i]) > 1e-6f) first = i;
  if (first < 100 || first > 100 + s.LatencySamples() + 2)
    std::fprintf(stderr, "  first sound at %d (latency %d)\n", first, s.LatencySamples());
  OPENAXE_EXPECT(first >= 100 && first <= 100 + s.LatencySamples() + 2);
}

void TestSustainPedal() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  s.SetParams(Neutral());
  s.NoteOn(0, 60, 1.0f);
  s.Sustain(1, true);
  s.NoteOff(2, 60);
  Run(s, kBlock);
  OPENAXE_EXPECT(s.VoiceGate(0));
  s.Sustain(0, false);
  Run(s, kBlock);
  OPENAXE_EXPECT(!s.VoiceGate(0));
}

void TestTrackedPitchAndVoices() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  s.SetParams(Neutral());
  s.TrackedPitch(0, 52.3f, true, 0.8f);
  Run(s, kBlock);
  OPENAXE_EXPECT(s.VoiceGate(0) && std::fabs(s.VoicePitch(0) - 52.3f) < 1e-4f);
  s.TrackedPitch(0, 52.4f, false, 0.0f);
  Run(s, kBlock);
  OPENAXE_EXPECT(!s.VoiceGate(0));

  // Voices above the count ignore events; raising the count enables them.
  s.NoteOn(0, 40, 1.0f, 1);
  Run(s, kBlock);
  OPENAXE_EXPECT(!s.VoiceGate(1));
  s.SetVoiceCount(2);
  s.NoteOn(0, 40, 1.0f, 1);
  Run(s, kBlock);
  OPENAXE_EXPECT(s.VoiceGate(1) && !s.VoiceGate(0) && s.VoicePitch(1) == 40.0f);
  s.SetVoiceCount(1);
  OPENAXE_EXPECT(!s.VoiceGate(1));
}

void TestEventOverflowDropsAndCounts() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  s.SetParams(Neutral());
  for (int i = 0; i < MonoSynth::kMaxEventsPerBlock + 44; ++i) s.PitchBend(0, 0.0f);
  Run(s, kBlock);
  OPENAXE_EXPECT(s.DroppedEvents() == 44);
}

void TestBlendZeroIsDelayedDry() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  MonoSynthParams p = Neutral();
  p.blend = 0.0f;
  s.SetParams(p);
  s.NoteOn(0, 60, 1.0f);
  std::vector<float> in(2048);
  for (size_t i = 0; i < in.size(); ++i) in[i] = std::sin(0.01f * static_cast<float>(i));
  auto out = Run(s, 2048, in);
  const int lat = s.LatencySamples();
  bool same = true;
  for (int i = lat; i < 2048; ++i) same = same && out[i] == in[i - lat];
  OPENAXE_EXPECT(same);
}

void TestExtOnlyAutoWahWithoutGate() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  MonoSynthParams p = Neutral();
  p.osc_level[0] = 0.0f;
  p.osc_level[1] = 0.0f;
  p.osc_level[2] = 0.0f;
  p.noise_level = 0.0f;
  p.ext_level = 1.0f;
  p.amp_source = AmpSource::kInput;
  p.cutoff_hz = 320.0f;
  p.emphasis = 0.6f;
  p.contour_amount = 0.7f;
  p.character = 0.3f;
  p.blend = 1.0f;
  s.SetParams(p);

  // Polyphonic chord (E3 + G#3 + B3) with no NoteOn / TrackedPitch gate.
  std::vector<float> chord(12000, 0.0f);
  for (size_t i = 0; i < 6000; ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(kFs);
    const float env = std::exp(-3.0f * t);
    chord[i] = 0.25f * env *
               (std::sin(2.0f * static_cast<float>(M_PI) * 164.81f * t) +
                std::sin(2.0f * static_cast<float>(M_PI) * 207.65f * t) +
                std::sin(2.0f * static_cast<float>(M_PI) * 246.94f * t));
  }
  const auto out = Run(s, static_cast<int>(chord.size()), chord);
  double active_sq = 0.0, tail_sq = 0.0;
  for (size_t i = 200; i < 4000; ++i) active_sq += static_cast<double>(out[i]) * out[i];
  for (size_t i = 11000; i < 12000; ++i) tail_sq += static_cast<double>(out[i]) * out[i];
  const double active_rms = std::sqrt(active_sq / 3800.0);
  const double tail_rms = std::sqrt(tail_sq / 1000.0);
  OPENAXE_EXPECT(active_rms > 0.01);
  OPENAXE_EXPECT(tail_rms < 1e-4);
}

void TestNoAllocationInProcess() {
  MonoSynth s;
  s.Reset(kFs, kBlock);
  MonoSynthParams p = Neutral();
  p.osc_level[1] = 0.7f;
  p.osc_level[2] = 0.5f;
  p.osc_wave[1] = SynthWave::kShark;
  p.noise_level = 0.2f;
  p.pink_noise = true;
  p.ext_level = 0.5f;
  p.emphasis = 0.8f;
  p.contour_amount = 0.7f;
  p.character = 0.8f;
  p.glide_s = 0.05f;
  p.mod_amount = 0.5f;
  p.mod_osc = true;
  p.mod_filter = true;
  p.amp_source = AmpSource::kInput;
  p.osc_range[2] = OscRange::kLo;
  s.SetParams(p);
  s.SetVoiceCount(6);
  std::vector<float> in(kBlock * 64, 0.25f);
  std::vector<float> l(kBlock), r(kBlock);
  float* ch[2] = {l.data(), r.data()};
  g_allocs = 0;
  g_count_allocs = true;
  for (int v = 0; v < 6; ++v) s.NoteOn(v * 3, 40 + v * 5, 0.9f, v);
  s.PitchBend(10, 0.5f);
  s.ModWheel(20, 0.7f);
  s.Sustain(30, true);
  bool finite = true;
  for (int b = 0; b < 64; ++b) {
    s.Process(in.data() + b * kBlock, ch, kBlock);
    for (float v : l) finite = finite && std::isfinite(v);
  }
  g_count_allocs = false;
  OPENAXE_EXPECT(g_allocs.load() == 0);
  OPENAXE_EXPECT(finite);
}

}  // namespace

int main() {
  TestOscillatorAliasing();
  TestFilterSelfOscillationTracksKey();
  TestContourTiming();
  TestGlide();
  TestKeyPriority();
  TestLegatoVersusMultiTrigger();
  TestSampleAccurateNoteOn();
  TestSustainPedal();
  TestTrackedPitchAndVoices();
  TestEventOverflowDropsAndCounts();
  TestBlendZeroIsDelayedDry();
  TestExtOnlyAutoWahWithoutGate();
  TestNoAllocationInProcess();
  if (openaxe::test::g_failures == 0) std::printf("mono_synth_test: all passed\n");
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
