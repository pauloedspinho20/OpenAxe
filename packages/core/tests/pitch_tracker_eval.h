#pragma once

// Scoring for the audio-to-MIDI tracker (issue #591): runs a PitchTracker
// over labelled audio and reports the metrics from docs/plans/synth-block.md
// section 4. Used by the synthetic test (pitch_tracker_test.cpp) and meant
// for the recorded-corpus evaluation once tests/data/pitch_tracker/ has the
// recordings (#589), so both are scored the same way.

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "openaxe/dsp/pitch_tracker.h"

namespace openaxe::eval {

struct LabelNote {
  double onset_s = 0.0;
  double offset_s = 0.0;
  int midi = -1;      // -1: chord/noise, no pitch expected
  int midi_end = -1;  // bend/slide target
  std::string technique;
};

struct TimedEvent {
  double t = 0.0;
  dsp::TrackerEvent ev;
};

inline std::vector<TimedEvent> RunTracker(const std::vector<float>& audio, double fs,
                                          const dsp::PitchTrackerConfig& cfg, int block) {
  dsp::PitchTracker tr;
  tr.Reset(fs);
  tr.SetConfig(cfg);
  std::vector<TimedEvent> out;
  std::vector<dsp::TrackerEvent> buf(256);
  for (size_t pos = 0; pos < audio.size(); pos += static_cast<size_t>(block)) {
    const int n = static_cast<int>(std::min<size_t>(static_cast<size_t>(block), audio.size() - pos));
    const int c = tr.Process(audio.data() + pos, n, buf.data(), static_cast<int>(buf.size()));
    for (int i = 0; i < c; ++i)
      out.push_back({(static_cast<double>(pos) + buf[static_cast<size_t>(i)].offset) / fs, buf[static_cast<size_t>(i)]});
  }
  return out;
}

struct Metrics {
  int notes = 0;           // labelled pitched attacks scored
  int detected = 0;        // got a NoteOn
  int correct = 0;         // settled on the right note
  int octave_errors = 0;
  int wrong_first = 0;     // the first NoteOn pitch was a different note
  int missed = 0;
  int false_onsets = 0;    // NoteOns no label explains
  int legato = 0;          // legato labels scored
  int legato_correct = 0;  // reached the new note without a retrigger
  int legato_retriggered = 0;
  int silent_spurious = 0; // NoteOns inside chord/noise regions
  std::vector<double> gate_ms;
  std::vector<double> pitch_ms;  // onset -> output on the right note
  std::vector<double> cents;     // steady error (free mode runs only)

  static double Pct(const std::vector<double>& v, double p) {
    if (v.empty()) return 0.0;
    std::vector<double> s = v;
    std::sort(s.begin(), s.end());
    const size_t i = std::min(s.size() - 1, static_cast<size_t>(p * static_cast<double>(s.size() - 1) + 0.5));
    return s[i];
  }
  double Accuracy() const { return notes ? 100.0 * correct / notes : 0.0; }
  double OctavePct() const { return notes ? 100.0 * octave_errors / notes : 0.0; }
  double MissedPct() const { return notes ? 100.0 * missed / notes : 0.0; }
  double FalsePct() const { return notes ? 100.0 * false_onsets / notes : 0.0; }
  double CentsRms() const {
    if (cents.empty()) return 0.0;
    double s = 0.0;
    for (double c : cents) s += c * c;
    return std::sqrt(s / static_cast<double>(cents.size()));
  }

