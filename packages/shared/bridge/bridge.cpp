#include "bridge.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <optional>
#include <string>
#include <system_error>
#include <thread>
#include <utility>
#include <vector>

#if !defined(_WIN32)
#include <fcntl.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;
#endif

#include "openaxe/api.h"
#include "openaxe/core.h"
#include "openaxe/dsp/capture_align.h"
#include "openaxe/dsp/wav.h"
#include "openaxe/live_load.h"
#include "openaxe/secure_storage.h"
#include "openaxe/ui_url.h"
#include "platform.h"

namespace openaxe_desktop {

using nlohmann::json;

namespace {

// webview passes the bound JS call's arguments as one JSON array string;
// tolerate a bare value too.
json ParseArgs(const std::string& req) {
  json j = json::parse(req, nullptr, false);
  if (j.is_discarded()) return json::array();
  if (j.is_array()) return j;
  return json::array({j});
}

std::string JsonError(const std::string& message) {
  return (json{{"ok", false}, {"error", message}}).dump();
}

// The name<->kind mapping lives in the core ABI now
// (openaxe_block_kind_from_name / openaxe_block_kind_name), so adding a
// block kind is one edit there rather than one per front end — this file and
// the plugin bridge each carried their own copy of the same 27 rows
// (issue #300 J3). These two stay as thin adapters because the call sites want
// std::optional and a never-null string.
std::optional<OpenAxeBlockKind> WebToCoreKind(const std::string& web) {
  OpenAxeBlockKind kind;
  if (openaxe_block_kind_from_name(web.c_str(), &kind) != 0) return std::nullopt;
  return kind;
}

const char* CoreToWebKind(OpenAxeBlockKind core) {
  const char* name = openaxe_block_kind_name(core);
  return name ? name : "unknown";
}

template <typename E>
std::optional<E> MapByName(const std::string& name, const std::pair<const char*, E>* table,
                           size_t n) {
  for (size_t i = 0; i < n; ++i)
    if (name == table[i].first) return table[i].second;
  return std::nullopt;
}

// -3 = unknown (a real core id is never < -2).
constexpr int32_t kUnknownBlock = -3;

// issue #69: hard ceilings on user-supplied asset bytes before they reach the
// DSP core, so a large/malformed file can't exhaust memory or crash the
// engine. Mirrors the web UI's caps in apps/web/.../assetLimits.ts.
constexpr size_t kMaxNamModelJsonBytes = 32 * 1024 * 1024;  // 32 MB
constexpr size_t kMaxIrWavBytes = 8 * 1024 * 1024;          // 8 MB
constexpr double kMaxDIRecordingSeconds = 120.0;            // MAX_DI_SECONDS in diRecordings.ts
constexpr size_t kMaxDIWavBytes = 32 * 1024 * 1024;         // a whole recording at 48 kHz float

// Run the graph on silence until no rig switch is pending or in flight. Only
// for a stopped stream (AudioIO::RunWhileStopped).
void FinishSwitch(OpenAxeGraph* graph, double sample_rate, int32_t block) {
  const std::vector<float> silence(static_cast<size_t>(block), 0.0f);
  std::vector<float> left(silence), right(silence);
  const float* in[2] = {silence.data(), silence.data()};
  float* out[2] = {left.data(), right.data()};
  // The bound is past the core's longest fade and drain (5.5 s).
  for (double frames = 0; frames < 6.0 * sample_rate; frames += block) {
    openaxe_process(graph, in, 2, out, 2, block);
    if (openaxe_switch_active(graph) == 0) return;
  }
}

}  // namespace

bool IsTrustedUiUrl(const std::string& url) {
  // Single implementation in packages/shared (issue #300 J1). Kept as a thin
  // forwarder so existing callers and bridge_test keep working.
  return openaxe::IsTrustedUiUrl(url);
}

// ── Control executor ────────────────────────────────────────────────────

StudioBridge::StudioBridge() {
  graph_ = openaxe_graph_create();
  audio_.SetGraph(graph_, graph_sample_rate_, graph_block_);
  midi_router_ = std::make_unique<MidiRouter>(MidiRouter::Sinks{
      [this](const uint8_t* data, int size, int64_t ns) {
        AudioCallbackClock clock;
        audio_.CallbackClock(&clock.start_ns, &clock.frames, &clock.rate);
        openaxe_synth_block_midi(graph_, data, size, ScheduleMidiOffset(ns, clock));
      },
      [this] { openaxe_synth_block_all_notes_off(graph_); },
      [this](const LooperPedal& pedal, bool pressed, int64_t ns) {
        AudioCallbackClock clock;
        audio_.CallbackClock(&clock.start_ns, &clock.frames, &clock.rate);
        openaxe_looper_pedal(graph_, pedal.command, pressed, pedal.has_release, ScheduleMidiOffset(ns, clock));
      },
  });
  control_thread_ = std::thread(&StudioBridge::ControlLoop, this);
}

StudioBridge::~StudioBridge() {
  // MIDI first: its threads call into graph_, which is destroyed below.
  {
    std::lock_guard<std::mutex> lock(midi_mutex_);
    midi_input_.reset();
  }
  midi_router_.reset();
  cli_cancel_.store(true, std::memory_order_release);
#if !defined(_WIN32)
  const int pid = cli_pid_.load(std::memory_order_acquire);
  if (pid > 0) ::kill(static_cast<pid_t>(pid), SIGTERM);
#endif
  if (cli_thread_.joinable()) cli_thread_.join();
  audio_.StopHardwareCapture();

  {
    std::lock_guard<std::mutex> lock(queue_mutex_);
    control_stop_.store(true, std::memory_order_release);
  }
  queue_cv_.notify_all();
  if (control_thread_.joinable()) control_thread_.join();
  if (staged_ != nullptr) {
    openaxe_graph_destroy(staged_);
    staged_ = nullptr;
  }
  openaxe_graph_destroy(graph_);
}

void StudioBridge::Submit(std::function<void()> task) {
  {
    std::lock_guard<std::mutex> lock(queue_mutex_);
    queue_.push_back(std::move(task));
  }
  queue_cv_.notify_one();
}

void StudioBridge::Call(std::function<void()> task) {
  if (std::this_thread::get_id() == control_thread_.get_id()) {
    task();
    return;
  }
  // Heap-allocated completion object, captured by *value* into the submitted
  // lambda so the control thread never depends on this stack frame's lifetime.
  // The previous design captured stack-local done_mutex/done_cv/done by
  // reference; that is only safe because the caller blocks until the task
  // completes, but it leaves a by-reference-to-stack hazard that is exactly
  // the kind of edge case that misbehaves under thread-creation / memory
  // pressure (issue #59). Owning it via shared_ptr keeps it alive for both
  // the caller's wait and the control thread's notify no matter what.
  struct Completion {
    std::mutex mutex;
    std::condition_variable cv;
    bool done = false;
  };
  auto completion = std::make_shared<Completion>();
  Submit([completion, task = std::move(task)] {
    try {
      task();
    } catch (...) {
      // Never let a handler exception kill the control thread; handlers
      // already translate core errors into JSON, so reaching here means a
      // programming bug that should not take the app down.
    }
    {
      std::lock_guard<std::mutex> lock(completion->mutex);
      completion->done = true;
    }
    completion->cv.notify_one();
  });
  std::unique_lock<std::mutex> lock(completion->mutex);
  completion->cv.wait(lock, [&] { return completion->done; });
}

void StudioBridge::ControlLoop() {
  for (;;) {
    std::function<void()> task;
    {
      std::unique_lock<std::mutex> lock(queue_mutex_);
      queue_cv_.wait(lock, [&] { return control_stop_.load() || !queue_.empty(); });
      if (control_stop_.load() && queue_.empty()) return;
      task = std::move(queue_.front());
      queue_.pop_front();
    }
    task();
  }
}

void StudioBridge::Mutate(const std::function<void()>& mutation, bool reset_after) {
  const bool suspended_cleanly = audio_.BeginSuspend();
  mutation();
  if (reset_after) openaxe_reset(graph_, graph_sample_rate_, graph_block_);
  audio_.EndSuspend();
  if (!suspended_cleanly) {
    // BeginSuspend timed out waiting for the callback to observe the pause and
    // force-stopped the stream so this mutation could still run safely. The
    // stream is now open but not running - without this, audio would stay
    // silently (and permanently) dead until something else happened to call
    // Start() again (issue #43).
    WriteLog("bridge: suspend handshake timed out; restarting the audio stream");
    if (!audio_.Start()) {
      WriteLog("bridge: failed to restart audio stream after suspend timeout: " +
               audio_.LastError());
    }
  }
}

// Resolves a JS jack endpoint to a core block id: a number rail sentinel
// (-1/-2), a "-1"/"-2"/"IN"/"OUT" string, or a known block js id. Returns
// kUnknownBlock for anything unrecognised. Must run on the control thread
// (reads blocks_).
int32_t ResolveCoreId(const json& id_json, const std::map<std::string, BlockRecord>& blocks) {
  if (id_json.is_number()) return id_json.get<int32_t>();
  if (!id_json.is_string()) return kUnknownBlock;
  const std::string s = id_json.get<std::string>();
  if (s == "-1" || s == "IN") return OPENAXE_IN_RAIL;
  if (s == "-2" || s == "OUT") return OPENAXE_OUT_RAIL;
  const auto it = blocks.find(s);
  return it == blocks.end() ? kUnknownBlock : it->second.core_id;
}

std::string StudioBridge::GenBlockId() {
  return "block-" + std::to_string(auto_block_id_.fetch_add(1));
}

std::string StudioBridge::GenEdgeId() {
  return "edge-" + std::to_string(auto_edge_id_.fetch_add(1));
}

void StudioBridge::DropEdgesTouching(const std::string& block_id) {
  DropEdgesTouchingOn(block_id, edges_, edge_ids_, edge_ids_rev_);
}

void StudioBridge::DropEdgesTouchingOn(const std::string& block_id,
                                       std::map<std::string, EdgeRecord>& edges,
                                       std::map<std::string, int32_t>& edge_ids,
                                       std::map<int32_t, std::string>& edge_ids_rev) {
  // Called after core RemoveBlock already dropped the edges; this only cleans
  // up the bridge's own bookkeeping. Iterate a snapshot: erasing while
  // iterating would invalidate the map iterator.
  std::vector<std::string> doomed;
  for (const auto& [edge_id, edge] : edges) {
    const bool from_matches = edge.from_id.is_string() && edge.from_id.get<std::string>() == block_id;
    const bool to_matches = edge.to_id.is_string() && edge.to_id.get<std::string>() == block_id;
    if (from_matches || to_matches) doomed.push_back(edge_id);
  }
  for (const std::string& edge_id : doomed) {
    const auto it = edge_ids.find(edge_id);
    if (it != edge_ids.end()) {
      edge_ids_rev.erase(it->second);
      edge_ids.erase(it);
    }
    edges.erase(edge_id);
  }
}

// ── Staged-switching targets (issue #367) ────────────────────────────────

MutationTarget StudioBridge::LiveTarget() {
  MutationTarget target;
  target.graph = graph_;
  target.blocks = &blocks_;
  target.edges = &edges_;
  target.edge_ids = &edge_ids_;
  target.edge_ids_rev = &edge_ids_rev_;
  target.staged = false;
  return target;
}

void StudioBridge::MutateOn(const MutationTarget& target, const std::function<void()>& mutation,
                            bool reset_after) {
  if (!target.staged) {
    Mutate(mutation, reset_after);
    return;
  }
  // Staged engine: no suspend handshake (it is never processed before its
  // commit) and no stream restart dance - just run it on the control thread
  // and reset the staged graph directly.
  mutation();
  if (reset_after) openaxe_reset(target.graph, graph_sample_rate_, graph_block_);
}

bool StudioBridge::StagedTarget(MutationTarget* out) {
  if (staged_ == nullptr) return false;
  out->graph = staged_;
  out->blocks = &staged_blocks_;
  out->edges = &staged_edges_;
  out->edge_ids = &staged_edge_ids_;
  out->edge_ids_rev = &staged_edge_ids_rev_;
  out->staged = true;
  return true;
}

// Resolves a staged-capable handler's target from its "stage" flag: the live
// target, the staged target, or an error string when staging was requested
// but no staged graph is open. Must run on the control thread (reads the
// bookkeeping maps).
std::string StudioBridge::ResolveTarget(bool stage, MutationTarget* out) {
  if (!stage) {
    *out = LiveTarget();
    return "";
  }
  if (!StagedTarget(out)) return "no staged graph - call stageBegin first";
  return "";
}

openaxe::LiveGraph StudioBridge::Live(bool stage) {
  openaxe::LiveGraph live;
  live.silent = stage;
  live.format = [this](double* rate, int32_t* block) {
    Call([&] {
      *rate = graph_sample_rate_;
      *block = graph_block_;
    });
  };
  live.run = [this, stage](bool pause, const std::function<void(OpenAxeGraph*)>& call) {
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      if (pause) {
        MutateOn(target, [&] { call(target.graph); }, /*reset_after=*/false);
      } else {
        call(target.graph);
      }
    });
  };
  return live;
}

// ── Handlers ────────────────────────────────────────────────────────────

std::string StudioBridge::HandleVersion(const std::string&) {
  return json(openaxe::core::version()).dump();
}

std::string StudioBridge::HandleListDevices(const std::string&) {
  json out = json::array();
  for (const auto& d : audio_.ListDevices()) {
    out.push_back({{"id", d.id},
                   {"name", d.name},
                   {"api", d.api},
                   {"isDefault", d.is_default},
                   {"inputChannels", d.input_channels},
                   {"outputChannels", d.output_channels},
                   {"preferredSampleRate", d.preferred_sample_rate},
                   {"isInput", d.is_input},
                   {"isOutput", d.is_output}});
  }
  return out.dump();
}

