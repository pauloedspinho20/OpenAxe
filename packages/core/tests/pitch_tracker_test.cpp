// Audio-to-MIDI tracker (issue #591) on synthetic plucked strings.
//
// The recorded DI corpus (#589) is the real acceptance test; this file
// measures the same metrics on a generated corpus that needs no data, so CI
// always runs it: Karplus-Strong strings with exact pitch, variable pick
// position, weak-fundamental "bridge pickup" notes, notes left ringing under
// the next one, repicks, hammer-ons/pull-offs, bends, vibrato, palm mutes,
// fret noise, silences and a noise floor, with a pick transient on every
// attack. Set PITCH_TRACKER_VERBOSE=1 to print the full report.
//
// The bars below are regression bars set from what the tracker measures here,
// with a margin. They are not the plan's section 4 targets: those are for
// the recordings, and some of them (bass latency on the lowest strings, where
// one period is 24-32 ms) are below what any period-based method can reach.

#include <atomic>
#include <chrono>
#include <cmath>
#include <numbers>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <string>
#include <vector>

#include "openaxe/dsp/pitch_tracker.h"
#include "pitch_tracker_eval.h"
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

using openaxe::dsp::PitchTracker;
using openaxe::dsp::PitchTrackerConfig;
using openaxe::dsp::TrackerEvent;
using openaxe::dsp::TrackerPitchMode;
using openaxe::dsp::TrackerProfile;
using openaxe::eval::LabelNote;
using openaxe::eval::Metrics;

bool Verbose() { return std::getenv("PITCH_TRACKER_VERBOSE") != nullptr; }

struct Rng {
  uint64_t s;
  explicit Rng(uint64_t seed) : s(seed * 2654435761ull + 1) {}
  uint32_t Next() {
    s ^= s << 13;
    s ^= s >> 7;
    s ^= s << 17;
    return static_cast<uint32_t>(s >> 11);
  }
  double Uniform(double lo, double hi) { return lo + (hi - lo) * (Next() / 4294967296.0); }
  int Int(int lo, int hi) { return lo + static_cast<int>(Next() % static_cast<uint32_t>(hi - lo + 1)); }
  bool Chance(double p) { return Uniform(0.0, 1.0) < p; }
};

double HzOf(double midi) { return 440.0 * std::pow(2.0, (midi - 69.0) / 12.0); }

// A Karplus-Strong string: delay line + first-order allpass for the
// fractional part + a two-point average (exactly half a sample of delay), so
// the pitch is fs / (N + d + 0.5) and can be bent or stepped while it rings.
class String {
 public:
  explicit String(double fs) : fs_(fs), buf_(1 << 14, 0.0) {}

  void SetPitch(double midi) {
    const double total = fs_ / HzOf(midi) - 0.5;
    int n = static_cast<int>(std::floor(total - 0.5));
    double d = total - n;  // in [0.5, 1.5)
    n_ = n;
    a_ = (1.0 - d) / (1.0 + d);
    hz_ = HzOf(midi);
    SetDecay(t60_);
  }
  void SetDecay(double t60) {
    t60_ = t60;
    g_ = std::pow(10.0, -3.0 / (t60 * hz_));
  }
  void Damp(double factor) {
    for (auto& v : buf_) v *= factor;
  }
  // Adds one period of shaped noise: `beta` is the pick position (fraction
  // of the string from the bridge). The excitation's brightness follows a
  // plectrum (content to about 12 harmonics, 6 kHz at most), so the burst is
  // not far above the note it leaves ringing.
  void Pluck(Rng& rng, double amp, double beta) {
    pluck_.assign(static_cast<size_t>(n_ + 1), 0.0);
    const double fc = std::min(6000.0, 12.0 * hz_);
    const double coef = 1.0 - std::exp(-2.0 * std::numbers::pi * fc / fs_);
    double lp = 0.0, lp2 = 0.0;
    for (auto& v : pluck_) {
      lp += coef * (rng.Uniform(-1.0, 1.0) - lp);
      lp2 += coef * (lp - lp2);
      v = lp2;
    }
    const int k = std::max(1, static_cast<int>(beta * n_));
    std::vector<double> comb(pluck_.size());
    for (size_t i = 0; i < pluck_.size(); ++i)
      comb[i] = pluck_[i] - (i >= static_cast<size_t>(k) ? pluck_[i - static_cast<size_t>(k)] : 0.0);
    double peak = 1e-9;
    for (double v : comb) peak = std::max(peak, std::fabs(v));
    for (size_t i = 0; i < comb.size(); ++i) pluck_[i] = comb[i] * amp / peak;
    pluck_pos_ = 0;
  }
  double Next() {
    const size_t mask = buf_.size() - 1;
    const double v = buf_[(w_ - static_cast<size_t>(n_)) & mask];
    const double ap = a_ * v + ap_x_ - a_ * ap_y_;
    ap_x_ = v;
    ap_y_ = ap;
    const double lp = 0.5 * (ap + lp_x_);
    lp_x_ = ap;
    double y = g_ * lp;
    if (pluck_pos_ < pluck_.size()) y += pluck_[pluck_pos_++];
    buf_[w_ & mask] = y;
    ++w_;
    return y;
  }