  void Print(const char* name) const {
    std::printf(
        "%-22s notes %4d  acc %5.1f%%  oct %4.1f%%  miss %4.1f%%  false %4.1f%%  wrong-first %3d  "
        "gate p50/p95 %5.1f/%5.1f ms  pitch p50/p95/max %5.1f/%5.1f/%5.1f ms",
        name, notes, Accuracy(), OctavePct(), MissedPct(), FalsePct(), wrong_first, Pct(gate_ms, 0.5),
        Pct(gate_ms, 0.95), Pct(pitch_ms, 0.5), Pct(pitch_ms, 0.95), Pct(pitch_ms, 1.0));
    if (legato) std::printf("  legato %d/%d (retrig %d)", legato_correct, legato, legato_retriggered);
    if (!cents.empty()) std::printf("  cents rms %.2f", CentsRms());
    std::printf("\n");
  }
};

// The output pitch (mapped) as a step function of time, NaN while no note.
struct Timeline {
  std::vector<double> t;
  std::vector<double> p;
  explicit Timeline(const std::vector<TimedEvent>& evs) {
    for (const auto& e : evs) {
      t.push_back(e.t);
      p.push_back(e.ev.type == dsp::TrackerEvent::kNoteOff ? std::nan("") : e.ev.pitch);
    }
  }
  double At(double when) const {
    const auto it = std::upper_bound(t.begin(), t.end(), when);
    if (it == t.begin()) return std::nan("");
    return p[static_cast<size_t>(it - t.begin()) - 1];
  }
};

inline bool Pitched(const LabelNote& l) {
  return l.midi >= 0 && l.technique != "legato" && l.technique != "slide" && l.technique != "chord" &&
         l.technique != "noise";
}

// `free_mode`: the run used TrackerPitchMode::kFree, so steady cents error is
// measured too (note decisions then use rounding).
inline Metrics Score(const std::vector<LabelNote>& labels, const std::vector<TimedEvent>& evs,
                     bool free_mode, double tune_cents = 0.0) {
  Metrics m;
  const Timeline line(evs);
  std::vector<bool> claimed(evs.size(), false);
  const double kEarly = 0.005;
  for (size_t li = 0; li < labels.size(); ++li) {
    const LabelNote& l = labels[li];
    const double next = li + 1 < labels.size() ? labels[li + 1].onset_s : 1e9;
    const double end = std::min(l.offset_s, next);

    if (l.technique == "chord" || l.technique == "noise") {
      for (size_t i = 0; i < evs.size(); ++i)
        if (!claimed[i] && evs[i].ev.type == dsp::TrackerEvent::kNoteOn && evs[i].t >= l.onset_s - kEarly &&
            evs[i].t < end) {
          claimed[i] = true;  // a chord may still open one note; counted apart
          ++m.silent_spurious;
          break;
        }
      continue;
    }

    const int target = l.midi;
    const auto is_target = [&](double p) {
      if (std::isnan(p)) return false;
      return free_mode ? std::lround(p - tune_cents * 0.01) == target : std::lround(p) == target;
    };

    if (l.technique == "legato" || l.technique == "slide") {
      ++m.legato;
      bool retrig = false;
      for (size_t i = 0; i < evs.size(); ++i)
        if (!claimed[i] && evs[i].ev.type == dsp::TrackerEvent::kNoteOn && evs[i].t >= l.onset_s - kEarly &&
            evs[i].t < std::min(end, l.onset_s + 0.06)) {
          claimed[i] = true;
          retrig = true;
        }
      if (retrig) ++m.legato_retriggered;
      if (is_target(line.At(std::min(end - 0.005, l.onset_s + 0.06)))) ++m.legato_correct;
      continue;
    }

    if (!Pitched(l)) continue;
    ++m.notes;
    int on = -1;
    for (size_t i = 0; i < evs.size(); ++i) {
      if (claimed[i] || evs[i].ev.type != dsp::TrackerEvent::kNoteOn) continue;
      if (evs[i].t >= l.onset_s - kEarly && evs[i].t < std::min(end, l.onset_s + 0.15)) {
        on = static_cast<int>(i);
        break;
      }
    }
    if (on < 0) {
      ++m.missed;
      continue;
    }
    claimed[static_cast<size_t>(on)] = true;
    ++m.detected;
    m.gate_ms.push_back((evs[static_cast<size_t>(on)].t - l.onset_s) * 1000.0);
    if (!is_target(evs[static_cast<size_t>(on)].ev.pitch)) ++m.wrong_first;
    // Any further NoteOn inside this note is a false onset.
    for (size_t i = static_cast<size_t>(on) + 1; i < evs.size() && evs[i].t < end; ++i)
      if (!claimed[i] && evs[i].ev.type == dsp::TrackerEvent::kNoteOn) {
        claimed[i] = true;
        ++m.false_onsets;
      }

    // Settled pitch: sampled at 60% of the note (or 120 ms in, if longer).
    const double probe = l.onset_s + std::min(0.6 * (end - l.onset_s), 0.12 + 0.2 * (end - l.onset_s));
    const double settled = line.At(probe);
    // A bend settles on its target note; everything else on the fretted one.
    const int settle_target = l.technique == "bend" && l.midi_end >= 0 ? l.midi_end : target;
    const auto is_settled = [&](double p) {
      if (std::isnan(p)) return false;
      return std::lround(free_mode ? p - tune_cents * 0.01 : p) == settle_target;
    };
    if (is_settled(settled)) {
      ++m.correct;
    } else if (!std::isnan(settled)) {
      const long d = std::lround(settled) - settle_target;
      if (d == 12 || d == -12 || d == 24 || d == -24) ++m.octave_errors;
    }
    // Correct-pitch latency: first time the output is the target and stays
    // so for 30 ms (or to the end of the note).
    for (double t = l.onset_s; t < end; t += 0.0005) {
      if (!is_target(line.At(t))) continue;
      bool held = true;
      for (double u = t; u < std::min(end, t + 0.03); u += 0.001) held = held && is_target(line.At(u));
      if (held) {
        m.pitch_ms.push_back((t - l.onset_s) * 1000.0);
        break;
      }
    }
    if (free_mode && l.technique != "bend" && l.technique != "vibrato" && is_settled(settled))
      m.cents.push_back((settled - tune_cents * 0.01 - target) * 100.0);
  }
  for (size_t i = 0; i < evs.size(); ++i)
    if (!claimed[i] && evs[i].ev.type == dsp::TrackerEvent::kNoteOn) ++m.false_onsets;
  return m;
}

}  // namespace openaxe::eval
