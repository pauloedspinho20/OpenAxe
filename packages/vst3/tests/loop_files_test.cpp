// Loops on disk (issue #717): saved while they play, back to the last bit, exported
// as files, and what happens when the disk or the file does not work.
#include "openaxe/loop_files.h"

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <nlohmann/json.hpp>

#include "openaxe/app_storage.h"
#include "openaxe/engine.h"

namespace fs = std::filesystem;
using nlohmann::json;

static int g_failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "CHECK failed: %s (%s:%d)\n", #cond, __FILE__, __LINE__); ++g_failures; } } while (0)

static void SetEnv(const char* name, const std::string& value) {
#if defined(_WIN32)
  _putenv_s(name, value.c_str());
#else
  ::setenv(name, value.c_str(), 1);
#endif
}

constexpr int kBlock = 128;

// A rig with a Looper, its audio thread, and the files as a shell sets them up.
struct Shell {
  OpenAxeGraph* graph = openaxe_graph_create();
  double rate;
  std::mutex processing;
  std::atomic<bool> stop{false};
  std::thread audio;
  int suspends = 0;
  int64_t now = 0;
  openaxe::LoopFiles files{{[this] { return graph; }, [this] { return rate; },
                            [this](const std::function<void()>& fn) {
                              const std::lock_guard<std::mutex> lock(processing);
                              ++suspends;
                              fn();
                            }}};

  explicit Shell(double sample_rate, bool looper = true) : rate(sample_rate) {
    openaxe_reset(graph, rate, kBlock);
    if (!looper) return;
    const int32_t id = openaxe_add_block(graph, OPENAXE_BLOCK_LOOPER, 0, 0);
    openaxe_connect(graph, OPENAXE_IN_RAIL, 0, id, 0);
    openaxe_connect(graph, id, 0, OPENAXE_OUT_RAIL, 0);
    openaxe_reset(graph, rate, kBlock);
  }
  ~Shell() {
    StopAudio();
    openaxe_graph_destroy(graph);
  }
  std::vector<float> Process(int blocks, bool play = false) {
    std::vector<float> heard;
    for (int b = 0; b < blocks; ++b) {
      float l[kBlock], r[kBlock];
      for (int i = 0; i < kBlock; ++i, ++now) {
        l[i] = play ? 0.8f * static_cast<float>(std::sin(0.01 * static_cast<double>(now))) : 0.0f;
        r[i] = -0.5f * l[i];
      }
      const float* in[2] = {l, r};
      float* out[2] = {l, r};
      const std::lock_guard<std::mutex> lock(processing);
      openaxe_process(graph, in, 2, out, 2, kBlock);
      heard.insert(heard.end(), l, l + kBlock);
    }
    return heard;
  }
  void StartAudio() {
    audio = std::thread([this] {
      while (!stop.load()) {
        Process(1);
        std::this_thread::sleep_for(std::chrono::microseconds(100));
      }
    });
  }
  void StopAudio() {
    stop = true;
    if (audio.joinable()) audio.join();
    stop = false;
  }
  void Record(int blocks) {
    openaxe_looper_command(graph, OPENAXE_LOOPER_RECORD, 0);
    Process(blocks, true);
    openaxe_looper_command(graph, OPENAXE_LOOPER_PLAY, 0);
    Process(10, true);  // on across the loop's end, as when playing
  }
  int32_t Field(int field) {
    int32_t fields[OPENAXE_LOOPER_STATUS_FIELD_COUNT] = {};
    openaxe_looper_status(graph, fields, OPENAXE_LOOPER_STATUS_FIELD_COUNT);
    return fields[field];
  }
  json Call(const json& args) { return json::parse(files.Handle(args.dump())); }
  // To the end, as the UI does it.
  json Run(const std::string& task, const std::string& key, const std::string& name = "") {
    json reply = Call({{"op", "start"}, {"task", task}, {"key", key}, {"name", name}});
    for (int i = 0; i < 20000 && reply["ok"] == true && !reply.value("done", false); ++i) {
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
      reply = Call({{"op", "poll"}});
    }
    return reply;
  }
};

