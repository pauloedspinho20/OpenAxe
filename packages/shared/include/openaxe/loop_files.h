#pragma once

#include <cstdint>
#include <functional>
#include <future>
#include <memory>
#include <string>
#include <vector>

#include "openaxe/api.h"

namespace openaxe {

// Saves the Looper's loop to the shared library on disk, loads one back, and exports
// one as a file (issue #717), for the desktop app and the plugin. The audio never
// goes through the webview.
//
// A saved loop is an asset like a capture: a stereo 32-bit float WAV at the rate it
// was recorded at. An export is that same file, in the user's Music folder.
//
// The UI starts a task and then polls until it is done. Each poll does a little and
// returns; files are read and written on a thread of their own. One thread calls.
class LoopFiles {
 public:
  struct Host {
    std::function<OpenAxeGraph*()> graph;
    std::function<double()> sample_rate;
    // Runs something while no audio is being processed.
    std::function<void(const std::function<void()>&)> suspended;
  };
  explicit LoopFiles(Host host) : host_(std::move(host)) {}
  ~LoopFiles();

  // window.openAxe.looperFile. {op: "start", task: "save" | "load" | "export", key, name},
  // {op: "poll"} or {op: "cancel"}. A load also takes the loop's bars, numerator and
  // denominator, where they are known. Exporting with a key exports that saved loop, else
  // the one in the Looper. Answers {ok, done, progress, frames, sampleRate, path}, or
  // {ok: false, reason, error} where reason is "missing", "empty", "changed", "length",
  // "damaged", "write" or "cancelled".
  std::string Handle(const std::string& args_json);

  // Where exports go: OPENAXE_EXPORT_DIR, else OpenAxe in the user's Music folder.
  static std::string ExportDir();

 private:
  enum class Phase { kIdle, kReadBegin, kRead, kWrite, kFile, kLoadBegin, kLoadWrite };
  struct Audio {
    std::vector<float> samples;  // interleaved stereo
    double sample_rate = 0.0;
    int32_t Frames() const { return static_cast<int32_t>(samples.size() / 2); }
  };
  struct FileResult {
    std::string reason;  // empty when it went well
    std::string error;
    std::string path;
    std::shared_ptr<Audio> audio;
  };

  std::string Start(const std::string& task, const std::string& key, const std::string& name);
  std::string Poll();
  void Cancel();
  int Transfer(int op, int offset, float* audio, int frames);
  std::string Fail(const std::string& reason, const std::string& error);
  std::string Working() const;
  void WriteFile();

  static FileResult ReadLoop(const std::string& key, double sample_rate);
  static FileResult SaveLoop(const std::string& key, const Audio& audio);
  static FileResult ExportLoop(const std::string& name, const std::string& wav);

  Host host_;
  Phase phase_ = Phase::kIdle;
  std::string task_;
  std::string key_;
  std::string name_;
  int bars_ = 0;
  int meter_ = 0;  // as OPENAXE_LOOP_LOAD_END takes it
  std::shared_ptr<Audio> audio_;
  std::future<FileResult> file_;
  int32_t at_ = 0;       // frames moved so far
  int tries_ = 0;
  int waits_ = 0;
  bool idle_audio_ = false;  // nothing was processing audio at the last transfer
};

}  // namespace openaxe