std::string StudioBridge::HandleGetConfig(const std::string&) {
  // latencyFrames is miniaudio's reported device round-trip (capture +
  // playback internal periods), -1 when the backend can't report it or nothing
  // is open; the ms figure is derived from it so the UI can show real measured
  // latency rather than an estimate from the block size alone.
  const long latency_frames = audio_.IsOpen() ? audio_.StreamLatencyFrames() : -1;
  const double rate = audio_.SampleRate();
  json out = {{"ok", true},
              {"open", audio_.IsOpen()},
              {"running", audio_.IsRunning()},
              {"sampleRate", rate},
              {"bufferFrames", audio_.BufferFrames()},
              {"latencyFrames", latency_frames},
              {"latencyMs", latency_frames > 0 && rate > 0.0
                                ? 1000.0 * static_cast<double>(latency_frames) / rate
                                : -1.0},
              {"lastError", audio_.LastError()},
              {"cpuLoad", openaxe_get_cpu_load(graph_)}};
  return out.dump();
}

std::string StudioBridge::HandleOpen(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const unsigned int input_device = o.value("inputDeviceId", 0xFFFFFFFFu);
    const unsigned int output_device = o.value("outputDeviceId", 0xFFFFFFFFu);
    const double sample_rate = o.value("sampleRate", 48000.0);
    // 0 asks the device for the smallest block it supports (lowest possible
    // round-trip); anything else is a requested block size the backend may
    // still adjust. The reply reports what the stream will use: the requested
    // period, which miniaudio buffers to in-app when the device's native
    // period differs (the measured round-trip is latencyFrames/latencyMs).
    const unsigned int buffer_frames = o.value("bufferFrames", 128u);

    // Reopening while a previous stream is still live (device switch, or the
    // no-sound recovery poll retrying every few seconds) must not let
    // Open()/SetGraph() below race an in-flight openaxe_process call on
    // that old stream - both touch the same long-lived AudioEngine
    // (ext_in_l_/max_block_size_ etc., resized here and read every callback),
    // and ASAN has caught the resulting heap-buffer-overflow when a resize
    // and a Process() call interleave. BeginSuspend() is a no-op when nothing
    // is playing yet, which covers the common first-open case.
    audio_.BeginSuspend();
    if (!audio_.Open(input_device, output_device, sample_rate, buffer_frames)) {
      audio_.EndSuspend();
      return JsonError("open failed: " + audio_.LastError());
    }
    graph_sample_rate_ = audio_.SampleRate();
    graph_block_ = static_cast<int32_t>(audio_.BufferFrames());
    // Re-arm the graph at the stream's actual parameters. The old stream (if
    // any) is suspended and the new one isn't started yet, so no audio
    // thread can be touching the graph here.
    Call([this] { audio_.SetGraph(graph_, graph_sample_rate_, graph_block_); });
    audio_.EndSuspend();
    const long latency_frames = audio_.StreamLatencyFrames();
    return (json{{"ok", true},
                 {"sampleRate", audio_.SampleRate()},
                 {"bufferFrames", audio_.BufferFrames()},
                 {"latencyFrames", latency_frames},
                 {"latencyMs", latency_frames > 0 && audio_.SampleRate() > 0.0
                                   ? 1000.0 * static_cast<double>(latency_frames) / audio_.SampleRate()
                                   : -1.0}})
        .dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("open: ") + e.what());
  }
}

std::string StudioBridge::HandleClose(const std::string&) {
  audio_.Close();
  return (json{{"ok", true}}).dump();
}

std::string StudioBridge::HandleStart(const std::string&) {
  if (!audio_.Start()) return JsonError("start failed: " + audio_.LastError());
  return (json{{"ok", true}}).dump();
}

std::string StudioBridge::HandleStop(const std::string&) {
  if (!audio_.Stop()) return JsonError("stop failed: " + audio_.LastError());
  return (json{{"ok", true}}).dump();
}

std::string StudioBridge::HandleAddBlock(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string kind = o.value("kind", "");
    const int row = o.value("row", 0);
    const int col = o.value("col", 0);
    std::string js_id = o.value("id", "");
    if (js_id.empty()) js_id = GenBlockId();
    const bool stage = o.value("stage", false);

    const auto core_kind = WebToCoreKind(kind);
    if (!core_kind) return JsonError("unknown block kind: " + kind);

    std::string error;
    json out;
    Call([&] {
      MutationTarget target;
      if (!(error = ResolveTarget(stage, &target)).empty()) return;
      if (target.blocks->count(js_id)) {
        error = "block id already exists: " + js_id;
        return;
      }
      int32_t core_id = -1;
      MutateOn(target,
               [&] { core_id = openaxe_add_block(target.graph, *core_kind, row, col); }, true);
      if (core_id < 0) {
        error = "failed to add block";
        return;
      }
      (*target.blocks)[js_id] = BlockRecord{core_id, kind, row, col};
      out = json{{"ok", true}, {"id", js_id}};
    });
    return error.empty() ? out.dump() : JsonError(error);
  } catch (const std::exception& e) {
    return JsonError(std::string("addBlock: ") + e.what());
  }
}

std::string StudioBridge::HandleRemoveBlock(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const bool stage = o.value("stage", false);
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      MutateOn(target, [&] { openaxe_remove_block(target.graph, it->second.core_id); }, true);
      DropEdgesTouchingOn(js_id, *target.edges, *target.edge_ids, *target.edge_ids_rev);
      target.blocks->erase(it);
    });
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("removeBlock failed");
  }
}

std::string StudioBridge::HandleMoveBlock(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const int row = o.value("row", 0);
    const int col = o.value("col", 0);
    const bool stage = o.value("stage", false);
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      // Move only re-sorts execution order (AudioEngine::MoveBlock calls
      // RecomputeRouting, not Reset), so it needs no reallocation and must
      // not suspend/reset the audio thread - doing so made every param
      // change reset the whole engine (issue #62).
      MutateOn(target, [&] { openaxe_move_block(target.graph, it->second.core_id, row, col); },
               false);
      it->second.row = row;
      it->second.col = col;
    });
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("moveBlock failed");
  }
}

std::string StudioBridge::HandleConnect(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    std::string js_edge_id = o.value("id", "");
    if (js_edge_id.empty()) js_edge_id = GenEdgeId();
    const int from_port = o.value("fromPort", 0);
    const int to_port = o.value("toPort", 0);
    const bool stage = o.value("stage", false);

    std::string error;
    json out;
    Call([&] {
      MutationTarget target;
      if (!(error = ResolveTarget(stage, &target)).empty()) return;
      if (target.edges->count(js_edge_id)) {
        error = "edge id already exists: " + js_edge_id;
        return;
      }
      const int32_t from = ResolveCoreId(o.at("fromId"), *target.blocks);
      const int32_t to = ResolveCoreId(o.at("toId"), *target.blocks);
      if (from == kUnknownBlock || to == kUnknownBlock) {
        error = "unknown block in edge";
        return;
      }
      int32_t core_edge = -1;
      MutateOn(target,
               [&] {
                 core_edge = openaxe_connect(target.graph, from, from_port, to, to_port);
               },
               true);
      if (core_edge < 0) {
        error = "connection rejected";
        return;
      }
      (*target.edges)[js_edge_id] =
          EdgeRecord{o.at("fromId"), from_port, o.at("toId"), to_port};
      (*target.edge_ids)[js_edge_id] = core_edge;
      (*target.edge_ids_rev)[core_edge] = js_edge_id;
      out = json{{"ok", true}, {"id", js_edge_id}};
    });
    return error.empty() ? out.dump() : JsonError(error);
  } catch (const std::exception& e) {
    return JsonError(std::string("connect: ") + e.what());
  }
}

std::string StudioBridge::HandleDisconnect(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_edge_id = o.value("edgeId", "");
    const bool stage = o.value("stage", false);
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.edge_ids->find(js_edge_id);
      if (it == target.edge_ids->end()) return;
      MutateOn(target, [&] { openaxe_disconnect(target.graph, it->second); }, true);
      target.edge_ids_rev->erase(it->second);
      target.edge_ids->erase(it);
      target.edges->erase(js_edge_id);
    });
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("disconnect failed");
  }
}

// Resolves a param key (index number or symbol string) to an index, reading
// the block's param table on the control thread.
// A handful of the web UI's param keys are camelCase where the core's symbol is
// snake_case (the canonical casing - see packages/core/param_schema.json). The
// effect params were renamed on the web side to match (issue #41), but the amp's
// slim-size control kept its camelCase key, so it silently resolved to nothing
// on desktop. Translate here rather than renaming the web key, which would
// invalidate every saved preset.
const char* CoreSymbolAliasFor(const std::string& key) {
  if (key == "slimSize") return "slim_size";
  if (key == "irMix") return "ir_mix";
  if (key == "lowCut") return "low_cut";
  if (key == "highCut") return "high_cut";
  return nullptr;
}

int32_t ResolveParamIndex(const json& key, int32_t core_id, OpenAxeGraph* graph,
                          const std::map<std::string, BlockRecord>& blocks,
                          const std::string& js_id) {
  if (key.is_number()) return key.get<int32_t>();
  if (!key.is_string()) return -1;
  std::string symbol = key.get<std::string>();
  if (const char* alias = CoreSymbolAliasFor(symbol)) symbol = alias;
  const auto it = blocks.find(js_id);
  const int32_t count = it == blocks.end() ? 0 : openaxe_block_param_count(graph, core_id);
  for (int32_t i = 0; i < count; ++i) {
    const char* name = nullptr;
    const char* sym = nullptr;
    const char* unit = nullptr;
    float min = 0, max = 0;
    if (openaxe_block_param_info(graph, core_id, i, &name, &sym, &min, &max, &unit) &&
        sym && symbol == sym)
      return i;
  }
  return -1;
}

// The UI's reverb knobs are per-algorithm abstractions (roomSize/damping have
// no core symbol at all, and pre-delay is `delay` on Hall but `predelay` on
// Room), so they resolve through the core's own ReverbControl mapping rather
// than a symbol lookup. Returns -1 for anything that isn't one of them.
int32_t ReverbControlFor(const std::string& key) {
  if (key == "roomSize") return OPENAXE_REVERB_ROOM_SIZE;
  if (key == "damping") return OPENAXE_REVERB_DAMPING;
  if (key == "width") return OPENAXE_REVERB_WIDTH;
  if (key == "predelay") return OPENAXE_REVERB_PREDELAY;
  if (key == "spin") return OPENAXE_REVERB_SPIN;
  if (key == "wander") return OPENAXE_REVERB_WANDER;
  if (key == "earlySend") return OPENAXE_REVERB_EARLY_SEND;
  if (key == "dryLevel") return OPENAXE_REVERB_DRY_LEVEL;
  if (key == "wetLevel") return OPENAXE_REVERB_WET_LEVEL;
  if (key == "duck") return OPENAXE_REVERB_DUCK;
  return -1;
}

std::string StudioBridge::HandleSetParam(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const json& key = o.at("key");
    const float value = o.value("value", 0.0f);
    const bool stage = o.value("stage", false);

    // Reverb blocks: route the UI's control names through the core mapping
    // first. Before this, none of them resolved (the UI's camelCase names
    // aren't core symbols, and roomSize/damping aren't params at all), so the
    // desktop reverb had no working knobs beyond the algorithm selector.
    if (key.is_string()) {
      const int32_t control = ReverbControlFor(key.get<std::string>());
      if (control >= 0) {
        bool is_reverb = false;
        int32_t reverb_core_id = kUnknownBlock;
        OpenAxeGraph* reverb_graph = nullptr;
        Call([&] {
          MutationTarget target;
          if (!ResolveTarget(stage, &target).empty()) return;
          const auto it = target.blocks->find(js_id);
          if (it == target.blocks->end()) return;
          reverb_core_id = it->second.core_id;
          reverb_graph = target.graph;
          is_reverb = it->second.kind == "reverb";
        });
        if (reverb_core_id == kUnknownBlock)
          return JsonError(stage ? "no staged graph - call stageBegin first"
                                 : "unknown block: " + js_id);
        if (is_reverb) {
          if (stage) {
            // Staged engine: write on the control thread (it is never
            // processed before its commit, so no suspend needed).
            Call([&] {
              MutationTarget target;
              if (!ResolveTarget(true, &target).empty()) return;
              const auto it = target.blocks->find(js_id);
              if (it == target.blocks->end()) return;
              openaxe_set_reverb_control(target.graph, it->second.core_id,
                                         static_cast<OpenAxeReverbControl>(control), value);
            });
          } else {
            openaxe_set_reverb_control(
                reverb_graph, reverb_core_id, static_cast<OpenAxeReverbControl>(control), value);
          }
          return (json{{"ok", true}}).dump();
        }
      }
    }

    int32_t core_id = kUnknownBlock;
    OpenAxeGraph* target_graph = nullptr;
    int32_t index = -1;
    bool slim_size = false;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      core_id = it->second.core_id;
      target_graph = target.graph;
      index = ResolveParamIndex(key, core_id, target.graph, *target.blocks, js_id);
      if (index >= 0) {
        const char* name = nullptr;
        const char* sym = nullptr;
        const char* unit = nullptr;
        float min = 0, max = 0;
        if (openaxe_block_param_info(target.graph, core_id, index, &name, &sym, &min, &max,
                                     &unit) &&
            sym && std::strcmp(sym, "slim_size") == 0) {
          slim_size = true;
        }
      }
    });
    if (core_id == kUnknownBlock)
      return JsonError(stage ? "no staged graph - call stageBegin first" : "unknown block: " + js_id);
    if (index < 0) return JsonError("unknown param key");
    if (slim_size || stage) {
      // openaxe_set_param forwards the Amp-family slim-size param
      // synchronously into NAMCore, which may reallocate (issue #211) - it is
      // Tier 2, not the lock-free atomic write the rest of the param surface
      // is. Called straight from the webview thread it would race an in-flight
      // openaxe_process on the audio thread, so route it through the
      // control thread's suspend handshake like every other structural
      // mutation. Staged writes always take this path (no suspend - the
      // staged engine is never processed before its commit).
      //
      // A redundant resend (the UI replays the full params object on every
      // knob move, slim included) must not suspend: skip the mutation when the
      // live value is already what was asked for.
      OpenAxeGraph* graph = target_graph;
      Call([&] {
        MutationTarget target;
        if (!ResolveTarget(stage, &target).empty()) return;
        const auto it = target.blocks->find(js_id);
        if (it == target.blocks->end()) return;
        if (stage) {
          openaxe_set_param(target.graph, it->second.core_id, index, value);
        } else {
          if (openaxe_get_param(graph, core_id, index) == value) return;
          Mutate([&] { openaxe_set_param(graph, core_id, index, value); },
                 /*reset_after=*/false);
        }
      });
    } else {
      // openaxe_set_param is lock-free and thread-safe (see api.h).
      openaxe_set_param(target_graph, core_id, index, value);
    }
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setParam: ") + e.what());
  }
}

