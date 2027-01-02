#include "openaxe/dsp/fm_synth.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <vector>

#include "Core/AudioBuffer.h"
#include "Core/AudioSpec.h"
#include "Core/DenormalGuard.h"
#include "Core/Oversampling.h"
#include "internal/synth_voice_parts.h"

namespace openaxe::dsp {

namespace {

using namespace internal;

// FM makes partials far above the note, so the voices run at 2x.
constexpr int kFactor = 2;
constexpr int kChunk = 256;    // base-rate frames per decimator pass
constexpr int kMaxTick = 64;   // oversampled frames per control tick, at most
constexpr double kControlHz = 3000.0;
constexpr int kGhosts = 8;     // cut voices fading out

constexpr float kPi = 3.14159265358979f;
constexpr float kFullScale = 15.0f;       // an operator at level 99, in octaves...
constexpr float kUnityLevel = 14.0f;      // ...and where its amplitude is one cycle of phase
constexpr float kSilentLevel = 0.2f;      // below -80 dB of unity
constexpr float kAttackFloor = 1716.0f / 256.0f;  // an attack starts here at once
constexpr float kAttackCeiling = 17.0f;   // and slows down towards this
constexpr float kHoldOctaves = 1.68f;     // a segment with nowhere to go lasts as if it went this far
constexpr float kBrightnessSteps = 24.0f; // of modulator level: 18 dB
constexpr float kAmpModOctaves = 8.0f;    // tremolo at full depth and sensitivity
constexpr float kWheelSens = 20.0f / 255.0f;  // vibrato of a full mod wheel, at least: +-0.9 semitones
constexpr float kInputCycles = 8.0f;      // phase swing of a full-scale input at full input_mod
constexpr double kInputCutoffHz = 4000.0; // above this the guitar would only add aliasing
constexpr float kFilterOctaves = 6.0f;
constexpr float kFilterRefNote = 60.0f;
constexpr float kMaxResonance = 4.3f;
constexpr double kCutSeconds = 0.004;     // a stolen voice
constexpr double kReplaceSeconds = 0.012; // a replaced patch's voices
constexpr float kVoiceGain = 0.22f;       // one carrier at level 99
constexpr float kUnisonGain = 0.6f;

// ── The DX7's curves ─────────────────────────────────────────────────────
// Measured tables from music-synthesizer-for-android, Copyright 2012-2013
// Google Inc., Apache License 2.0 (licenses/music-synthesizer-for-android.txt).

constexpr int kLowLevels[20] = {0, 5, 9, 13, 17, 20, 23, 25, 27, 29, 31, 33, 35, 37, 39, 41, 42, 43, 45, 46};

constexpr uint8_t kVelocity[64] = {
    0,   70,  86,  97,  106, 114, 121, 126, 132, 138, 142, 148, 152, 156, 160, 163, 166, 170, 173, 174, 178, 181,
    184, 186, 189, 190, 194, 196, 198, 200, 202, 205, 206, 209, 211, 214, 216, 218, 220, 222, 224, 225, 227, 229,
    230, 232, 233, 235, 237, 238, 240, 241, 242, 243, 244, 246, 246, 248, 249, 250, 251, 252, 253, 254};

constexpr uint8_t kExpScale[33] = {0,  1,  2,  3,  4,  5,  6,  7,   8,   9,   11,  14,  16,  19,  23,  27, 33,
                                   39, 47, 56, 66, 80, 94, 110, 126, 142, 158, 174, 190, 206, 222, 238, 250};

constexpr uint8_t kPitchRate[100] = {
    1,  2,  3,  3,  4,  4,  5,  5,  6,  6,  7,  7,  8,   8,   9,   9,   10,  10,  11,  11,  12,  12,  13,  13,  14,
    14, 15, 16, 16, 17, 18, 18, 19, 20, 21, 22, 23, 24,  25,  26,  27,  28,  30,  31,  33,  34,  36,  37,  38,  39,
    41, 42, 44, 46, 47, 49, 51, 53, 54, 56, 58, 60, 62,  64,  66,  68,  70,  72,  74,  76,  79,  82,  85,  88,  91,
    94, 98, 102, 106, 110, 115, 120, 125, 130, 135, 141, 147, 153, 159, 165, 171, 178, 185, 193, 202, 211, 232, 243, 254, 255};

constexpr int8_t kPitchLevel[100] = {
    -128, -116, -104, -95, -85, -76, -68, -61, -56, -52, -49, -46, -43, -41, -39, -37, -35, -33, -32, -31,
    -30,  -29,  -28,  -27, -26, -25, -24, -23, -22, -21, -20, -19, -18, -17, -16, -15, -14, -13, -12, -11,
    -10,  -9,   -8,   -7,  -6,  -5,  -4,  -3,  -2,  -1,  0,   1,   2,   3,   4,   5,   6,   7,   8,   9,
    10,   11,   12,   13,  14,  15,  16,  17,  18,  19,  20,  21,  22,  23,  24,  25,  26,  27,  28,  29,
    30,   31,   32,   33,  34,  35,  38,  40,  43,  46,  49,  53,  58,  65,  73,  82,  92,  103, 115, 127};

constexpr float kPitchSens[8] = {0.0f, 10.0f, 20.0f, 33.0f, 55.0f, 92.0f, 153.0f, 255.0f};
constexpr float kAmpSens[4] = {0.0f, 0.26f, 0.43f, 1.0f};

// Level 0..99 in steps of 1/8 octave (0.75 dB), 0..127.
float LevelSteps(float level) {
  level = std::clamp(level, 0.0f, 99.0f);
  if (level >= 20.0f) return 28.0f + level;
  const int i = static_cast<int>(level);
  const float next = i == 19 ? 48.0f : static_cast<float>(kLowLevels[i + 1]);
  const float here = static_cast<float>(kLowLevels[i]);
  return here + (level - static_cast<float>(i)) * (next - here);
}
// An envelope's levels have half the resolution.
float EnvelopeOctaves(int level) { return 0.25f * static_cast<float>(static_cast<int>(LevelSteps(static_cast<float>(level))) >> 1); }

// Octaves per second of a rate 0..99, with its key scaling (0..31) added.
float RateOctaves(int rate, int scaling) {
  const int q = std::min(63, ((rate * 41) >> 6) + scaling);
  return std::ldexp(static_cast<float>(4 + (q & 3)), 2 + (q >> 2)) * (44100.0f / 16777216.0f);
}

int RateScaling(int note, int sensitivity) { return (sensitivity * std::clamp(note / 3 - 7, 0, 31)) >> 3; }

int ScaleCurve(int group, int depth, int curve) {
  const int scale = curve == 0 || curve == 3 ? (group * depth * 329) >> 12
                                             : (kExpScale[std::min(group, 32)] * depth * 329) >> 15;
  return curve < 2 ? -scale : scale;
}

int LevelScaling(int note, const int32_t* f) {
  const int offset = note - f[kFmBreakPoint] - 17;
  return offset >= 0 ? ScaleCurve(offset / 3, f[kFmRightDepth], f[kFmRightCurve])
                     : ScaleCurve(-offset / 3, f[kFmLeftDepth], f[kFmLeftCurve]);
}

float VelocitySteps(float velocity, int sensitivity) {
  const int v = std::clamp(static_cast<int>(velocity * 127.0f + 0.5f), 0, 127);
  return static_cast<float>((sensitivity * (kVelocity[v >> 1] - 239) + 7) >> 3) * 0.5f;
}

// ── Algorithms ───────────────────────────────────────────────────────────

constexpr uint8_t Ops(int a = 0, int b = 0, int c = 0, int d = 0, int e = 0, int f = 0) {
  int mask = 0;
  for (const int op : {a, b, c, d, e, f}) mask |= op ? 1 << (op - 1) : 0;
  return static_cast<uint8_t>(mask);
}
constexpr uint8_t k0 = 0;

constexpr FmAlgorithm kAlgorithms[32] = {
    /* 1*/ {{Ops(2), k0, Ops(4), Ops(5), Ops(6), k0}, Ops(1, 3), 5, 5},
    /* 2*/ {{Ops(2), k0, Ops(4), Ops(5), Ops(6), k0}, Ops(1, 3), 1, 1},
    /* 3*/ {{Ops(2), Ops(3), k0, Ops(5), Ops(6), k0}, Ops(1, 4), 5, 5},
    /* 4*/ {{Ops(2), Ops(3), k0, Ops(5), Ops(6), k0}, Ops(1, 4), 3, 5},
    /* 5*/ {{Ops(2), k0, Ops(4), k0, Ops(6), k0}, Ops(1, 3, 5), 5, 5},
    /* 6*/ {{Ops(2), k0, Ops(4), k0, Ops(6), k0}, Ops(1, 3, 5), 4, 5},
    /* 7*/ {{Ops(2), k0, Ops(4, 5), k0, Ops(6), k0}, Ops(1, 3), 5, 5},
    /* 8*/ {{Ops(2), k0, Ops(4, 5), k0, Ops(6), k0}, Ops(1, 3), 3, 3},
    /* 9*/ {{Ops(2), k0, Ops(4, 5), k0, Ops(6), k0}, Ops(1, 3), 1, 1},
    /*10*/ {{Ops(2), Ops(3), k0, Ops(5, 6), k0, k0}, Ops(1, 4), 2, 2},
    /*11*/ {{Ops(2), Ops(3), k0, Ops(5, 6), k0, k0}, Ops(1, 4), 5, 5},
    /*12*/ {{Ops(2), k0, Ops(4, 5, 6), k0, k0, k0}, Ops(1, 3), 1, 1},
    /*13*/ {{Ops(2), k0, Ops(4, 5, 6), k0, k0, k0}, Ops(1, 3), 5, 5},
    /*14*/ {{Ops(2), k0, Ops(4), Ops(5, 6), k0, k0}, Ops(1, 3), 5, 5},
    /*15*/ {{Ops(2), k0, Ops(4), Ops(5, 6), k0, k0}, Ops(1, 3), 1, 1},
    /*16*/ {{Ops(2, 3, 5), k0, Ops(4), k0, Ops(6), k0}, Ops(1), 5, 5},
    /*17*/ {{Ops(2, 3, 5), k0, Ops(4), k0, Ops(6), k0}, Ops(1), 1, 1},
    /*18*/ {{Ops(2, 3, 4), k0, k0, Ops(5), Ops(6), k0}, Ops(1), 2, 2},
    /*19*/ {{Ops(2), Ops(3), k0, Ops(6), Ops(6), k0}, Ops(1, 4, 5), 5, 5},
    /*20*/ {{Ops(3), Ops(3), k0, Ops(5, 6), k0, k0}, Ops(1, 2, 4), 2, 2},
    /*21*/ {{Ops(3), Ops(3), k0, Ops(6), Ops(6), k0}, Ops(1, 2, 4, 5), 2, 2},
    /*22*/ {{Ops(2), k0, Ops(6), Ops(6), Ops(6), k0}, Ops(1, 3, 4, 5), 5, 5},
    /*23*/ {{k0, Ops(3), k0, Ops(6), Ops(6), k0}, Ops(1, 2, 4, 5), 5, 5},
    /*24*/ {{k0, k0, Ops(6), Ops(6), Ops(6), k0}, Ops(1, 2, 3, 4, 5), 5, 5},
    /*25*/ {{k0, k0, k0, Ops(6), Ops(6), k0}, Ops(1, 2, 3, 4, 5), 5, 5},
    /*26*/ {{k0, Ops(3), k0, Ops(5, 6), k0, k0}, Ops(1, 2, 4), 5, 5},
    /*27*/ {{k0, Ops(3), k0, Ops(5, 6), k0, k0}, Ops(1, 2, 4), 2, 2},
    /*28*/ {{Ops(2), k0, Ops(4), Ops(5), k0, k0}, Ops(1, 3, 6), 4, 4},
    /*29*/ {{k0, k0, Ops(4), k0, Ops(6), k0}, Ops(1, 2, 3, 5), 5, 5},
    /*30*/ {{k0, k0, Ops(4), Ops(5), k0, k0}, Ops(1, 2, 3, 6), 4, 4},
    /*31*/ {{k0, k0, k0, k0, Ops(6), k0}, Ops(1, 2, 3, 4, 5), 5, 5},
    /*32*/ {{k0, k0, k0, k0, k0, k0}, Ops(1, 2, 3, 4, 5, 6), 5, 5},
};

// ── Operators ────────────────────────────────────────────────────────────

// sin(2 pi x) for x in -0.5..0.5, to 2e-6.
inline float SinCycle(float x) {
  const float u = std::fabs(x) - 0.25f;  // sin(2 pi |x|) = cos(2 pi u)
  const float z = u * u;
  const float c = 1.0f + z * (-19.7392088f + z * (64.9393940f + z * (-85.4568172f + z * (60.2446414f - z * 26.4262568f))));
  return x < 0.0f ? -c : c;
}

// A wave at phase x (cycles, -0.5..0.5, where x >= 0 is the first half), less
// its own DC, which the envelopes would turn into thumps.
template <int kWave>
inline float Wave(float x) {
  if constexpr (kWave == kFmSine) {
    return SinCycle(x);
  } else if constexpr (kWave == kFmSquaredSine) {
    const float s = SinCycle(x);
    return s * std::fabs(s);
  } else if constexpr (kWave == kFmHalfSine) {
    return std::max(SinCycle(x), 0.0f) - 1.0f / kPi;
  } else if constexpr (kWave == kFmHalfSquared) {
    const float s = std::max(SinCycle(x), 0.0f);
    return s * s - 0.25f;
  } else {
    const float half = std::max(x, 0.0f);  // 0 through the silent second half
    const float s = SinCycle(half < 0.25f ? 2.0f * half : 2.0f * half - 1.0f);
    if constexpr (kWave == kFmDoubleSine) return s;
    if constexpr (kWave == kFmDoubleSquared) return s * std::fabs(s);
    if constexpr (kWave == kFmDoubleHalf) return std::fabs(s) - 1.0f / kPi;
    return s * s - 0.25f;
  }
}

// x less its nearest integer, for |x| < 64, with no call to round().
inline float Wrap(float x) { return x - (static_cast<float>(static_cast<int32_t>(x + 64.5f)) - 64.0f); }
// An operator's phase as cycles, -0.5..0.5.
inline float Cycles(uint32_t phase) { return static_cast<float>(static_cast<int32_t>(phase)) * (1.0f / 4294967296.0f); }
constexpr float kSineSteps = 1024.0f;  // of the DX7's table

inline float Coarse(float x, float character) {
  const float stepped = static_cast<float>(static_cast<int32_t>((x + 64.0f) * kSineSteps)) * (1.0f / kSineSteps) - 64.0f;
  return x + character * (stepped - x);
}

template <int kWave, bool kCoarse>
void RenderOp(uint32_t phase, uint32_t inc, const float* mod, float gain, float step, float character, float* out, int n) {
  for (int i = 0; i < n; ++i) {
    float x = Cycles(phase + inc * static_cast<uint32_t>(i)) + mod[i];
    if constexpr (kCoarse) x = Coarse(x, character);
    out[i] = (gain + step * static_cast<float>(i)) * Wave<kWave>(Wrap(x));
  }
}
using RenderOpFn = void (*)(uint32_t, uint32_t, const float*, float, float, float, float*, int);
constexpr RenderOpFn kRenderOp[2][kFmWaveCount] = {
    {RenderOp<0, false>, RenderOp<1, false>, RenderOp<2, false>, RenderOp<3, false>, RenderOp<4, false>,
     RenderOp<5, false>, RenderOp<6, false>, RenderOp<7, false>},
    {RenderOp<0, true>, RenderOp<1, true>, RenderOp<2, true>, RenderOp<3, true>, RenderOp<4, true>, RenderOp<5, true>,
     RenderOp<6, true>, RenderOp<7, true>},
};

float WaveAt(int wave, float x) {
  switch (wave) {
    case 1: return Wave<1>(x);
    case 2: return Wave<2>(x);
    case 3: return Wave<3>(x);
    case 4: return Wave<4>(x);
    case 5: return Wave<5>(x);
    case 6: return Wave<6>(x);
    case 7: return Wave<7>(x);
    default: return Wave<0>(x);
  }
}

// The DX7's output converter: 12 bits, with a range switch for quiet signals.
float Converter(float x, float character) {
  const float size = std::fabs(x);
  const float range = size >= 0.5f ? 1.0f : size >= 0.25f ? 0.5f : size >= 0.125f ? 0.25f : 0.125f;
  const float step = range / 2048.0f;
  return x + character * (std::floor(x / step + 0.5f) * step - x);
}

struct Patch {
  FmFields f = FmDefaultFields();
  FmSynthParams p;
  EnvRates filter_rates;
  float time[3] = {1.0f, 1.0f, 1.0f};  // rate factors of attack, decay and release
  float feedback = 0.0f;
  float carrier_gain = 1.0f;
  float brightness = 0.0f, octave = 0.0f, resonance = 0.0f;  // eased, as `feedback`; octave is the cutoff's
  float feedback_target = 0.0f;
  uint8_t tops = 0;                    // operators nothing modulates, that are not heard

