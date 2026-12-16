// A mixer's per-input delay and the measurement that suggests it (issue #644).
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>

#include "dsp/internal/input_aligner.h"
#include "openaxe/api.h"
#include "test_harness.h"

namespace {

using openaxe::dsp::internal::InputAligner;
using Signal = std::vector<float>;

constexpr int kBlock = 128;
constexpr int kDelayParam = 21;
constexpr int kInvertParam = 8;

float Noise(uint32_t& seed) {
  seed = seed * 1664525u + 1013904223u;
  return static_cast<float>(seed >> 8) / 8388608.0f - 1.0f;
}

// A strummed chord every 0.4 s: decaying harmonics with a little pick noise.
Signal Guitar(double rate, double seconds, uint32_t seed = 1, double tune = 1.0) {
  Signal out(static_cast<size_t>(rate * seconds), 0.0f);
  const double notes[] = {82.41 * tune, 123.47 * tune, 164.81 * tune, 207.65 * tune};
  for (size_t i = 0; i < out.size(); ++i) {
    const double t = std::fmod(static_cast<double>(i) / rate, 0.4);
    double x = 0.2 * static_cast<double>(Noise(seed)) * std::exp(-t * 200.0);
    for (const double f : notes) {
      for (int h = 1; h <= 8 && f * h < rate * 0.45; ++h) {
        x += std::sin(6.283185307 * f * h * t + h) / h * std::exp(-t * (2.0 + h)) * 0.08;
      }
    }
    out[i] = static_cast<float>(x);
  }
  return out;
}

Signal Shift(const Signal& x, int by, float gain = 1.0f) {
  Signal out(x.size(), 0.0f);
  for (size_t i = static_cast<size_t>(by); i < x.size(); ++i) out[i] = gain * x[i - static_cast<size_t>(by)];
  return out;
}

// High gain into a dull speaker: a very different wave from the same playing.
Signal Distort(const Signal& x) {
  Signal out(x.size());
  float a = 0.0f, b = 0.0f;
  for (size_t i = 0; i < x.size(); ++i) {
    a += 0.35f * (std::tanh(12.0f * x[i]) - a);
    b += 0.35f * (a - b);
    out[i] = 0.5f * b;
  }
  return out;
}

double worst_step_ms = 0.0;

InputAligner::Result Measure(double rate, const std::vector<Signal>& inputs) {
  InputAligner aligner;
  aligner.Start(rate);
  std::vector<std::vector<float>> l(4, std::vector<float>(kBlock)), r = l;
  uint32_t wired = 0;
  for (size_t p = 0; p < inputs.size(); ++p) {
    if (!inputs[p].empty()) wired |= 1u << p;
  }
  size_t length = 0;
  for (const auto& in : inputs) length = std::max(length, in.size());
  for (size_t at = 0; at + kBlock <= length && aligner.Recording(); at += kBlock) {
    for (size_t p = 0; p < inputs.size(); ++p) {
      for (size_t i = 0; i < kBlock; ++i) {
        l[p][i] = r[p][i] = inputs[p].empty() ? 0.0f : inputs[p][at + i];
      }
    }
    aligner.Record(l, r, wired, kBlock);
  }
  for (int i = 0; i < 1000; ++i) {
    const auto begin = std::chrono::steady_clock::now();
    const auto result = aligner.Step();
    worst_step_ms = std::max(worst_step_ms, std::chrono::duration<double, std::milli>(
                                                std::chrono::steady_clock::now() - begin).count());
    if (result.state != InputAligner::State::kMeasuring) return result;
  }
  OPENAXE_EXPECT(false && "the analysis never finished");
  return {};
}

bool Near(float a, double b, double within) { return std::fabs(static_cast<double>(a) - b) <= within; }

void TestFindsDelayAndPolarity() {
  for (const double rate : {44100.0, 48000.0, 96000.0}) {
    const Signal guitar = Guitar(rate, 1.5);
    for (const int lag : {0, 1, 37, 200, 430}) {
      for (const float gain : {1.0f, -0.4f}) {
        const auto result = Measure(rate, {guitar, Shift(guitar, lag, gain)});
        OPENAXE_EXPECT(result.state == InputAligner::State::kDone);
        OPENAXE_EXPECT(Near(result.inputs[0].delay_ms, lag * 1000.0 / rate, 1e-4));
        OPENAXE_EXPECT(result.inputs[1].delay_ms == 0.0f);
        OPENAXE_EXPECT(result.inputs[1].inverted == (gain < 0.0f));
        OPENAXE_EXPECT(result.inputs[1].correlation > 0.95f);
      }
    }
  }
}

// Every input waits for the slowest, whichever it is; silent and unwired ones are left out.
void TestSeveralInputs() {
  const Signal guitar = Guitar(48000.0, 1.5);
  const auto result =
      Measure(48000.0, {Signal(guitar.size(), 0.0f), Shift(guitar, 48), Shift(guitar, 240, -1.0f), guitar});
  OPENAXE_EXPECT(result.state == InputAligner::State::kDone && result.reference == 1);
  OPENAXE_EXPECT(!result.inputs[0].aligned);
  OPENAXE_EXPECT(Near(result.inputs[1].delay_ms, 4.0, 1e-4) && !result.inputs[1].inverted);
  OPENAXE_EXPECT(result.inputs[2].delay_ms == 0.0f && result.inputs[2].inverted);
  OPENAXE_EXPECT(Near(result.inputs[3].delay_ms, 5.0, 1e-4) && !result.inputs[3].inverted);
}

// A clean path against a high-gain one: what matters is that the sum gets fuller.
void TestDistortedPath() {
  const Signal guitar = Guitar(48000.0, 1.5);
  const Signal amp = Shift(Distort(guitar), 96, -1.0f);
  const auto result = Measure(48000.0, {guitar, amp});
  OPENAXE_EXPECT(result.state == InputAligner::State::kDone);
  OPENAXE_EXPECT(result.inputs[1].inverted);
  std::printf("distorted path: %.3f ms, correlation %.2f\n", static_cast<double>(result.inputs[0].delay_ms),
              static_cast<double>(result.inputs[1].correlation));
  OPENAXE_EXPECT(Near(result.inputs[0].delay_ms, 2.0, 0.15));
  const auto energy = [](const Signal& a, const Signal& b, float sign) {
    double sum = 0.0;
    for (size_t i = 0; i < a.size(); ++i) sum += std::pow(static_cast<double>(a[i] + sign * b[i]), 2);
    return sum;
  };
  const int delay = static_cast<int>(std::lround(result.inputs[0].delay_ms * 48.0f));
  OPENAXE_EXPECT(energy(Shift(guitar, delay), amp, -1.0f) > 1.3 * energy(guitar, amp, 1.0f));
}

// A held note lines up at every period. The smallest move wins.
void TestSustainedNotePrefersTheSmallMove() {
  Signal note(72000);
  for (size_t i = 0; i < note.size(); ++i) note[i] = 0.3f * std::sin(0.0575958653f * static_cast<float>(i));  // 440 Hz
  auto result = Measure(48000.0, {note, note});
  OPENAXE_EXPECT(result.state == InputAligner::State::kDone);
  OPENAXE_EXPECT(result.inputs[0].delay_ms == 0.0f && result.inputs[1].delay_ms == 0.0f);
  OPENAXE_EXPECT(!result.inputs[1].inverted);
}

void TestRefusesWhatItCannotAlign() {
  // Two different players.
  const Signal a = Guitar(48000.0, 1.5), b = Guitar(48000.0, 1.5, 99, 1.4142);
  const auto unrelated = Measure(48000.0, {a, b});
  OPENAXE_EXPECT(unrelated.state == InputAligner::State::kNoMatch);
  OPENAXE_EXPECT(!unrelated.inputs[0].aligned && !unrelated.inputs[1].aligned);
  // Nobody plays, or only one input does: it gives up after ten seconds.
  const Signal silence(48000 * 11, 0.0f);
  OPENAXE_EXPECT(Measure(48000.0, {silence, silence}).state == InputAligner::State::kSilent);
  OPENAXE_EXPECT(Measure(48000.0, {Guitar(48000.0, 11.0), silence}).state == InputAligner::State::kSilent);
}

struct Rig {
  OpenAxeGraph* graph = openaxe_graph_create();
  int32_t first = 0, second = 0;
  size_t at = 0;
  Signal input;