std::string StudioBridge::HandleGetParam(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const json& key = o.at("key");
    const bool stage = o.value("stage", false);

    int32_t core_id = kUnknownBlock;
    OpenAxeGraph* target_graph = nullptr;
    int32_t index = -1;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      core_id = it->second.core_id;
      target_graph = target.graph;
      index = ResolveParamIndex(key, core_id, target.graph, *target.blocks, js_id);
    });
    if (core_id == kUnknownBlock || index < 0) return JsonError("unknown block or param");
    return (json{{"ok", true}, {"value", openaxe_get_param(target_graph, core_id, index)}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("getParam: ") + e.what());
  }
}

std::string StudioBridge::HandleBlockInfo(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const bool stage = o.value("stage", false);

    json out;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      const BlockRecord& rec = it->second;
      const int32_t count = openaxe_block_param_count(target.graph, rec.core_id);
      json params = json::array();
      for (int32_t i = 0; i < count; ++i) {
        const char* name = nullptr;
        const char* symbol = nullptr;
        const char* unit = nullptr;
        float min = 0, max = 0;
        if (openaxe_block_param_info(target.graph, rec.core_id, i, &name, &symbol, &min, &max,
                                        &unit)) {
          params.push_back({{"index", i},
                            {"name", name ? name : ""},
                            {"symbol", symbol ? symbol : ""},
                            {"min", min},
                            {"max", max},
                            {"unit", unit ? unit : ""},
                            {"value", openaxe_get_param(target.graph, rec.core_id, i)}});
        }
      }
      out = json{{"ok", true},
                 {"id", js_id},
                 {"kind", rec.kind},
                 {"row", rec.row},
                 {"col", rec.col},
                 {"hasModel", openaxe_block_has_model(target.graph, rec.core_id) != 0},
                 {"paramCount", count},
                 {"params", params},
                 {"meter", openaxe_get_meter(target.graph, rec.core_id)}};
    });
    return out.empty() ? JsonError("unknown block: " + js_id) : out.dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("blockInfo: ") + e.what());
  }
}

std::string StudioBridge::HandleListBlocks(const std::string&) {
  json out = json::array();
  Call([&] {
    for (const auto& [js_id, rec] : blocks_) {
      out.push_back(
          {{"id", js_id}, {"kind", rec.kind}, {"row", rec.row}, {"col", rec.col}});
    }
  });
  return out.dump();
}

std::string StudioBridge::HandleListEdges(const std::string&) {
  json out = json::array();
  Call([&] {
    for (const auto& [edge_id, edge] : edges_) {
      out.push_back({{"id", edge_id},
                     {"from", {{"id", edge.from_id}, {"port", edge.from_port}}},
                     {"to", {{"id", edge.to_id}, {"port", edge.to_port}}}});
    }
  });
  return out.dump();
}

std::string StudioBridge::HandleLoadModel(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const bool stage = o.value("stage", false);

    int32_t core_id = kUnknownBlock;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it != target.blocks->end()) core_id = it->second.core_id;
    });
    if (core_id == kUnknownBlock)
      return JsonError(stage ? "no staged graph - call stageBegin first" : "unknown block: " + js_id);

    // Native modal picker (Win32 / AppleScript / zenity-kdialog). Runs on the

    const std::string path = PickModelFile();
    if (path.empty()) return (json{{"ok", false}, {"canceled", true}}).dump();

    // issue #69: reject an oversized model before the core reads it from disk
    // (mirrors the 32 MB web/native-IR caps - there is no native IR picker).
    std::error_code ec;
    const auto size = std::filesystem::file_size(path, ec);
    if (!ec && size > kMaxNamModelJsonBytes)
      return JsonError("loadModel: file too large (max 32 MB)");

    int result = OPENAXE_LOAD_FILE_NOT_FOUND;
    if (std::ifstream file(path, std::ios::binary); file) {
      const std::string text((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
      result = openaxe::LoadModelLive(Live(stage), core_id, o.value("channel", -1), text, {"", path});
    }
    return (json{{"ok", result == 0}, {"result", result}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("loadModel: ") + e.what());
  }
}

std::string StudioBridge::HandleLoadModelJson(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const std::string content = o.value("json", "");
    const bool stage = o.value("stage", false);
    if (content.size() > kMaxNamModelJsonBytes)
      return JsonError("loadModelJson: file too large (max 32 MB)");

    int32_t core_id = kUnknownBlock;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it != target.blocks->end()) core_id = it->second.core_id;
    });
    if (core_id == kUnknownBlock)
      return JsonError(stage ? "no staged graph - call stageBegin first" : "unknown block: " + js_id);

    const int result = openaxe::LoadModelLive(Live(stage), core_id, o.value("channel", -1), content,
                                              {o.value("name", ""), o.value("path", "")});
    return (json{{"ok", result == 0}, {"result", result}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("loadModelJson: ") + e.what());
  }
}

std::string StudioBridge::HandleUnloadModel(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const bool stage = o.value("stage", false);
    int32_t core_id = kUnknownBlock;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it != target.blocks->end()) core_id = it->second.core_id;
    });
    if (core_id != kUnknownBlock) openaxe::UnloadModelLive(Live(stage), core_id, o.value("channel", -1));
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("unloadModel failed");
  }
}

std::string StudioBridge::HandleSetSynthConfig(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const int32_t field = o.value("field", -1);
    const int32_t value = o.value("value", 0);
    const bool stage = o.value("stage", false);
    std::string error;
    Call([&] {
      MutationTarget target;
      error = ResolveTarget(stage, &target);
      if (!error.empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) {
        error = "unknown block: " + js_id;
        return;
      }
      // Real-time safe in the core (applied at the next buffer), so no
      // suspend handshake - unlike the reverb algorithm swap above.
      openaxe_set_synth_block_config(target.graph, it->second.core_id, field, value);
    });
    if (!error.empty()) return JsonError("setSynthConfig: " + error);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setSynthConfig: ") + e.what());
  }
}

// An FM Synth's whole patch at once: a note must not start on half of it.
std::string StudioBridge::HandleSetFmPatch(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const auto fields = o.value("fields", std::vector<int32_t>{});
    const auto params = o.value("params", std::vector<float>{});
    const bool stage = o.value("stage", false);
    std::string error;
    Call([&] {
      MutationTarget target;
      error = ResolveTarget(stage, &target);
      if (!error.empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) {
        error = "unknown block: " + js_id;
        return;
      }
      if (!openaxe_set_fm_synth_patch(target.graph, it->second.core_id, fields.data(),
                                      static_cast<int32_t>(fields.size()), params.data(),
                                      static_cast<int32_t>(params.size()))) {
        error = "refused for " + js_id;
      }
    });
    if (!error.empty()) return JsonError("setFmPatch: " + error);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setFmPatch: ") + e.what());
  }
}

std::string StudioBridge::HandleSetFmSolo(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const int32_t op = o.value("op", -1);
    int32_t core_id = -1;
    Call([&] {
      const auto it = blocks_.find(js_id);
      if (it != blocks_.end()) core_id = it->second.core_id;
    });
    if (core_id < 0 || !openaxe_set_fm_solo(graph_, core_id, op)) {
      return JsonError("setFmSolo: not an FM Synth: " + js_id);
    }
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setFmSolo: ") + e.what());
  }
}

std::string StudioBridge::HandleFmOperatorLevels(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    int32_t core_id = -1;
    Call([&] {
      const auto it = blocks_.find(js_id);
      if (it != blocks_.end()) core_id = it->second.core_id;
    });
    std::array<float, 6> levels{};
    if (core_id < 0 || !openaxe_get_fm_operator_levels(graph_, core_id, levels.data())) {
      return JsonError("fmOperatorLevels: not an FM Synth: " + js_id);
    }
    return (json{{"ok", true}, {"levels", levels}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("fmOperatorLevels: ") + e.what());
  }
}

// The Looper's buttons on screen, and a pedal only the UI can hear (the camera).
std::string StudioBridge::HandleLooperPedal(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    openaxe_looper_pedal(graph_, o.value("command", -1), o.value("pressed", true), o.value("hasRelease", false), 0);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("looperPedal: ") + e.what());
  }
}

std::string StudioBridge::HandleLooperStatus(const std::string& /*req*/) {
  std::vector<int32_t> fields(OPENAXE_LOOPER_STATUS_FIELD_COUNT);
  if (!openaxe_looper_status(graph_, fields.data(), OPENAXE_LOOPER_STATUS_FIELD_COUNT)) {
    return (json{{"ok", true}, {"status", nullptr}}).dump();
  }
  return (json{{"ok", true}, {"status", fields}}).dump();
}

std::string StudioBridge::HandleSynthTracking(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    int32_t core_id = -1;
    Call([&] {
      const auto it = blocks_.find(js_id);
      if (it != blocks_.end()) core_id = it->second.core_id;
    });
    float hz = 0.0f;
    float confidence = 0.0f;
    int32_t gate = 0;
    if (core_id < 0 || !openaxe_get_synth_block_tracking(graph_, core_id, &hz, &confidence, &gate)) {
      return JsonError("synthTracking: not a synth block: " + js_id);
    }
    return (json{{"ok", true}, {"hz", hz}, {"confidence", confidence}, {"gate", gate != 0}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("synthTracking: ") + e.what());
  }
}

std::string StudioBridge::HandleSetReverbAlgorithm(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const std::string name = o.value("algorithm", "");
    static const std::pair<const char*, OpenAxeReverbAlgorithm> kAlgos[] = {
        {"hall", OPENAXE_REVERB_HALL},
        {"room", OPENAXE_REVERB_ROOM},
        {"plate", OPENAXE_REVERB_PLATE},
        {"earlyReflections", OPENAXE_REVERB_EARLY_REFLECTIONS},
        {"spring", OPENAXE_REVERB_SPRING},
        // The web UI sends the kebab-case option value verbatim
        // (paramSchema.ts -> NativeBlock::setParams), so this spelling is the
        // one that actually arrives. Only "earlyReflections" was accepted, which
        // made selecting Early Reflections a JsonError("unknown reverb algorithm")
        // and a silent no-op on desktop and in the plugin. Both are accepted so
        // an older client keeps working.
        {"early-reflections", OPENAXE_REVERB_EARLY_REFLECTIONS},
    };
    const auto algo = MapByName(name, kAlgos, std::size(kAlgos));
    if (!algo) return JsonError("unknown reverb algorithm: " + name);
    const bool stage = o.value("stage", false);
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      // Redundant resend: the UI replays each block's full params object on
      // every knob move, so setReverbAlgorithm arrives on every drag even
      // when the algorithm never changed. The core no-ops the swap itself,
      // but the suspend handshake here would still fire - a silent dropout on
      // every knob move. Track the last-applied value and skip the mutation
      // (and its suspend) entirely when it hasn't changed.
      if (openaxe_scenes_enabled(target.graph) &&
          openaxe_select_reverb_algorithm(target.graph, it->second.core_id, *algo)) {
        return;  // per scene, and without a gap: no suspend, nothing to remember
      }
      if (it->second.reverb_algorithm == static_cast<int32_t>(*algo)) return;
      MutateOn(target,
               [&] { openaxe_set_reverb_algorithm(target.graph, it->second.core_id, *algo); },
               /*reset_after=*/false);
      it->second.reverb_algorithm = static_cast<int32_t>(*algo);
    });
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setReverbAlgorithm: ") + e.what());
  }
}

std::string StudioBridge::HandleSetDelayModel(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const std::string name = o.value("model", "");
    static const std::pair<const char*, OpenAxeDelayModel> kModels[] = {
        {"digital", OPENAXE_DELAY_DIGITAL},
        {"analog", OPENAXE_DELAY_ANALOG},
        {"tape", OPENAXE_DELAY_TAPE},
    };
    const auto model = MapByName(name, kModels, std::size(kModels));
    if (!model) return JsonError("unknown delay model: " + name);
    const bool stage = o.value("stage", false);
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      // Same redundant-resend guard as setReverbAlgorithm: skip the mutation
      // (and its suspend handshake) when the model didn't change, instead of
      // dropping a silent silence-gap on every knob move.
      if (openaxe_scenes_enabled(target.graph) &&
          openaxe_select_delay_model(target.graph, it->second.core_id, *model)) {
        return;
      }
      if (it->second.delay_model == static_cast<int32_t>(*model)) return;
      MutateOn(target, [&] { openaxe_set_delay_model(target.graph, it->second.core_id, *model); },
             /*reset_after=*/false);
      it->second.delay_model = static_cast<int32_t>(*model);
    });
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setDelayModel: ") + e.what());
  }
}