  const int32_t* Op(int op) const { return &f[static_cast<size_t>(FmOp(op, 0))]; }
  int32_t operator[](int field) const { return f[static_cast<size_t>(field)]; }
  const FmAlgorithm& Algorithm() const { return GetFmAlgorithm((*this)[kFmAlgorithm]); }
};

// A level in octaves through four rates and levels, the last pair after key-up.
struct Operator {
  uint32_t phase = 0, inc = 0;
  float level = 0.0f;
  int stage = 0;          // 0..2 on the way to that level, 3 holding, 4 releasing, 5 done
  float hold = 0.0f;      // what is left of a segment with nowhere to go
  float output = 0.0f;    // the operator's own level, as steps, smoothed
  float offset = 0.0f;    // of every envelope level: output, scaling and velocity
  float scaling = 0.0f, velocity = 0.0f;
  int rate_scaling = 0;
  float gain = 0.0f, gain_target = 0.0f, gain_step = 0.0f;
};

inline void Push(float* fb, float y) {
  fb[3] = fb[2];
  fb[2] = fb[1];
  fb[1] = fb[0];
  fb[0] = y;
}

// An operator that modulates itself with the mean of its last two outputs at
// the base rate, as the DX7's does: two and four oversampled frames back.
template <int kWave, bool kCoarse>
void RenderFeedback(const Operator& op, const float* mod, float amount, float character, float* fb, float* out, int n) {
  float y1 = fb[0], y2 = fb[1], y3 = fb[2], y4 = fb[3];
  const float half = 0.5f * amount;
  for (int i = 0; i < n; ++i) {
    float x = Cycles(op.phase + op.inc * static_cast<uint32_t>(i)) + mod[i] + half * (y2 + y4);
    if constexpr (kCoarse) x = Coarse(x, character);
    const float y = (op.gain + op.gain_step * static_cast<float>(i)) * Wave<kWave>(Wrap(x));
    out[i] = y;
    y4 = y3;
    y3 = y2;
    y2 = y1;
    y1 = y;
  }
  fb[0] = y1;
  fb[1] = y2;
  fb[2] = y3;
  fb[3] = y4;
}
using RenderFeedbackFn = void (*)(const Operator&, const float*, float, float, float*, float*, int);
constexpr RenderFeedbackFn kRenderFeedback[2][kFmWaveCount] = {
    {RenderFeedback<0, false>, RenderFeedback<1, false>, RenderFeedback<2, false>, RenderFeedback<3, false>,
     RenderFeedback<4, false>, RenderFeedback<5, false>, RenderFeedback<6, false>, RenderFeedback<7, false>},
    {RenderFeedback<0, true>, RenderFeedback<1, true>, RenderFeedback<2, true>, RenderFeedback<3, true>,
     RenderFeedback<4, true>, RenderFeedback<5, true>, RenderFeedback<6, true>, RenderFeedback<7, true>},
};

struct Voice {
  std::array<Operator, kFmOperators> op;
  const Patch* patch = nullptr;
  Ladder filter;
  Envelope fenv;
  int key = -1;
  bool gate = false, tracked = false, sounding = false;
  uint64_t started = 0;
  float target = 60.0f, pitch = 60.0f;
  float detune = 0.0f, pan = 0.0f;       // -1..1 of the unison detune and the spread
  float pitch_level = 0.0f;              // the pitch envelope, in octaves
  int pitch_stage = 0;
  float lfo_time = 0.0f;                 // seconds since the note, for its delay
  float fb[4] = {};                      // what the feedback loop gave, newest first
  float g = 0.0f, g_step = 0.0f;
  float left = 1.0f, right = 1.0f;
  float cut = 1.0f, cut_step = 0.0f;     // the fade of a cut voice, per oversampled frame
};

struct Event {
  enum Type : uint8_t { kOn, kOff, kAllOff, kBend, kMod, kExpression, kSustain, kTrackOn, kTrackPitch, kTrackOff };
  int offset = 0;
  Type type = kOn;
  int note = 0;
  float value = 0.0f;
  float velocity = 0.0f;
};

}  // namespace

const FmAlgorithm& GetFmAlgorithm(int number) { return kAlgorithms[std::clamp(number, 1, 32) - 1]; }

float FmDivisionBeats(int division) {
  constexpr float kBeats[kFmDivisionCount + 1] = {0.0f, 4.0f, 2.0f, 1.0f, 1.5f, 0.5f, 0.75f, 1.0f / 3.0f, 0.25f};
  return division > 0 && division <= kFmDivisionCount ? kBeats[division] : 0.0f;
}

FmFieldRange FmRange(int field) {
  if (field < 0 || field >= kFmFieldCount) return {0, 0, 0};
  if (field < kFmAlgorithm) {
    switch (field % kFmOpFieldCount) {
      case kFmRate1: case kFmRate2: case kFmRate3: return {0, 99, 99};
      case kFmRate4: return {0, 99, 70};
      case kFmLevel1: case kFmLevel2: case kFmLevel3: return {0, 99, 99};
      case kFmLeftCurve: case kFmRightCurve: return {0, 3, 0};
      case kFmBreakPoint: return {0, 99, 39};
      case kFmRateScaling: return {0, 7, 0};
      case kFmAmpSens: return {0, 3, 0};
      case kFmVelSens: return {0, 7, 2};
      case kFmFixed: return {0, 1, 0};
      case kFmCoarse: return {0, 31, 1};
      case kFmDetune: return {-7, 7, 0};
      case kFmWave: return {0, kFmWaveCount - 1, 0};
      case kFmOn: return {0, 1, 1};
      default: return {0, 99, 0};  // level 4, depths, fine
    }
  }
  switch (field) {
    case kFmAlgorithm: return {1, 32, 5};
    case kFmOscSync: case kFmLfoSync: return {0, 1, 1};
    case kFmPitchLevel1: case kFmPitchLevel2: case kFmPitchLevel3: case kFmPitchLevel4: return {0, 99, 50};
    case kFmLfoWave: return {0, 5, 0};
    case kFmLfoPitchSens: return {0, 7, 3};
    case kFmLfoDelay: return {0, 99, 0};
    case kFmLfoDivision: return {0, kFmDivisionCount, 0};
    case kFmFilterOn: case kFmUnison: case kFmInputTarget: return {0, 1, 0};
    case kFmFilterKeys: return {0, 100, 50};
    case kFmTranspose: return {-24, 24, 0};
    case kFmTune: return {-100, 100, 0};
    case kFmBendRange: return {0, 12, 2};
    case kFmSource: return {0, 2, 2};
    case kFmMidiChannel: return {0, 16, 0};
    case kFmTrackProfile: case kFmPitchMode: return {0, 2, 0};
    default: return {0, 99, 99};  // pitch rates
  }
}

FmFields FmDefaultFields() {
  FmFields f{};
  for (int i = 0; i < kFmFieldCount; ++i) f[static_cast<size_t>(i)] = FmRange(i).fallback;
  // An electric piano: three pairs, the first with a tine 14 times up.
  struct Op {
    int32_t rates[4], levels[3], vel, coarse, detune;
  };
  constexpr Op kOps[kFmOperators] = {
      {{96, 30, 24, 60}, {99, 80, 0}, 2, 1, 0}, {{95, 58, 40, 70}, {99, 70, 0}, 5, 14, 0},
      {{95, 26, 22, 60}, {99, 90, 0}, 2, 1, 2}, {{95, 32, 22, 60}, {99, 88, 0}, 5, 1, 0},
      {{95, 26, 22, 60}, {99, 90, 0}, 1, 1, -4}, {{95, 32, 22, 60}, {99, 88, 0}, 4, 1, 3},
  };
  for (int o = 0; o < kFmOperators; ++o) {
    const auto set = [&](int field, int32_t v) { f[static_cast<size_t>(FmOp(o, field))] = v; };
    for (int i = 0; i < 4; ++i) set(kFmRate1 + i, kOps[o].rates[i]);
    for (int i = 0; i < 3; ++i) set(kFmLevel1 + i, kOps[o].levels[i]);
    set(kFmRateScaling, 3);
    set(kFmVelSens, kOps[o].vel);
    set(kFmCoarse, kOps[o].coarse);
    set(kFmDetune, kOps[o].detune);
  }
  return f;
}

struct FmSynth::Impl {
  double fs_hi = 96000.0;
  double control_hz = kControlHz;
  int tick_period = 32;
  int tick_left = 0;

