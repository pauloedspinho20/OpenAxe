// AudioDSPTools' resampler pulls in WDL's wdltypes.h, which includes
// <windows.h> on Windows; without NOMINMAX its min/max macros break every
// std::max( in the resampler headers (MSVC C2589). Must precede all includes.
#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#endif

#include "openaxe/dsp/nam_amp.h"

#include <array>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iterator>

// NAMCore's own bundled nlohmann (Dependencies/nlohmann, a PRIVATE include dir
// on this target) - matching how NAM/dsp.h itself includes it, so there is only
// ever one nlohmann in the translation unit.
#include "json.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <mutex>
#include <optional>
#include <string_view>

#include "internal/k_weighting.h"
#include "internal/model_oversampler.h"

#include "NAM/container.h"
#include "NAM/dsp.h"
#include "NAM/get_dsp.h"
#include "NAM/model_config.h"
#include "NAM/slimmable.h"

// AudioDSPTools' resampling headers read `iplug::PI` and `DEFAULT_BLOCK_SIZE`,
// which they expect their includer to supply (the code came out of iPlug2,
// where IPlugConstants.h does). Namespace-scope constexprs have internal
// linkage, so these can't collide with iPlug2's own definitions when
// packages/vst3 links both. The block size is only a default argument we
// never use - NamAmp::Reset always passes the real one.
namespace iplug {
constexpr double PI = 3.14159265358979323846;
}  // namespace iplug
namespace dsp {
constexpr int DEFAULT_BLOCK_SIZE = 512;
}  // namespace dsp
#include "dsp/ResamplingContainer/ResamplingContainer.h"

namespace openaxe::dsp {

namespace {

// Rates closer than this are the same rate - no converter.
constexpr double kSameRateTolerance = 0.5;

// LanczosResampler fills its shared kernel tables in its first constructor
// call with no synchronisation, and two engines (two plugin instances, or the
// engine's own load thread vs. a host-driven Reset) can construct one at once.
// Every construction happens under this lock; Reset is off the audio thread,
// so the lock never reaches Process.
std::mutex& ResamplerConstructionMutex() {
  static std::mutex mutex;
  return mutex;
}

// Tells how loud a model plays (see NamAmp::LevelDb). The clip was chosen by trying
// pieces of four guitar recordings on nine captures of real amps: 0.2 s of this one tells
// how loud each plays all four to 1.4 dB (standard deviation), and longer ones no better.
class LevelMeter {
 public:
  // Plays the next `frames`. True once done. Allocates.
  bool Step(nam::DSP& model, int frames) {
    frames = std::min(frames, static_cast<int>(kClip.size()) - at_);
    in_.resize(static_cast<size_t>(frames));
    for (int i = 0; i < frames; ++i) in_[static_cast<size_t>(i)] = Sample(at_ + i);
    out_.resize(static_cast<size_t>(frames) * static_cast<size_t>(std::max(1, model.NumOutputChannels())));
    float* in_ptrs[1] = {in_.data()};
    float* out_ptrs[1] = {out_.data()};
    model.process(in_ptrs, out_ptrs, frames);
    played_.insert(played_.end(), out_.begin(), out_.begin() + frames);
    at_ += frames;
    return at_ == static_cast<int>(kClip.size());
  }

  std::optional<float> LevelDb() const {
    const float played = Loudness(played_);
    if (!std::isfinite(played) || played < kSilentDb) return std::nullopt;
    std::vector<float> clip(kClip.size());
    for (size_t i = 0; i < clip.size(); ++i) clip[i] = Sample(static_cast<int>(i));
    return played - Loudness(clip);
  }

 private:
  static constexpr float kSilentDb = -100.0f;
  static constexpr auto kClip = std::to_array<int16_t>({
#include "internal/level_clip.inc"
  });
  static float Sample(int i) { return static_cast<float>(kClip[static_cast<size_t>(i)]) / 32768.0f; }
  static float Loudness(const std::vector<float>& x) {
    return ComputeKWeightedLoudness(x.data(), static_cast<int32_t>(x.size()), kNamAssumedSampleRate);
  }