static std::string FileBytes(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
}

static std::string Asset(const std::string& key) {
  return openaxe::app_storage::Get("assets", key).value_or("");
}

int main() {
  openaxe::engine::AudioEngine::blocks_dc = false;  // the loops here are constants
  const fs::path root = fs::temp_directory_path() / "openaxe_loop_files_test";
  std::error_code ec;
  fs::remove_all(root, ec);
  SetEnv("OPENAXE_DATA_DIR", root.string());
  SetEnv("OPENAXE_EXPORT_DIR", (root / "exports").string());

  constexpr int kBlocks = 1500;  // 4 s: several polls long
  constexpr int32_t kFrames = kBlocks * kBlock;
  {
    Shell shell(48000.0);
    CHECK(shell.Run("save", "loop:none")["reason"] == "empty");
    shell.Record(kBlocks);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_UNSAVED) == 1);
    shell.StartAudio();
    const json exported = shell.Run("export", "", "Verse: 1/2?");
    CHECK(exported["done"] == true && exported["frames"] == kFrames);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_UNSAVED) == 1);  // an export is not in the library
    const json saved = shell.Run("save", "loop:a");
    CHECK(saved["done"] == true && saved["frames"] == kFrames && saved["sampleRate"] == 48000.0);
    CHECK(shell.suspends <= 1);  // only the "empty" answer above, with no audio running
    shell.StopAudio();
    shell.Process(1);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_UNSAVED) == 0);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_STATE) == OPENAXE_LOOPER_PLAYING);

    // A WAV any program reads: float, stereo, and not one sample more than the loop.
    const std::string wav = Asset("loop:a");
    CHECK(wav.size() == 58 + static_cast<size_t>(kFrames) * 8);
    CHECK(wav.compare(0, 4, "RIFF") == 0 && wav.compare(8, 8, "WAVEfmt ") == 0 && wav.compare(50, 4, "data") == 0);
    uint32_t riff = 0, rate = 0;
    std::memcpy(&riff, &wav[4], 4);
    std::memcpy(&rate, &wav[24], 4);
    CHECK(riff == wav.size() - 8 && rate == 48000 && wav[20] == 3 && wav[22] == 2 && wav[34] == 32);
    CHECK(openaxe::app_storage::Get("asset-types", "loop:a") == "audio/wav");
    // Its first sample follows its last like any two neighbours.
    const auto sample = [&](int64_t frame) {
      float v = 0.0f;
      std::memcpy(&v, &wav[58 + static_cast<size_t>(frame) * 8], 4);
      return v;
    };
    CHECK(std::fabs(sample(0) - sample(kFrames - 1)) < 0.03f);

    // The export is the same file, under a name every system accepts, never over another.
    CHECK(fs::path(exported["path"].get<std::string>()).filename() == "Verse- 1-2-.wav");
    CHECK(FileBytes(exported["path"]) == wav);
    const json again = shell.Run("export", "loop:a", "Verse: 1/2?");
    CHECK(fs::path(again["path"].get<std::string>()).filename() == "Verse- 1-2- 2.wav");
    CHECK(FileBytes(again["path"]) == wav);
    CHECK(fs::path(shell.Run("export", "loop:a", "..")["path"].get<std::string>()).filename() == "Loop.wav");
    CHECK(shell.Run("export", "loop:gone", "x")["reason"] == "missing");
  }

  // Loaded by another instance, with and without audio running, and saved again.
  for (const bool running : {true, false}) {
    Shell shell(48000.0);
    shell.Record(200);
    if (running) shell.StartAudio();
    CHECK(shell.Run("load", "loop:a")["done"] == true);
    CHECK(running ? shell.suspends == 0 : shell.suspends > 0);
    CHECK(shell.Run("save", "loop:b")["done"] == true);
    shell.StopAudio();
    shell.Process(1);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_STATE) == OPENAXE_LOOPER_STOPPED);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_POSITION) == 0);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_UNSAVED) == 0);
    CHECK(Asset("loop:b") == Asset("loop:a"));
  }

  // At another sample rate: as long and as loud, at its own rate.
  {
    Shell shell(44100.0);
    shell.StartAudio();
    CHECK(shell.Run("load", "loop:a")["done"] == true);
    shell.StopAudio();
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_LENGTH) == 176400);
    openaxe_looper_command(shell.graph, OPENAXE_LOOPER_PLAY, 0);
    float peak = 0.0f;
    for (const float v : shell.Process(500)) peak = std::max(peak, std::fabs(v));
    CHECK(std::fabs(peak - 0.8f) < 0.01f);
    // What a loop recorded in time holds comes back with it (#718).
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_BARS) == 0);
    json timed = shell.Call({{"op", "start"}, {"task", "load"}, {"key", "loop:a"},
                             {"bars", 2}, {"numerator", 7}, {"denominator", 8}});
    while (timed["ok"] == true && timed["done"] == false) {
      shell.Process(1);
      timed = shell.Call({{"op", "poll"}});
    }
    CHECK(timed["done"] == true);
    shell.Process(1);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_BARS) == 2);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_NUMERATOR) == 7);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_DENOMINATOR) == 8);
  }

  // What cannot be loaded leaves the loop that is there alone.
  {
    Shell shell(48000.0);
    shell.Record(200);
    shell.StartAudio();
    const std::string wav = Asset("loop:a");
    openaxe::app_storage::Put("assets", "loop:short", wav.substr(0, 1000));
    openaxe::app_storage::Put("assets", "loop:text", "not a loop");
    openaxe::app_storage::Put("assets", "loop:nothing", "");
    CHECK(shell.Run("load", "loop:gone")["reason"] == "missing");
    CHECK(shell.Run("load", "loop:short")["reason"] == "damaged");
    CHECK(shell.Run("load", "loop:text")["reason"] == "damaged");
    CHECK(shell.Run("load", "loop:nothing")["reason"] == "damaged");
    CHECK(shell.Call({{"op", "start"}, {"task", "load"}})["ok"] == false);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_STATE) == OPENAXE_LOOPER_PLAYING);

    // Given up half way: the Looper works again.
    CHECK(shell.Call({{"op", "start"}, {"task", "load"}, {"key", "loop:a"}})["ok"] == true);
    for (int i = 0; i < 5000 && shell.Call({{"op", "poll"}})["progress"] == 0.0; ++i) {
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    CHECK(shell.Call({{"op", "cancel"}})["ok"] == true);
    CHECK(shell.Call({{"op", "poll"}})["reason"] == "cancelled");
    shell.StopAudio();
    openaxe_looper_command(shell.graph, OPENAXE_LOOPER_RECORD, 0);
    shell.Process(4);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_STATE) == OPENAXE_LOOPER_RECORDING);
  }
  {
    Shell none(48000.0, false);
    CHECK(none.Run("load", "loop:a")["reason"] == "length");
    CHECK(none.Run("save", "loop:c")["reason"] == "empty");
  }

  // Nowhere to write: an error, and the loop stays, still unsaved.
  {
    Shell shell(48000.0);
    shell.Record(200);
    std::ofstream(root / "file") << "in the way";
    SetEnv("OPENAXE_DATA_DIR", (root / "file").string());
    SetEnv("OPENAXE_EXPORT_DIR", (root / "file" / "exports").string());
    CHECK(shell.Run("save", "loop:d")["reason"] == "write");
    CHECK(shell.Run("export", "", "x")["reason"] == "write");
    shell.Process(1);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_STATE) == OPENAXE_LOOPER_PLAYING);
    CHECK(shell.Field(OPENAXE_LOOPER_STATUS_UNSAVED) == 1);
  }
  fs::remove_all(root, ec);

  if (g_failures > 0) {
    std::fprintf(stderr, "%d failure(s)\n", g_failures);
    return 1;
  }
  std::printf("loop_files_test: all checks passed\n");
  return 0;
}