// Send/Return relay link (issue #566): a Send's bus, or the bus a Return
// reads (0 = unlinked). No last-applied memo like the reverb/delay selectors:
// the core may change a block's link on its own (a bus swap, or a removed
// Send unlinking its Returns), and NativeBlock already forwards only values
// that changed, so the mutation runs only on a real edit.
std::string StudioBridge::HandleSetRelayLink(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const int32_t link = o.value("link", 0);
    const bool stage = o.value("stage", false);
    bool ok = false;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      MutateOn(target,
               [&] { ok = openaxe_set_relay_link(target.graph, it->second.core_id, link) == 1; },
               /*reset_after=*/false);
    });
    if (!ok) return JsonError("setRelayLink: refused");
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setRelayLink: ") + e.what());
  }
}

// Hardware I/O of a Send/Return relay (issue #566): the code the core
// takes (0 = none, 1..16 mono channel, OPENAXE_RELAY_HW_PAIR_BASE + N pair).
// The audio flows through openaxe_process_io in AudioIO's callback.
std::string StudioBridge::HandleSetRelayHardware(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const int32_t code = o.value("code", 0);
    const bool stage = o.value("stage", false);
    bool ok = false;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      MutateOn(target,
               [&] { ok = openaxe_set_relay_hardware(target.graph, it->second.core_id, code) == 1; },
               /*reset_after=*/false);
    });
    if (!ok) return JsonError("setRelayHardware: refused");
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setRelayHardware: ") + e.what());
  }
}

// Mute a relay's output (issue #566). The flag is atomic in the core, but it
// goes through MutateOn like the other relay calls so a staged target works.
std::string StudioBridge::HandleSetRelayMuted(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const bool muted = o.value("muted", false);
    const bool stage = o.value("stage", false);
    bool ok = false;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      MutateOn(target,
               [&] {
                 ok = openaxe_set_relay_muted(target.graph, it->second.core_id, muted ? 1 : 0) == 1;
               },
               /*reset_after=*/false);
    });
    if (!ok) return JsonError("setRelayMuted: refused");
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setRelayMuted: ") + e.what());
  }
}

// Delay compensation for a hardware Return (issue #566). Rebuilds the
// routing's delay lines, so it runs with the audio callback paused.
std::string StudioBridge::HandleSetRelayCompensation(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const float ms = o.value("ms", 0.0f);
    const bool stage = o.value("stage", false);
    bool ok = false;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      MutateOn(target,
               [&] {
                 ok = openaxe_set_relay_compensation(target.graph, it->second.core_id, ms) == 1;
               },
               /*reset_after=*/false);
    });
    if (!ok) return JsonError("setRelayCompensation: refused");
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setRelayCompensation: ") + e.what());
  }
}

// Hardware latency ping (issue #566). Start allocates the probe and the
// recording, so it runs with the audio callback paused (MutateOn).
std::string StudioBridge::HandleRelayPingStart(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const int32_t out_code = o.value("out", 0);
    const int32_t in_code = o.value("in", 0);
    bool ok = false;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(/*stage=*/false, &target).empty()) return;
      MutateOn(target, [&] { ok = openaxe_relay_ping_start(target.graph, out_code, in_code) == 1; },
               /*reset_after=*/false);
    });
    if (!ok) return JsonError("relayPingStart: refused");
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("relayPingStart: ") + e.what());
  }
}

std::string StudioBridge::HandleRelayPingPoll(const std::string&) {
  int32_t state = OPENAXE_RELAY_PING_FAILED;
  int32_t samples = 0;
  double ms = 0.0;
  float correlation = 0.0f;
  Call([&] { state = openaxe_relay_ping_poll(graph_, &samples, &ms, &correlation); });
  return (json{{"ok", true},
               {"state", state},
               {"latencySamples", samples},
               {"latencyMs", ms},
               {"correlation", correlation}})
      .dump();
}

std::string StudioBridge::HandleSetBypass(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const bool bypassed = o.value("bypassed", false);
    const bool stage = o.value("stage", false);
    // Real-time-safe atomic - no Mutate()/suspend handshake needed, only the
    // Call() to safely resolve js_id (control-thread bookkeeping). Staged
    // writes land on the never-processed staged engine - equally safe.
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      openaxe_set_bypass(target.graph, it->second.core_id, bypassed ? 1 : 0);
    });
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setBypass: ") + e.what());
  }
}

// { blockId, input?, output? } - the UI's per-block Input/Output knobs. These
// are core I/O trims, deliberately not the Amp family's input_level/
// output_level params: those hold the loaded model's dBu calibration, so
// routing a volume knob there recalibrated the amp instead of trimming it
// (and a knob at 0 meant "0 dBu" = unity, not silence). Omitted keys are left
// untouched so a UI that only moves one knob doesn't reset the other.
std::string StudioBridge::HandleSetBlockTrim(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const bool has_input = o.contains("input") && o["input"].is_number();
    const bool has_output = o.contains("output") && o["output"].is_number();
    const float input = has_input ? o["input"].get<float>() : 1.0f;
    const float output = has_output ? o["output"].get<float>() : 1.0f;
    const bool stage = o.value("stage", false);
    bool found = false;
    // Real-time-safe atomics - no Mutate()/suspend handshake needed, only the
    // Call() to resolve js_id (control-thread bookkeeping).
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it == target.blocks->end()) return;
      found = true;
      if (has_input) openaxe_set_block_input_trim(target.graph, it->second.core_id, input);
      if (has_output) openaxe_set_block_output_trim(target.graph, it->second.core_id, output);
    });
    if (!found) return JsonError("setBlockTrim: unknown block " + js_id);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setBlockTrim: ") + e.what());
  }
}

// Decode standard base64 (RFC 4648, with or without padding). The webview bridge
// marshals arguments as JSON, and an IR is a few hundred kilobytes of binary - a
// JSON array of numbers would be several times larger and slower to parse, so the
// UI sends base64 and this turns it back into bytes.
std::vector<uint8_t> DecodeBase64(const std::string& text) {
  static constexpr char kAlphabet[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  int8_t table[256];
  std::fill(std::begin(table), std::end(table), static_cast<int8_t>(-1));
  for (int i = 0; i < 64; ++i) table[static_cast<unsigned char>(kAlphabet[i])] = static_cast<int8_t>(i);

  std::vector<uint8_t> out;
  out.reserve(text.size() * 3 / 4);
  uint32_t accumulator = 0;
  int bits = 0;
  for (const char c : text) {
    if (c == '=') break;
    const int8_t value = table[static_cast<unsigned char>(c)];
    if (value < 0) continue;  // skip whitespace/newlines rather than failing
    accumulator = (accumulator << 6) | static_cast<uint32_t>(value);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<uint8_t>((accumulator >> bits) & 0xFF));
    }
  }
  return out;
}

std::string EncodeBase64(const uint8_t* data, size_t size) {
  static constexpr char kAlphabet[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((size + 2) / 3) * 4);
  for (size_t i = 0; i < size; i += 3) {
    const uint32_t b0 = data[i];
    const uint32_t b1 = (i + 1 < size) ? data[i + 1] : 0;
    const uint32_t b2 = (i + 2 < size) ? data[i + 2] : 0;
    const uint32_t triple = (b0 << 16) | (b1 << 8) | b2;
    out.push_back(kAlphabet[(triple >> 18) & 0x3F]);
    out.push_back(kAlphabet[(triple >> 12) & 0x3F]);
    out.push_back((i + 1 < size) ? kAlphabet[(triple >> 6) & 0x3F] : '=');
    out.push_back((i + 2 < size) ? kAlphabet[triple & 0x3F] : '=');
  }
  return out;
}

// { blockId, wavBase64 } - install a cab IR from the bytes of a WAV file. The
// core decodes and resamples it (openaxe_load_ir_wav), so this handler only
// has to get the bytes across and serialize the mutation like any other.
std::string StudioBridge::HandleLoadIrWav(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const std::string encoded = o.value("wavBase64", "");
    const bool stage = o.value("stage", false);
    if (encoded.empty()) return JsonError("loadIrWav: no wav data");

    const std::vector<uint8_t> bytes = DecodeBase64(encoded);
    if (bytes.empty()) return JsonError("loadIrWav: could not decode the base64 payload");
    if (bytes.size() > kMaxIrWavBytes)
      return JsonError("loadIrWav: file too large (max 8 MB)");
    // A cab IR is a WAV container - reject anything that isn't RIFF/WAVE before
    // the core tries to decode it (issue #69).
    if (bytes.size() < 12 || std::memcmp(bytes.data(), "RIFF", 4) != 0 ||
        std::memcmp(bytes.data() + 8, "WAVE", 4) != 0)
      return JsonError("loadIrWav: not a WAV file");

    int32_t core_id = kUnknownBlock;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it != target.blocks->end()) core_id = it->second.core_id;
    });
    if (core_id == kUnknownBlock)
      return JsonError(stage ? "no staged graph - call stageBegin first" : "unknown block: " + js_id);

    const int frames =
        openaxe::LoadIrLive(Live(stage), core_id, o.value("channel", -1), bytes.data(), bytes.size(),
                            {o.value("name", ""), o.value("path", "")});
    if (frames == 0) return JsonError("loadIrWav: the core could not decode this file");
    return (json{{"ok", true}, {"frames", frames}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("loadIrWav: ") + e.what());
  }
}

// { blockId } - drop a cab block's IR; it passes audio through again.
std::string StudioBridge::HandleUnloadIr(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string js_id = o.value("blockId", "");
    const bool stage = o.value("stage", false);
    int32_t core_id = kUnknownBlock;
    Call([&] {
      MutationTarget target;
      if (!ResolveTarget(stage, &target).empty()) return;
      const auto it = target.blocks->find(js_id);
      if (it != target.blocks->end()) core_id = it->second.core_id;
    });
    if (core_id == kUnknownBlock) return JsonError("unloadIr: unknown block " + js_id);
    openaxe::UnloadIrLive(Live(stage), core_id, o.value("channel", -1));
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("unloadIr: ") + e.what());
  }
}

// ── Gapless staged switching (issue #367) ────────────────────────────────
// stageBegin opens a second core graph the UI builds the next rig into (every
// mutation handler above accepts "stage": true); stageCommit crossfades it
// live via openaxe_staged_graph_commit - lock-free with respect to the audio
// thread, so unlike every other structural mutation it needs NO suspend
// handshake; the model-parse cost still runs on the control thread, but audio
// keeps playing through the live graph meanwhile.

std::string StudioBridge::HandleStageBegin(const std::string&) {
  try {
    std::string error;
    Call([&] {
      if (staged_ != nullptr) {
        openaxe_graph_destroy(staged_);
        staged_ = nullptr;
      }
      staged_blocks_.clear();
      staged_edges_.clear();
      staged_edge_ids_.clear();
      staged_edge_ids_rev_.clear();
      staged_ = openaxe_staged_graph_create(graph_);
      if (staged_ == nullptr) {
        error = "stageBegin: the core refused a staged graph";
        return;
      }
      openaxe_reset(staged_, graph_sample_rate_, graph_block_);
    });
    return error.empty() ? (json{{"ok", true}}).dump() : JsonError(error);
  } catch (const std::exception& e) {
    return JsonError(std::string("stageBegin: ") + e.what());
  }
}

std::string StudioBridge::HandleStageCommit(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const int fade_ms = o.value("fadeMs", 25);
    const int drain_ms = o.value("drainMs", 500);
    // 1 committed, -1 busy (retry), 0 rejected (staged kept for retry/discard).
    int rc = 0;
    std::string error;
    Call([&] {
      if (staged_ == nullptr) {
        error = "no staged graph - call stageBegin first";
        return;
      }
      // With no stream running, process() is not there to pick the new rig up:
      // edits would go to the old one, the next commit would be busy, and opening
      // a stream (which resets the graph) would drop the switch. Finish it here
      // instead - there is nothing to crossfade.
      const bool stopped = audio_.RunWhileStopped([&] {
        FinishSwitch(graph_, graph_sample_rate_, graph_block_);
        rc = openaxe_staged_graph_commit(graph_, staged_, 1, 0);
        if (rc == 1) FinishSwitch(graph_, graph_sample_rate_, graph_block_);
      });
      if (!stopped) rc = openaxe_staged_graph_commit(graph_, staged_, fade_ms, drain_ms);
      if (rc == 1) {
        // The commit consumed the staged handle: the live core graph IS the
        // staged engine now, so adopt the staged bookkeeping wholesale.
        blocks_ = std::move(staged_blocks_);
        edges_ = std::move(staged_edges_);
        edge_ids_ = std::move(staged_edge_ids_);
        edge_ids_rev_ = std::move(staged_edge_ids_rev_);
        staged_blocks_.clear();
        staged_edges_.clear();
        staged_edge_ids_.clear();
        staged_edge_ids_rev_.clear();
        staged_ = nullptr;
      }
    });
    if (!error.empty()) return JsonError(error);
    if (rc == 1) return (json{{"ok", true}}).dump();
    if (rc == -1)
      return (json{{"ok", false}, {"busy", true},
                   {"error", "a previous switch is still fading/draining - retry"}})
          .dump();
    return JsonError("stageCommit: the core rejected this staged commit");
  } catch (const std::exception& e) {
    return JsonError(std::string("stageCommit: ") + e.what());
  }
}