  int at_ = 0;
  std::vector<float> in_, out_, played_;
};
constexpr int kLevelFramesPerStep = 128;
constexpr size_t kMaxNamFileBytes = 32u * 1024u * 1024u;
constexpr int kMaxNamJsonDepth = 128;
constexpr double kMinNamSampleRate = 8000.0;
constexpr double kMaxNamSampleRate = 768000.0;

bool IsMonoModel(const nam::DSP& model) {
  return model.NumInputChannels() == 1 && model.NumOutputChannels() == 1;
}

bool IsValidModelSampleRate(double rate) {
  // <= 0 means "unspecified" (falls back to kNamAssumedSampleRate); any positive
  // rate must be finite and within a sane audio range so model_max_block never
  // overflows int.
  if (!std::isfinite(rate)) return false;
  if (rate <= 0.0) return true;
  return rate >= kMinNamSampleRate && rate <= kMaxNamSampleRate;
}

bool HasValidJsonDepth(std::string_view text, int max_depth = kMaxNamJsonDepth) {
  int depth = 0;
  bool in_string = false;
  for (size_t i = 0; i < text.size(); ++i) {
    const char c = text[i];
    if (in_string) {
      if (c == '\\') {
        ++i;
      } else if (c == '"') {
        in_string = false;
      }
      continue;
    }
    if (c == '"') {
      in_string = true;
    } else if (c == '{' || c == '[') {
      if (++depth > max_depth) return false;
    } else if (c == '}' || c == ']') {
      if (--depth < 0) return false;
    }
  }
  return true;
}

double RateOf(nam::DSP& model) {
  const double rate = model.GetExpectedSampleRate();
  return (std::isfinite(rate) && rate >= kMinNamSampleRate && rate <= kMaxNamSampleRate)
             ? rate
             : kNamAssumedSampleRate;
}

int OversamplingLatency(double model_rate, double engine_rate) {
  return static_cast<int>(std::lround(ModelOversampler::kLatency * engine_rate / model_rate));
}

}  // namespace

// Mono, filter half-width 12 - the NAM plugin's own choice (A=12): about a
// millisecond of combined latency at 44.1 kHz, with a stop band well clear of
// the audible range. Each direction keeps a fixed 2x128k-sample float ring
// (1 MB each), allocated only while a converter is actually needed.
struct NamResampler {
  explicit NamResampler(double model_rate) : container(model_rate) {}
  ::dsp::ResamplingContainer<float, 1, 12> container;
};

NamAmp::NamAmp() = default;
NamAmp::~NamAmp() = default;

// Load a .nam capture and cache everything the rest of the system needs to
// know about it. Returns an error code instead of throwing, since this crosses
// the extern "C" ABI; std::nullopt means success.
//
// Reads the file's text itself and delegates to LoadModelFromJson rather than
// handing NAMCore the path: both entry points then share one parse path (so
// they can never disagree about what a file contains) and one source
// retention (#120 - serialization needs the original JSON either way).
//
// NAMCore picks the architecture parser (WaveNet / LSTM / ConvNet / Linear)
// itself from the file's contents - which is exactly why openaxe_core must be
// linked whole-archive: those parsers self-register through static
// initializers, and a plain static link drops them, making every load fail.
//
// Not real-time safe (file IO, allocation, and it replaces the live DSP object).
// The caller suspends audio around it - see the engine's LoadNamModel.
std::optional<NamLoadError> NamAmp::LoadModel(const std::string& nam_file_path) {
  std::error_code ec;
  if (!std::filesystem::is_regular_file(nam_file_path, ec) || ec) {
    return NamLoadError::kFileNotFound;
  }
  const auto file_size = std::filesystem::file_size(nam_file_path, ec);
  if (ec) return NamLoadError::kFileNotFound;
  if (file_size == 0 || file_size > kMaxNamFileBytes) return NamLoadError::kInvalidFormat;

  std::ifstream ifs(nam_file_path, std::ios::binary);
  if (!ifs.good()) return NamLoadError::kFileNotFound;
  std::string json_text;
  json_text.resize(static_cast<size_t>(file_size));
  ifs.read(json_text.data(), static_cast<std::streamsize>(file_size));
  const auto bytes_read = ifs.gcount();
  if (bytes_read <= 0) return NamLoadError::kInvalidFormat;
  json_text.resize(static_cast<size_t>(bytes_read));
  // Reject if more bytes remain past the cap (e.g. file grew during read).
  char extra = 0;
  if (json_text.size() == kMaxNamFileBytes && ifs.read(&extra, 1)) {
    return NamLoadError::kInvalidFormat;
  }

  return LoadModelFromJson(json_text);
}

// Load from the .nam file's JSON content instead of a path - see the header for
// why every front end other than the desktop app needs this form. NAMCore can
// parse a nlohmann::json document directly, so nothing is staged to disk.
// Not real-time safe (parses and allocates), same as LoadModel.
std::optional<NamLoadError> NamAmp::LoadModelFromJson(const std::string& json_text) {
  if (json_text.size() > kMaxNamFileBytes || !HasValidJsonDepth(json_text)) {
    return NamLoadError::kInvalidFormat;
  }
  nlohmann::json parsed;
  try {
    parsed = nlohmann::json::parse(json_text);
  } catch (const std::exception&) {
    return NamLoadError::kInvalidFormat;
  }

  // NAMCore validates a .nam document only on its file-path entry point
  // (nam::validate_nam_file); get_dsp(const nlohmann::json&) trusts what it is
  // handed and indexes required keys directly, so an arbitrary document trips an
  // assertion inside nlohmann instead of throwing. Apply the same minimum checks
  // here first - deliberately mirroring nam_file.cpp's own required_keys list.
  if (!parsed.is_object()) return NamLoadError::kInvalidFormat;
  for (const char* key : {"version", "architecture", "config", "weights"}) {
    if (parsed.find(key) == parsed.end()) return NamLoadError::kInvalidFormat;
  }

  std::unique_ptr<nam::DSP> loaded;
  nam::dspData config;
  std::optional<float> level_db;
  std::unique_ptr<nam::DSP> twin;
  try {
    loaded = nam::get_dsp(parsed, config);
    if (!loaded || !IsMonoModel(*loaded) || !IsValidModelSampleRate(loaded->GetExpectedSampleRate())) {
      return NamLoadError::kInvalidFormat;
    }
    if (oversampling_ && !loaded->SupportsArbitrarySampleRate()) {
      twin = nam::get_dsp(parsed);
      if (twin && !IsMonoModel(*twin)) return NamLoadError::kInvalidFormat;
    }
    const auto copy = nam::get_dsp(parsed);
    if (!copy || !IsMonoModel(*copy)) return NamLoadError::kInvalidFormat;
    copy->Reset(RateOf(*copy), kLevelFramesPerStep);
    LevelMeter meter;
    while (!meter.Step(*copy, kLevelFramesPerStep)) {
    }
    level_db = meter.LevelDb();
  } catch (const std::exception&) {
    // Well-formed JSON that isn't a NAM model, or whose architecture has no
    // registered parser (see the whole-archive note on LoadModel).
    return NamLoadError::kInvalidFormat;
  }
  if (!loaded) return NamLoadError::kInvalidFormat;

  AdoptModel(std::move(loaded), config);
  twin_ = std::move(twin);
  level_db_ = level_db;
  // Retain only once the model is genuinely adopted - a failed load must not
  // leave a stale source behind for serialization to embed (#120).
  source_json_ = json_text;
  return std::nullopt;
}

// Take ownership of a freshly-parsed model and snapshot the metadata the rest
// of the system reads. Shared by both load entry points so they can never
// disagree about what a loaded model reports.
void NamAmp::AdoptModel(std::unique_ptr<nam::DSP> loaded, const nam::dspData& config) {
  dsp_ = std::move(loaded);
  twin_.reset();
  oversampler_.reset();
  // A converter sized for the previous capture's rate is wrong for this one;
  // the caller's Reset() (required after every load) builds the right one.
  resampler_.reset();
  processing_sample_rate_ = 0.0;
  slim_size_ = 1.0;
  level_db_.reset();

  // Snapshot the model's own metadata. `input_level`/`output_level` are the
  // capture's dBu calibration figures, not user gain: the engine seeds its amp
  // params from them, and a UI's Input/Output knobs go to the block trims
  // instead (see openaxe_set_block_input_trim).
  info_ = NamModelInfo{};
  info_.version = config.version;
  info_.sample_rate = dsp_->GetExpectedSampleRate();
  info_.has_loudness = dsp_->HasLoudness();
  if (info_.has_loudness) info_.loudness_db = dsp_->GetLoudness();
  info_.has_input_level = dsp_->HasInputLevel();
  if (info_.has_input_level) info_.input_level_dbu = dsp_->GetInputLevel();
  info_.has_output_level = dsp_->HasOutputLevel();
  if (info_.has_output_level) info_.output_level_dbu = dsp_->GetOutputLevel();

  // Slimmable captures can trade fidelity for CPU at a set of discrete sizes;
  // report the breakpoints so a UI can offer them (see SetSlimSize).
  if (auto* slimmable = dynamic_cast<nam::SlimmableModel*>(dsp_.get())) {
    info_.is_slimmable = true;
    info_.slim_size_breakpoints = slimmable->GetSlimmableSizeBreakpoints();
  }
}

// Drop the model and forget its metadata and retained source; the block then
// passes audio through unchanged. Frees - not real-time safe.
void NamAmp::UnloadModel() {
  dsp_.reset();
  twin_.reset();
  oversampler_.reset();
  resampler_.reset();
  processing_sample_rate_ = 0.0;
  info_ = NamModelInfo{};
  slim_size_ = 1.0;
  level_db_.reset();
  source_json_.clear();
}

void NamAmp::SetOversampling(bool on) {
  if (oversampling_ == on) return;
  oversampling_ = on;
  twin_.reset();
  oversampler_.reset();
  if (!on || !dsp_ || dsp_->SupportsArbitrarySampleRate()) return;
  // It loaded once, so it does again.
  twin_ = nam::get_dsp(nlohmann::json::parse(source_json_));
  if (info_.is_slimmable) SetSlimSize(slim_size_);
}

// Whether a capture is currently loaded (a block with none is a passthrough).
bool NamAmp::HasModel() const { return dsp_ != nullptr; }

// Prepare the loaded model for a sample rate and maximum block size.
// NAMCore's Reset() does NOT resample: a WaveNet/LSTM/ConvNet capture fed
// 44.1 kHz audio still treats each sample as 1/48000 s, which shifts its whole
// frequency response (by ~8% here, ~2x at 96 kHz). Linear models are the one
// kind that adapt themselves (SupportsArbitrarySampleRate), so those get the
// engine rate directly; everything else runs at its own rate behind a
// converter. Allocates; not real-time safe. No-op without a model.
void NamAmp::Reset(double sample_rate, int max_buffer_size) { Prepare(sample_rate, max_buffer_size, true); }

void NamAmp::Prepare(double sample_rate, int max_buffer_size, bool settle) {
  resampler_.reset();
  oversampler_.reset();
  processing_sample_rate_ = 0.0;
  if (!dsp_) return;
  dsp_->SetPrewarmOnReset(settle);
  if (twin_) twin_->SetPrewarmOnReset(settle);
  engine_sample_rate_ = sample_rate;

  const double model_rate =
      info_.sample_rate > 0.0 ? info_.sample_rate : kNamAssumedSampleRate;
  const bool needs_converter = sample_rate > 0.0 && max_buffer_size > 0 &&
                               std::abs(model_rate - sample_rate) >= kSameRateTolerance &&
                               !dsp_->SupportsArbitrarySampleRate();
  if (!needs_converter) {
    dsp_->Reset(sample_rate, max_buffer_size);
    processing_sample_rate_ = sample_rate;
    model_max_block_ = max_buffer_size;
    PrepareTwin();
    return;
  }

  auto resampler = std::make_unique<NamResampler>(model_rate);
  {
    std::lock_guard<std::mutex> lock(ResamplerConstructionMutex());
    resampler->container.Reset(sample_rate, max_buffer_size);
  }
  // The converter hands the model at most ceil(block * model/engine) samples
  // per call (ResamplingContainer::MaxEncapsulatedBlockSize); +1 for rounding.
  const int model_max_block =
      static_cast<int>(std::ceil(static_cast<double>(max_buffer_size) * model_rate / sample_rate)) +
      1;
  dsp_->Reset(model_rate, model_max_block);
  resampler_ = std::move(resampler);
  processing_sample_rate_ = model_rate;
  model_max_block_ = model_max_block;
  PrepareTwin();
}

void NamAmp::PrepareTwin() {
  if (!twin_) return;
  twin_->Reset(processing_sample_rate_, model_max_block_);
  oversampler_ = std::make_unique<ModelOversampler>(model_max_block_);
}

int NamAmp::UsualLatency(double sample_rate, int max_buffer_size, bool oversampling) {
  if (!(sample_rate > 0.0) || max_buffer_size <= 0) return 0;
  const int oversampler = oversampling ? OversamplingLatency(kNamAssumedSampleRate, sample_rate) : 0;
  if (std::abs(kNamAssumedSampleRate - sample_rate) < kSameRateTolerance) return oversampler;
  const auto resampler = std::make_unique<NamResampler>(kNamAssumedSampleRate);
  std::lock_guard<std::mutex> lock(ResamplerConstructionMutex());
  resampler->container.Reset(sample_rate, max_buffer_size);
  return resampler->container.GetLatency() + oversampler;
}

int NamAmp::ResamplingLatency() const {
  const int converter = resampler_ ? resampler_->container.GetLatency() : 0;
  if (!oversampler_) return converter;
  return converter + (resampler_ ? OversamplingLatency(processing_sample_rate_, engine_sample_rate_)
                                 : ModelOversampler::kLatency);
}

// Run `num_frames` of mono audio through the model in place of the input.
// Mono because a NAM capture models one amp channel; the engine's stereo path
// runs the same model over both channels. Real-time safe, and a no-op (leaving
// `output` untouched) when no model is loaded - the engine treats that as
// passthrough. num_frames must not exceed the size passed to Reset.
void NamAmp::Process(const float* input, float* output, int num_frames) {
  if (!dsp_) return;
  // NAMCore's process() takes channel-indexed pointers even for mono, and
  // doesn't const-qualify the input pointee.
  float* in_ptrs[1] = {const_cast<float*>(input)};
  float* out_ptrs[1] = {output};
  if (resampler_) {
    // Up/down-convert around the model. The callback captures one pointer, so
    // the container's std::function holds it inline (no allocation), and the
    // container's buffers were all sized in Reset().
    resampler_->container.ProcessBlock(
        in_ptrs, out_ptrs, num_frames,
        [this](float** in, float** out, int n) { Play(in[0], out[0], n); });
    return;
  }
  Play(in_ptrs[0], output, num_frames);
}

// At the model's own rate.
void NamAmp::Play(float* input, float* output, int num_frames) {
  const auto run = [](nam::DSP& model) {
    return [&model](float* in, float* out, int n) { model.process(&in, &out, n); };
  };
  if (oversampler_) {
    oversampler_->Process(input, output, num_frames, run(*dsp_), run(*twin_));
  } else {
    run(*dsp_)(input, output, num_frames);
  }
}

// Pick a slimmed variant of a slimmable capture (see
// info_.slim_size_breakpoints). Rebuilds internal state, so it is NOT
// real-time safe - the engine applies it outside Process(), and it is a no-op
// for models that aren't slimmable.
void NamAmp::SetSlimSize(double value) {
  if (!dsp_ || !info_.is_slimmable) return;
  if (auto* slimmable = dynamic_cast<nam::SlimmableModel*>(dsp_.get())) {
    slimmable->SetSlimmableSize(value);
    slim_size_ = value;
  }
  if (auto* slimmable = dynamic_cast<nam::SlimmableModel*>(twin_.get())) slimmable->SetSlimmableSize(value);
}

// Override the capture's input calibration, in dBu. Note NAMCore flips its own
// "has input level" flag as a side effect, which is why the engine only forwards
// this when the value is genuinely the model's or was explicitly set - see
// ChannelSettings::input_level_active. This is calibration, not a volume knob.
void NamAmp::SetInputLevel(double dbu) {
  if (!dsp_) return;
  dsp_->SetInputLevel(dbu);
  info_.has_input_level = true;
  info_.input_level_dbu = dbu;
}

// Override the capture's output calibration, in dBu. Same caveat as
// SetInputLevel: calibration, not a level control.
void NamAmp::SetOutputLevel(double dbu) {
  if (!dsp_) return;
  dsp_->SetOutputLevel(dbu);
  info_.has_output_level = true;
  info_.output_level_dbu = dbu;
}

// ── Loading in steps (issue #730) ───────────────────────────────────────
//
// Nearly all of a .nam file is its "weights", and most of the time goes into reading
// those numbers and into running silence through the model until it settles. Both are
// cut up here. The numbers are parsed a few at a time and left out of the text, which
// then parses at once. They go to NAMCore as floats: as JSON it would copy them over
// and over. A container's models are built one at a time.

namespace {
constexpr size_t kNumbersPerStep = 512;
constexpr size_t kCharsPerStep = 1 << 16;
constexpr int kSettleFramesPerStep = 128;
constexpr int kMinTimedFrames = 2048;  // to tell the cost of a model that settles sooner
constexpr std::string_view kWeightsMark = "@openaxe-weights:";

bool IsSpace(char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r'; }
}  // namespace

struct NamModelLoader::State {
  enum class Stage { kText, kParse, kBuildCopy, kSettleCopy, kMeasure, kBuildTwin, kBuild, kPrepare, kSettle, kSettleTwin, kDone, kFailed };

