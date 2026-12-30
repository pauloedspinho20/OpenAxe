// The Poly Synth: the voice engine (PolySynth) and its grid block
// (PolySynthBlock). Pitch, chords, voice allocation, unison, sync, poly-mod,
// envelopes, the filter, MIDI, pitch tracking and real-time safety.

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <complex>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <vector>

#include "openaxe/dsp/mono_synth.h"
#include "openaxe/dsp/poly_synth.h"
#include "openaxe/dsp/poly_synth_block.h"
#include "test_harness.h"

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

using namespace openaxe::dsp;
using Field = PolySynthField;

constexpr double kFs = 48000.0;
constexpr double kTau = 6.283185307179586;

double Hz(double note) { return 440.0 * std::pow(2.0, (note - 69.0) / 12.0); }

// Steady, exact and bare: one oscillator, open filter, organ envelope.
PolySynthParams Plain() {
  PolySynthParams p;
  p.osc_level[0] = 1.0f;
  p.osc_level[1] = 0.0f;
  p.cutoff_hz = 20000.0f;
  p.resonance = 0.0f;
  p.env_amount = 0.0f;
  p.kbd_track = 0.0f;
  p.a_attack_ms = 1.0f;
  p.a_sustain = 1.0f;
  p.a_release_ms = 10.0f;
  p.velocity_amount = 0.0f;
  p.character = 0.0f;
  return p;
}

std::vector<float> Run(PolySynth& synth, double seconds, int block = 128) {
  std::vector<float> out(static_cast<size_t>(seconds * kFs));
  const std::vector<float> in(out.size(), 0.0f);
  for (size_t pos = 0; pos < out.size(); pos += static_cast<size_t>(block)) {
    const int n = static_cast<int>(std::min(out.size() - pos, static_cast<size_t>(block)));
    synth.Process(in.data() + pos, out.data() + pos, n);
  }
  return out;
}

double Rms(const std::vector<float>& x, double from = 0.0, double to = 1e9) {
  double sum = 0.0;
  size_t n = 0;
  for (size_t i = static_cast<size_t>(from * kFs); i < x.size() && i < to * kFs; ++i, ++n) sum += x[i] * x[i];
  return n ? std::sqrt(sum / static_cast<double>(n)) : 0.0;
}

// Amplitude at one frequency, Blackman-Harris windowed.
double Level(const std::vector<float>& x, double hz, size_t from, size_t n) {
  std::complex<double> sum;
  double window = 0.0;
  for (size_t i = 0; i < n; ++i) {
    const double t = static_cast<double>(i) / static_cast<double>(n);
    const double w = 0.35875 - 0.48829 * std::cos(kTau * t) + 0.14128 * std::cos(2 * kTau * t) - 0.01168 * std::cos(3 * kTau * t);
    sum += w * static_cast<double>(x[from + i]) * std::polar(1.0, -kTau * hz * static_cast<double>(i) / kFs);
    window += w;
  }
  return 2.0 * std::abs(sum) / window;
}
double Db(double v) { return 20.0 * std::log10(std::max(v, 1e-12)); }

// The frequency of the strongest component within `cents` of `hz`.
double PeakNear(const std::vector<float>& x, double hz, double cents, size_t from, size_t n) {
  double best = 0.0, at = 0.0;
  for (double c = -cents; c <= cents; c += 0.5) {
    const double f = hz * std::pow(2.0, c / 1200.0);
    if (const double v = Level(x, f, from, n); v > best) best = v, at = f;
  }
  return at;
}

