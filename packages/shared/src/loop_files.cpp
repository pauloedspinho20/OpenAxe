#include "openaxe/loop_files.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <utility>

#include <nlohmann/json.hpp>

#include "openaxe/app_storage.h"
#include "openaxe/storage_bridge.h"

namespace openaxe {

namespace fs = std::filesystem;
using nlohmann::json;

namespace {

// The most one poll moves: about 20 ms of waiting for the audio thread at 48 kHz.
constexpr int32_t kStepFrames = 65536;
constexpr int kAudioTimeoutMs = 250;
constexpr int kIdleTimeoutMs = 10;
constexpr int kReadTries = 3;
// Polls that find a fade still running before the old loop is cut off, or a save given up.
constexpr int kFadeTries = 50;
constexpr size_t kHeaderBytes = 58;

template <typename T>
void Append(std::string& out, T value) {
  char raw[sizeof(T)];
  std::memcpy(raw, &value, sizeof(T));  // every platform this runs on is little-endian
  out.append(raw, sizeof(T));
}

template <typename T>
T Read(const std::string& bytes, size_t at) {
  T value;
  std::memcpy(&value, bytes.data() + at, sizeof(T));
  return value;
}

// The same bytes as apps/web/src/looper/loopWav.ts writes.
std::string ToWav(const std::vector<float>& samples, double sample_rate) {
  const auto data = static_cast<uint32_t>(samples.size() * sizeof(float));
  const auto rate = static_cast<uint32_t>(std::lround(sample_rate));
  std::string out;
  out.reserve(kHeaderBytes + data);
  out += "RIFF";
  Append<uint32_t>(out, static_cast<uint32_t>(kHeaderBytes) - 8 + data);
  out += "WAVEfmt ";
  Append<uint32_t>(out, 18);
  Append<uint16_t>(out, 3);  // 32-bit float
  Append<uint16_t>(out, 2);
  Append<uint32_t>(out, rate);
  Append<uint32_t>(out, rate * 8);
  Append<uint16_t>(out, 8);
  Append<uint16_t>(out, 32);
  Append<uint16_t>(out, 0);
  out += "fact";
  Append<uint32_t>(out, 4);
  Append<uint32_t>(out, data / 8);
  out += "data";
  Append<uint32_t>(out, data);
  out.append(reinterpret_cast<const char*>(samples.data()), data);
  return out;
}

// Only what ToWav writes, whatever else is in the file.
bool FromWav(const std::string& bytes, std::vector<float>* samples, double* sample_rate) {
  if (bytes.size() < 12 || bytes.compare(0, 4, "RIFF") != 0 || bytes.compare(8, 4, "WAVE") != 0) return false;
  bool format = false;
  for (size_t at = 12; at + 8 <= bytes.size();) {
    const size_t size = Read<uint32_t>(bytes, at + 4);
    const size_t body = at + 8;
    if (size > bytes.size() - body) return false;
    if (bytes.compare(at, 4, "fmt ") == 0 && size >= 16) {
      format = Read<uint16_t>(bytes, body) == 3 && Read<uint16_t>(bytes, body + 2) == 2 &&
               Read<uint16_t>(bytes, body + 14) == 32;
      *sample_rate = Read<uint32_t>(bytes, body + 4);
    } else if (bytes.compare(at, 4, "data") == 0) {
      if (!format || *sample_rate < 1000.0 || size < 8) return false;
      samples->resize(size / 8 * 2);
      std::memcpy(samples->data(), bytes.data() + body, samples->size() * sizeof(float));
      return true;
    }
    at = body + size + (size & 1);
  }
  return false;
}

fs::path Utf8Path(const std::string& s) { return fs::path(std::u8string(s.begin(), s.end())); }

std::string Utf8(const fs::path& path) {
  const std::u8string s = path.u8string();
  return std::string(s.begin(), s.end());
}

// A name that is one file on every system.
std::string FileName(const std::string& name) {
  std::string out;
  for (const char c : name) {
    const auto u = static_cast<unsigned char>(c);
    out += u < 0x20 || u == 0x7F || std::strchr("/\\:*?\"<>|", c) ? '-' : c;
  }
  if (out.size() > 120) {
    size_t end = 120;
    while (end > 0 && (static_cast<unsigned char>(out[end]) & 0xC0) == 0x80) --end;
    out.resize(end);
  }
  const auto blank = [](char c) { return c == ' ' || c == '.'; };
  while (!out.empty() && blank(out.back())) out.pop_back();
  while (!out.empty() && blank(out.front())) out.erase(out.begin());
  return out.empty() ? "Loop" : out;
}

}  // namespace

std::string LoopFiles::ExportDir() {
  if (const char* dir = std::getenv("OPENAXE_EXPORT_DIR"); dir && *dir) return dir;
#if defined(_WIN32)
  const char* home = std::getenv("USERPROFILE");
#else
  const char* home = std::getenv("HOME");
#endif
  return Utf8(fs::path(home && *home ? home : ".") / "Music" / "OpenAxe");
}

LoopFiles::~LoopFiles() {
  if (file_.valid()) file_.wait();
}

std::string LoopFiles::Handle(const std::string& args_json) {
  try {
    json args = json::parse(args_json);
    if (args.is_array()) args = args.empty() ? json::object() : args[0];
    const std::string op = args.value("op", "");
    if (op == "start") {
      bars_ = std::max(args.value("bars", 0), 0);
      meter_ = std::clamp(args.value("numerator", 4), 1, 64) * 256 + std::clamp(args.value("denominator", 4), 1, 64);
      return Start(args.value("task", ""), args.value("key", ""), args.value("name", ""));
    }
    if (op == "poll") return Poll();
    if (op == "cancel") {
      Cancel();
      return json{{"ok", true}}.dump();
    }
    return Fail("", "looperFile: unknown op");
  } catch (const std::exception& e) {
    return Fail("", std::string("looperFile: ") + e.what());
  }
}

std::string LoopFiles::Start(const std::string& task, const std::string& key, const std::string& name) {
  Cancel();
  if (file_.valid()) file_.wait();
  file_ = {};
  if ((task != "save" && task != "load" && task != "export") || (task != "export" && key.empty())) {
    return Fail("", "looperFile: nothing to do");
  }
  task_ = task;
  key_ = key;
  name_ = name;
  at_ = 0;
  tries_ = 0;
  waits_ = 0;
  idle_audio_ = false;
  if (task == "load") {
    phase_ = Phase::kFile;
    file_ = std::async(std::launch::async, &LoopFiles::ReadLoop, key, host_.sample_rate());
  } else if (!key.empty() && task == "export") {
    phase_ = Phase::kWrite;
    file_ = std::async(std::launch::async, [key, name]() -> FileResult {
      const auto wav = app_storage::Get(storage_bridge::kAssetStore, key);
      if (!wav) return {"missing", "the loop is not in the library", "", nullptr};
      return ExportLoop(name, *wav);
    });
  } else {
    phase_ = Phase::kReadBegin;
  }
  return Working();
}

std::string LoopFiles::Poll() {
  switch (phase_) {
    case Phase::kIdle: return Fail("cancelled", "looperFile: nothing is running");
    case Phase::kReadBegin: {
      const int frames = Transfer(OPENAXE_LOOP_READ_BEGIN, 0, nullptr, 0);
      if (frames == OPENAXE_LOOP_BUSY && ++waits_ < kFadeTries) return Working();
      if (frames == OPENAXE_LOOP_BUSY) return Fail("changed", "the loop is still changing");
      if (frames <= 0) return Fail("empty", "there is no loop");
      audio_ = std::make_shared<Audio>();
      audio_->samples.resize(static_cast<size_t>(frames) * 2);
      audio_->sample_rate = host_.sample_rate();
      at_ = 0;
      phase_ = Phase::kRead;
      return Working();
    }
    case Phase::kRead: {
      const int frames = std::min(kStepFrames, audio_->Frames() - at_);
      if (Transfer(OPENAXE_LOOP_READ, at_, &audio_->samples[static_cast<size_t>(at_) * 2], frames) != frames) {
        if (++tries_ == kReadTries) return Fail("changed", "the loop changed while it was read");
        phase_ = Phase::kReadBegin;
        return Working();
      }
      at_ += frames;
      if (at_ == audio_->Frames()) WriteFile();
      return Working();
    }
    case Phase::kWrite:
    case Phase::kFile: {
      if (file_.wait_for(std::chrono::seconds(0)) != std::future_status::ready) return Working();
      FileResult result = file_.get();
      if (!result.reason.empty()) return Fail(result.reason, result.error);
      if (phase_ == Phase::kFile) {
        audio_ = std::move(result.audio);
        phase_ = Phase::kLoadBegin;
        return Working();
      }
      json reply{{"ok", true}, {"done", true}, {"progress", 1.0}, {"path", result.path}};
      if (audio_) {
        Transfer(OPENAXE_LOOP_READ_END, task_ == "save" ? 1 : 0, nullptr, 0);
        reply["frames"] = audio_->Frames();
        reply["sampleRate"] = audio_->sample_rate;
      }
      phase_ = Phase::kIdle;
      audio_.reset();
      return reply.dump();
    }
    case Phase::kLoadBegin: {
      const int begun = Transfer(OPENAXE_LOOP_LOAD_BEGIN, ++tries_ > kFadeTries ? 1 : 0, nullptr, audio_->Frames());
      if (begun == OPENAXE_LOOP_BUSY) return Working();
      if (begun != 1) return Fail("length", "the Looper cannot hold this loop");
      phase_ = Phase::kLoadWrite;
      return Working();
    }
    case Phase::kLoadWrite: {
      const int frames = std::min(kStepFrames, audio_->Frames() - at_);
      if (Transfer(OPENAXE_LOOP_LOAD_WRITE, at_, &audio_->samples[static_cast<size_t>(at_) * 2], frames) != frames) {
        return Fail("cancelled", "the load was given up");
      }
      at_ += frames;
      if (at_ < audio_->Frames()) return Working();
      if (Transfer(OPENAXE_LOOP_LOAD_END, bars_, nullptr, meter_) != 1) return Fail("cancelled", "the load was given up");
      phase_ = Phase::kIdle;
      audio_.reset();
      return json{{"ok", true}, {"done", true}, {"progress", 1.0}}.dump();
    }
  }
  return Fail("", "looperFile: unknown state");
}

void LoopFiles::Cancel() {
  if (phase_ == Phase::kLoadBegin || phase_ == Phase::kLoadWrite) {
    Transfer(OPENAXE_LOOP_LOAD_CANCEL, 0, nullptr, 0);
  } else if (phase_ == Phase::kRead) {
    Transfer(OPENAXE_LOOP_READ_END, 0, nullptr, 0);
  }
  phase_ = Phase::kIdle;
  audio_.reset();
}

int LoopFiles::Transfer(int op, int offset, float* audio, int frames) {
  // Asked again each time, but only briefly once nothing was processing audio: it may
  // have started since.
  const int timeout = idle_audio_ ? kIdleTimeoutMs : kAudioTimeoutMs;
  int result = openaxe_looper_transfer_wait(host_.graph(), op, offset, audio, frames, timeout);
  idle_audio_ = result == OPENAXE_LOOP_NOT_RUN;
  if (!idle_audio_) return result;
  // Without audio no fade ever ends, so a load does not wait for one.
  if (op == OPENAXE_LOOP_LOAD_BEGIN) offset = 1;
  host_.suspended([&] { result = openaxe_looper_transfer(host_.graph(), op, offset, audio, frames); });
  return result;
}

std::string LoopFiles::Fail(const std::string& reason, const std::string& error) {
  Cancel();
  return json{{"ok", false}, {"reason", reason}, {"error", error}}.dump(-1, ' ', false,
                                                                        json::error_handler_t::replace);
}

std::string LoopFiles::Working() const {
  const double progress = audio_ && audio_->Frames() > 0 ? static_cast<double>(at_) / audio_->Frames() : 0.0;
  return json{{"ok", true}, {"done", false}, {"progress", progress}}.dump();
}

void LoopFiles::WriteFile() {
  phase_ = Phase::kWrite;
  const std::shared_ptr<Audio> audio = audio_;
  if (task_ == "save") {
    file_ = std::async(std::launch::async, [key = key_, audio] { return SaveLoop(key, *audio); });
  } else {
    file_ = std::async(std::launch::async,
                       [name = name_, audio] { return ExportLoop(name, ToWav(audio->samples, audio->sample_rate)); });
  }
}

LoopFiles::FileResult LoopFiles::ReadLoop(const std::string& key, double sample_rate) {
  auto audio = std::make_shared<Audio>();
  {
    const auto wav = app_storage::Get(storage_bridge::kAssetStore, key);
    if (!wav) return {"missing", "the loop is not in the library", "", nullptr};
    if (!FromWav(*wav, &audio->samples, &audio->sample_rate)) {
      return {"damaged", "the loop's file cannot be read", "", nullptr};
    }
  }
  if (sample_rate > 0.0 && std::fabs(audio->sample_rate - sample_rate) > 0.5) {
    const double frames = audio->Frames() * sample_rate / audio->sample_rate;
    // Far longer than any Looper holds: a file that did not come from one.
    if (frames > 1e8) return {"length", "the Looper cannot hold this loop", "", nullptr};
    auto resampled = std::make_shared<Audio>();
    const auto out_frames = static_cast<int32_t>(std::lround(frames));
    resampled->samples.resize(static_cast<size_t>(out_frames) * 2);
    resampled->sample_rate = sample_rate;
    openaxe_loop_resample(audio->samples.data(), audio->Frames(), out_frames, 0, resampled->samples.data(), out_frames);
    audio = std::move(resampled);
  }
  return {"", "", "", std::move(audio)};
}

LoopFiles::FileResult LoopFiles::SaveLoop(const std::string& key, const Audio& audio) {
  std::string error;
  if (!app_storage::Put(storage_bridge::kAssetStore, key, ToWav(audio.samples, audio.sample_rate), &error)) {
    return {"write", error, "", nullptr};
  }
  app_storage::Put(storage_bridge::kAssetTypeStore, key, "audio/wav", nullptr);
  return {};
}

LoopFiles::FileResult LoopFiles::ExportLoop(const std::string& name, const std::string& wav) {
  const fs::path dir = Utf8Path(ExportDir());
  std::error_code ec;
  fs::create_directories(dir, ec);
  const std::string base = FileName(name);
  fs::path path = dir / Utf8Path(base + ".wav");
  for (int n = 2; fs::exists(path, ec); ++n) path = dir / Utf8Path(base + " " + std::to_string(n) + ".wav");
  std::ofstream file(path, std::ios::binary);
  file.write(wav.data(), static_cast<std::streamsize>(wav.size()));
  file.close();  // the last of it goes to the disk here, which may be full
  if (!file) {
    fs::remove(path, ec);
    return {"write", "could not write " + Utf8(path), "", nullptr};
  }
  return {"", "", Utf8(path), nullptr};
}

}  // namespace openaxe