  NamAmp& into;
  std::string text;
  double sample_rate;
  int max_buffer_size;
  double slim_size;

  Stage stage = Stage::kText;
  size_t at = 0;              // how far `text` has been read
  std::string outline;        // it, with a mark for each list of weights
  size_t token = 0;           // where in `outline` the latest string starts
  bool in_string = false;
  bool after_weights_key = false;
  bool in_weights = false;
  std::vector<std::vector<float>> weights;

  nlohmann::json document;
  std::vector<nam::container::Submodel> parts;  // of a container, as far as built

  std::vector<float> silence, out;
  int frames_left = 0, frames_run = 0;
  std::unique_ptr<nam::DSP> copy;  // the one to measure
  std::unique_ptr<nam::DSP> twin;  // see NamAmp::twin_
  LevelMeter meter;
  std::optional<float> level_db;
  double seconds = 0.0;

  // Some other "weights", in the file's notes, may list anything.
  bool NumbersAhead() const {
    size_t next = at;
    while (next < text.size() && IsSpace(text[next])) ++next;
    return next < text.size() && (text[next] == ']' || text[next] == '-' || (text[next] >= '0' && text[next] <= '9'));
  }

  // Reads on until enough is done. False for a list that is not plain numbers.
  bool ReadText() {
    const size_t stop = std::min(text.size(), at + kCharsPerStep);
    while (at < stop) {
      if (in_weights) return ReadNumbers();
      const char c = text[at++];
      if (in_string) {
        outline += c;
        if (c == '\\' && at < text.size()) {
          outline += text[at++];
        } else if (c == '"') {
          in_string = false;
          after_weights_key = std::string_view(outline).substr(token) == "\"weights\"";
        }
        continue;
      }
      if (c == '[' && after_weights_key && NumbersAhead()) {
        after_weights_key = false;
        in_weights = true;
        outline += '"';
        outline += kWeightsMark;
        outline += std::to_string(weights.size()) + '"';
        weights.emplace_back();
        return true;
      }
      if (c == '"') {
        in_string = true;
        token = outline.size();
      }
      if (c != ':' && !IsSpace(c)) after_weights_key = false;
      outline += c;
    }
    return true;
  }