void TestPitchAndChord() {
  PolySynth synth;
  synth.Reset(kFs);
  synth.SetParams(Plain());
  for (int note : {48, 55, 64, 71}) synth.NoteOn(0, note, 1.0f);
  const auto out = Run(synth, 1.2);
  OPENAXE_EXPECT(synth.GatedVoices() == 4);
  for (int note : {48, 55, 64, 71}) {
    const double f = PeakNear(out, Hz(note), 20.0, 9600, 48000);
    OPENAXE_EXPECT(std::fabs(1200.0 * std::log2(f / Hz(note))) < 1.0);
    OPENAXE_EXPECT(Db(Level(out, Hz(note), 9600, 48000)) > -20.0);
  }
  OPENAXE_EXPECT(Db(Level(out, Hz(61), 9600, 48000)) < -60.0);  // not played
  for (int note : {48, 55, 64}) synth.NoteOff(0, note);
  Run(synth, 0.2);
  OPENAXE_EXPECT(synth.GatedVoices() == 1);
  OPENAXE_EXPECT(synth.ActiveVoices() == 1);
}

// Everything between the harmonics of a high note is aliasing.
void TestAliasing() {
  struct Case { const char* name; int32_t shape; bool sync; double limit; };
  for (const Case& c : {Case{"saw", kPolyShapeSaw, false, -55.0}, Case{"pulse", kPolyShapePulse, false, -55.0},
                        Case{"triangle", kPolyShapeTriangle, false, -70.0}, Case{"sync saw", kPolyShapeSaw, true, -45.0}}) {
    PolySynth synth;
    synth.Reset(kFs);
    auto p = Plain();
    p.osc_shape[0] = c.shape;
    p.pulse_width[0] = 0.3f;
    if (c.sync) {
      p.sync = true;
      p.osc_octave[0] = 1.0f;
      p.osc_b_detune = -5.0f;
    }
    synth.SetParams(p);
    synth.NoteOn(0, c.sync ? 91 : 86, 1.0f);  // the period is D6's, 1175 Hz
    const auto out = Run(synth, 0.6);
    const double f0 = Hz(86);
    // A harmonic past the band folds to (m + k * fs / f0) * f0 for some k, so
    // look exactly there.
    double peak = 0.0, alias = 0.0;
    for (int h = 1; h * f0 < 18000.0; ++h) {
      const size_t n = 16384;
      peak = std::max(peak, Level(out, h * f0, 9600, n));
      for (int k = 1; k <= 4; ++k) {
        const double folded = k * kFs / f0, part = folded - std::floor(folded);
        for (double f : {part, 1.0 - part}) alias = std::max(alias, Level(out, (h - 1 + f) * f0, 9600, n));
      }
    }
    std::printf("  aliasing %-9s %.1f dB\n", c.name, Db(alias / peak));
    OPENAXE_EXPECT(Db(alias / peak) < c.limit);
  }
}

// A pulse 25% wide has no fourth harmonic, a square no second.
void TestPulseWidth() {
  for (const auto& [width, missing] : {std::pair{0.25f, 4}, std::pair{0.5f, 2}}) {
    PolySynth synth;
    synth.Reset(kFs);
    auto p = Plain();
    p.osc_shape[0] = kPolyShapePulse;
    p.pulse_width[0] = width;
    synth.SetParams(p);
    synth.NoteOn(0, 57, 1.0f);
    const auto out = Run(synth, 0.8);
    OPENAXE_EXPECT(Db(Level(out, 220.0 * missing, 9600, 24000) / Level(out, 220.0, 9600, 24000)) < -45.0);
    std::printf("  pulse %.2f: DC %.4f\n", static_cast<double>(width), Level(out, 0.0, 9600, 24000) / 2.0);
    OPENAXE_EXPECT(Level(out, 0.0, 9600, 24000) < 0.005);  // no DC
  }
}

void TestEnvelopeTimes() {
  PolySynth synth;
  synth.Reset(kFs);
  auto p = Plain();
  p.osc_shape[0] = kPolyShapeSaw;
  p.a_attack_ms = 100.0f;
  p.a_decay_ms = 200.0f;
  p.a_sustain = 0.5f;
  p.a_release_ms = 300.0f;
  synth.SetParams(p);
  synth.NoteOn(0, 69, 1.0f);
  const auto held = Run(synth, 0.6);
  const double top = Rms(held, 0.097, 0.108), sustain = Rms(held, 0.4, 0.6);
  OPENAXE_EXPECT(std::fabs(sustain / top - 0.5) < 0.05);
  OPENAXE_EXPECT(Rms(held, 0.03, 0.04) < 0.6 * top);  // still rising
  synth.NoteOff(0, 69);
  const auto tail = Run(synth, 0.8);
  OPENAXE_EXPECT(std::fabs(Db(Rms(tail, 0.295, 0.315) / sustain) + 40.0) < 3.0);  // 1% after its time
  OPENAXE_EXPECT(synth.ActiveVoices() == 0);
  OPENAXE_EXPECT(Rms(tail, 0.75, 0.8) == 0.0 || Db(Rms(tail, 0.75, 0.8)) < -100.0);
}