std::string StudioBridge::HandleStageDiscard(const std::string&) {
  try {
    Call([&] {
      if (staged_ != nullptr) {
        openaxe_graph_destroy(staged_);
        staged_ = nullptr;
      }
      staged_blocks_.clear();
      staged_edges_.clear();
      staged_edge_ids_.clear();
      staged_edge_ids_rev_.clear();
    });
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("stageDiscard: ") + e.what());
  }
}

std::string StudioBridge::HandleScenes(const std::string& req) {
  using Handler = std::string (StudioBridge::*)(const std::string&);
  // What a scene has settings for. Everything else is shared by all scenes.
  static const std::map<std::string, Handler> kWrites = {
      {"setParam", &StudioBridge::HandleSetParam},
      {"setBypass", &StudioBridge::HandleSetBypass},
      {"setBlockTrim", &StudioBridge::HandleSetBlockTrim},
      {"setReverbAlgorithm", &StudioBridge::HandleSetReverbAlgorithm},
      {"setDelayModel", &StudioBridge::HandleSetDelayModel},
      {"setSynthConfig", &StudioBridge::HandleSetSynthConfig},
      {"setFmPatch", &StudioBridge::HandleSetFmPatch},
      {"setRelayMuted", &StudioBridge::HandleSetRelayMuted},
  };
  // Channels (issue #730): which one the block is on, and the settings of one.
  const auto run_writes = [this](const json& writes, bool stage) {
    for (json write : writes) {
      if (!write.is_object()) continue;
      const auto handler = kWrites.find(write.value("method", ""));
      if (handler == kWrites.end()) continue;
      write["stage"] = stage;
      // The handlers answer errors in JSON, so this always reaches the end.
      (this->*handler->second)(json::array({write}).dump());
    }
  };
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string op = o.value("op", "");
    const int32_t scene = o.value("scene", -1);
    const bool stage = o.value("stage", false);
    std::string error;
    json out{{"ok", true}};
    Call([&] {
      MutationTarget target;
      if (!(error = ResolveTarget(stage, &target)).empty()) return;
      OpenAxeGraph* graph = target.graph;
      if (op == "enable") {
        const bool channels = o.value("channels", false);
        if (!openaxe_scenes_enabled(graph) || channels != (openaxe_channels_enabled(graph) == 1)) {
          MutateOn(target, [&] {
            // A rig that is empty again, after a power off, can change; one with blocks stays.
            if (channels) openaxe_enable_channels(graph);
            else openaxe_disable_channels(graph);
            openaxe_enable_scenes(graph);
          }, /*reset_after=*/false);
        }
        out["channels"] = openaxe_channels_enabled(graph) == 1;
        out["current"] = openaxe_current_scene(graph);
        for (int32_t s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
          out["levels"].push_back(openaxe_get_scene_level(graph, s));
        }
        return;
      }
      if (op == "selectChannel" || op == "writeChannel" || op == "setChannelLoading" || op == "clearChannel") {
        const auto it = target.blocks->find(o.value("blockId", ""));
        const int32_t channel = o.value("channel", -1);
        const int32_t block = it != target.blocks->end() ? it->second.core_id : kUnknownBlock;
        int32_t ok = 0;
        if (block == kUnknownBlock) {
          ok = 0;
        } else if (op == "selectChannel") {
          ok = openaxe_select_channel(graph, block, channel);
        } else if (op == "setChannelLoading") {
          ok = openaxe_set_channel_loading(graph, block, channel, o.value("loading", false) ? 1 : 0);
        } else if (op == "clearChannel") {
          ok = openaxe_clear_channel(graph, block, channel);
        } else if ((ok = openaxe_begin_channel_edit(graph, block, channel)) == 1) {
          run_writes(o.value("writes", json::array()), stage);
          openaxe_end_channel_edit(graph);
        }
        if (ok != 1) error = "no such channel";
      } else if (!openaxe_scenes_enabled(graph) || scene < 0 || scene >= OPENAXE_SCENE_COUNT) {
        error = "no such scene";
      } else if (op == "recall") {
        openaxe_recall_scene(graph, scene);
      } else if (op == "setLevel") {
        openaxe_set_scene_level(graph, scene, o.value("level", 1.0f));
      } else if (op == "setLabel") {
        openaxe_set_scene_label(graph, scene, o.value("name", "").c_str());
      } else if (op == "write") {
        if (!openaxe_begin_scene_edit(graph, scene)) {
          error = "another scene is being written";
          return;
        }
        run_writes(o.value("writes", json::array()), stage);
        for (const json& choice : o.value("channels", json::array())) {
          const auto it = target.blocks->find(choice.value("blockId", ""));
          if (it != target.blocks->end()) {
            openaxe_select_channel(graph, it->second.core_id, choice.value("channel", -1));
          }
        }
        openaxe_end_scene_edit(graph);
      } else {
        error = "unknown op: " + op;
      }
    });
    return error.empty() ? out.dump() : JsonError("scenes: " + error);
  } catch (const std::exception& e) {
    return JsonError(std::string("scenes: ") + e.what());
  }
}

std::string StudioBridge::HandleSwitchActive(const std::string&) {
  try {
    // openaxe_switch_active only reads the commit atomics - safe straight
    // from the webview thread like the meters.
    const bool active = openaxe_switch_active(graph_) != 0;
    return (json{{"ok", true}, {"active", active}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("switchActive: ") + e.what());
  }
}

std::string StudioBridge::HandleSetInputGain(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    // Straight to AudioIO, not through Mutate(): the gain is a lone atomic the
    // audio callback reads, so there is no graph state to suspend around.
    audio_.SetInputGain(o.value("gain", 1.0f));
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setInputGain: ") + e.what());
  }
}

std::string StudioBridge::HandleSetInputChannel(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    // Straight to AudioIO like the input gain above: a lone atomic the audio
    // callback reads, so no suspend handshake is needed. An unknown mode
    // degrades to stereo passthrough rather than failing (see
    // InputChannelModeFromName). The UI store stays the authority here -
    // unlike the plugin this shell has no per-project state chunk, so the
    // open reply deliberately does NOT echo a mode back for the UI to adopt.
    audio_.SetInputChannelMode(o.value("mode", ""));
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setInputChannel: ") + e.what());
  }
}

std::string StudioBridge::HandleSetOutputChannel(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    audio_.SetOutputChannelMode(o.value("mode", ""));
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setOutputChannel: ") + e.what());
  }
}

std::string StudioBridge::HandleSetMasterLevel(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    openaxe_set_master_level(graph_, o.value("level", 1.0f));
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setMasterLevel: ") + e.what());
  }
}

std::string StudioBridge::HandleSetRailInputConfig(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const int port = o.value("port", 0);
    const int hw_code = o.value("hwCode", 0);
    const float trim = o.value("trim", 1.0f);
    const bool muted = o.value("muted", false);
    openaxe_set_rail_input_config(graph_, port, hw_code, trim, muted ? 1 : 0);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setRailInputConfig: ") + e.what());
  }
}

std::string StudioBridge::HandleSetRailOutputConfig(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const int port = o.value("port", 0);
    const int hw_code = o.value("hwCode", 0);
    const float level = o.value("level", 1.0f);
    const bool muted = o.value("muted", false);
    openaxe_set_rail_output_config(graph_, port, hw_code, level, muted ? 1 : 0);
    openaxe_set_rail_output_low_latency(graph_, port, o.value("lowLatency", false) ? 1 : 0);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setRailOutputConfig: ") + e.what());
  }
}

std::string StudioBridge::HandleSetModelOversampling(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const int32_t on = o.value("on", false) ? 1 : 0;
    Call([&] {
      if (openaxe_get_model_oversampling(graph_) == on) return;
      MutateOn(LiveTarget(), [&] { openaxe_set_model_oversampling(graph_, on); }, /*reset_after=*/false);
    });
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setModelOversampling: ") + e.what());
  }
}

std::string StudioBridge::HandleSetRailLiveState(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    openaxe_set_rail_live_state(graph_, o.value("auditionPort", -1),
                                o.value("liveMuted", false) ? 1 : 0);
    audio_.SetTunerPort(o.value("tunerPort", 0));
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setRailLiveState: ") + e.what());
  }
}

std::string StudioBridge::HandleMetronome(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string op = o.value("op", "");
    OpenAxeMetronome* met = audio_.Metronome();
    if (!met) return JsonError("metronome: unavailable");
    if (op == "setEnabled") {
      openaxe_metronome_set_enabled(met, o.value("enabled", false) ? 1 : 0);
      return (json{{"ok", true}}).dump();
    }
    if (op == "setBpm") {
      openaxe_metronome_set_bpm(met, o.value("bpm", 120.0f));
      return (json{{"ok", true}}).dump();
    }
    if (op == "setTimeSignature") {
      openaxe_metronome_set_time_signature(met, o.value("numerator", 4),
                                           o.value("denominator", 4));
      return (json{{"ok", true}}).dump();
    }
    if (op == "setVolume") {
      openaxe_metronome_set_volume(met, o.value("volume", 0.5f));
      return (json{{"ok", true}}).dump();
    }
    if (op == "status") {
      return (json{{"ok", true},
                   {"enabled", openaxe_metronome_is_enabled(met) != 0},
                   {"meter", openaxe_metronome_get_meter(met)}})
          .dump();
    }
    return JsonError("metronome: unknown op " + op);
  } catch (const std::exception& e) {
    return JsonError(std::string("metronome: ") + e.what());
  }
}

std::string StudioBridge::HandleGlobalMixer(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string op = o.value("op", "");
    OpenAxeGlobalMixer* mix = audio_.GlobalMixer();
    if (!mix) return JsonError("globalMixer: unavailable");
    if (op == "setChannelLevel") {
      openaxe_global_mixer_set_channel_level(mix, o.value("channel", 0), o.value("level", 1.0f));
      return (json{{"ok", true}}).dump();
    }
    if (op == "setChannelPan") {
      openaxe_global_mixer_set_channel_pan(mix, o.value("channel", 0), o.value("pan", 0.0f));
      return (json{{"ok", true}}).dump();
    }
    if (op == "setChannelMute") {
      openaxe_global_mixer_set_channel_mute(mix, o.value("channel", 0),
                                            o.value("muted", false) ? 1 : 0);
      return (json{{"ok", true}}).dump();
    }
    if (op == "setChannelSolo") {
      openaxe_global_mixer_set_channel_solo(mix, o.value("channel", 0),
                                            o.value("solo", false) ? 1 : 0);
      return (json{{"ok", true}}).dump();
    }
    if (op == "setChannelOutputPort") {
      openaxe_global_mixer_set_channel_output_port(mix, o.value("channel", 0),
                                                   o.value("port", 0));
      return (json{{"ok", true}}).dump();
    }
    if (op == "setMasterLevel") {
      openaxe_global_mixer_set_master_level(mix, o.value("level", 1.0f));
      return (json{{"ok", true}}).dump();
    }
    if (op == "setMasterMute") {
      openaxe_global_mixer_set_master_mute(mix, o.value("muted", false) ? 1 : 0);
      return (json{{"ok", true}}).dump();
    }
    if (op == "setLimiter") {
      openaxe_global_mixer_set_limiter(mix, o.value("enabled", false) ? 1 : 0);
      return (json{{"ok", true}}).dump();
    }
    if (op == "reset") {
      openaxe_global_mixer_reset_params(mix);
      return (json{{"ok", true}}).dump();
    }
    if (op == "meters") {
      json channels = json::array();
      for (int c = 0; c < OPENAXE_GMIX_CHANNEL_COUNT; ++c) {
        channels.push_back(json::array({openaxe_global_mixer_get_channel_meter(mix, c, 0),
                                        openaxe_global_mixer_get_channel_meter(mix, c, 1)}));
      }
      return (json{{"ok", true},
                   {"channels", std::move(channels)},
                   {"master", json::array({openaxe_global_mixer_get_master_meter(mix, 0),
                                           openaxe_global_mixer_get_master_meter(mix, 1)})}})
          .dump();
    }
    return JsonError("globalMixer: unknown op " + op);
  } catch (const std::exception& e) {
    return JsonError(std::string("globalMixer: ") + e.what());
  }
}

// ── MIDI input (issue #594) ──────────────────────────────────────────────

std::string StudioBridge::HandleMidiInputs(const std::string& /*req*/) {
  try {
    bool available = false;
    std::string backend;
    {
      std::lock_guard<std::mutex> lock(midi_mutex_);
      if (!midi_input_) {
        midi_input_ = std::make_unique<MidiInput>(*midi_router_);
        if (!midi_input_->Start()) WriteLog("midi: no MIDI backend available");
      }
      backend = midi_input_->Backend();
      available = !backend.empty();
    }
    json inputs = json::array();
    for (const MidiPortInfo& port : midi_router_->Ports()) {
      inputs.push_back({{"id", port.id}, {"name", port.name}});
    }
    const std::string selected = midi_router_->Selected();
    return (json{{"ok", true},
                 {"available", available},
                 {"backend", backend},
                 {"inputs", inputs},
                 {"version", midi_router_->PortsVersion()},
                 {"selected", selected.empty() ? json(nullptr) : json(selected)}})
        .dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("midiInputs: ") + e.what());
  }
}