  bool ReadNumbers() {
    size_t end = at;
    size_t count = 0;
    for (; end < text.size() && text[end] != ']'; ++end) {
      const char c = text[end];
      if (c == ',' && ++count == kNumbersPerStep) break;
      if (c != ',' && !IsSpace(c) && !(c >= '0' && c <= '9') && c != '-' && c != '+' && c != '.' && c != 'e' &&
          c != 'E') {
        return false;
      }
    }
    if (end >= text.size()) return false;
    auto& list = weights.back();
    std::string part = "[" + text.substr(at, end - at) + "]";
    // Only the very first part may be empty: "[]", but not "[1,]".
    if (part.find_first_not_of(" \t\n\r", 1) == part.size() - 1 && (!list.empty() || text[end] == ',')) return false;
    nlohmann::json numbers = nlohmann::json::parse(part, nullptr, false);
    if (!numbers.is_array()) return false;
    for (const auto& number : numbers) list.push_back(number.get<float>());
    in_weights = text[end] != ']';
    // A comma that ends the list, "[1,2,]", leaves an empty last part: refused above.
    at = end + 1;
    if (in_weights && at >= text.size()) return false;
    return true;
  }

  // The list a mark stands for, or null.
  std::vector<float>* Marked(const nlohmann::json& value) {
    if (!value.is_string()) return nullptr;
    const auto& mark = value.get_ref<const std::string&>();
    if (mark.rfind(kWeightsMark, 0) != 0) return nullptr;
    const size_t index = std::strtoul(mark.c_str() + kWeightsMark.size(), nullptr, 10);
    return index < weights.size() ? &weights[index] : nullptr;
  }