void TestVoiceStealing() {
  PolySynth synth;
  synth.Reset(kFs);
  auto p = Plain();
  p.a_release_ms = 3000.0f;
  synth.SetParams(p);
  for (int i = 0; i < 8; ++i) synth.NoteOn(i, 48 + 2 * i, 0.8f);
  Run(synth, 0.1);
  OPENAXE_EXPECT(synth.GatedVoices() == 8);
  // Ninth note: the oldest goes, and its key-up later releases nothing else.
  synth.NoteOn(0, 80, 0.8f);
  auto out = Run(synth, 0.6);
  OPENAXE_EXPECT(synth.GatedVoices() == 8);
  OPENAXE_EXPECT(Db(Level(out, Hz(80), 9600, 16384)) > -30.0);
  OPENAXE_EXPECT(Db(Level(out, Hz(48), 9600, 16384)) < -50.0);
  synth.NoteOff(0, 48);
  Run(synth, 0.01);
  OPENAXE_EXPECT(synth.GatedVoices() == 8);
  // With a voice in release, that one goes and the held notes stay.
  synth.NoteOff(0, 54);
  synth.NoteOn(1, 84, 0.8f);
  Run(synth, 0.01);
  OPENAXE_EXPECT(synth.GatedVoices() == 8);
  // The same key again stays on its voice.
  synth.NoteOff(0, 84);
  synth.NoteOn(1, 84, 0.8f);
  Run(synth, 0.01);
  OPENAXE_EXPECT(synth.GatedVoices() == 8);
  synth.AllNotesOff(0);
  Run(synth, 0.01);
  OPENAXE_EXPECT(synth.GatedVoices() == 0);
}

void TestSustainPedal() {
  PolySynth synth;
  synth.Reset(kFs);
  synth.SetParams(Plain());
  synth.Sustain(0, true);
  synth.NoteOn(1, 60, 1.0f);
  synth.NoteOn(1, 64, 1.0f);
  synth.NoteOff(100, 60);
  Run(synth, 0.05);
  OPENAXE_EXPECT(synth.GatedVoices() == 2);
  synth.Sustain(0, false);
  Run(synth, 0.05);
  OPENAXE_EXPECT(synth.GatedVoices() == 1);  // 64 is still held by hand
}

void TestUnison() {
  PolySynth synth;
  synth.Reset(kFs);
  auto p = Plain();
  p.unison = true;
  p.unison_cents = 20.0f;
  synth.SetParams(p);
  synth.NoteOn(0, 57, 1.0f);
  Run(synth, 0.1);
  OPENAXE_EXPECT(synth.GatedVoices() == PolySynth::kVoices);
  // Last note wins; letting it go returns to the one still held.
  synth.NoteOn(0, 69, 1.0f);
  auto out = Run(synth, 1.0);
  OPENAXE_EXPECT(Level(out, 220.0, 4800, 4096) < 0.1 * Level(out, 440.0, 4800, 4096));
  synth.NoteOff(0, 69);
  out = Run(synth, 1.0);
  OPENAXE_EXPECT(synth.GatedVoices() == PolySynth::kVoices);
  OPENAXE_EXPECT(Level(out, 220.0, 4800, 4096) > 0.05);
  // Leaving unison with a note held doesn't strand it.
  p.unison = false;
  synth.SetParams(p);
  Run(synth, 0.1);
  OPENAXE_EXPECT(synth.GatedVoices() == 0);
}