  // The patch being played and two before it, for voices still fading on them.
  std::array<Patch, 3> patches;
  int current = 0;
  std::array<Voice, kVoices> voices;
  std::array<Voice, kGhosts> ghosts;
  uint64_t clock = 0;
  int next_pan = 0;

  std::array<bool, 128> down{};
  std::array<bool, 128> pedalled{};
  bool pedal = false;

  std::array<Event, kMaxEvents> events{};
  int event_count = 0;
  int dropped = 0;

  float bend = 0.0f, wheel = 0.0f;
  float expression = 1.0f, expression_now = 1.0f, expression_coeff = 1.0f;
  float dc[2] = {}, dc_coeff = 0.0f;
  float glide_coeff = 1.0f, level_coeff = 1.0f;
  float last_pitch = -1.0f;  // none yet
  int solo = -1;
  float unsoloed = 1.0f;     // how far the carriers are heard, and the soloed operator
  std::array<float, kFmOperators> soloed{};
  float level = 1.0f, level_now = 1.0f;
  float blend_now = -1.0f, input_now = -1.0f;  // -1: start where the knob is
  double bpm = 120.0;

  float lfo_phase = 0.0f, lfo_held = 0.0f;
  uint32_t seed = 0x1234567u;

  float in_lp[2] = {}, in_coeff = 1.0f, in_last = 0.0f;
  std::array<float, kChunk * kFactor> in_hi{};