  // For models inside a model's own config, which only NAMCore knows how to read.
  void PutBack(nlohmann::json& value, int depth = 0) {
    if (depth > kMaxNamJsonDepth) throw std::runtime_error("json nesting too deep");
    if (const auto* list = Marked(value)) {
      value = *list;
    } else if (value.is_structured()) {
      for (auto& child : value) PutBack(child, depth + 1);
    }
  }

  bool building_copy() const { return stage != Stage::kBuild; }

  // Its fields, as nam::get_dsp would read them, but for a container's models.
  bool Read(nlohmann::json& model, nam::dspData& data) {
    if (!model.is_object()) return false;
    for (const char* key : {"version", "architecture", "config", "weights"}) {
      if (model.find(key) == model.end()) return false;
    }
    data.version = model["version"].get<std::string>();
    data.architecture = model["architecture"].get<std::string>();
    data.metadata = model.value("metadata", nlohmann::json());
    data.expected_sample_rate = nam::get_sample_rate_from_nam_file(model);
    auto* const list = Marked(model["weights"]);
    if (!list) return false;
    if (building_copy()) {
      data.weights = *list;
    } else {
      data.weights = std::move(*list);
    }
    return true;
  }

  std::unique_ptr<nam::DSP> BuildOne(nlohmann::json& model) {
    nam::dspData data;
    if (!Read(model, data)) return nullptr;
    if (building_copy()) {
      data.config = model["config"];
    } else {
      data.config = std::move(model["config"]);
    }
    PutBack(data.config);
    return nam::get_dsp(data, nam::DspLoadOptions{.prewarm = false});
  }