// Synced, A has B's period whatever its own pitch.
void TestHardSync() {
  PolySynth synth;
  synth.Reset(kFs);
  auto p = Plain();
  p.osc_octave[0] = 1.0f;
  p.osc_b_detune = -5.0f;  // B sounds a fourth below the key
  p.sync = true;
  synth.SetParams(p);
  synth.NoteOn(0, 57, 1.0f);
  const auto out = Run(synth, 0.8);
  const double period = kFs / Hz(52);
  double diff = 0.0, energy = 0.0;
  for (size_t i = 9600; i < 30000; ++i) {
    const double at = static_cast<double>(i) + 10.0 * period;
    const size_t k = static_cast<size_t>(at);
    const double frac = at - static_cast<double>(k);
    const double later = out[k] + frac * (out[k + 1] - out[k]);
    diff += (out[i] - later) * (out[i] - later);
    energy += out[i] * out[i];
  }
  OPENAXE_EXPECT(diff < 0.1 * energy);
}

// Poly-mod is per voice and does nothing until it has a destination.
void TestPolyMod() {
  const auto render = [](bool pitch, bool filter, float env, float osc_b) {
    PolySynth synth;
    synth.Reset(kFs);
    auto p = Plain();
    p.cutoff_hz = filter ? 800.0f : 20000.0f;
    p.f_sustain = 1.0f;
    p.f_attack_ms = 1.0f;
    p.pmod_env = env;
    p.pmod_osc_b = osc_b;
    p.pmod_pitch = pitch;
    p.pmod_filter = filter;
    synth.SetParams(p);
    synth.NoteOn(0, 57, 1.0f);
    return Run(synth, 0.6);
  };
  // Envelope at full sustain, amount 0.5: 48 * 0.25 = 12 semitones up.
  const auto up = render(true, false, 0.5f, 0.0f);
  OPENAXE_EXPECT(Db(Level(up, 440.0, 9600, 16384) / Level(up, 220.0, 9600, 16384)) > 40.0);
  const auto off = render(false, false, 0.5f, 0.5f);
  OPENAXE_EXPECT(off == render(false, false, 0.0f, 0.0f));
  const auto fm = render(true, false, 0.0f, 0.4f);
  OPENAXE_EXPECT(fm != off);
  for (float v : fm) OPENAXE_EXPECT(std::isfinite(v) && std::fabs(v) < 4.0f);
  const auto closed = render(false, true, 0.0f, 0.0f), open = render(false, true, 1.0f, 0.0f);
  OPENAXE_EXPECT(Level(open, 2200.0, 9600, 16384) > 4.0 * Level(closed, 2200.0, 9600, 16384));
}

// At full resonance the filter sings at its cutoff and follows the keyboard.
void TestFilterSelfOscillation() {
  for (int note : {48, 60, 72, 84}) {
    PolySynth synth;
    synth.Reset(kFs);
    auto p = Plain();
    p.osc_level[0] = 0.0f;
    p.noise_level = 0.01f;  // something to start it
    p.cutoff_hz = static_cast<float>(Hz(60));
    p.kbd_track = 1.0f;
    p.resonance = 1.0f;
    synth.SetParams(p);
    synth.NoteOn(0, note, 1.0f);
    const auto out = Run(synth, 2.0);
    const double f = PeakNear(out, Hz(note), 60.0, 48000, 32768);
    OPENAXE_EXPECT(std::fabs(1200.0 * std::log2(f / Hz(note))) < 15.0);
    OPENAXE_EXPECT(Rms(out, 1.0) > 0.05 && Rms(out, 1.0) < 1.0);
  }
}

void TestLfoAndWheel() {
  PolySynth synth;
  synth.Reset(kFs);
  auto p = Plain();
  p.lfo_filter = true;
  p.lfo_hz = 2.0f;
  p.cutoff_hz = 500.0f;
  synth.SetParams(p);
  synth.NoteOn(0, 45, 1.0f);
  const auto spread = [&] {
    const auto out = Run(synth, 1.0);
    double lo = 1e9, hi = 0.0;
    for (double t = 0.0; t < 0.95; t += 0.05) {
      const double v = Rms(out, t, t + 0.05);
      lo = std::min(lo, v);
      hi = std::max(hi, v);
    }
    return hi / lo;
  };
  spread();
  OPENAXE_EXPECT(spread() < 1.1);
  synth.ModWheel(0, 0.8f);
  OPENAXE_EXPECT(spread() > 1.4);
}