  std::array<std::atomic<float>, kFmOperators> meters{};

  dspark::Oversampling<float> os{kFactor, dspark::Oversampling<float>::Quality::High,
                                 dspark::Oversampling<float>::Mode::PolyphaseIir};
  int latency = 0;
  std::vector<float> dry_delay;
  size_t dry_pos = 0;
  std::array<std::vector<float>, 2> synth_out;

  const Patch& Now() const { return patches[static_cast<size_t>(current)]; }

  void Derive(Patch& patch) {
    const FmSynthParams& p = patch.p;
    const auto ms = [](float v) { return static_cast<double>(std::max(v, 0.5f)) * 1e-3; };
    constexpr double kTo1Percent = 1.0 / 4.605;
    patch.filter_rates = {Coeff(ms(p.f_attack_ms), control_hz), Coeff(ms(p.f_decay_ms) * kTo1Percent, control_hz),
                          std::clamp(p.f_sustain, 0.0f, 1.0f), Coeff(ms(p.f_release_ms) * kTo1Percent, control_hz)};
    patch.time[0] = std::exp2(-6.0f * p.attack);
    patch.time[1] = std::exp2(-4.0f * p.decay);
    patch.time[2] = std::exp2(-4.0f * p.release);
    const float fb = std::clamp(p.feedback, 0.0f, 7.0f);
    patch.feedback_target = fb >= 1.0f ? std::exp2(fb - 8.0f) : fb / 128.0f;
    const FmAlgorithm& a = patch.Algorithm();
    int count = 0;
    uint8_t tops = 0;
    for (int op = 0; op < kFmOperators; ++op) {
      const bool heard = a.carriers >> op & 1;
      count += heard;
      if (!heard && !a.modulators[op]) tops |= static_cast<uint8_t>(1 << op);
    }
    patch.tops = tops ? tops : a.carriers;  // algorithm 32 has carriers only
    patch.carrier_gain = kVoiceGain / std::sqrt(static_cast<float>(count)) * (patch[kFmUnison] ? kUnisonGain : 1.0f);
    glide_coeff = p.glide_s > 0.0005f ? Coeff(p.glide_s, control_hz) : 1.0f;
    level = p.level_db <= -60.0f ? 0.0f : std::pow(10.0f, std::min(p.level_db, 12.0f) / 20.0f);
  }

  // Knobs turned under a sounding note move in about 10 ms.
  void Ease(Patch& patch, float coeff) {
    const auto to = [&](float& now, float target) { now += coeff * (target - now); };
    to(patch.brightness, std::clamp(patch.p.brightness, -1.0f, 1.0f));
    to(patch.feedback, patch.feedback_target);
    if (patch.feedback < 1e-5f) patch.feedback = patch.feedback_target;
    to(patch.octave, std::log2(std::clamp(patch.p.cutoff_hz, 20.0f, 20000.0f)));
    to(patch.resonance, std::clamp(patch.p.resonance, 0.0f, 1.0f));
  }

  // ── Notes ───────────────────────────────────────────────────────────────

  static void Cut(Voice& v, double seconds, double rate) {
    if (!v.sounding) return;
    v.gate = v.tracked = false;
    v.cut_step = std::max(v.cut_step, static_cast<float>(1.0 / (seconds * rate)));
  }

  // Makes a voice free at once; what it was sounding fades on a ghost.
  void Vacate(Voice& v) {
    if (v.sounding) {
      Voice* ghost = &ghosts[0];
      for (Voice& g : ghosts) {
        if (!g.sounding) {
          ghost = &g;
          break;
        }
        if (g.cut < ghost->cut) ghost = &g;
      }
      *ghost = v;
      Cut(*ghost, kCutSeconds, fs_hi);
    }
    v.sounding = false;
  }

  // A silent voice (longest unused first), else the oldest release, else the
  // oldest held note.
  Voice& Allocate() {
    Voice* best = nullptr;
    int best_rank = 3;
    for (Voice& v : voices) {
      const int rank = !v.sounding ? 0 : !v.gate ? 1 : 2;
      if (!best || rank < best_rank || (rank == best_rank && v.started < best->started)) {
        best = &v;
        best_rank = rank;
      }
    }
    Vacate(*best);
    return *best;
  }