  // A container of the models already built.
  struct Built : nam::ModelConfig {
    std::vector<nam::container::Submodel> parts;
    std::unique_ptr<nam::DSP> create(std::vector<float>, double sample_rate) override {
      return std::make_unique<nam::container::ContainerModel>(std::move(parts), sample_rate);
    }
  };

  // One model. True once the whole is built and adopted, or is `copy`.
  bool Build() {
    if (!document.is_object()) throw std::runtime_error("not a model");
    std::unique_ptr<nam::DSP> loaded;
    nam::dspData data;
    if (document.value("architecture", nlohmann::json()) == "SlimmableContainer") {
      auto& models = document.at("config").at("submodels");
      if (!models.is_array() || models.empty()) throw std::runtime_error("an empty container");
      if (parts.size() < models.size()) {
        auto& entry = models[parts.size()];
        auto part = BuildOne(entry.at("model"));
        if (!part || !IsMonoModel(*part) || !IsValidModelSampleRate(part->GetExpectedSampleRate())) {
          throw std::runtime_error("not a model");
        }
        parts.push_back({entry.at("max_value").get<double>(), std::move(part)});
        return false;
      }
      if (!Read(document, data)) throw std::runtime_error("not a model");
      nam::verify_config_version(data.version);
      const auto level = [&](const char* key) -> std::optional<double> {
        if (!data.metadata.is_object() || !data.metadata.contains(key) || data.metadata[key].is_null()) return {};
        return data.metadata[key].get<double>();
      };
      nam::ModelMetadata metadata;
      metadata.version = data.version;
      metadata.sample_rate = data.expected_sample_rate;
      metadata.loudness = level("loudness");
      metadata.input_level = level("input_level_dbu");
      metadata.output_level = level("output_level_dbu");
      auto built = std::make_unique<Built>();
      built->parts = std::move(parts);
      parts.clear();
      loaded = nam::create_dsp(std::move(built), {}, metadata);
    } else {
      data.version = document.value("version", "");
      loaded = BuildOne(document);
    }
    if (!loaded || !IsMonoModel(*loaded) || !IsValidModelSampleRate(loaded->GetExpectedSampleRate())) {
      throw std::runtime_error("not a model");
    }
    if (stage == Stage::kBuildTwin) {
      twin = std::move(loaded);
      return true;
    }
    if (building_copy()) {
      copy = std::move(loaded);
      copy->SetPrewarmOnReset(false);
      copy->Reset(RateOf(*copy), kLevelFramesPerStep);
      UseBuffer(*copy, kLevelFramesPerStep);
      frames_left = copy->GetPrewarmSamples();
      return true;
    }
    into.AdoptModel(std::move(loaded), data);
    document = nullptr;
    return true;
  }