std::string StudioBridge::HandleMidiSelectInput(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const auto it = o.find("id");
    midi_router_->Select(it != o.end() && it->is_string() ? it->get<std::string>() : std::string());
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("midiSelectInput: ") + e.what());
  }
}

std::string StudioBridge::HandleMidiSetDevices(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const bool default_enabled = o.value("defaultEnabled", true);
    std::unordered_map<std::string, MidiPortRouting> rules;
    const auto devices_it = o.find("devices");
    if (devices_it != o.end() && devices_it->is_array()) {
      for (const json& d : *devices_it) {
        if (!d.is_object()) continue;
        const std::string id = d.value("id", std::string());
        if (id.empty()) continue;
        MidiPortRouting rule;
        rule.enabled = d.value("enabled", true);
        const auto ch_it = d.find("channel");
        if (ch_it != d.end() && ch_it->is_number_integer()) {
          const int ch = ch_it->get<int>();
          rule.channel = (ch >= 0 && ch <= 15) ? ch : -1;
        }
        const std::string role = d.value("role", std::string("both"));
        rule.to_synth = (role == "both" || role == "synth");
        rule.to_ui = (role == "both" || role == "rig");
        rules[id] = rule;
      }
    }
    std::vector<LooperPedal> pedals;
    for (const json& p : o.value("looper", json::array())) {
      LooperPedal pedal;
      const std::string type = p.value("type", "cc");
      pedal.input = p.value("input", "");
      pedal.type = type == "noteon" ? OPENAXE_MIDI_NOTEON : type == "pc" ? OPENAXE_MIDI_PC : OPENAXE_MIDI_CC;
      pedal.channel = p.value("channel", 0);
      pedal.number = p.value("number", 0);
      pedal.command = p.value("command", -1);
      pedal.has_release = p.value("hasRelease", false);
      pedals.push_back(std::move(pedal));
    }
    midi_router_->SetDeviceRules(default_enabled, std::move(rules));
    midi_router_->SetLooperPedals(std::move(pedals));
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("midiSetDevices: ") + e.what());
  }
}

std::string StudioBridge::HandleMidiAllNotesOff(const std::string& /*req*/) {
  try {
    midi_router_->AllNotesOff();
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("midiAllNotesOff: ") + e.what());
  }
}

std::string StudioBridge::HandleMidiPoll(const std::string& /*req*/) {
  try {
    const int64_t now = std::chrono::duration_cast<std::chrono::nanoseconds>(
                            std::chrono::steady_clock::now().time_since_epoch())
                            .count();
    json events = json::array();
    for (MidiUiEvent& event : midi_router_->TakeEvents()) {
      events.push_back({{"input", std::move(event.input)},
                        {"bytes", std::move(event.bytes)},
                        {"ageMs", static_cast<double>(std::max<int64_t>(0, now - event.ns)) / 1e6}});
    }
    return (json{{"ok", true},
                 {"version", midi_router_->PortsVersion()},
                 {"events", events},
                 {"dropped", midi_router_->DroppedUiEvents()}})
        .dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("midiPoll: ") + e.what());
  }
}

std::string StudioBridge::HandleSetMasterMuted(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    openaxe_set_master_muted(graph_, o.value("muted", false) ? 1 : 0);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setMasterMuted: ") + e.what());
  }
}

std::string StudioBridge::HandleSetTunerMuted(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    openaxe_set_tuner_muted(graph_, o.value("muted", false) ? 1 : 0);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("setTunerMuted: ") + e.what());
  }
}

std::string StudioBridge::HandleLoadDIWav(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string encoded = o.value("wavBase64", "");
    if (encoded.empty()) return JsonError("loadDIWav: no wav data");
    const std::vector<uint8_t> bytes = DecodeBase64(encoded);
    if (bytes.empty()) return JsonError("loadDIWav: could not decode the base64 payload");
    if (bytes.size() > kMaxDIWavBytes) return JsonError("loadDIWav: file too large (max 32 MB)");
    if (bytes.size() < 12 || std::memcmp(bytes.data(), "RIFF", 4) != 0 ||
        std::memcmp(bytes.data() + 8, "WAVE", 4) != 0)
      return JsonError("loadDIWav: not a WAV file");
    auto decoded = openaxe::dsp::DecodeWav(bytes.data(), bytes.size());
    if (!decoded) return JsonError("loadDIWav: the core could not decode this file");
    std::vector<float> samples = decoded->samples;
    if (decoded->sample_rate > 0 && decoded->sample_rate != graph_sample_rate_) {
      samples = openaxe::dsp::ResampleMono(samples, decoded->sample_rate, graph_sample_rate_);
    }
    if (samples.empty()) return JsonError("loadDIWav: decoded to empty buffer");
    audio_.SetDIBuffer(samples);
    return (json{{"ok", true}, {"frames", static_cast<int>(samples.size())}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("loadDIWav: ") + e.what());
  }
}

std::string StudioBridge::HandlePlayDI(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const bool loop = o.value("loop", true);
    audio_.PlayDI(loop);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("playDI: ") + e.what());
  }
}

std::string StudioBridge::HandleStopDI(const std::string&) {
  audio_.StopDI();
  return (json{{"ok", true}}).dump();
}

std::string StudioBridge::HandlePlayer(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string op = o.value("op", "");
    if (op.rfind("synth", 0) == 0) {
      OpenAxeMidiSynth* synth = audio_.Synth();
      if (synth == nullptr) return JsonError("synth: unavailable");
      if (op == "synthSf2LoadBegin") {
        const int total_bytes = o.value("totalBytes", 0);
        int ok = 0;
        Mutate([&] { ok = openaxe_synth_sf2_load_begin(synth, total_bytes); }, false);
        if (!ok) return JsonError("synth: SoundFont is empty or exceeds size limit");
        return (json{{"ok", true}}).dump();
      }
      if (op == "synthSf2LoadWrite") {
        const int offset = o.value("offset", 0);
        const std::vector<uint8_t> bytes = DecodeBase64(o.value("sf2Base64", ""));
        const int32_t count = static_cast<int32_t>(bytes.size());
        const int32_t written =
            count > 0 ? openaxe_synth_sf2_load_write(synth, offset, bytes.data(), count) : 0;
        return (json{{"ok", written == count}, {"written", written}}).dump();
      }
      if (op == "synthSf2LoadEnd") {
        int ok = 0;
        Mutate([&] { ok = openaxe_synth_sf2_load_end(synth); }, false);
        if (ok != 1) return JsonError("synth: invalid or corrupt SF2 SoundFont");
      } else if (op == "synthSf2Unload") {
        Mutate([&] { openaxe_synth_sf2_unload(synth); }, false);
      } else if (op == "synthLoadSong") {
        const double duration_sec = o.value("durationSec", 0.0);
        const auto track_is_perc = o.value("trackIsPercussion", std::vector<int32_t>{});
        const auto event_times = o.value("eventTimes", std::vector<double>{});
        const auto event_data = o.value("eventData", std::vector<int32_t>{});
        const auto click_times = o.value("clickTimes", std::vector<double>{});
        const auto click_accents = o.value("clickAccents", std::vector<int32_t>{});
        if (event_data.size() < event_times.size() * 5 ||
            click_accents.size() < click_times.size()) {
          return JsonError("synth: malformed song event payload");
        }
        int ok = 0;
        Mutate(
            [&] {
              ok = openaxe_synth_load_song(
                  synth, duration_sec, static_cast<int32_t>(track_is_perc.size()),
                  track_is_perc.empty() ? nullptr : track_is_perc.data(),
                  event_times.empty() ? nullptr : event_times.data(),
                  event_data.empty() ? nullptr : event_data.data(),
                  static_cast<int32_t>(event_times.size()),
                  click_times.empty() ? nullptr : click_times.data(),
                  click_accents.empty() ? nullptr : click_accents.data(),
                  static_cast<int32_t>(click_times.size()));
            },
            false);
        if (ok != 1) return JsonError("synth: failed to load song");
      } else if (op == "synthUnloadSong") {
        Mutate([&] { openaxe_synth_unload_song(synth); }, false);
      } else if (op == "synthPlay") {
        openaxe_synth_play(synth);
      } else if (op == "synthPause") {
        openaxe_synth_pause(synth);
      } else if (op == "synthSeek") {
        openaxe_synth_seek(synth, o.value("seconds", 0.0));
      } else if (op == "synthSetSpeed") {
        openaxe_synth_set_speed(synth, o.value("value", 1.0f));
      } else if (op == "synthSetSemitones") {
        openaxe_synth_set_semitones(synth, o.value("value", 0));
      } else if (op == "synthSetVolume") {
        openaxe_synth_set_volume(synth, o.value("value", 1.0f));
      } else if (op == "synthSetLoop") {
        openaxe_synth_set_loop(synth, o.value("startSec", 0.0), o.value("endSec", 0.0),
                               o.value("enabled", false) ? 1 : 0);
      } else if (op == "synthSetCountIn") {
        openaxe_synth_set_count_in(synth, o.value("clicks", 0), o.value("interval", 0.5f),
                                   o.value("accent", 4));
      } else if (op == "synthSetMetronome") {
        openaxe_synth_set_metronome(synth, o.value("enabled", false) ? 1 : 0,
                                    o.value("volume", 0.7f));
      } else if (op == "synthSetTrackMute") {
        openaxe_synth_set_track_mute(synth, o.value("track", 0), o.value("muted", false) ? 1 : 0);
      } else if (op == "synthSetTrackSolo") {
        openaxe_synth_set_track_solo(synth, o.value("track", 0), o.value("solo", false) ? 1 : 0);
      } else if (op == "synthSetTrackVolume") {
        openaxe_synth_set_track_volume(synth, o.value("track", 0), o.value("volume", 1.0f));
      } else if (op == "synthSetTrackPan") {
        openaxe_synth_set_track_pan(synth, o.value("track", 0), o.value("pan", 0.0f));
      } else if (op == "synthSetTrackProgram") {
        openaxe_synth_set_track_program(synth, o.value("track", 0), o.value("program", 0));
      } else if (op == "synthSetReverbMix") {
        openaxe_synth_set_reverb_mix(synth, o.value("mix", 0.0f));
      } else if (op == "synthSetChorusMix") {
        openaxe_synth_set_chorus_mix(synth, o.value("mix", 0.0f));
      } else if (op != "synthStatus") {
        return JsonError("synth: unknown op \"" + op + "\"");
      }
      constexpr double kSynthRate = 48000.0;
      const bool has_song = openaxe_synth_has_song(synth) == 1;
      return (json{{"ok", true},
                   {"position",
                    static_cast<int64_t>(std::llround(openaxe_synth_position(synth) * kSynthRate))},
                   {"length",
                    static_cast<int64_t>(std::llround(openaxe_synth_duration(synth) * kSynthRate))},
                   {"sampleRate", has_song ? static_cast<int>(kSynthRate) : 0},
                   {"playing", openaxe_synth_is_playing(synth) == 1},
                   {"meter", openaxe_synth_get_meter(synth)},
                   {"counting", openaxe_synth_is_counting(synth) == 1}})
          .dump();
    }
    OpenAxePlayer* player = audio_.Player();
    if (player == nullptr) return JsonError("player: unavailable");
    if (op == "loadBegin") {
      const int frames = o.value("frames", 0);
      const int channels = o.value("channels", 2);
      const double rate = o.value("sampleRate", 0.0);
      int ok = 0;
      // Tier 2: reallocates the buffer the audio thread reads.
      Mutate([&] { ok = openaxe_player_load_begin(player, frames, channels, rate); }, false);
      if (!ok) return JsonError("player: track too long or unsupported format");
      audio_.SetPlayerOnTabs(o.value("bus", "player") == "tabs");
      return (json{{"ok", true}}).dump();
    }
    if (op == "loadWrite") {
      const int offset = o.value("offset", 0);
      const int channels = std::max(1, o.value("channels", 2));
      const std::vector<uint8_t> bytes = DecodeBase64(o.value("pcm16Base64", ""));
      const size_t samples = bytes.size() / 2;
      const int frames = static_cast<int>(samples / static_cast<size_t>(channels));
      std::vector<float> pcm(samples);
      for (size_t i = 0; i < samples; ++i) {
        const auto v = static_cast<int16_t>(static_cast<uint16_t>(bytes[2 * i]) |
                                            (static_cast<uint16_t>(bytes[2 * i + 1]) << 8));
        pcm[i] = static_cast<float>(v) / 32768.0f;
      }
      // Safe while rendering: the buffer is unpublished until loadEnd.
      const int written = openaxe_player_load_write(player, offset, pcm.data(), frames);
      return (json{{"ok", written == frames}, {"written", written}}).dump();
    }
    // Every other op answers with the player's status, like the web worklet.
    if (op == "loadEnd") {
      if (openaxe_player_load_end(player) != 1) return JsonError("player: no load in progress");
    } else if (op == "unload") {
      Mutate([&] { openaxe_player_unload(player); }, false);
    } else if (op == "play") {
      openaxe_player_play(player);
    } else if (op == "pause") {
      openaxe_player_pause(player);
    } else if (op == "seek") {
      openaxe_player_seek(player, o.value("frame", 0));
    } else if (op == "setSpeed") {
      openaxe_player_set_speed(player, o.value("value", 1.0f));
    } else if (op == "setSemitones") {
      openaxe_player_set_semitones(player, o.value("value", 0.0f));
    } else if (op == "setVolume") {
      openaxe_player_set_volume(player, o.value("value", 1.0f));
    } else if (op == "setLoop") {
      openaxe_player_set_loop(player, o.value("start", 0), o.value("end", 0),
                              o.value("enabled", false) ? 1 : 0);
    } else if (op == "setCountIn") {
      openaxe_player_set_count_in(player, o.value("clicks", 0), o.value("interval", 0.5f),
                                  o.value("accent", 4));
    } else if (op != "status") {
      return JsonError("player: unknown op \"" + op + "\"");
    }
    return (json{{"ok", true},
                 {"position", openaxe_player_position(player)},
                 {"length", openaxe_player_length(player)},
                 {"sampleRate", openaxe_player_source_rate(player)},
                 {"playing", openaxe_player_is_playing(player) == 1},
                 {"meter", openaxe_player_get_meter(player)},
                 {"counting", openaxe_player_is_counting(player) == 1}})
        .dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("player: ") + e.what());
  }
}

