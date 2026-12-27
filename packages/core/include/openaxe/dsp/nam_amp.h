#pragma once

#include <memory>
#include <optional>
#include <string>
#include <vector>

// Forward-declared only - defined in NeuralAmpModelerCore's NAM/dsp.h.
// Consumers of openaxe_core never need Eigen/nlohmann on their own
// include path because of this: those stay PRIVATE to this library's CMake
// target (see packages/core/CMakeLists.txt).
namespace nam {
class DSP;
struct dspData;
}  // namespace nam

namespace openaxe::dsp {

// Sample-rate converter around the model, defined in nam_amp.cpp so
// AudioDSPTools' headers stay private to this library like NAMCore's own.
struct NamResampler;
// Plays a capture at twice its rate, see internal/model_oversampler.h.
class ModelOversampler;

// The rate a capture is assumed to have been trained at when its .nam file
// doesn't say. Same assumption the official NAM plugin makes: 48 kHz is the
// trainer's only supported rate for the standard captures.
inline constexpr double kNamAssumedSampleRate = 48000.0;

enum class NamLoadError {
  kFileNotFound,
  kInvalidFormat,
};

struct NamModelInfo {
  std::string version;
  double sample_rate = -1.0;  // model's expected/trained rate, -1 if unknown
  bool has_loudness = false;
  double loudness_db = 0.0;
  bool has_input_level = false;
  double input_level_dbu = 0.0;
  bool has_output_level = false;
  double output_level_dbu = 0.0;
  bool is_slimmable = false;
  std::vector<double> slim_size_breakpoints;
};

// Wraps NeuralAmpModelerCore's nam::DSP, exposing NAM model loading and its
// full parameter surface (level calibration, loudness, slim-size quality
// control) as a clean C++ API.
//
// Real-time safety split: LoadModel/UnloadModel/Reset/SetSlimSize are NOT
// real-time safe (allocate, parse JSON, may run prewarm - call them off the
// audio thread). Process is real-time safe once a model is loaded and
// Reset() has been called with a large enough max_buffer_size.
class NamModelLoader;

class NamAmp {
 public:
  NamAmp();
  ~NamAmp();
  NamAmp(const NamAmp&) = delete;
  NamAmp& operator=(const NamAmp&) = delete;

  // Loads a .nam model from a file path. Catches NAMCore's internal
  // exceptions and translates them to NamLoadError rather than propagating
  // C++ exceptions across what will eventually be an extern "C" boundary.
  std::optional<NamLoadError> LoadModel(const std::string& nam_file_path);

  // Same, from the .nam file's JSON content already in memory. This is the form
  // every non-desktop front end needs: a browser has no filesystem to hand a
  // path to (the model arrives over fetch or out of IndexedDB), and a plugin
  // restoring host state has bytes, not a file. kInvalidFormat covers
  // unparseable JSON, a document missing the fields a .nam file requires, and
  // an architecture NAMCore has no parser for.
  std::optional<NamLoadError> LoadModelFromJson(const std::string& json_text);
  void UnloadModel();
  bool HasModel() const;
  const NamModelInfo& ModelInfo() const { return info_; }

  // The .nam JSON this model was loaded from - the path load reads the file
  // itself and retains the same text, so both entry points are
  // indistinguishable here (issue #120: state serialization embeds this as
  // the block's model payload). Empty when no model is loaded. Deliberately a
  // full copy of the source: a few MB per amp block, traded for a saved rig
  // that can carry its own captures.
  const std::string& SourceJson() const { return source_json_; }

  // Must be called before Process(), after every model load, and whenever
  // sample rate or max block size changes. Not real-time safe.
  //
  // A capture only sounds right at the rate it was trained at (NAMCore does
  // not resample - its Reset() just records the host rate). So when
  // `sample_rate` differs from the capture's rate and the model can't adapt by
  // itself (nam::DSP::SupportsArbitrarySampleRate - true only for Linear
  // models), the model runs at its own rate behind a Lanczos converter, the
  // same approach the official NAM plugin takes. Captures with no recorded
  // rate are taken to be kNamAssumedSampleRate.
  void Reset(double sample_rate, int max_buffer_size);