  void Start(int key, float pitch, float velocity) {
    const Patch& patch = Now();
    const int stack = patch[kFmUnison] ? kUnisonVoices : 1;
    const int note = std::clamp(static_cast<int>(std::lround(pitch)) + patch[kFmTranspose], 0, 127);
    const float vel = (100.0f + (velocity * 127.0f - 100.0f) * std::clamp(patch.p.velocity, 0.0f, 1.0f)) / 127.0f;
    if (patch[kFmLfoSync]) lfo_phase = 0.0f;
    // Glides start at the note before, whichever voice had it.
    const float from = glide_coeff >= 1.0f || last_pitch < 0.0f ? pitch : last_pitch;
    last_pitch = pitch;
    for (int i = 0; i < stack; ++i) {
      Voice& v = Allocate();
      // Free-running operators keep the phase they had.
      std::array<uint32_t, kFmOperators> phases{};
      if (!patch[kFmOscSync]) {
        for (size_t op = 0; op < kFmOperators; ++op) phases[op] = v.op[op].phase;
      } else if (stack > 1) {
        // In step they would only be louder, until the detune pulls them apart.
        for (uint32_t& phase : phases) phase = static_cast<uint32_t>(i) * 0x40000000u;
      }
      v = Voice{};
      v.patch = &patch;
      v.key = key;
      v.tracked = key < 0;
      v.gate = v.sounding = true;
      v.started = ++clock;
      v.pitch = from;
      v.target = pitch;
      if (stack > 1) {
        v.detune = static_cast<float>(2 * i) / (kUnisonVoices - 1) - 1.0f;
        v.pan = i % 2 ? -v.detune : v.detune;
      } else {
        constexpr float kPans[8] = {-0.25f, 0.5f, -0.75f, 1.0f, -0.5f, 0.25f, -1.0f, 0.75f};
        v.pan = kPans[next_pan++ & 7];
      }
      for (int o = 0; o < kFmOperators; ++o) {
        Operator& op = v.op[static_cast<size_t>(o)];
        const int32_t* f = patch.Op(o);
        op.phase = phases[static_cast<size_t>(o)];
        op.scaling = static_cast<float>(LevelScaling(note, f));
        op.velocity = VelocitySteps(vel, f[kFmVelSens]);
        op.rate_scaling = RateScaling(note, f[kFmRateScaling]);
        op.output = patch.p.op_level[o];
        op.offset = Offset(patch, op, o);
        Enter(op, patch, o, 0);
      }
      v.pitch_level = static_cast<float>(kPitchLevel[patch[kFmPitchLevel4]]) / 32.0f;
      v.fenv.On();
    }
  }

  static void Release(Voice& v) {
    v.gate = v.tracked = false;
    v.fenv.Off();
    for (int o = 0; o < kFmOperators; ++o) Enter(v.op[static_cast<size_t>(o)], *v.patch, o, 4);
    v.pitch_stage = 4;
  }

  void ReleaseKey(int note) {
    for (Voice& v : voices) {
      if (v.gate && !v.tracked && v.key == note) Release(v);
    }
  }
  void ReleaseTracked() {
    for (Voice& v : voices) {
      if (v.gate && v.tracked) Release(v);
    }
  }
  void ReleaseAll() {
    down.fill(false);
    pedalled.fill(false);
    for (Voice& v : voices) {
      if (!v.sounding) continue;
      if (v.gate) Release(v);
      // A carrier whose last level is above 0 would sound for ever.
      const uint8_t carriers = v.patch->Algorithm().carriers;
      for (int o = 0; o < kFmOperators; ++o) {
        if ((carriers >> o & 1) && v.patch->Op(o)[kFmLevel4] > 0) Cut(v, 0.03, fs_hi);
      }
    }
  }

  void Apply(const Event& e) {
    const size_t key = static_cast<size_t>(e.note);
    switch (e.type) {
      case Event::kOn:
        ReleaseKey(e.note);  // struck again under the pedal, or with no key-up
        down[key] = true;
        pedalled[key] = false;
        Start(e.note, static_cast<float>(e.note), e.velocity);
        return;
      case Event::kOff:
        if (!down[key]) return;
        down[key] = false;
        if (pedal) {
          pedalled[key] = true;
        } else {
          ReleaseKey(e.note);
        }
        return;
      case Event::kAllOff: ReleaseAll(); return;
      case Event::kBend: bend = std::clamp(e.value, -1.0f, 1.0f); return;
      case Event::kMod: wheel = std::clamp(e.value, 0.0f, 1.0f); return;
      case Event::kExpression: expression = std::clamp(e.value, 0.0f, 1.0f); return;
      case Event::kSustain:
        pedal = e.value > 0.0f;
        if (pedal) return;
        for (int n = 0; n < 128; ++n) {
          if (!pedalled[static_cast<size_t>(n)]) continue;
          pedalled[static_cast<size_t>(n)] = false;
          ReleaseKey(n);
        }
        return;
      case Event::kTrackOn:
        ReleaseTracked();
        Start(-1, e.value, e.velocity);
        return;
      case Event::kTrackPitch:
        for (Voice& v : voices) {
          if (v.gate && v.tracked) v.target = e.value;
        }
        return;
      case Event::kTrackOff: ReleaseTracked(); return;
    }
  }

  void Queue(const Event& e) {
    if (event_count >= kMaxEvents) {
      ++dropped;
      return;
    }
    // MIDI and the tracker queue separately: keep the list in time order,
    // events at the same offset as they came.
    int slot = event_count++;
    for (; slot > 0 && events[static_cast<size_t>(slot - 1)].offset > e.offset; --slot) {
      events[static_cast<size_t>(slot)] = events[static_cast<size_t>(slot - 1)];
    }
    events[static_cast<size_t>(slot)] = e;
  }

  // ── Envelopes ───────────────────────────────────────────────────────────

  // What an operator's settings add to every level of its envelope, in octaves.
  static float Offset(const Patch& patch, const Operator& op, int o) {
    const bool carrier = patch.Algorithm().carriers >> o & 1;
    const float steps = std::clamp(LevelSteps(op.output) + op.scaling + (carrier ? 0.0f : kBrightnessSteps * patch.brightness), 0.0f, 127.0f);
    return std::max(steps + op.velocity, 0.0f) * 0.125f - 16.625f;
  }
  static float Target(const Patch& patch, const Operator& op, int o, int stage) {
    const int level = stage == 4 ? 3 : std::min(stage, 2);
    return std::max(EnvelopeOctaves(patch.Op(o)[kFmLevel1 + level]) + op.offset, 0.0625f);
  }

  static void Enter(Operator& op, const Patch& patch, int o, int stage) {
    op.stage = stage;
    op.hold = 0.0f;
    if (stage < 3 && (std::fabs(Target(patch, op, o, stage) - op.level) < 1e-3f ||
                      (stage == 0 && patch.Op(o)[kFmLevel1] == 0))) {
      op.hold = kHoldOctaves;
    }
  }

  void TickEnvelope(Operator& op, const Patch& patch, int o) {
    const int32_t* f = patch.Op(o);
    // A level moved under a sounding note takes the envelope with it.
    const float offset = Offset(patch, op, o);
    op.level = std::max(op.level + (op.level > 0.0f ? offset - op.offset : 0.0f), 0.0f);
    op.offset = offset;
    const float target = Target(patch, op, o, op.stage);
    if (op.stage == 3 || op.stage == 5) {
      if (op.stage == 3) op.level += level_coeff * (target - op.level);
      return;
    }
    const int rate = op.stage == 4 ? 3 : op.stage;
    const float step = RateOctaves(f[kFmRate1 + rate], op.rate_scaling) *
                       patch.time[op.stage == 0 ? 0 : op.stage == 4 ? 2 : 1] / static_cast<float>(control_hz);
    const int next = op.stage == 4 ? 5 : op.stage + 1;
    if (op.hold > 0.0f) {
      op.hold -= step;
      if (op.hold <= 0.0f) Enter(op, patch, o, next);
      return;
    }
    if (target > op.level) {
      op.level = std::max(op.level, kAttackFloor);
      op.level += std::floor(kAttackCeiling - op.level) * step;
      if (op.level < target) return;
    } else {
      op.level -= step;
      if (op.level > target) return;
    }
    op.level = target;
    Enter(op, patch, o, next);
  }