 private:
  double fs_;
  std::vector<double> buf_;
  size_t w_ = 1 << 14;
  int n_ = 100;
  double a_ = 0.0, g_ = 0.999, hz_ = 100.0, t60_ = 3.0;
  double ap_x_ = 0.0, ap_y_ = 0.0, lp_x_ = 0.0;
  std::vector<double> pluck_;
  size_t pluck_pos_ = 0;
};

struct Corpus {
  std::vector<float> audio;
  std::vector<LabelNote> labels;
};

// The plectrum (or finger) leaving the string: a short broadband transient
// on top of the note, `level` relative to the note's peak. Without it every
// attack would be the string alone, and a repick at the same level would be
// invisible except for a change of waveform.
void AddClick(std::vector<float>& audio, size_t at, double fs, double level, Rng& rng) {
  const size_t n = static_cast<size_t>(0.0015 * fs);
  double prev = 0.0;
  for (size_t i = 0; i < n && at + i < audio.size(); ++i) {
    const double w = rng.Uniform(-1.0, 1.0);
    const double hp = w - prev;  // first difference: a bright click
    prev = w;
    audio[at + i] += static_cast<float>(level * 0.5 * hp * std::exp(-static_cast<double>(i) / (0.0004 * fs)));
  }
}

struct Range {
  int lo, hi;
  double t60;
};

Range RangeOf(TrackerProfile p) {
  switch (p) {
    case TrackerProfile::kGuitar: return {40, 84, 2.5};
    case TrackerProfile::kBaritone: return {35, 80, 2.5};
    case TrackerProfile::kBass: return {23, 62, 3.5};
  }
  return {40, 84, 2.5};
}