// The same notes give the same samples whatever the host's buffer.
void TestBlockSizeInvariance() {
  const auto render = [](int block) {
    PolySynth synth;
    synth.Reset(kFs);
    PolySynthParams p;
    p.lfo_amount = 0.3f;
    p.lfo_pitch = true;
    p.pmod_osc_b = 0.3f;
    p.pmod_pitch = true;
    synth.SetParams(p);
    synth.NoteOn(0, 50, 0.7f);
    synth.NoteOn(700, 57, 0.9f);  // past the end of the smaller blocks
    synth.NoteOff(1500, 50);
    return Run(synth, 0.2, block);
  };
  const auto a = render(64), b = render(1024), c = render(37);
  double worst = 0.0;
  for (size_t i = 0; i < a.size(); ++i) {
    worst = std::max({worst, std::fabs(static_cast<double>(a[i]) - b[i]), std::fabs(static_cast<double>(a[i]) - c[i])});
  }
  OPENAXE_EXPECT(worst < 1e-5);
}

void TestDryIsDelayedToMatch() {
  PolySynth synth;
  synth.Reset(kFs);
  auto p = Plain();
  p.blend = 0.0f;
  synth.SetParams(p);
  std::vector<float> in(512, 0.0f), out(512, 0.0f);
  in[10] = 1.0f;
  synth.Process(in.data(), out.data(), 512);
  OPENAXE_EXPECT(synth.LatencySamples() > 0);
  for (int i = 0; i < 512; ++i) OPENAXE_EXPECT(out[static_cast<size_t>(i)] == (i == 10 + synth.LatencySamples() ? 1.0f : 0.0f));
}

// Swapping the two synths shouldn't need the volume knob.
void TestLevelNextToTheMonoSynth() {
  MonoSynth mono;
  mono.Reset(kFs, 128);
  mono.SetParams({});
  mono.NoteOn(0, 57, 0.8f);
  std::vector<float> in(24000, 0.0f), l(24000), r(24000);
  float* o[2] = {l.data(), r.data()};
  mono.Process(in.data(), o, 24000);
  PolySynth poly;
  poly.Reset(kFs);
  poly.SetParams({});
  poly.NoteOn(0, 57, 0.8f);
  const double one = Rms(Run(poly, 0.5));
  for (int n : {61, 64, 69}) poly.NoteOn(0, n, 0.8f);
  const auto chord = Run(poly, 0.5);
  const float peak = std::fabs(*std::max_element(chord.begin(), chord.end(), [](float a, float b) { return std::fabs(a) < std::fabs(b); }));
  PolySynth unison;
  unison.Reset(kFs);
  PolySynthParams up;
  up.unison = true;
  unison.SetParams(up);
  unison.NoteOn(0, 57, 0.8f);
  const double uni = Rms(Run(unison, 0.5));
  std::printf("  level: mono %.1f dB, poly note %.1f, chord %.1f (peak %.2f), unison %.1f\n", Db(Rms(l)), Db(one), Db(Rms(chord)), peak, Db(uni));
  OPENAXE_EXPECT(std::fabs(Db(one / Rms(l))) < 8.0);
  OPENAXE_EXPECT(peak < 1.0f);
  OPENAXE_EXPECT(std::fabs(Db(uni / one)) < 6.0);
}

// ── The block ─────────────────────────────────────────────────────────────

int Index(const char* symbol) {
  for (int i = 0; i < PolySynthBlock::ParamCount(); ++i)
    if (std::strcmp(PolySynthBlock::GetParamInfo(i).symbol, symbol) == 0) return i;
  return -1;
}