  void PrepareModel() {
    into.twin_ = std::move(twin);
    if (into.twin_) into.twin_->SetPrewarmOnReset(false);
    if (slim_size >= 0.0 && into.info_.is_slimmable) {
      into.dsp_->SetPrewarmOnReset(false);
      into.SetSlimSize(slim_size);
    }
    into.Prepare(sample_rate, max_buffer_size, false);
    // Not max_buffer_size: a model behind a converter is prepared for its own rate's
    // blocks, which are shorter when the engine runs faster.
    UseBuffer(*into.dsp_, std::max(1, std::min(into.model_max_block_, kSettleFramesPerStep)));
    frames_left = std::max(into.dsp_->GetPrewarmSamples(), kMinTimedFrames);
  }

  void Finish() {
    into.level_db_ = level_db;
    into.source_json_ = std::move(text);
    stage = Stage::kDone;
  }

  void UseBuffer(nam::DSP& model, int frames) {
    silence.assign(static_cast<size_t>(frames), 0.0f);
    out.assign(silence.size() * static_cast<size_t>(std::max(1, model.NumOutputChannels())), 0.0f);
  }

  void Settle(nam::DSP& model) {
    const auto start = std::chrono::steady_clock::now();
    const int buffer = static_cast<int>(silence.size());
    for (int done = 0; done < kSettleFramesPerStep && frames_left > 0; done += buffer) {
      float* in_ptrs[1] = {silence.data()};
      float* out_ptrs[1] = {out.data()};
      model.process(in_ptrs, out_ptrs, buffer);
      frames_left -= buffer;
      frames_run += buffer;
    }
    seconds += std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
  }
};

NamModelLoader::NamModelLoader(NamAmp& into, std::string json_text, double sample_rate, int max_buffer_size,
                               double slim_size)
    : state_(new State{into, std::move(json_text), sample_rate, max_buffer_size, slim_size}) {}
NamModelLoader::~NamModelLoader() = default;

NamModelLoader::Status NamModelLoader::Step() {
  using Stage = State::Stage;
  State& s = *state_;
  try {
    switch (s.stage) {
      case Stage::kText:
        if (!s.ReadText()) {
          s.stage = Stage::kFailed;
        } else if (s.at >= s.text.size()) {
          s.stage = s.in_weights || s.in_string ? Stage::kFailed : Stage::kParse;
        }
        break;
      case Stage::kParse:
        if (!HasValidJsonDepth(s.outline)) {
          s.stage = Stage::kFailed;
          break;
        }
        s.document = nlohmann::json::parse(s.outline);
        std::string().swap(s.outline);
        s.stage = Stage::kBuildCopy;
        break;
      case Stage::kBuildCopy:
        if (s.Build()) s.stage = Stage::kSettleCopy;
        break;
      case Stage::kSettleCopy:
        s.Settle(*s.copy);
        if (s.frames_left <= 0) s.stage = Stage::kMeasure;
        break;
      case Stage::kMeasure:
        if (!s.meter.Step(*s.copy, kLevelFramesPerStep)) break;
        s.level_db = s.meter.LevelDb();
        s.stage = s.into.oversampling_ && !s.copy->SupportsArbitrarySampleRate() ? Stage::kBuildTwin : Stage::kBuild;
        s.copy.reset();
        s.frames_run = 0;
        s.seconds = 0.0;
        break;
      case Stage::kBuildTwin:
        if (s.Build()) s.stage = Stage::kBuild;
        break;
      case Stage::kBuild:
        if (s.Build()) s.stage = Stage::kPrepare;
        break;
      case Stage::kPrepare:
        s.PrepareModel();
        s.stage = Stage::kSettle;
        break;
      case Stage::kSettle:
        s.Settle(*s.into.dsp_);
        if (s.frames_left > 0) break;
        s.into.dsp_->SetPrewarmOnReset(true);
        if (s.into.twin_) {
          s.frames_left = s.frames_run;
          s.stage = Stage::kSettleTwin;
          break;
        }
        s.Finish();
        break;
      case Stage::kSettleTwin:
        s.Settle(*s.into.twin_);
        if (s.frames_left > 0) break;
        s.into.twin_->SetPrewarmOnReset(true);
        s.frames_run /= 2;  // both play at once, so what they cost adds up
        s.Finish();
        break;
      case Stage::kDone:
      case Stage::kFailed: break;
    }
  } catch (const std::exception&) {
    s.stage = Stage::kFailed;
  }
  if (s.stage == Stage::kFailed) return Status::kFailed;
  return s.stage == Stage::kDone ? Status::kReady : Status::kMore;
}

float NamModelLoader::Cost() const {
  const State& s = *state_;
  if (s.frames_run == 0 || !(s.into.processing_sample_rate_ > 0.0)) return 0.0f;
  return static_cast<float>(s.seconds * s.into.processing_sample_rate_ / s.frames_run);
}

}  // namespace openaxe::dsp