// A note-dense performance of about `seconds`.
Corpus Generate(TrackerProfile profile, double fs, double seconds, uint64_t seed) {
  Rng rng(seed);
  const Range range = RangeOf(profile);
  Corpus c;
  c.audio.assign(static_cast<size_t>(seconds * fs) + static_cast<size_t>(fs), 0.0f);
  String str(fs);
  String other(fs);  // a previous note left ringing on another string
  double t = 0.5;
  int note = (range.lo + range.hi) / 2;
  // Pickup high-pass for weak-fundamental notes (2nd order at ~2.5 f0).
  double hp_b0 = 1, hp_b1 = 0, hp_b2 = 0, hp_a1 = 0, hp_a2 = 0, z1 = 0, z2 = 0;
  bool weak = false;
  const auto set_weak = [&](bool on, double f0) {
    weak = on;
    if (!on) return;
    const double w = 2.0 * std::numbers::pi * 2.5 * f0 / fs, cw = std::cos(w), al = std::sin(w) / (2.0 * 0.7071);
    const double a0 = 1.0 + al;
    hp_b0 = (1.0 + cw) / 2.0 / a0;
    hp_b1 = -(1.0 + cw) / a0;
    hp_b2 = hp_b0;
    hp_a1 = -2.0 * cw / a0;
    hp_a2 = (1.0 - al) / a0;
    z1 = z2 = 0.0;
  };
  size_t pos = static_cast<size_t>(t * fs);
  const auto render = [&](double until, double bend_to = -1.0, double bend_time = 0.0, double vib = 0.0,
                          double from = 0.0) {
    const size_t end = std::min(c.audio.size(), static_cast<size_t>(until * fs));
    const size_t start = pos;
    for (; pos < end; ++pos) {
      const double tt = static_cast<double>(pos - start) / fs;
      if (bend_to >= 0.0) {
        const double k = std::min(1.0, tt / bend_time);
        str.SetPitch(from + (bend_to - from) * (0.5 - 0.5 * std::cos(std::numbers::pi * k)));
      } else if (vib > 0.0) {
        str.SetPitch(from + vib * std::sin(2.0 * std::numbers::pi * 5.5 * tt));
      }
      double y = str.Next() + 0.35 * other.Next();
      if (weak) {
        const double o = hp_b0 * y + z1;
        z1 = hp_b1 * y - hp_a1 * o + z2;
        z2 = hp_b2 * y - hp_a2 * o;
        y = o * 2.0;
      }
      c.audio[pos] += static_cast<float>(y);
    }
  };

  while (t < seconds) {
    const double r = rng.Uniform(0.0, 1.0);
    // Peak level of a DI at a sensible input gain: ghost notes to digs.
    const double amp = std::pow(10.0, rng.Uniform(-30.0, -6.0) / 20.0);
    const double beta = rng.Uniform(0.06, 0.35);
    const double dur = rng.Uniform(0.09, 0.6);
    // Mostly stepwise motion with some leaps, like real lines.
    note = std::clamp(note + (rng.Chance(0.7) ? rng.Int(-4, 4) : rng.Int(-12, 12)), range.lo, range.hi);

    if (r < 0.06) {  // silence
      t += rng.Uniform(0.2, 0.8);
      str.Damp(0.0);
      other.Damp(0.0);
      render(t);
      continue;
    }
    if (r < 0.09) {  // fret noise / scrape: no pitch expected
      str.Damp(0.0);
      const size_t n = static_cast<size_t>(0.04 * fs);
      double lp = 0.0;
      const size_t start = static_cast<size_t>(t * fs);
      for (size_t i = 0; i < n && start + i < c.audio.size(); ++i) {
        lp += 0.3 * (rng.Uniform(-1.0, 1.0) - lp);
        c.audio[start + i] += static_cast<float>(lp * amp * 0.5 * std::sin(std::numbers::pi * i / n));
      }
      c.labels.push_back({t, t + 0.04, -1, -1, "noise"});
      t += 0.25;
      pos = static_cast<size_t>(t * fs);
      continue;
    }

    // The previous note: usually stopped by the new one, sometimes left
    // ringing on another string.
    if (rng.Chance(0.2)) {
      other = str;
      other.Damp(0.6);
    } else {
      other.Damp(0.0);
    }
    str.Damp(0.05);
    str.SetPitch(note);
    str.SetDecay(range.t60);
    set_weak(rng.Chance(0.15), HzOf(note));

    std::string tech = "pick";
    if (r < 0.14) {  // palm mute
      str.SetDecay(0.12);
      tech = "palm";
    }
    str.Pluck(rng, amp, beta);
    const double onset = t;
    // Picked: -20..-8 dB re the note; a bass is often played with fingers,
    // whose attack is far softer (-34..-24 dB).
    const bool fingers = profile == TrackerProfile::kBass && rng.Chance(0.5);
    const auto click_level = [&](double a) {
      return a * std::pow(10.0, (fingers ? rng.Uniform(-34.0, -24.0) : rng.Uniform(-20.0, -8.0)) / 20.0);
    };
    AddClick(c.audio, static_cast<size_t>(t * fs), fs, click_level(amp), rng);

    if (r >= 0.14 && r < 0.22) {  // hammer-on or pull-off
      const double first = rng.Uniform(0.12, 0.3);
      render(t + first);
      const int to = std::clamp(note + (rng.Chance(0.5) ? rng.Int(1, 3) : -rng.Int(1, 3)), range.lo, range.hi);
      c.labels.push_back({onset, t + first, note, -1, tech});
      str.SetPitch(to);
      t += first;
      const double second = rng.Uniform(0.15, 0.4);
      render(t + second);
      c.labels.push_back({t, t + second, to, -1, "legato"});
      note = to;
      t += second;
      continue;
    }
    if (r >= 0.22 && r < 0.27) {  // bend a whole step
      const double hold = rng.Uniform(0.25, 0.5);
      render(t + 0.06);
      render(t + 0.06 + hold, note + 2.0, 0.12, 0.0, note);
      c.labels.push_back({onset, t + 0.06 + hold, note, note + 2, "bend"});
      str.SetPitch(note);
      t += 0.06 + hold;
      continue;
    }
    if (r >= 0.27 && r < 0.31) {  // vibrato
      const double len = rng.Uniform(0.4, 0.8);
      render(t + 0.08);
      render(t + len, -1.0, 0.0, 0.2, note);
      c.labels.push_back({onset, t + len, note, -1, "vibrato"});
      str.SetPitch(note);
      t += len;
      continue;
    }
    if (r >= 0.31 && r < 0.38) {  // repicks of the same note
      const int count = rng.Int(2, 4);
      const double gap = rng.Uniform(0.09, 0.16);
      for (int k = 0; k < count; ++k) {
        if (k > 0) {
          str.Damp(0.3);
          const double a2 = amp * rng.Uniform(0.8, 1.2);
          str.Pluck(rng, a2, beta);
          AddClick(c.audio, static_cast<size_t>(t * fs), fs, click_level(a2), rng);
        }
        c.labels.push_back({t, t + gap, note, -1, k == 0 ? tech : "repick"});
        render(t + gap);
        t += gap;
      }
      continue;
    }
    const double len = tech == "palm" ? 0.1 : dur;
    render(t + len);
    c.labels.push_back({onset, t + len, note, -1, tech});
    t += len;
  }
  // Noise floor, -70 dBFS.
  Rng floor_rng(seed ^ 0xABCDEF);
  for (auto& v : c.audio) v += static_cast<float>(floor_rng.Uniform(-1.0, 1.0) * 3.2e-4);
  return c;
}