  void TickPitch(Voice& v) {
    if (v.pitch_stage == 3 || v.pitch_stage == 5) return;
    const int i = v.pitch_stage == 4 ? 3 : v.pitch_stage;
    const Patch& patch = *v.patch;
    const float target = static_cast<float>(kPitchLevel[patch[kFmPitchLevel1 + i]]) / 32.0f;
    const float step = static_cast<float>(kPitchRate[patch[kFmPitchRate1 + i]] / (21.3 * control_hz));
    if (std::fabs(target - v.pitch_level) > step) {
      v.pitch_level += target > v.pitch_level ? step : -step;
      return;
    }
    v.pitch_level = target;
    v.pitch_stage = v.pitch_stage == 4 ? 5 : v.pitch_stage + 1;
  }

  // 0 through the delay, then up to 1.
  static float LfoFade(const Patch& patch, float seconds) {
    const int delay = patch[kFmLfoDelay];
    if (delay == 0) return 1.0f;
    const int a = 99 - delay;
    const int rate = (16 + (a & 15)) << (1 + (a >> 4));
    constexpr float kHalf = 2147483648.0f / 25190424.0f;
    const float wait = kHalf / static_cast<float>(rate);
    const float ramp = kHalf / static_cast<float>(std::max(0x80, rate & 0xff80));
    return std::clamp((seconds - wait) / ramp, 0.0f, 1.0f);
  }

  float Lfo() {
    const Patch& patch = Now();
    const float beats = FmDivisionBeats(patch[kFmLfoDivision]);
    const double hz = beats > 0.0f ? bpm / 60.0 / static_cast<double>(beats) : static_cast<double>(patch.p.lfo_hz);
    const float x = lfo_phase;
    lfo_phase += static_cast<float>(std::min(hz / control_hz, 0.5));
    if (lfo_phase >= 1.0f) {
      lfo_phase -= 1.0f;
      lfo_held = Uniform(seed);
    }
    switch (patch[kFmLfoWave]) {
      case 1: return 1.0f - 2.0f * x;
      case 2: return 2.0f * x - 1.0f;
      case 3: return x < 0.5f ? 1.0f : -1.0f;
      case 4: return SinCycle(x < 0.5f ? x : x - 1.0f);
      case 5: return lfo_held;
      default: return x < 0.25f ? 4.0f * x : x < 0.75f ? 2.0f - 4.0f * x : 4.0f * x - 4.0f;
    }
  }

  // ── Control rate ────────────────────────────────────────────────────────

  void Tick() {
    for (Patch& patch : patches) Ease(patch, level_coeff);
    const auto follow = [&](float& v, float to) { v = std::fabs(to - v) < 1e-3f ? to : v + level_coeff * (to - v); };
    follow(unsoloed, solo < 0 ? 1.0f : 0.0f);
    for (int o = 0; o < kFmOperators; ++o) follow(soloed[static_cast<size_t>(o)], o == solo ? 1.0f : 0.0f);
    const float lfo = Lfo();
    std::array<float, kFmOperators> loudest{};
    for (Voice& v : voices) {
      if (v.sounding) TickVoice(v, lfo, loudest.data());
    }
    for (Voice& v : ghosts) {
      if (v.sounding) TickVoice(v, lfo, loudest.data());
    }
    for (size_t o = 0; o < kFmOperators; ++o) meters[o].store(std::clamp(loudest[o] / kFullScale, 0.0f, 1.0f), std::memory_order_relaxed);
  }

  void TickVoice(Voice& v, float lfo, float* loudest) {
    const Patch& patch = *v.patch;
    const FmSynthParams& p = patch.p;
    const float per_frame = 1.0f / static_cast<float>(tick_period);
    v.pitch += glide_coeff * (v.target - v.pitch);
    TickPitch(v);
    v.lfo_time += static_cast<float>(1.0 / control_hz);
    const float fade = LfoFade(patch, v.lfo_time);
    const float sens = kPitchSens[patch[kFmLfoPitchSens]] / 255.0f;
    const float vibrato = lfo * (p.lfo_pitch / 99.0f * fade * sens + wheel * std::max(sens, kWheelSens));
    const float tremolo = p.lfo_amp > 0.0f ? kAmpModOctaves * p.lfo_amp / 99.0f * fade * (0.5f - 0.5f * lfo) : 0.0f;

    const float shift = v.pitch_level + vibrato;  // octaves, and all that a fixed operator follows
    const float note = v.pitch + static_cast<float>(patch[kFmTranspose]) +
                       0.01f * (static_cast<float>(patch[kFmTune]) + v.detune * p.unison_cents) +
                       bend * static_cast<float>(patch[kFmBendRange]);
    const float base = (note - 69.0f) / 12.0f + shift;

    bool heard = false;
    const uint8_t carriers = patch.Algorithm().carriers;
    for (int o = 0; o < kFmOperators; ++o) {
      Operator& op = v.op[static_cast<size_t>(o)];
      const int32_t* f = patch.Op(o);
      op.output += level_coeff * (p.op_level[o] - op.output);
      if (std::fabs(p.op_level[o] - op.output) < 0.01f) op.output = p.op_level[o];
      TickEnvelope(op, patch, o);
      op.gain = op.gain_target;
      const float level_now = op.level - tremolo * kAmpSens[f[kFmAmpSens]];
      op.gain_target = f[kFmOn] && op.level > kSilentLevel && level_now > kSilentLevel ? std::exp2(level_now - kUnityLevel) : 0.0f;
      op.gain_step = (op.gain_target - op.gain) * per_frame;
      // Muted by the tremolo's trough or by its switch is not over.
      const bool over = op.stage == 5 && op.gain == 0.0f && op.gain_target == 0.0f && op.level <= kSilentLevel;
      const bool off = !f[kFmOn] && op.gain == 0.0f;
      if ((carriers >> o & 1) && (v.gate || !(over || off))) heard = true;
      if (op.gain_target > 0.0f && !(v.cut_step > 0.0f)) loudest[o] = std::max(loudest[o], level_now);
      if (op.gain == 0.0f && op.gain_target == 0.0f) continue;
      float cycles;  // per oversampled frame
      if (f[kFmFixed]) {
        const float decades = static_cast<float>((f[kFmCoarse] & 3) * 100 + f[kFmFine]) * 0.01f;
        const float detune = f[kFmDetune] > 0 ? 13457.0f / 16777216.0f * static_cast<float>(f[kFmDetune]) : 0.0f;
        cycles = std::exp2(decades * 3.3219281f + detune + shift) / static_cast<float>(fs_hi);
      } else {
        const float ratio = (f[kFmCoarse] ? static_cast<float>(f[kFmCoarse]) : 0.5f) * (1.0f + 0.01f * static_cast<float>(f[kFmFine]));
        const float detune = 12606.0f / 16777216.0f * static_cast<float>(f[kFmDetune]);
        cycles = static_cast<float>(440.0 / fs_hi) * ratio * std::exp2(base + detune);
      }
      op.inc = static_cast<uint32_t>(std::min(cycles, 0.499f) * 4294967296.0f);
    }

    v.cut = std::max(v.cut, 0.0f);
    if (!heard || v.cut <= 0.0f) {
      v.sounding = v.gate = false;
      return;
    }

    if (patch[kFmFilterOn]) {
      const float env = v.fenv.Tick(patch.filter_rates);
      const float keys = 0.01f * static_cast<float>(patch[kFmFilterKeys]) * (note - kFilterRefNote) / 12.0f;
      const float ratio = std::clamp(std::exp2(patch.octave + p.filter_env * kFilterOctaves * env + keys), 16.0f, static_cast<float>(0.45 * fs_hi)) / static_cast<float>(fs_hi);
      const float g = std::tan(kPi * ratio);
      if (v.g <= 0.0f) v.g = g;
      v.g_step = (g - v.g) * per_frame;
    } else {
      v.g = 0.0f;
    }
    const float angle = (1.0f + std::clamp(p.spread, 0.0f, 1.0f) * v.pan) * kPi * 0.25f;
    v.left = std::cos(angle) * 1.41421356f;
    v.right = std::sin(angle) * 1.41421356f;
  }

