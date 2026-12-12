// pitch_labeler - proposes note labels for the pitch tracker corpus and
// converts reviewed Audacity labels back (issue #589, used by #591).
//
//   pitch_labeler propose <take.wav> --profile guitar|baritone|bass
//       writes <take>.labels.csv and <take>.audacity.txt beside the WAV
//   pitch_labeler import <take.audacity.txt>
//       rewrites <take>.labels.csv from the reviewed Audacity labels
//   pitch_labeler self-test
//       synthetic plucks with known notes (run by CTest)
//
// The analysis is offline and non-causal on purpose: it is a labelling aid,
// not the tracker. Onsets come from dspark's SuperFlux detector in offline
// mode, backtracked to the start of the attack on a 1 ms envelope; pitch is the
// median of long-window YIN readings over the body of each note. Anything the
// tool is unsure of is marked with '?' so the reviewer must look at it, and
// `import` refuses to write labels while any '?' remains. Format:
// packages/core/tests/data/pitch_tracker/README.md.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "Analysis/OnsetDetector.h"
#include "Analysis/PitchDetector.h"
#include "openaxe/dsp/wav.h"

namespace {

constexpr double kRate = 48000.0;

struct Profile {
  const char* name;
  float min_hz;
  float max_hz;
  int yin_window;  // at 48 kHz
  const char* default_technique;
};

constexpr Profile kProfiles[] = {
    {"guitar", 70.0f, 1400.0f, 4096, "pick"},
    {"baritone", 55.0f, 1100.0f, 4096, "pick"},
    {"bass", 28.0f, 450.0f, 8192, "finger"},
};

struct Label {
  double onset = 0.0;
  double offset = 0.0;
  int midi = -1;
  int midi_end = -1;
  std::string technique;
  std::string note;
  bool unsure = false;
};

const char* const kNoteNames[] = {"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};

std::string NoteName(int midi) {
  if (midi < 0) return "-";
  return std::string(kNoteNames[midi % 12]) + std::to_string(midi / 12 - 1);
}

// "C#4" -> 61, "Eb2" -> 39; nullopt when it isn't a note name.
std::optional<int> ParseNoteName(const std::string& s) {
  if (s.size() < 2) return std::nullopt;
  static const int kBase[] = {9, 11, 0, 2, 4, 5, 7};  // A B C D E F G
  const char letter = static_cast<char>(std::toupper(static_cast<unsigned char>(s[0])));
  if (letter < 'A' || letter > 'G') return std::nullopt;
  int pc = kBase[letter - 'A'];
  size_t i = 1;
  if (s[i] == '#') {
    ++pc;
    ++i;
  } else if (s[i] == 'b') {
    --pc;
    ++i;
  }
  if (i >= s.size()) return std::nullopt;
  char* end = nullptr;
  const long octave = std::strtol(s.c_str() + i, &end, 10);
  if (end == nullptr || *end != '\0' || octave < -1 || octave > 9) return std::nullopt;
  const int midi = static_cast<int>((octave + 1) * 12 + pc);
  if (midi < 0 || midi > 127) return std::nullopt;
  return midi;
}

bool IsTechnique(const std::string& t) {
  static const char* const kAll[] = {"pick",     "finger", "repick", "legato", "slide",
                                     "bend",     "vibrato", "palm",  "staccato", "ghost",
                                     "harmonic", "chord",  "noise"};
  for (const char* k : kAll)
    if (t == k) return true;
  return false;
}

std::string StemOf(const std::string& path, const std::string& suffix) {
  if (path.size() >= suffix.size() &&
      path.compare(path.size() - suffix.size(), suffix.size(), suffix) == 0)
    return path.substr(0, path.size() - suffix.size());
  return {};
}

std::optional<std::vector<float>> LoadWav48k(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) {
    std::fprintf(stderr, "cannot open %s\n", path.c_str());
    return std::nullopt;
  }
  std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  auto wav = openaxe::dsp::DecodeWav(bytes.data(), bytes.size());
  if (!wav) {
    std::fprintf(stderr, "%s is not a WAV core can decode\n", path.c_str());
    return std::nullopt;
  }
  if (wav->source_channels != 1)
    std::fprintf(stderr, "note: %s has %d channels, folded to mono\n", path.c_str(),
                 wav->source_channels);
  if (wav->sample_rate != kRate) {
    std::fprintf(stderr, "note: resampling %s from %.0f Hz to 48 kHz\n", path.c_str(),
                 wav->sample_rate);
    return openaxe::dsp::ResampleMono(wav->samples, wav->sample_rate, kRate);
  }
  return std::move(wav->samples);
}

// 1 ms attack / 10 ms release peak envelope.
std::vector<float> Envelope(const std::vector<float>& x) {
  const float a = 1.0f - std::exp(-1.0f / (0.001f * static_cast<float>(kRate)));
  const float r = 1.0f - std::exp(-1.0f / (0.010f * static_cast<float>(kRate)));
  std::vector<float> env(x.size());
  float e = 0.0f;
  for (size_t i = 0; i < x.size(); ++i) {
    const float v = std::fabs(x[i]);
    e += (v > e ? a : r) * (v - e);
    env[i] = e;
  }
  return env;
}

struct PitchFrame {
  double t = 0.0;  // window centre, seconds
  float hz = 0.0f;
  float conf = 0.0f;
};

std::vector<PitchFrame> TrackPitch(const std::vector<float>& x, const Profile& p) {
  dspark::PitchDetector<float> det;
  const int hop = 240;  // 5 ms
  det.prepare(kRate, p.yin_window, hop);
  std::vector<PitchFrame> frames;
  for (size_t pos = 0; pos + hop <= x.size(); pos += hop) {
    det.pushSamples(std::span<const float>(x.data() + pos, hop));
    const double end_t = static_cast<double>(pos + hop) / kRate;
    frames.push_back({end_t - 0.5 * p.yin_window / kRate, det.getFrequencyHz(), det.getConfidence()});
  }
  return frames;
}

double Median(std::vector<double> v) {
  std::sort(v.begin(), v.end());
  return v[v.size() / 2];
}

double HzToMidi(double hz) { return 69.0 + 12.0 * std::log2(hz / 440.0); }

std::vector<Label> Propose(const std::vector<float>& x, const Profile& p) {
  const auto env = Envelope(x);
  float global_peak = 0.0f;
  for (float e : env) global_peak = std::max(global_peak, e);
  const float floor = std::max(1e-4f, global_peak * 0.01f);  // -40 dB below the loudest note

  // 1. Onsets, offline SuperFlux, then backtracked to the attack start.
  dspark::OnsetDetector<float> onset;
  dspark::AudioSpec spec;
  spec.sampleRate = kRate;
  spec.maxBlockSize = 4096;
  spec.numChannels = 1;
  onset.prepare(spec);
  onset.beginOffline(static_cast<int64_t>(x.size()));
  onset.pushOffline(std::span<const float>(x.data(), x.size()));
  const auto raw = onset.finishOfflineOnsets();

  const auto ms = [](double m) { return static_cast<int64_t>(m * kRate / 1000.0); };
  const int64_t n = static_cast<int64_t>(x.size());
  std::vector<int64_t> onsets;
  for (const auto& o : raw) {
    const int64_t lo = std::max<int64_t>(0, o.sample - ms(40));
    const int64_t hi = std::min<int64_t>(n - 1, o.sample + ms(30));
    if (lo >= hi) continue;
    int64_t peak_i = lo;
    for (int64_t i = lo; i <= hi; ++i)
      if (env[i] > env[peak_i]) peak_i = i;
    if (env[peak_i] < floor) continue;  // too quiet to be a note
    // The previous note is usually still ringing, so measure the rise above
    // the quietest point before the peak, not above silence.
    float base = env[peak_i];
    for (int64_t i = lo; i < peak_i; ++i) base = std::min(base, env[i]);
    int64_t start = peak_i;
    const float target = base + (env[peak_i] - base) * 0.15f;
    while (start > lo && env[start] > target) --start;
    if (!onsets.empty() && start - onsets.back() < ms(25)) continue;  // double trigger
    onsets.push_back(start);
  }

  // 2. Pitch per segment between onsets.
  const auto frames = TrackPitch(x, p);
  std::vector<Label> out;
  for (size_t k = 0; k < onsets.size(); ++k) {
    const int64_t s0 = onsets[k];
    const int64_t s1 = k + 1 < onsets.size() ? onsets[k + 1] : n;
    float seg_peak = 0.0f;
    for (int64_t i = s0; i < s1; ++i) seg_peak = std::max(seg_peak, env[i]);
    // Offset: the envelope stays below 8% of this note's peak (or the global floor).
    int64_t off = s1;
    const float off_level = std::max(floor, seg_peak * 0.08f);
    for (int64_t i = s0 + ms(30); i < s1; ++i)
      if (env[i] < off_level) {
        off = i;
        break;
      }

    const double t0 = static_cast<double>(s0) / kRate;
    const double t1 = static_cast<double>(off) / kRate;
    // Confident readings over the body of the note: skip the first 25 ms (the
    // pick transient) and anything outside the profile's range.
    std::vector<double> notes;
    std::vector<double> times;
    for (const auto& f : frames) {
      if (f.t < t0 + 0.025 || f.t > t1) continue;
      if (f.conf < 0.85f || f.hz < p.min_hz || f.hz > p.max_hz) continue;
      notes.push_back(HzToMidi(f.hz));
      times.push_back(f.t);
    }

    Label l;
    l.onset = t0;
    l.offset = t1;
    l.technique = p.default_technique;
    if (notes.size() < 3) {
      l.technique = "noise";
      l.unsure = true;
      l.note = "no stable pitch";
      out.push_back(l);
      continue;
    }
    // Look for a pitch change inside the segment with no new attack: a
    // legato note, a slide or a bend. Compare the first and last thirds.
    const size_t third = std::max<size_t>(1, notes.size() / 3);
    const double head = Median(std::vector<double>(notes.begin(), notes.begin() + third));
    const double tail = Median(std::vector<double>(notes.end() - third, notes.end()));
    const double spread = tail - head;
    l.midi = static_cast<int>(std::lround(head));
    if (std::fabs(spread) >= 0.7) {
      // Find where the pitch first leaves the starting note by half a semitone.
      size_t split = 0;
      while (split < notes.size() && std::fabs(notes[split] - head) < 0.5) ++split;
      double ramp = 0.0;  // time from leaving the head note to reaching the tail note
      size_t reach = split;
      while (reach < notes.size() && std::fabs(notes[reach] - tail) >= 0.5) ++reach;
      if (split < notes.size() && reach < notes.size()) ramp = times[reach] - times[split];
      if (ramp > 0.04) {
        // Gradual: a bend (fretted pitch stays) - one row, with a target.
        l.technique = "bend";
        l.midi_end = static_cast<int>(std::lround(tail));
        l.unsure = true;
        l.note = "check bend vs slide";
        out.push_back(l);
        continue;
      }
      // Abrupt: a legato note without an attack. Split the segment.
      const double split_t = split < times.size() ? times[split] : t1;
      Label first = l;
      first.offset = split_t;
      out.push_back(first);
      Label second;
      second.onset = split_t;
      second.offset = t1;
      second.midi = static_cast<int>(std::lround(tail));
      second.technique = "legato";
      second.unsure = true;
      second.note = "pitch change without attack";
      out.push_back(second);
      continue;
    }
    const double med = Median(notes);
    l.midi = static_cast<int>(std::lround(med));
    const double cents = 100.0 * (med - l.midi);
    if (std::fabs(cents) > 30.0) {
      l.unsure = true;
      l.note = "pitch " + std::to_string(static_cast<int>(std::lround(cents))) + " cents off";
    }
    // Same pitch as the previous note with almost no gap: a repick.
    if (!out.empty() && out.back().midi == l.midi && t0 - out.back().offset < 0.02)
      l.technique = "repick";
    out.push_back(l);
  }
  return out;
}

std::string LabelText(const Label& l) {
  std::string s;
  if (l.midi < 0)
    s = l.technique;
  else {
    s = NoteName(l.midi);
    if (l.midi_end >= 0) s += ">" + NoteName(l.midi_end);
    s += " " + l.technique;
  }
  if (!l.note.empty()) s += " " + l.note;
  if (l.unsure) s += " ?";
  return s;
}

bool WriteCsv(const std::string& path, const std::vector<Label>& labels) {
  std::ofstream out(path);
  if (!out) return false;
  out << "onset_s,offset_s,midi,midi_end,technique,note\n";
  char buf[64];
  for (const auto& l : labels) {
    std::snprintf(buf, sizeof buf, "%.4f,%.4f,", l.onset, l.offset);
    std::string note = l.note;
    std::replace(note.begin(), note.end(), ',', ';');
    out << buf << l.midi << ',' << (l.midi_end >= 0 ? std::to_string(l.midi_end) : "") << ','
        << l.technique << ',' << note << '\n';
  }
  return static_cast<bool>(out);
}

bool WriteAudacity(const std::string& path, const std::vector<Label>& labels) {
  std::ofstream out(path);
  if (!out) return false;
  char buf[64];
  for (const auto& l : labels) {
    std::snprintf(buf, sizeof buf, "%.6f\t%.6f\t", l.onset, l.offset);
    out << buf << LabelText(l) << '\n';
  }
  return static_cast<bool>(out);
}

int CmdPropose(const std::string& wav_path, const Profile& p) {
  const std::string stem = StemOf(wav_path, ".wav");
  if (stem.empty()) {
    std::fprintf(stderr, "expected a .wav path\n");
    return 2;
  }
  auto x = LoadWav48k(wav_path);
  if (!x) return 1;
  const auto labels = Propose(*x, p);
  int unsure = 0;
  for (const auto& l : labels) unsure += l.unsure ? 1 : 0;
  if (!WriteCsv(stem + ".labels.csv", labels) || !WriteAudacity(stem + ".audacity.txt", labels)) {
    std::fprintf(stderr, "cannot write labels next to %s\n", wav_path.c_str());
    return 1;
  }
  std::printf("%zu notes proposed, %d marked '?' for review\n  %s.labels.csv\n  %s.audacity.txt\n",
              labels.size(), unsure, stem.c_str(), stem.c_str());
  return 0;
}

// Parses an Audacity label line's text: "A2 pick", "E4>F#4 bend whole step",
// "chord E major", "noise". Returns an error message, or empty on success.
std::string ParseLabelText(const std::string& text, Label& l) {
  if (text.find('?') != std::string::npos) return "still marked '?'";
  std::istringstream words(text);
  std::string first;
  if (!(words >> first)) return "empty label";
  if (first == "chord" || first == "noise") {
    l.midi = -1;
    l.technique = first;
  } else {
    const size_t arrow = first.find('>');
    const auto from = ParseNoteName(first.substr(0, arrow));
    if (!from) return "'" + first + "' is not a note name like A2 or F#4";
    l.midi = *from;
    if (arrow != std::string::npos) {
      const auto to = ParseNoteName(first.substr(arrow + 1));
      if (!to) return "'" + first + "' has a bad target note";
      l.midi_end = *to;
    }
    if (!(words >> l.technique)) return "missing the technique word";
    if (!IsTechnique(l.technique)) return "unknown technique '" + l.technique + "'";
    if (l.technique == "chord" || l.technique == "noise") return "chord/noise rows take no note name";
  }
  std::string rest;
  std::getline(words, rest);
  rest.erase(0, rest.find_first_not_of(' '));
  l.note = rest;
  if (l.midi_end >= 0 && l.technique != "bend" && l.technique != "slide")
    return "only bend and slide rows take a target note";
  return {};
}

int CmdImport(const std::string& path) {
  const std::string stem = StemOf(path, ".audacity.txt");
  if (stem.empty()) {
    std::fprintf(stderr, "expected a .audacity.txt path\n");
    return 2;
  }
  std::ifstream in(path);
  if (!in) {
    std::fprintf(stderr, "cannot open %s\n", path.c_str());
    return 1;
  }
  std::vector<Label> labels;
  std::string line;
  int line_no = 0;
  int errors = 0;
  while (std::getline(in, line)) {
    ++line_no;
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.empty() || line[0] == '\\') continue;  // spectral-selection lines
    std::istringstream cols(line);
    std::string start_s, end_s, text;
    if (!std::getline(cols, start_s, '\t') || !std::getline(cols, end_s, '\t')) {
      std::fprintf(stderr, "line %d: not an Audacity label line\n", line_no);
      ++errors;
      continue;
    }
    std::getline(cols, text);
    Label l;
    l.onset = std::atof(start_s.c_str());
    l.offset = std::atof(end_s.c_str());
    const std::string err = ParseLabelText(text, l);
    if (!err.empty()) {
      std::fprintf(stderr, "line %d (%.3f s, \"%s\"): %s\n", line_no, l.onset, text.c_str(), err.c_str());
      ++errors;
      continue;
    }
    if (!(l.offset > l.onset)) {
      std::fprintf(stderr, "line %d: a label needs a region (end after start)\n", line_no);
      ++errors;
      continue;
    }
    labels.push_back(l);
  }
  if (errors > 0) {
    std::fprintf(stderr, "%d label(s) to fix; %s.labels.csv not written\n", errors, stem.c_str());
    return 1;
  }
  std::sort(labels.begin(), labels.end(),
            [](const Label& a, const Label& b) { return a.onset < b.onset; });
  if (!WriteCsv(stem + ".labels.csv", labels)) {
    std::fprintf(stderr, "cannot write %s.labels.csv\n", stem.c_str());
    return 1;
  }
  std::printf("%zu labels written to %s.labels.csv\n", labels.size(), stem.c_str());
  return 0;
}