const char* NameOf(TrackerProfile p) {
  switch (p) {
    case TrackerProfile::kGuitar: return "guitar";
    case TrackerProfile::kBaritone: return "baritone";
    case TrackerProfile::kBass: return "bass";
  }
  return "?";
}

Metrics Evaluate(TrackerProfile profile, double fs, int block, TrackerPitchMode mode, uint64_t seed,
                 double seconds = 60.0) {
  const Corpus c = Generate(profile, fs, seconds, seed);
  PitchTrackerConfig cfg;
  cfg.profile = profile;
  cfg.pitch_mode = mode;
  const auto evs = openaxe::eval::RunTracker(c.audio, fs, cfg, block);
  return openaxe::eval::Score(c.labels, evs, mode == TrackerPitchMode::kFree);
}

struct Bar {
  double accuracy, octave, missed, false_onsets, pitch_p50, pitch_p95;
};

Bar BarOf(TrackerProfile p) {
  // Regression bars: what the tracker measures on this corpus (seed 7), less
  // a margin. Not the plan's targets; see the file comment.
  switch (p) {
    case TrackerProfile::kGuitar: return {90.0, 1.0, 5.0, 3.0, 10.0, 25.0};
    case TrackerProfile::kBaritone: return {92.0, 1.0, 5.0, 9.0, 10.0, 32.0};
    case TrackerProfile::kBass: return {85.0, 3.0, 7.0, 10.0, 14.0, 65.0};
  }
  return {};
}