  // Real-time safe. input/output are mono buffers of num_frames samples
  // (num_frames <= the max_buffer_size given to Reset); no-op (output
  // untouched) if no model is loaded.
  void Process(const float* input, float* output, int num_frames);

  // Whether the last Reset() put a sample-rate converter around the model.
  bool IsResampling() const { return resampler_ != nullptr; }

  // Run captures at twice their rate (issue #574), so that they alias far less, for twice
  // the CPU and 0.5 ms. Stays for the models loaded later. Before Reset(), which has to
  // follow; not real-time safe. A Linear model makes no harmonics, so it never is.
  void SetOversampling(bool on);
  bool Oversampling() const { return oversampling_; }

  // Delay in engine-rate samples that the converter and the oversampling add (0 without
  // both). It is on top of whatever the capture itself does.
  int ResamplingLatency() const;
  // The same for a capture at kNamAssumedSampleRate, without needing one. Allocates.
  static int UsualLatency(double sample_rate, int max_buffer_size, bool oversampling = false);

  // The rate the model itself runs at after the last Reset(): the capture's
  // rate when resampling, otherwise the engine rate. 0 before any Reset().
  double ProcessingSampleRate() const { return processing_sample_rate_; }

  // Only meaningful if ModelInfo().is_slimmable; no-op otherwise, mirroring
  // NAMCore's own "check Has...() first" convention. Not real-time safe.
  void SetSlimSize(double value);
  double SlimSize() const { return slim_size_; }

  // How much louder (dB, K-weighted) the model plays a short piece of guitar than it
  // went in. Measured by every load, on a copy, so that the model itself stays as new.
  // For matching captures (issue #723): the file's own loudness figure is often
  // missing, and is measured with a much hotter signal than a guitar, which hides how
  // quiet a clean amp is. Empty without a model, or if it plays next to nothing.
  std::optional<float> LevelDb() const { return level_db_; }

  // Calibration overrides (dBu) - independent of whether the model itself
  // defines these (see ModelInfo().has_input_level / has_output_level).
  void SetInputLevel(double dbu);
  void SetOutputLevel(double dbu);

 private:
  friend class NamModelLoader;
  // Reset, but leave a model that settles on silence to do so afterwards.
  void Prepare(double sample_rate, int max_buffer_size, bool settle);

  // Shared tail of both load paths: adopt the parsed model and snapshot its
  // metadata into info_.
  void AdoptModel(std::unique_ptr<nam::DSP> loaded, const nam::dspData& config);

  void PrepareTwin();
  void Play(float* input, float* output, int num_frames);

  std::unique_ptr<nam::DSP> dsp_;
  // While oversampling: the same model again, for the points between the samples.
  std::unique_ptr<nam::DSP> twin_;
  std::unique_ptr<ModelOversampler> oversampler_;
  bool oversampling_ = false;
  std::optional<float> level_db_;
  // Non-null only while the engine rate differs from the capture's (see Reset).
  std::unique_ptr<NamResampler> resampler_;
  double processing_sample_rate_ = 0.0;
  double engine_sample_rate_ = 0.0;
  int model_max_block_ = 0;  // the most frames dsp_ was prepared for in one call
  NamModelInfo info_;
  double slim_size_ = 1.0;
  // The exact .nam JSON the current model came from (see SourceJson).
  std::string source_json_;
};

// Loads a .nam model in small steps (issue #730), so that the web can do it on the
// audio thread, a little in every buffer. The result is what LoadModelFromJson and
// Reset give. Any thread, one at a time; not real-time safe, as it allocates.
class NamModelLoader {
 public:
  enum class Status { kMore, kReady, kFailed };

  // `into` must be empty and outlive this. `slim_size` < 0 keeps the model's own.
  NamModelLoader(NamAmp& into, std::string json_text, double sample_rate, int max_buffer_size, double slim_size);
  ~NamModelLoader();
  Status Step();
  // Once ready: the share of real time the model takes.
  float Cost() const;

 private:
  struct State;
  std::unique_ptr<State> state_;
};

}  // namespace openaxe::dsp