std::vector<float> Run(PolySynthBlock& block, const std::vector<float>& input) {
  std::vector<float> l(input.size()), r(input.size());
  for (size_t pos = 0; pos < input.size(); pos += 128) {
    const int n = static_cast<int>(std::min<size_t>(128, input.size() - pos));
    const float* in[2] = {input.data() + pos, input.data() + pos};
    float* o[2] = {l.data() + pos, r.data() + pos};
    block.Process(in, o, n);
  }
  OPENAXE_EXPECT(l == r);
  return l;
}

void TestBlockParamsAndConfig() {
  OPENAXE_EXPECT(PolySynthBlock::ParamCount() == 31);
  PolySynthBlock block;
  for (int i = 0; i < PolySynthBlock::ParamCount(); ++i) {
    const auto& info = PolySynthBlock::GetParamInfo(i);
    OPENAXE_EXPECT(block.GetParam(i) >= info.min_value && block.GetParam(i) <= info.max_value);
  }
  OPENAXE_EXPECT(block.GetParam(Index("cutoff")) == 1400.0f);
  OPENAXE_EXPECT(block.GetParam(Index("unison_detune")) == 8.0f);
  OPENAXE_EXPECT(block.GetParam(Index("blend")) == 1.0f);
  OPENAXE_EXPECT(block.GetParam(Index("level")) == 0.0f);
  for (int f = 0; f < kPolySynthFieldCount; ++f) {
    OPENAXE_EXPECT(PolySynthFieldKey(f) != nullptr);
    for (int32_t v = ClampPolySynthField(f, -1000); v <= ClampPolySynthField(f, 1000); ++v) {
      const char* name = PolySynthValueName(f, v);
      int32_t back = -99;
      if (name) OPENAXE_EXPECT(PolySynthValueFromName(f, name, &back) && back == v);
    }
  }
  OPENAXE_EXPECT(PolySynthFieldKey(kPolySynthFieldCount) == nullptr);
  OPENAXE_EXPECT(ClampPolySynthField(-1, 5) == 0);
}

void TestBlockMidi() {
  PolySynthBlock block;
  PolySynthConfig config;
  config[Field::kSource] = static_cast<int>(SynthSource::kMidi);
  config[Field::kMidiChannel] = 2;
  block.SetConfig(config);
  block.SetParam(Index("a_release"), 10.0f);
  const std::vector<float> silence(4800, 0.0f);
  block.Midi(0, 0x90, 60, 100);  // channel 1: not ours
  Run(block, silence);
  OPENAXE_EXPECT(block.ActiveVoices() == 0);
  for (uint8_t n : {60, 64, 67}) block.Midi(0, 0x91, n, 100);
  OPENAXE_EXPECT(Rms(Run(block, silence)) > 0.02);
  OPENAXE_EXPECT(block.ActiveVoices() == 3);
  // Moved to another channel, the held keys can still be let go.
  config[Field::kMidiChannel] = 5;
  block.SetConfig(config);
  block.Midi(0, 0x81, 60, 0);
  block.Midi(0, 0x91, 64, 0);
  Run(block, silence);
  OPENAXE_EXPECT(block.ActiveVoices() == 1);
  block.Midi(0, 0xFC, 0, 0);  // transport stop
  Run(block, silence);
  OPENAXE_EXPECT(block.ActiveVoices() == 0);
  // Expression closes the output, and reset-controllers opens it.
  block.Midi(0, 0x94, 60, 100);
  block.Midi(0, 0xB4, 11, 0);
  Run(block, silence);
  OPENAXE_EXPECT(Rms(Run(block, silence)) < 1e-4);
  block.Midi(0, 0xB4, 121, 0);
  Run(block, silence);
  OPENAXE_EXPECT(Rms(Run(block, silence)) > 0.01);
  // Changing the source drops what the old one held.
  config[Field::kSource] = static_cast<int>(SynthSource::kPitch);
  block.SetConfig(config);
  Run(block, silence);
  OPENAXE_EXPECT(block.ActiveVoices() == 0);
}