std::string StudioBridge::HandleMeters(const std::string&) {
  json out = json::array();
  Call([&] {
    for (const auto& [js_id, rec] : blocks_) {
      json meter = {{"id", js_id},
                    {"value", openaxe_get_meter(graph_, rec.core_id)},
                    {"input", openaxe_get_input_meter(graph_, rec.core_id)},
                    {"gainReduction", openaxe_get_gain_reduction(graph_, rec.core_id)},
                    {"gateGain", openaxe_get_gate_gain(graph_, rec.core_id)}};
      // Mixers also report each input; the core answers -1 for anything else.
      for (int32_t i = 0;; ++i) {
        const float peak = openaxe_get_mixer_input_meter(graph_, rec.core_id, i);
        if (peak < 0.0f) break;
        meter["inputs"].push_back(peak);
      }
      // A multiband compressor's reduction per band; positive for anything else.
      for (int32_t band = 0;; ++band) {
        const float db = openaxe_get_band_gain_reduction(graph_, rec.core_id, band);
        if (db > 0.0f) break;
        meter["bands"].push_back(db);
      }
      out.push_back(std::move(meter));
    }
  });
  return out.dump();
}

std::string StudioBridge::HandleCpuLoad(const std::string&) {
  return json(openaxe_get_cpu_load(graph_)).dump();
}

std::string StudioBridge::HandleGetTap(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string side = o.value("side", "out");
    const unsigned int frames = o.value("frames", 2048u);
    const TapFrame tap =
        side == "tuner" ? audio_.GetTunerTap(frames) : audio_.GetTap(side == "in", frames);
    return (json{{"l", tap.l}, {"r", tap.r}, {"frames", tap.frames}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("getTap: ") + e.what());
  }
}

std::string StudioBridge::HandleTakeStreamError(const std::string&) {
  std::string message;
  const bool errored = audio_.TakeStreamError(&message);
  return (json{{"error", errored ? json(message) : json()}}).dump();
}

namespace {
// Keys only ever come from our own trusted JS (issue #71 already restricts
// who gets the bridge at all), but the Linux fallback in secure_storage.cpp
// turns a key straight into a filename - reject anything that isn't a plain
// identifier so a typo or future caller can't traverse outside its secrets
// directory.
bool IsValidSecretKey(const std::string& key) {
  if (key.empty()) return false;
  return std::all_of(key.begin(), key.end(), [](unsigned char c) {
    return std::isalnum(c) || c == '_' || c == '-';
  });
}
}  // namespace

std::string StudioBridge::HandleSecureStore(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string key = o.value("key", "");
    const std::string value = o.value("value", "");
    if (!IsValidSecretKey(key)) return JsonError("secureStore: invalid key");
    std::string error;
    if (!openaxe::secure_storage::Store(key, value, &error)) return JsonError("secureStore: " + error);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("secureStore: ") + e.what());
  }
}

std::string StudioBridge::HandleSecureLoad(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string key = o.value("key", "");
    if (!IsValidSecretKey(key)) return JsonError("secureLoad: invalid key");
    std::string error;
    const auto value = openaxe::secure_storage::Load(key, &error);
    if (!value && !error.empty()) return JsonError("secureLoad: " + error);
    return (json{{"ok", true}, {"value", value ? json(*value) : json()}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("secureLoad: ") + e.what());
  }
}

std::string StudioBridge::HandleSecureDelete(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string key = o.value("key", "");
    if (!IsValidSecretKey(key)) return JsonError("secureDelete: invalid key");
    std::string error;
    if (!openaxe::secure_storage::Delete(key, &error)) return JsonError("secureDelete: " + error);
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("secureDelete: ") + e.what());
  }
}