// Karplus-Strong plucks at known notes and times; the proposal must find every
// onset within 5 ms and every note exactly. Run by CTest.
int CmdSelfTest() {
  struct Pluck {
    double t;
    int midi;
  };
  const Pluck guitar[] = {{0.50, 40}, {0.90, 45}, {1.30, 50}, {1.70, 55}, {2.10, 59},
                          {2.50, 64}, {2.90, 64}, {3.30, 69}, {3.90, 76}};
  const Pluck bass[] = {{0.50, 23}, {1.20, 28}, {1.80, 33}, {2.40, 38}, {3.00, 43}};
  uint32_t seed = 12345;
  const auto noise = [&seed] {
    seed = seed * 1664525u + 1013904223u;
    return static_cast<float>(seed >> 8) / static_cast<float>(1u << 24) * 2.0f - 1.0f;
  };
  int failures = 0;
  const auto run = [&](const Pluck* plucks, size_t count, const Profile& p, double length) {
    std::vector<float> x(static_cast<size_t>(length * kRate), 0.0f);
    for (size_t k = 0; k < count; ++k) {
      const double hz = 440.0 * std::pow(2.0, (plucks[k].midi - 69) / 12.0);
      const size_t period = static_cast<size_t>(std::lround(kRate / hz));
      std::vector<float> line(period);
      for (auto& v : line) v = noise() * 0.5f;
      const size_t start = static_cast<size_t>(plucks[k].t * kRate);
      const size_t stop = k + 1 < count ? static_cast<size_t>(plucks[k + 1].t * kRate) : x.size();
      for (size_t i = start, j = 0; i < stop; ++i, ++j) {
        const size_t a = j % period, b = (j + 1) % period;
        const float out = line[a];
        line[a] = 0.996f * 0.5f * (line[a] + line[b]);
        x[i] += out;
      }
    }
    const auto labels = Propose(x, p);
    if (labels.size() != count) {
      std::fprintf(stderr, "FAILED %s: %zu notes proposed, expected %zu\n", p.name, labels.size(), count);
      ++failures;
      return;
    }
    for (size_t k = 0; k < count; ++k) {
      const double err_ms = (labels[k].onset - plucks[k].t) * 1000.0;
      if (std::fabs(err_ms) > 5.0 || labels[k].midi != plucks[k].midi) {
        std::fprintf(stderr, "FAILED %s note %zu: onset %+.1f ms, midi %d (expected %d)\n", p.name, k,
                     err_ms, labels[k].midi, plucks[k].midi);
        ++failures;
      }
    }
  };
  run(guitar, std::size(guitar), kProfiles[0], 5.0);
  run(bass, std::size(bass), kProfiles[2], 4.5);
  if (failures == 0) std::printf("pitch_labeler self-test passed\n");
  return failures == 0 ? 0 : 1;
}

int Usage() {
  std::fprintf(stderr,
               "usage:\n"
               "  pitch_labeler propose <take.wav> --profile guitar|baritone|bass\n"
               "  pitch_labeler import <take.audacity.txt>\n");
  return 2;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc == 2 && std::string(argv[1]) == "self-test") return CmdSelfTest();
  if (argc < 3) return Usage();
  const std::string cmd = argv[1];
  if (cmd == "import" && argc == 3) return CmdImport(argv[2]);
  if (cmd == "propose" && argc == 5 && std::string(argv[3]) == "--profile") {
    for (const auto& p : kProfiles)
      if (std::string(argv[4]) == p.name) return CmdPropose(argv[2], p);
    std::fprintf(stderr, "unknown profile '%s'\n", argv[4]);
    return 2;
  }
  return Usage();
}