void TestSyntheticCorpus() {
  for (TrackerProfile p : {TrackerProfile::kGuitar, TrackerProfile::kBaritone, TrackerProfile::kBass}) {
    const Metrics m = Evaluate(p, 48000.0, 128, TrackerPitchMode::kQuantize, 7);
    const Bar bar = BarOf(p);
    const bool ok = m.Accuracy() >= bar.accuracy && m.OctavePct() <= bar.octave && m.MissedPct() <= bar.missed &&
                    m.FalsePct() <= bar.false_onsets && Metrics::Pct(m.pitch_ms, 0.5) <= bar.pitch_p50 &&
                    Metrics::Pct(m.pitch_ms, 0.95) <= bar.pitch_p95;
    if (!ok || Verbose()) m.Print(NameOf(p));
    OPENAXE_EXPECT(m.notes >= 120);
    OPENAXE_EXPECT(ok);
  }
}

// Processing is per sample with decisions on a fixed hop, so the block size
// must not change a single event.
void TestBlockSizeInvariance() {
  const Corpus c = Generate(TrackerProfile::kGuitar, 48000.0, 10.0, 3);
  PitchTrackerConfig cfg;
  const auto ref = openaxe::eval::RunTracker(c.audio, 48000.0, cfg, 128);
  OPENAXE_EXPECT(ref.size() > 20);
  for (int block : {1, 32, 333, 1024}) {
    const auto got = openaxe::eval::RunTracker(c.audio, 48000.0, cfg, block);
    bool same = got.size() == ref.size();
    for (size_t i = 0; same && i < ref.size(); ++i)
      same = std::fabs(got[i].t - ref[i].t) < 1e-9 && got[i].ev.type == ref[i].ev.type && got[i].ev.pitch == ref[i].ev.pitch;
    OPENAXE_EXPECT(same);
  }
}

// The same playing at other sample rates scores about the same.
void TestSampleRates() {
  for (double fs : {44100.0, 96000.0}) {
    for (TrackerProfile p : {TrackerProfile::kGuitar, TrackerProfile::kBass}) {
      const Metrics m = Evaluate(p, fs, 256, TrackerPitchMode::kQuantize, 7, 30.0);
      const Bar bar = BarOf(p);
      const bool ok = m.Accuracy() >= bar.accuracy - 3.0 && m.OctavePct() <= bar.octave + 1.0;
      if (!ok || Verbose()) {
        char name[48];
        std::snprintf(name, sizeof name, "%s @%.0f", NameOf(p), fs);
        m.Print(name);
      }
      OPENAXE_EXPECT(ok);
    }
  }
}

// One plucked note, for the focused tests below.
std::vector<float> Pluck(double fs, double midi, double seconds, double amp, double bend_to = -1.0) {
  Rng rng(11);
  String str(fs);
  str.SetPitch(midi);
  str.SetDecay(3.0);
  std::vector<float> out(static_cast<size_t>(seconds * fs), 0.0f);
  const size_t start = static_cast<size_t>(0.1 * fs);
  str.Pluck(rng, amp, 0.2);
  for (size_t i = start; i < out.size(); ++i) {
    const double t = static_cast<double>(i - start) / fs;
    if (bend_to >= 0.0 && t > 0.2) str.SetPitch(midi + (bend_to - midi) * std::min(1.0, (t - 0.2) / 0.15));
    out[i] = static_cast<float>(str.Next());
  }
  return out;
}

void TestSilenceAndSensitivity() {
  PitchTrackerConfig cfg;
  std::vector<float> silence(48000, 0.0f);
  OPENAXE_EXPECT(openaxe::eval::RunTracker(silence, 48000.0, cfg, 128).empty());
  // About -54 dBFS: opens at full sensitivity, not at the least.
  const auto quiet = Pluck(48000.0, 57.0, 1.0, 0.002);
  cfg.sensitivity = 1.0f;
  const auto on = openaxe::eval::RunTracker(quiet, 48000.0, cfg, 128);
  OPENAXE_EXPECT(!on.empty() && on.front().ev.type == TrackerEvent::kNoteOn && std::lround(on.front().ev.pitch) == 57);
  cfg.sensitivity = 0.0f;
  OPENAXE_EXPECT(openaxe::eval::RunTracker(quiet, 48000.0, cfg, 128).empty());
}