  // ── Audio rate ──────────────────────────────────────────────────────────

  // Adds one voice to the output, for at most the rest of a tick.
  void RenderVoice(Voice& v, const float* in, float* left, float* right, int n) {
    const Patch& patch = *v.patch;
    const FmAlgorithm& a = patch.Algorithm();
    const float character = std::clamp(patch.p.character, 0.0f, 1.0f);
    const uint8_t hears_input = !in ? 0 : patch[kFmInputTarget] ? patch.tops : a.carriers;
    alignas(16) float buf[kFmOperators][kMaxTick];
    alignas(16) float mix[kMaxTick] = {};
    uint8_t live = 0;  // operators with something in buf

    const auto sounds = [&](int o) { return v.op[static_cast<size_t>(o)].gain != 0.0f || v.op[static_cast<size_t>(o)].gain_step != 0.0f; };
    const auto modulation = [&](int o, float* mod) {
      if (hears_input >> o & 1) {
        std::copy_n(in, n, mod);
      } else {
        std::fill_n(mod, n, 0.0f);
      }
      for (int m = o + 1; m < kFmOperators; ++m) {
        if (!(a.modulators[o] & live & (1 << m))) continue;
        for (int i = 0; i < n; ++i) mod[i] += buf[m][i];
      }
    };

    for (int o = kFmOperators - 1; o >= 0; --o) {
      Operator& op = v.op[static_cast<size_t>(o)];
      if (o == a.feedback_to && patch.feedback > 0.0f && sounds(o)) {
        // The loop has to run frame by frame: through this operator alone, or
        // (algorithms 4 and 6) the chain below it.
        alignas(16) float mod[kMaxTick];
        modulation(o, mod);
        if (a.feedback_from == o) {
          kRenderFeedback[character > 0.0f ? 1 : 0][patch.Op(o)[kFmWave]](op, mod, patch.feedback, character, v.fb, buf[o], n);
        } else {
          for (int i = 0; i < n; ++i) {
            float y = mod[i] + patch.feedback * (v.fb[1] + v.fb[3]) * 0.5f;
            for (int c = o; c >= a.feedback_from; --c) {
              const Operator& link = v.op[static_cast<size_t>(c)];
              if (c != o && (hears_input >> c & 1)) y += in[i];
              float x = Cycles(link.phase + link.inc * static_cast<uint32_t>(i)) + y;
              if (character > 0.0f) x = Coarse(x, character);
              y = (link.gain + link.gain_step * static_cast<float>(i)) * WaveAt(patch.Op(c)[kFmWave], Wrap(x));
              buf[c][i] = y;
            }
            Push(v.fb, y);
          }
        }
        for (int c = o; c >= a.feedback_from; --c) live |= static_cast<uint8_t>(1 << c);
        o = a.feedback_from;
        continue;
      }
      if (!sounds(o)) continue;
      alignas(16) float mod[kMaxTick];
      modulation(o, mod);
      kRenderOp[character > 0.0f ? 1 : 0][patch.Op(o)[kFmWave]](op.phase, op.inc, mod, op.gain, op.gain_step, character, buf[o], n);
      live |= static_cast<uint8_t>(1 << o);
    }

    for (int o = 0; o < kFmOperators; ++o) {
      Operator& op = v.op[static_cast<size_t>(o)];
      op.phase += op.inc * static_cast<uint32_t>(n);
      op.gain += op.gain_step * static_cast<float>(n);
      if (!(live >> o & 1)) continue;
      const float out = (a.carriers >> o & 1 ? unsoloed : 0.0f) + soloed[static_cast<size_t>(o)];
      if (out == 0.0f) continue;
      for (int i = 0; i < n; ++i) mix[i] += out * buf[o][i];
    }

    // An operator peaks at 2 (two cycles of phase), a carrier at 1.
    const float gain = 0.5f * patch.carrier_gain;
    if (v.g > 0.0f) {
      const float k = kMaxResonance * patch.resonance;
      for (int i = 0; i < n; ++i) {
        v.g += v.g_step;
        mix[i] = v.filter.Next(mix[i] * 0.25f, v.g, k) * 4.0f;
      }
    }
    if (v.cut_step > 0.0f) {
      for (int i = 0; i < n; ++i) {
        mix[i] *= v.cut;
        v.cut = std::max(v.cut - v.cut_step, 0.0f);
      }
    }
    const float gl = gain * v.left, gr = gain * v.right;
    for (int i = 0; i < n; ++i) {
      left[i] += gl * mix[i];
      right[i] += gr * mix[i];
    }
  }