  // IN -> first mixer -> second mixer, and IN straight to the second one.
  explicit Rig(Signal signal) : input(std::move(signal)) {
    first = openaxe_add_block(graph, OPENAXE_BLOCK_MIXER, 0, 0);
    second = openaxe_add_block(graph, OPENAXE_BLOCK_MIXER, 0, 2);
    openaxe_connect(graph, OPENAXE_IN_RAIL, 0, first, 0);
    openaxe_connect(graph, first, 0, second, 0);
    openaxe_connect(graph, OPENAXE_IN_RAIL, 0, second, 1);
    openaxe_connect(graph, second, 0, OPENAXE_OUT_RAIL, 0);
    openaxe_reset(graph, 48000.0, kBlock);
  }
  ~Rig() { openaxe_graph_destroy(graph); }
  Signal Run(int blocks) {
    Signal out;
    Signal in(kBlock), block(kBlock);
    for (int b = 0; b < blocks; ++b) {
      for (auto& x : in) x = input[at++ % input.size()];
      const float* in_ptrs[1] = {in.data()};
      float* out_ptrs[1] = {block.data()};
      openaxe_process(graph, in_ptrs, 1, out_ptrs, 1, kBlock);
      out.insert(out.end(), block.begin(), block.end());
    }
    return out;
  }
};

// Through the ABI: measure a path that is late and upside down, apply what it says, and
// the two paths add up exactly.
void TestAlignsARealGraph() {
  Rig rig(Guitar(48000.0, 2.0));
  OPENAXE_EXPECT(openaxe_mixer_align_start(rig.graph, rig.first) == 0);  // one cable
  OPENAXE_EXPECT(openaxe_mixer_align_start(rig.graph, 99) == 0);
  float rows[16] = {};
  OPENAXE_EXPECT(openaxe_mixer_align_poll(rig.graph, rows, 16) == OPENAXE_MIXER_ALIGN_IDLE);

  openaxe_set_param(rig.graph, rig.first, kDelayParam, 3.0f);
  openaxe_set_param(rig.graph, rig.first, kInvertParam, 1.0f);
  rig.Run(100);
  for (const float reference_flipped : {0.0f, 1.0f}) {
    // Current settings don't change the answer, except that a flip is kept as it is.
    openaxe_set_param(rig.graph, rig.second, kInvertParam, reference_flipped);
    OPENAXE_EXPECT(openaxe_mixer_align_start(rig.graph, rig.second) == 1);
    OPENAXE_EXPECT(openaxe_mixer_align_poll(rig.graph, rows, 16) == OPENAXE_MIXER_ALIGN_LISTENING);
    int32_t state = OPENAXE_MIXER_ALIGN_MEASURING;
    for (int i = 0; i < 200; ++i) {
      rig.Run(4);
      state = openaxe_mixer_align_poll(rig.graph, rows, 16);
      if (state > OPENAXE_MIXER_ALIGN_MEASURING) break;
    }
    OPENAXE_EXPECT(state == OPENAXE_MIXER_ALIGN_DONE);
    OPENAXE_EXPECT(rows[0] == 1.0f && rows[1] == 0.0f && rows[2] == reference_flipped);
    OPENAXE_EXPECT(rows[4] == 1.0f && Near(rows[5], 3.0, 1e-4) && rows[6] == 1.0f - reference_flipped);
    OPENAXE_EXPECT(rows[8] == 0.0f && rows[12] == 0.0f);
    for (int p = 0; p < 2; ++p) {
      openaxe_set_param(rig.graph, rig.second, kDelayParam + p, rows[4 * p + 1]);
      openaxe_set_param(rig.graph, rig.second, kInvertParam + p, rows[4 * p + 2]);
    }
    rig.Run(100);
    const size_t from = rig.at;
    const Signal out = rig.Run(40);
    float worst = 0.0f;
    for (size_t i = 0; i < out.size(); ++i) {
      const float dry = rig.input[(from + i - 144) % rig.input.size()];
      const float sign = reference_flipped > 0.5f ? 2.0f : -2.0f;
      worst = std::max(worst, std::fabs(out[i] - sign * dry));
    }
    OPENAXE_EXPECT(worst < 1e-6f);
  }

  // The mixer going away while it listens ends the measurement.
  OPENAXE_EXPECT(openaxe_mixer_align_start(rig.graph, rig.second) == 1);
  openaxe_remove_block(rig.graph, rig.second);
  OPENAXE_EXPECT(openaxe_mixer_align_poll(rig.graph, rows, 16) == OPENAXE_MIXER_ALIGN_IDLE);
}

// Turning the delay while a note rings must not click, and zero must be exactly nothing.
void TestDelayMovesWithoutClicks() {
  Signal sine(48000);
  for (size_t i = 0; i < sine.size(); ++i) sine[i] = 0.5f * std::sin(0.02617993878f * static_cast<float>(i));  // 200 Hz
  Rig rig(sine);
  const Signal untouched = rig.Run(1);
  for (int i = 0; i < kBlock; ++i) OPENAXE_EXPECT(untouched[static_cast<size_t>(i)] == 2.0f * sine[static_cast<size_t>(i)]);
  rig.Run(100);
  const auto steepest = [](const Signal& x) {
    float most = 0.0f;
    for (size_t i = 2; i < x.size(); ++i) most = std::max(most, std::fabs(x[i] - 2.0f * x[i - 1] + x[i - 2]));
    return most;
  };
  const float steady = steepest(rig.Run(50));
  for (const float ms : {2.5f, 10.0f, 0.02f, 0.0f, 7.3f}) {
    Signal out = rig.Run(1);
    openaxe_set_param(rig.graph, rig.second, kDelayParam + 1, ms);
    const Signal after = rig.Run(40);
    out.insert(out.end(), after.begin(), after.end());
    OPENAXE_EXPECT(steepest(out) < 1.5f * steady);
  }
}

}  // namespace

int main() {
  TestFindsDelayAndPolarity();
  TestSeveralInputs();
  TestDistortedPath();
  TestSustainedNotePrefersTheSmallMove();
  TestRefusesWhatItCannotAlign();
  TestAlignsARealGraph();
  TestDelayMovesWithoutClicks();
  std::printf("longest analysis step: %.2f ms\n", worst_step_ms);
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