// A guitar note plays a voice, and lets it go when the string stops.
void TestBlockTracksTheInput() {
  PolySynthBlock block;
  block.SetParam(Index("a_release"), 10.0f);
  std::vector<float> in(48000, 0.0f);
  for (size_t i = 4800; i < 28800; ++i) {
    const double t = static_cast<double>(i - 4800) / kFs;
    for (int h = 1; h <= 6; ++h) in[i] += static_cast<float>(0.25 / h * std::exp(-2.0 * t) * std::sin(kTau * 110.0 * h * t));
  }
  const std::vector<float> first(in.begin(), in.begin() + 24000), rest(in.begin() + 24000, in.end());
  const auto out = Run(block, first);
  OPENAXE_EXPECT(block.Tracking().gate);
  OPENAXE_EXPECT(std::fabs(block.Tracking().hz - 110.0f) < 1.5f);
  OPENAXE_EXPECT(block.ActiveVoices() >= 1);
  OPENAXE_EXPECT(Rms(out, 0.3) > 0.01);
  Run(block, rest);
  OPENAXE_EXPECT(!block.Tracking().gate);
  OPENAXE_EXPECT(block.ActiveVoices() == 0);
}

void TestNoAllocationAndCpu() {
  PolySynthBlock block;
  PolySynthConfig config;
  config[Field::kSource] = static_cast<int>(SynthSource::kMidi);
  config[Field::kOscAShape] = config[Field::kOscBShape] = 7;
  config[Field::kSync] = config[Field::kPmodPitch] = config[Field::kPmodFilter] = 1;
  block.SetParam(Index("pmod_osc_b"), 0.5f);
  block.SetParam(Index("noise_level"), 0.2f);
  std::vector<float> in(128, 0.0f), l(128), r(128);
  const float* i2[2] = {in.data(), in.data()};
  float* o2[2] = {l.data(), r.data()};
  g_allocs = 0;
  g_count_allocs = true;
  block.SetConfig(config);
  for (uint8_t n = 40; n < 60; ++n) block.Midi(n, 0x90, n, 100);
  block.Process(i2, o2, 128);
  config[Field::kTrackProfile] = 2;
  config[Field::kSource] = 2;
  block.SetConfig(config);
  block.Process(i2, o2, 128);
  config[Field::kUnison] = 1;
  block.SetConfig(config);
  block.Process(i2, o2, 128);
  g_count_allocs = false;
  OPENAXE_EXPECT(g_allocs == 0);

  const auto cost = [&](bool everything) {
    PolySynthBlock b;
    PolySynthConfig c;
    c[Field::kSource] = 0;
    if (everything) c = config, c[Field::kSource] = 0, c[Field::kUnison] = 0;
    b.SetConfig(c);
    if (everything) b.SetParam(Index("pmod_osc_b"), 0.5f), b.SetParam(Index("noise_level"), 0.2f);
    for (uint8_t n = 0; n < 8; ++n) b.Midi(0, 0x90, static_cast<uint8_t>(40 + 5 * n), 100);
    const auto start = std::chrono::steady_clock::now();
    for (int k = 0; k < 1500; ++k) b.Process(i2, o2, 128);
    const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
    return 100.0 * s / (1500 * 128 / kFs);
  };
  std::printf("  CPU, 8 voices: %.2f%% of one core, every option on %.2f%%\n", cost(false), cost(true));
}

}  // namespace

int main() {
  TestPitchAndChord();
  TestAliasing();
  TestPulseWidth();
  TestEnvelopeTimes();
  TestVoiceStealing();
  TestSustainPedal();
  TestUnison();
  TestHardSync();
  TestPolyMod();
  TestFilterSelfOscillation();
  TestLfoAndWheel();
  TestBlockSizeInvariance();
  TestDryIsDelayedToMatch();
  TestLevelNextToTheMonoSynth();
  TestBlockParamsAndConfig();
  TestBlockMidi();
  TestBlockTracksTheInput();
  TestNoAllocationAndCpu();
  if (openaxe::test::g_failures == 0) std::printf("poly_synth_test: all passed\n");
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