namespace {

struct NamCliLookup {
  std::optional<std::string> command;
  // Why `command` is empty, for the UI.
  std::string reason;
};

// Locates `nam-full`, the NAM trainer's config-driven CLI. (`nam` is the GUI
// trainer and does not take config files, so it is never used.)
NamCliLookup FindNamCli() {
#if defined(_WIN32)
  return {std::nullopt, "the local NAM CLI runner is not supported on Windows yet"};
#elif defined(__ANDROID__)
  return {std::nullopt, "the local NAM CLI runner needs the desktop app"};
#else
  namespace fs = std::filesystem;
  const auto is_exec = [](const fs::path& p) {
    std::error_code ec;
    return fs::is_regular_file(p, ec) && ::access(p.c_str(), X_OK) == 0;
  };

  if (const char* explicit_path = std::getenv("OPENAXE_NAM_CLI");
      explicit_path != nullptr && *explicit_path != '\0') {
    if (is_exec(explicit_path)) return {std::string(explicit_path), {}};
    return {std::nullopt, std::string("OPENAXE_NAM_CLI is set to '") + explicit_path +
                              "', which is not an executable file"};
  }

  std::vector<fs::path> dirs;
  if (const char* path_env = std::getenv("PATH")) {
    const std::string path_str(path_env);
    size_t start = 0;
    while (start <= path_str.size()) {
      const size_t end = path_str.find(':', start);
      const std::string dir = path_str.substr(start, end == std::string::npos ? end : end - start);
      if (!dir.empty()) dirs.emplace_back(dir);
      if (end == std::string::npos) break;
      start = end + 1;
    }
  }
  // An app launched from Finder/the dock gets a minimal PATH, so also look
  // where pip, conda, pyenv and Homebrew put console scripts.
  if (const char* home = std::getenv("HOME"); home != nullptr && *home != '\0') {
    const fs::path h(home);
    for (const char* rel : {".local/bin", "miniconda3/bin", "miniforge3/bin", "mambaforge/bin",
                            "anaconda3/bin", ".pyenv/shims"}) {
      dirs.push_back(h / rel);
    }
    std::error_code ec;
    for (const auto& entry : fs::directory_iterator(h / "Library/Python", ec)) {
      dirs.push_back(entry.path() / "bin");
    }
  }
  for (const char* dir : {"/opt/homebrew/bin", "/usr/local/bin", "/opt/miniconda3/bin",
                          "/opt/anaconda3/bin", "/opt/conda/bin"}) {
    dirs.emplace_back(dir);
  }

  for (const auto& dir : dirs) {
    const auto full = dir / "nam-full";
    if (is_exec(full)) return {full.string(), {}};
  }
  return {std::nullopt,
          "nam-full was not found on PATH or in the usual pip/conda/Homebrew locations. "
          "Install it with `pip install neural-amp-modeler`, or set OPENAXE_NAM_CLI to its full "
          "path"};
#endif
}

#if !defined(_WIN32)
// Runs `argv` with `envp`, appending its combined stdout/stderr to `log`
// (keeping the last 16 KiB). Polls `cancel` and SIGTERMs the child when set.
// Returns the exit code, or -1 if it could not be spawned or did not exit.
int RunLoggedProcess(const std::vector<std::string>& argv, const std::vector<std::string>& envp,
                     std::atomic<bool>& cancel, std::atomic<int>& pid_out, std::mutex& log_mutex,
                     std::string& log) {
  // Everything the child touches is built before fork(): only
  // async-signal-safe calls happen between fork() and execve().
  std::vector<char*> argv_c;
  for (const auto& a : argv) argv_c.push_back(const_cast<char*>(a.c_str()));
  argv_c.push_back(nullptr);
  std::vector<char*> envp_c;
  for (const auto& e : envp) envp_c.push_back(const_cast<char*>(e.c_str()));
  envp_c.push_back(nullptr);

  int pipefd[2];
  if (::pipe(pipefd) != 0) return -1;
  const pid_t pid = ::fork();
  if (pid == 0) {
    ::close(pipefd[0]);
    const int devnull = ::open("/dev/null", O_RDONLY);
    if (devnull >= 0) ::dup2(devnull, STDIN_FILENO);
    ::dup2(pipefd[1], STDOUT_FILENO);
    ::dup2(pipefd[1], STDERR_FILENO);
    ::close(pipefd[1]);
    ::execve(argv_c[0], argv_c.data(), envp_c.data());
    ::_exit(127);
  }
  if (pid < 0) {
    ::close(pipefd[0]);
    ::close(pipefd[1]);
    return -1;
  }

  ::close(pipefd[1]);
  pid_out.store(static_cast<int>(pid), std::memory_order_release);
  const int flags = ::fcntl(pipefd[0], F_GETFL, 0);
  ::fcntl(pipefd[0], F_SETFL, flags | O_NONBLOCK);
  char buf[1024];
  int status = 0;
  int exit_code = -1;
  bool sent_term = false;
  for (;;) {
    if (!sent_term && cancel.load(std::memory_order_acquire)) {
      ::kill(pid, SIGTERM);
      sent_term = true;
    }
    ssize_t r = 0;
    while ((r = ::read(pipefd[0], buf, sizeof(buf))) > 0) {
      std::lock_guard<std::mutex> lock(log_mutex);
      log.append(buf, static_cast<size_t>(r));
      if (log.size() > 16384) log.erase(0, log.size() - 16384);
    }
    if (::waitpid(pid, &status, WNOHANG) == pid) {
      if (WIFEXITED(status)) exit_code = WEXITSTATUS(status);
      break;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
  }
  ::close(pipefd[0]);
  pid_out.store(-1, std::memory_order_release);
  return exit_code;
}
#endif

std::string FindFirstNamFile(const std::filesystem::path& dir) {
  constexpr uintmax_t kMaxNamBytes = 32u * 1024u * 1024u;
  std::error_code ec;
  for (const auto& entry : std::filesystem::recursive_directory_iterator(dir, ec)) {
    if (entry.is_symlink(ec) || ec) continue;
    if (entry.is_regular_file(ec) && !ec && entry.path().extension() == ".nam") {
      const auto fsize = entry.file_size(ec);
      if (ec || fsize == 0 || fsize > kMaxNamBytes) continue;
      std::ifstream ifs(entry.path(), std::ios::binary);
      if (ifs.good()) {
        std::string buf(static_cast<size_t>(fsize), '\0');
        ifs.read(buf.data(), static_cast<std::streamsize>(fsize));
        const auto got = ifs.gcount();
        if (got > 0) {
          buf.resize(static_cast<size_t>(got));
          return buf;
        }
      }
    }
  }
  return {};
}

}  // namespace

std::string StudioBridge::HandleCapture(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json& o = args.empty() ? json::object() : args[0];
    const std::string op = o.value("op", "");

    if (op == "probe" || op == "start") {
      const bool is_probe = (op == "probe");
      const double duration_sec =
          is_probe ? 0.7 : std::clamp(o.value("durationSec", 18.0), 1.0, 180.0);
      // `sendMask` (bitmask of output channels) is the general form; the legacy
      // `sendChannel` code (0..5) is still accepted.
      uint32_t send_mask = 0;
      if (o.contains("sendMask")) {
        send_mask = static_cast<uint32_t>(std::clamp(o.value("sendMask", 1), 0, 0xFFFF));
      } else {
        send_mask = openaxe_desktop::CaptureSendMaskFromLegacy(o.value("sendChannel", 0));
      }
      const int ret_ch = std::clamp(o.value("returnChannel", 0), 0, 15);
      // The web UI probes twice: at -24 dBFS for feedback, then at the capture's
      // own send level for headroom, so a probe honours `sendGain` too.
      const float send_gain =
          std::clamp(o.value("sendGain", is_probe ? 0.063f : 1.0f), 0.01f, 1.0f);
      const double rate = audio_.SampleRate() > 0.0 ? audio_.SampleRate() : 48000.0;
      const std::vector<float> ref =
          is_probe ? openaxe::dsp::GenerateProbeTone(rate, duration_sec)
                   : openaxe::dsp::GenerateReferenceSweep(rate, duration_sec);
      if (!audio_.StartHardwareCapture(ref, send_mask, ret_ch, send_gain)) {
        return JsonError("capture: " + audio_.LastError());
      }
      return (json{{"ok", true},
                   {"total", static_cast<int>(ref.size())},
                   {"sampleRate", rate}})
          .dump();
    }

    if (op == "stop") {
      audio_.StopHardwareCapture();
      return (json{{"ok", true}}).dump();
    }

    if (op == "status") {
      const auto s = audio_.GetHardwareCaptureStatus();
      const double progress =
          s.total > 0 ? static_cast<double>(s.pos) / static_cast<double>(s.total) : 0.0;
      return (json{{"ok", true},
                   {"active", s.active},
                   {"done", s.done},
                   {"pos", static_cast<int>(s.pos)},
                   {"total", static_cast<int>(s.total)},
                   {"progress", progress},
                   {"livePeak", s.live_peak},
                   {"clipCount", s.clip_count},
                   {"sampleRate", s.sample_rate}})
          .dump();
    }

    if (op == "collect") {
      std::vector<float> send_buf;
      std::vector<float> rec_buf;
      double rate = 48000.0;
      if (!audio_.TakeHardwareCaptureData(send_buf, rec_buf, rate)) {
        return JsonError("capture: no completed hardware capture data");
      }
      constexpr double kTargetRate = 48000.0;
      if (rate > 0.0 && std::abs(rate - kTargetRate) >= 0.5) {
        send_buf = openaxe::dsp::ResampleMono(send_buf, rate, kTargetRate);
        rec_buf = openaxe::dsp::ResampleMono(rec_buf, rate, kTargetRate);
      }
      const auto analysis = openaxe::dsp::AnalyzeCapturePair(
          send_buf.data(), static_cast<int32_t>(send_buf.size()),
          rec_buf.data(), static_cast<int32_t>(rec_buf.size()), kTargetRate);
      const auto in_wav = openaxe::dsp::EncodeWavF32(send_buf, kTargetRate);
      const auto out_wav = openaxe::dsp::EncodeWavF32(rec_buf, kTargetRate);
      return (json{
                  {"ok", true},
                  {"sampleRate", kTargetRate},
                  {"frames", static_cast<int>(send_buf.size())},
                  {"inputWavBase64", EncodeBase64(in_wav.data(), in_wav.size())},
                  {"outputWavBase64", EncodeBase64(out_wav.data(), out_wav.size())},
                  {"analysis",
                   {{"delaySamples", analysis.delay_samples},
                    {"endDelaySamples", analysis.end_delay_samples},
                    {"clockDriftSamples", analysis.clock_drift_samples},
                    {"driftAnchorSamples", analysis.drift_anchor_samples},
                    {"driftSpanSamples", analysis.drift_span_samples},
                    {"referenceDetected", analysis.reference_detected != 0},
                    {"inputClippedSamples", analysis.input_clipped_samples},
                    {"outputClippedSamples", analysis.output_clipped_samples},
                    {"alignedLength", analysis.aligned_length},
                    {"polarityInverted", analysis.polarity_inverted},
                    {"valid", analysis.valid},
                    {"delayMs", analysis.delay_ms},
                    {"peakCorrelation", analysis.peak_correlation},
                    {"inputPeakDb", analysis.input_peak_db},
                    {"outputPeakDb", analysis.output_peak_db},
                    {"noiseFloorDb", analysis.noise_floor_db},
                    {"snrDb", analysis.snr_db},
                    {"loudnessDb", analysis.loudness_db}}},
              })
          .dump();
    }

    // DI recording for the Input dialog: a take of the live input, the rig still playing.
    if (op == "diStart") {
      if (!audio_.StartDIRecording(o.value("channel", "l"), kMaxDIRecordingSeconds)) {
        return JsonError("capture: " + audio_.LastError());
      }
      return (json{{"ok", true}}).dump();
    }

    if (op == "diStatus") {
      const auto s = audio_.GetDIRecordingStatus();
      return (json{{"ok", true},
                   {"active", s.active},
                   {"frames", s.frames},
                   {"sampleRate", s.sample_rate},
                   {"livePeak", s.peak}})
          .dump();
    }

    if (op == "diStop") {
      constexpr double kTargetRate = 48000.0;
      double rate = kTargetRate;
      std::vector<float> take = audio_.StopDIRecording(&rate);
      if (std::abs(rate - kTargetRate) >= 0.5) {
        take = openaxe::dsp::ResampleMono(take, rate, kTargetRate);
      }
      if (take.empty()) return JsonError("capture: nothing was recorded");
      const auto wav = openaxe::dsp::EncodeWavF32(take, kTargetRate);
      return (json{{"ok", true},
                   {"sampleRate", kTargetRate},
                   {"frames", take.size()},
                   {"outputWavBase64", EncodeBase64(wav.data(), wav.size())}})
          .dump();
    }

    if (op == "cliInfo") {
      const auto cli = FindNamCli();
      return (json{{"ok", true},
                   {"available", cli.command.has_value()},
                   {"command", cli.command.value_or("")},
                   {"reason", cli.reason}})
          .dump();
    }

    if (op == "cliStatus") {
      std::lock_guard<std::mutex> lock(cli_mutex_);
      return (json{{"ok", true},
                   {"running", cli_running_.load(std::memory_order_acquire)},
                   {"done", cli_done_},
                   {"exitCode", cli_exit_code_},
                   {"logTail", cli_log_},
                   {"namJson", cli_nam_json_},
                   {"error", cli_error_}})
          .dump();
    }

    if (op == "cliCancel") {
      cli_cancel_.store(true, std::memory_order_release);
#if !defined(_WIN32)
      const int pid = cli_pid_.load(std::memory_order_acquire);
      if (pid > 0) ::kill(static_cast<pid_t>(pid), SIGTERM);
#endif
      return (json{{"ok", true}}).dump();
    }

    if (op == "cliTrain") {
      if (cli_running_.load(std::memory_order_acquire)) {
        return JsonError("cliTrain: training is already running");
      }
      const auto cli = FindNamCli();
      if (!cli.command) return JsonError("cliTrain: " + cli.reason);

      const std::vector<uint8_t> in_bytes = DecodeBase64(o.value("inputWavBase64", ""));
      const std::vector<uint8_t> out_bytes = DecodeBase64(o.value("outputWavBase64", ""));
      if (in_bytes.empty() || out_bytes.empty()) {
        return JsonError("cliTrain: missing input or output WAV payload");
      }

      // The web UI builds the network from the same preset the in-app trainers
      // use (current NAM layer schema + a legacy fallback, see namCliConfig.ts)
      // and the same held-out split, as sample ranges into the WAVs.
      const json model_cfg = o.value("modelConfig", json());
      const json legacy_model_cfg = o.value("legacyModelConfig", json());
      if (!model_cfg.is_object() || !model_cfg.contains("net")) {
        return JsonError("cliTrain: missing modelConfig");
      }
      const int64_t train_stop = o.value("trainStop", int64_t{0});
      const int64_t train_ny = o.value("trainNy", int64_t{8192});
      const int64_t batch_size = std::clamp<int64_t>(o.value("batchSize", int64_t{16}), 1, 64);
      const int64_t val_start = o.value("valStart", int64_t{-1});
      const int64_t val_stop = o.value("valStop", int64_t{-1});
      if (train_stop <= 0 || train_ny <= 0 || val_start < 0 || val_stop <= val_start) {
        return JsonError("cliTrain: invalid train/validation ranges");
      }
      const int epochs = std::clamp(o.value("epochs", 100), 1, 1000);

      if (cli_thread_.joinable()) cli_thread_.join();

      std::filesystem::path session_dir;
      std::error_code ec;
#ifndef _WIN32
      {
        std::string tmpl =
            (std::filesystem::temp_directory_path(ec) / "openaxe-nam-cli-XXXXXX").string();
        if (ec) return JsonError("cliTrain: failed to resolve temp directory: " + ec.message());
        std::vector<char> buf(tmpl.begin(), tmpl.end());
        buf.push_back('\0');
        char* created = ::mkdtemp(buf.data());
        if (!created) return JsonError("cliTrain: failed to create private temp directory");
        session_dir = created;
      }
#else
      {
        const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                            std::chrono::system_clock::now().time_since_epoch())
                            .count();
        session_dir =
            std::filesystem::temp_directory_path() / ("openaxe-nam-cli-" + std::to_string(ms));
      }
#endif
      const auto out_dir = session_dir / "out";
      std::filesystem::create_directories(out_dir, ec);
      if (ec) return JsonError("cliTrain: failed to create temp directory: " + ec.message());

      const auto in_path = session_dir / "input.wav";
      const auto out_path = session_dir / "output.wav";
      {
        std::ofstream f_in(in_path, std::ios::binary);
        f_in.write(reinterpret_cast<const char*>(in_bytes.data()),
                   static_cast<std::streamsize>(in_bytes.size()));
        std::ofstream f_out(out_path, std::ios::binary);
        f_out.write(reinterpret_cast<const char*>(out_bytes.data()),
                    static_cast<std::streamsize>(out_bytes.size()));
      }

      // `start`/`stop` (sample indices) are read by every NAM release; newer
      // ones also offer `start_samples`. NAM scores each split from
      // start + receptive_field - 1, so validation input starts a receptive
      // field before the held-out audio. The 0.4 s "silence before start"
      // check is meant for NAM's own v3 input file and would reject a split in
      // the middle of a sweep, so it is disabled.
      const json data_cfg = {
          {"train", {{"start", 0}, {"stop", train_stop}, {"ny", train_ny}}},
          {"validation", {{"start", val_start}, {"stop", val_stop}, {"ny", nullptr}}},
          {"common",
           {{"x_path", in_path.string()},
            {"y_path", out_path.string()},
            {"delay", 0},
            {"require_input_pre_silence", nullptr}}},
      };
      const json learning_cfg = {
          {"train_dataloader",
           {{"batch_size", batch_size}, {"shuffle", true}, {"pin_memory", false},
            {"drop_last", true}}},
          {"val_dataloader", json::object()},
          {"trainer", {{"max_epochs", epochs}}},
          {"trainer_fit_kwargs", json::object()},
      };

      const auto data_cfg_path = session_dir / "data_config.json";
      const auto model_cfg_path = session_dir / "model_config.json";
      const auto legacy_model_cfg_path = session_dir / "model_config_legacy.json";
      const auto learning_cfg_path = session_dir / "learning_config.json";
      {
        std::ofstream(data_cfg_path) << data_cfg.dump(2);
        std::ofstream(model_cfg_path) << model_cfg.dump(2);
        if (legacy_model_cfg.is_object()) {
          std::ofstream(legacy_model_cfg_path) << legacy_model_cfg.dump(2);
        }
        std::ofstream(learning_cfg_path) << learning_cfg.dump(2);
      }
      const bool has_legacy = legacy_model_cfg.is_object();

      {
        std::lock_guard<std::mutex> lock(cli_mutex_);
        cli_done_ = false;
        cli_exit_code_ = -1;
        cli_log_.clear();
        cli_nam_json_.clear();
        cli_error_.clear();
      }
      cli_cancel_.store(false, std::memory_order_release);
      cli_running_.store(true, std::memory_order_release);

      const std::string cmd_str = *cli.command;
      cli_thread_ = std::thread([this, cmd_str, session_dir, out_dir, data_cfg_path,
                                 model_cfg_path, legacy_model_cfg_path, learning_cfg_path,
                                 has_legacy]() {
        int exit_code = -1;
        std::string err_msg;
        std::string nam_json;
#if !defined(_WIN32)
        // Child environment: ours, with the CLI's own directory first on PATH
        // (conda/venv scripts expect their bin dir there) and a headless
        // matplotlib backend so `nam-full`'s plots never open a window.
        std::vector<std::string> envp;
        std::string path_value = std::filesystem::path(cmd_str).parent_path().string();
        if (const char* p = std::getenv("PATH")) path_value += std::string(":") + p;
        for (char** e = environ; e != nullptr && *e != nullptr; ++e) {
          const std::string kv(*e);
          if (kv.rfind("PATH=", 0) == 0 || kv.rfind("MPLBACKEND=", 0) == 0) continue;
          envp.push_back(kv);
        }
        envp.push_back("PATH=" + path_value);
        envp.push_back("MPLBACKEND=Agg");

        const auto run = [&](const std::filesystem::path& model_path) {
          const std::vector<std::string> argv = {
              cmd_str,           data_cfg_path.string(), model_path.string(),
              learning_cfg_path.string(), out_dir.string(),       "--no-show"};
          return RunLoggedProcess(argv, envp, cli_cancel_, cli_pid_, cli_mutex_, cli_log_);
        };

        exit_code = run(model_cfg_path);
        bool legacy_retry = false;
        if (exit_code != 0 && has_legacy && !cli_cancel_.load(std::memory_order_acquire)) {
          std::lock_guard<std::mutex> lock(cli_mutex_);
          // NAM v0.10-era trainers take layer arrays as keyword arguments and
          // reject the newer `head` object.
          legacy_retry = cli_log_.find("unexpected keyword argument 'head'") != std::string::npos;
          if (legacy_retry) {
            cli_log_ += "\n[openaxe] Older nam-full detected; retrying with the legacy WaveNet "
                        "config format.\n";
          }
        }
        if (legacy_retry) {
          std::error_code rm_ec;
          std::filesystem::remove_all(out_dir, rm_ec);
          std::filesystem::create_directories(out_dir, rm_ec);
          exit_code = run(legacy_model_cfg_path);
        }
        if (exit_code == -1 && !cli_cancel_.load(std::memory_order_acquire)) {
          err_msg = "failed to run nam-full (" + cmd_str + ")";
        }
#else
        err_msg = "the local NAM CLI runner is not supported on Windows yet";
#endif
        const bool cancelled = cli_cancel_.load(std::memory_order_acquire);
        if (exit_code == 0 && !cancelled) {
          nam_json = FindFirstNamFile(out_dir);
          if (nam_json.empty()) {
            err_msg = "nam-full exited 0 but produced no .nam file";
          }
        } else if (err_msg.empty() && !cancelled) {
          err_msg = "nam-full exited with code " + std::to_string(exit_code) +
                    " (see the log above)";
        }

        std::error_code rm_ec;
        std::filesystem::remove_all(session_dir, rm_ec);

        {
          std::lock_guard<std::mutex> lock(cli_mutex_);
          cli_exit_code_ = exit_code;
          cli_nam_json_ = std::move(nam_json);
          cli_error_ = std::move(err_msg);
          cli_done_ = true;
        }
        cli_running_.store(false, std::memory_order_release);
      });

      return (json{{"ok", true}, {"command", cmd_str}}).dump();
    }

    return JsonError("capture: unknown op \"" + op + "\"");
  } catch (const std::exception& e) {
    return JsonError(std::string("capture: ") + e.what());
  }
}

}  // namespace openaxe_desktop