void TestPitchModes() {
  // A4 + 30 cents, then bent up a whole step.
  const auto audio = Pluck(48000.0, 69.3, 1.0, 0.3, 71.3);
  const auto at = [&](TrackerPitchMode mode, double t) {
    PitchTrackerConfig cfg;
    cfg.pitch_mode = mode;
    const auto evs = openaxe::eval::RunTracker(audio, 48000.0, cfg, 128);
    return openaxe::eval::Timeline(evs).At(t);
  };
  // Before the bend.
  OPENAXE_EXPECT(at(TrackerPitchMode::kQuantize, 0.25) == 69.0);
  OPENAXE_EXPECT(std::fabs(at(TrackerPitchMode::kFree, 0.25) - 69.3) < 0.05);
  OPENAXE_EXPECT(std::fabs(at(TrackerPitchMode::kBend, 0.25) - 69.0) < 0.05);
  // After it.
  OPENAXE_EXPECT(at(TrackerPitchMode::kQuantize, 0.8) == 71.0);
  OPENAXE_EXPECT(std::fabs(at(TrackerPitchMode::kFree, 0.8) - 71.3) < 0.05);
  OPENAXE_EXPECT(std::fabs(at(TrackerPitchMode::kBend, 0.8) - 71.0) < 0.1);
  // tune_cents moves the quantizing reference: +30 cents is then in tune.
  PitchTrackerConfig cfg;
  cfg.tune_cents = 30.0f;
  const auto evs = openaxe::eval::RunTracker(audio, 48000.0, cfg, 128);
  OPENAXE_EXPECT(!evs.empty() && evs.front().ev.pitch == 69.0f);
}

void TestEventOverflow() {
  const auto audio = Pluck(48000.0, 52.0, 0.5, 0.3);
  PitchTracker tr;
  tr.Reset(48000.0);
  tr.SetConfig(PitchTrackerConfig{});
  int written = 0;
  for (size_t pos = 0; pos < audio.size(); pos += 128)
    written += tr.Process(audio.data() + pos, static_cast<int>(std::min<size_t>(128, audio.size() - pos)), nullptr, 0);
  OPENAXE_EXPECT(written == 0);
  OPENAXE_EXPECT(tr.DroppedEvents() >= 1);
  OPENAXE_EXPECT(tr.Gate());  // the state still follows the note
}

void TestNoAllocationAndCpu() {
  for (TrackerProfile p : {TrackerProfile::kGuitar, TrackerProfile::kBaritone, TrackerProfile::kBass}) {
    const Corpus c = Generate(p, 48000.0, 10.0, 5);
    PitchTracker tr;
    tr.Reset(48000.0);
    PitchTrackerConfig cfg;
    cfg.profile = p;
    tr.SetConfig(cfg);
    TrackerEvent evs[64];
    g_allocs.store(0);
    g_count_allocs.store(true);
    const auto t0 = std::chrono::steady_clock::now();
    for (size_t pos = 0; pos + 128 <= c.audio.size(); pos += 128) tr.Process(c.audio.data() + pos, 128, evs, 64);
    const auto t1 = std::chrono::steady_clock::now();
    g_count_allocs.store(false);
    OPENAXE_EXPECT(g_allocs.load() == 0);
    if (Verbose()) {
      const double secs = std::chrono::duration<double>(t1 - t0).count();
      std::printf("%-10s CPU %.2f%% of one core (48 kHz, 128-frame blocks)\n", NameOf(p), 100.0 * secs / 10.0);
    }
  }
}

}  // namespace

int main() {
  TestSyntheticCorpus();
  TestBlockSizeInvariance();
  TestSampleRates();
  TestSilenceAndSensitivity();
  TestPitchModes();
  TestEventOverflow();
  TestNoAllocationAndCpu();
  if (openaxe::test::g_failures == 0) std::printf("pitch_tracker_test: all passed\n");
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