  void Render(const float* input, float* left, float* right, int n) {
    dspark::AudioBufferView<float> hi = os.getHighRateBlock(n);
    float* l = hi.getChannel(0);
    float* r = hi.getChannel(1);
    std::fill_n(l, n * kFactor, 0.0f);
    std::fill_n(r, n * kFactor, 0.0f);

    const float amount = std::clamp(Now().p.input_mod, 0.0f, 1.0f);
    const float depth_target = kInputCycles * amount * amount;
    if (input_now < 0.0f) input_now = depth_target;
    const float* in = nullptr;
    if (depth_target > 0.0f || input_now > 1e-5f) {
      for (int i = 0; i < n; ++i) {
        in_lp[0] += in_coeff * (input[i] - in_lp[0]);
        in_lp[1] += in_coeff * (in_lp[0] - in_lp[1]);
        input_now += expression_coeff * (depth_target - input_now);
        const float now = input_now * std::clamp(in_lp[1], -2.0f, 2.0f);
        in_hi[static_cast<size_t>(2 * i)] = 0.5f * (in_last + now);
        in_hi[static_cast<size_t>(2 * i + 1)] = now;
        in_last = now;
      }
      in = in_hi.data();
    } else {
      input_now = in_last = 0.0f;
    }

    for (int pos = 0; pos < n * kFactor;) {
      if (tick_left == 0) {
        Tick();
        tick_left = tick_period;
      }
      const int run = std::min(tick_left, n * kFactor - pos);
      for (Voice& v : voices) {
        if (v.sounding) RenderVoice(v, in ? in + pos : nullptr, l + pos, r + pos, run);
      }
      for (Voice& v : ghosts) {
        if (v.sounding) RenderVoice(v, in ? in + pos : nullptr, l + pos, r + pos, run);
      }
      tick_left -= run;
      pos += run;
    }
    float* out[2] = {synth_out[0].data(), synth_out[1].data()};
    dspark::AudioBufferView<float> out_view(out, 2, n);
    os.downsample(out_view);

    const float character = std::clamp(Now().p.character, 0.0f, 1.0f);
    const float blend_target = std::clamp(Now().p.blend, 0.0f, 1.0f);
    if (blend_now < 0.0f) blend_now = blend_target;
    for (int i = 0; i < n; ++i) {
      for (int c = 0; c < 2; ++c) {
        // AC-coupled: FM puts a partial at 0 Hz wherever the ratios meet.
        dc[c] += dc_coeff * (out[c][i] - dc[c]);
        out[c][i] -= dc[c];
        if (character > 0.0f) out[c][i] = Converter(out[c][i], character);
      }
      dry_delay[dry_pos] = input[i];
      dry_pos = (dry_pos + 1) % dry_delay.size();  // now the oldest, `latency` frames ago
      const auto ease = [&](float& now, float target) {
        now += expression_coeff * (target - now);
        if (std::fabs(target - now) < 1e-5f) now = target;
      };
      ease(blend_now, blend_target);
      ease(level_now, level);
      ease(expression_now, expression);
      const float dry = (1.0f - blend_now) * dry_delay[dry_pos];
      left[i] = (blend_now * out[0][i] + dry) * level_now * expression_now;
      right[i] = (blend_now * out[1][i] + dry) * level_now * expression_now;
    }
  }
};

FmSynth::FmSynth() : impl_(std::make_unique<Impl>()) {}
FmSynth::~FmSynth() = default;

void FmSynth::Reset(double sample_rate) {
  Impl& m = *impl_;
  const double fs = sample_rate > 0.0 ? sample_rate : 48000.0;
  m.fs_hi = fs * kFactor;
  m.tick_period = std::clamp(static_cast<int>(std::lround(m.fs_hi / kControlHz)), 1, kMaxTick);
  m.control_hz = m.fs_hi / m.tick_period;
  m.tick_left = 0;
  m.expression_coeff = Coeff(0.005, fs);
  m.level_coeff = Coeff(0.01, m.control_hz);
  m.dc_coeff = static_cast<float>(1.0 - std::exp(-2.0 * 3.14159265358979 * 5.0 / fs));
  m.in_coeff = static_cast<float>(1.0 - std::exp(-2.0 * 3.14159265358979 * std::min(kInputCutoffHz, 0.4 * fs) / fs));
  m.dc[0] = m.dc[1] = m.in_lp[0] = m.in_lp[1] = m.in_last = 0.0f;

  dspark::AudioSpec spec;
  spec.sampleRate = fs;
  spec.maxBlockSize = kChunk;
  spec.numChannels = 2;
  m.os.prepare(spec);
  m.latency = (m.os.getDecimationDelay() + 1) / kFactor;
  m.dry_delay.assign(static_cast<size_t>(m.latency) + 1, 0.0f);
  m.dry_pos = 0;
  for (auto& out : m.synth_out) out.assign(kChunk, 0.0f);

  m.voices.fill(Voice{});
  m.ghosts.fill(Voice{});
  m.clock = 0;
  m.next_pan = 0;
  m.last_pitch = -1.0f;
  m.down.fill(false);
  m.pedalled.fill(false);
  m.pedal = false;
  m.bend = m.wheel = 0.0f;
  m.expression = m.expression_now = 1.0f;
  m.event_count = 0;
  m.lfo_phase = m.lfo_held = 0.0f;
  for (auto& meter : m.meters) meter.store(0.0f, std::memory_order_relaxed);
  for (Patch& patch : m.patches) {
    m.Derive(patch);
    m.Ease(patch, 1.0f);
  }
  m.level_now = m.level;
  m.blend_now = m.input_now = -1.0f;
}

void FmSynth::SetPatch(const FmFields& fields, const FmSynthParams& params, bool replace) {
  Impl& m = *impl_;
  const bool restack = fields[kFmUnison] != m.Now()[kFmUnison];
  if (replace || restack) {
    for (Voice& v : m.voices) Impl::Cut(v, kReplaceSeconds, m.fs_hi);
    m.down.fill(false);
    m.pedalled.fill(false);
    m.current = (m.current + 1) % static_cast<int>(m.patches.size());
    // Two replacements ago: all but gone. Finish it within the tick.
    const Patch* reused = &m.Now();
    for (auto* group : {m.voices.data(), m.ghosts.data()}) {
      const int count = group == m.voices.data() ? kVoices : kGhosts;
      for (int i = 0; i < count; ++i) {
        if (group[i].patch == reused) Impl::Cut(group[i], 1.0 / m.control_hz, m.fs_hi);
      }
    }
  }
  Patch& patch = m.patches[static_cast<size_t>(m.current)];
  for (int i = 0; i < kFmFieldCount; ++i) {
    const FmFieldRange range = FmRange(i);
    patch.f[static_cast<size_t>(i)] = std::clamp(fields[static_cast<size_t>(i)], range.min, range.max);
  }
  patch.p = params;
  m.Derive(patch);
  if (replace || restack) m.Ease(patch, 1.0f);
}

void FmSynth::SetSolo(int op) { impl_->solo = op; }

void FmSynth::SetTempo(double bpm) {
  if (std::isfinite(bpm) && bpm > 0.0) impl_->bpm = std::clamp(bpm, 10.0, 1000.0);
}

void FmSynth::NoteOn(int offset, int note, float velocity) {
  if (note < 0 || note > 127) return;
  if (velocity <= 0.0f) return NoteOff(offset, note);
  impl_->Queue({offset, Event::kOn, note, 0.0f, std::min(velocity, 1.0f)});
}
void FmSynth::NoteOff(int offset, int note) {
  if (note >= 0 && note <= 127) impl_->Queue({offset, Event::kOff, note});
}
void FmSynth::AllNotesOff(int offset) { impl_->Queue({offset, Event::kAllOff}); }
void FmSynth::PitchBend(int offset, float value) { impl_->Queue({offset, Event::kBend, 0, value}); }
void FmSynth::ModWheel(int offset, float value) { impl_->Queue({offset, Event::kMod, 0, value}); }
void FmSynth::Expression(int offset, float value) { impl_->Queue({offset, Event::kExpression, 0, value}); }
void FmSynth::Sustain(int offset, bool down) { impl_->Queue({offset, Event::kSustain, 0, down ? 1.0f : 0.0f}); }
void FmSynth::TrackedOn(int offset, float semitones, float velocity) {
  if (std::isfinite(semitones)) {
    impl_->Queue({offset, Event::kTrackOn, 0, semitones, std::clamp(velocity, 0.0f, 1.0f)});
  }
}
void FmSynth::TrackedPitch(int offset, float semitones) {
  if (std::isfinite(semitones)) impl_->Queue({offset, Event::kTrackPitch, 0, semitones});
}
void FmSynth::TrackedOff(int offset) { impl_->Queue({offset, Event::kTrackOff}); }
int FmSynth::DroppedEvents() const { return impl_->dropped; }

void FmSynth::Process(const float* input, float* left, float* right, int num_frames) {
  Impl& m = *impl_;
  dspark::DenormalGuard guard;
  int ev = 0;
  const auto at = [&](int i) { return m.events[static_cast<size_t>(i)].offset; };
  for (int pos = 0; pos < num_frames;) {
    while (ev < m.event_count && at(ev) <= pos) m.Apply(m.events[static_cast<size_t>(ev++)]);
    int end = std::min(num_frames, pos + kChunk);
    if (ev < m.event_count) end = std::min(end, at(ev));
    m.Render(input + pos, left + pos, right + pos, end - pos);
    pos = end;
  }
  int kept = 0;
  for (; ev < m.event_count; ++ev) {
    Event later = m.events[static_cast<size_t>(ev)];
    later.offset -= num_frames;
    m.events[static_cast<size_t>(kept++)] = later;
  }
  m.event_count = kept;
}

int FmSynth::LatencySamples() const { return impl_->latency; }
int FmSynth::ActiveVoices() const {
  return static_cast<int>(std::count_if(impl_->voices.begin(), impl_->voices.end(), [](const Voice& v) { return v.sounding; }));
}
int FmSynth::GatedVoices() const {
  return static_cast<int>(std::count_if(impl_->voices.begin(), impl_->voices.end(), [](const Voice& v) { return v.gate; }));
}
float FmSynth::OperatorLevel(int op) const {
  return op < 0 || op >= kFmOperators ? 0.0f : impl_->meters[static_cast<size_t>(op)].load(std::memory_order_relaxed);
}

}  // namespace openaxe::dsp
