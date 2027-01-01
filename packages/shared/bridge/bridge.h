#pragma once

#include <nlohmann/json.hpp>

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

#include "audio.h"
#include "midi_input.h"
#include "openaxe/live_load.h"
#include "openaxe/loop_files.h"

// The window.openAxe.* JS<->C++ bridge (issue #15 M2). Exposes the shared
// DSP core's extern "C" ABI plus the desktop audio I/O to the webview UI as
// promise-returning JS functions, bound via webview::bind().
//
// Threading model (three threads):
//   - webview (UI) thread: runs the bind handlers. Cheap, lock-free core calls
//     (setParam/getParam/meters/cpuLoad) and AudioIO device/stream queries run
//     straight here.
//   - control thread: owns every graph mutation - topology edits, NAM model
//     loads, reverb/delay algorithm swaps, and the post-Open reset.
//     Handlers Call() into it so these serialize against each other and never
//     run on the audio thread.
//   - audio (real-time) thread: only ever openaxe_process. Before touching
//     the graph the control thread raises the suspend flag and waits for the
//     audio callback to observe it (see AudioIO::BeginSuspend), so a mutation
//     can never race an in-flight process.
//
// Id mapping: the web app uses string ids ("block-1", "edge-1"); the core uses
// ints. The bridge owns the string<->int maps, which are only ever touched on
// the control thread (adds there, reads there via Call()), so no extra lock is
// needed. Rail jacks are the core sentinels -1 (IN) / -2 (OUT); the web UI's
// 'IN'/'OUT' strings are mapped by the M3 NativeGraphRig shim.
//
// Each handler takes the raw webview request string (a JSON array of args -
// one object per call) and returns a JSON string that webview resolves as the
// JS promise value.

namespace openaxe_desktop {

struct BlockRecord {
  int32_t core_id = -1;
  std::string kind;  // web BlockKind string ("delay", "amp", "mixer", ...)
  int row = 0;
  int col = 0;
  // Bridge-level memo of the last-applied structural selector, so a redundant
  // resend (the UI replays each block's full params object on every knob move)
  // can be skipped WITHOUT the suspend handshake that would otherwise run on
  // every no-op. -1 = unknown/not yet set (first set always applies). Only
  // these two selectors carry one; every other param is a lock-free atomic.
  int32_t reverb_algorithm = -1;
  int32_t delay_model = -1;
};

struct EdgeRecord {
  nlohmann::json from_id;   // block js id, or the number -1/-2 for the rails
  int from_port = 0;
  nlohmann::json to_id;
  int to_port = 0;
};

// Which graph a staged-capable handler targets (issue #367): the live graph
// and its bookkeeping, or the staged graph under construction plus its own
// maps. Handlers read the request's "stage" flag and resolve through
// MutationTargetFor(); staged mutations skip the suspend handshake entirely
// (the staged engine is never processed before its commit) and only the
// lock-free openaxe_staged_graph_commit touches the live graph.
struct MutationTarget {
  OpenAxeGraph* graph = nullptr;
  std::map<std::string, BlockRecord>* blocks = nullptr;
  std::map<std::string, EdgeRecord>* edges = nullptr;
  std::map<std::string, int32_t>* edge_ids = nullptr;    // js edge id -> core edge id
  std::map<int32_t, std::string>* edge_ids_rev = nullptr;
  bool staged = false;
};

// issue #71: only loopback http(s) origins may host the UI while the privileged
// window.openAxe bridge is bound. Anything else (a remote host supplied via
// OPENAXE_UI_URL, a file:// or data: URL, ...) is rejected so untrusted JS
// can never reach the native bridge.
bool IsTrustedUiUrl(const std::string& url);

class StudioBridge {
 public:
  StudioBridge();
  ~StudioBridge();

  StudioBridge(const StudioBridge&) = delete;
  StudioBridge& operator=(const StudioBridge&) = delete;

  // ── Handlers (callable from the webview thread) ──────────────────────
  std::string HandleVersion(const std::string& req);
  std::string HandleListDevices(const std::string& req);
  std::string HandleGetConfig(const std::string& req);
  std::string HandleOpen(const std::string& req);
  std::string HandleClose(const std::string& req);
  std::string HandleStart(const std::string& req);
  std::string HandleStop(const std::string& req);

  std::string HandleAddBlock(const std::string& req);
  std::string HandleRemoveBlock(const std::string& req);
  std::string HandleMoveBlock(const std::string& req);
  std::string HandleConnect(const std::string& req);
  std::string HandleDisconnect(const std::string& req);
  std::string HandleSetParam(const std::string& req);
  std::string HandleGetParam(const std::string& req);
  std::string HandleBlockInfo(const std::string& req);
  std::string HandleListBlocks(const std::string& req);
  std::string HandleListEdges(const std::string& req);
  std::string HandleLoadModel(const std::string& req);
  std::string HandleLoadModelJson(const std::string& req);
  std::string HandleUnloadModel(const std::string& req);
  std::string HandleSetReverbAlgorithm(const std::string& req);
  // Mono Synth (#595): one structured config field (Tier 1, no suspend;
  // stage-capable) and the pitch tracker's live readout for its panel.
  std::string HandleSetSynthConfig(const std::string& req);
  std::string HandleSetFmPatch(const std::string& req);
  std::string HandleSetFmSolo(const std::string& req);
  std::string HandleFmOperatorLevels(const std::string& req);
  std::string HandleSynthTracking(const std::string& req);
  std::string HandleLooperPedal(const std::string& req);
  std::string HandleLooperStatus(const std::string& req);
  // Saving, loading and exporting a loop (#717); see openaxe/loop_files.h.
  std::string HandleLooperFile(const std::string& req) { return loop_files_.Handle(req); }
  std::string HandleSetDelayModel(const std::string& req);
  std::string HandleSetRelayLink(const std::string& req);
  std::string HandleSetRelayHardware(const std::string& req);
  std::string HandleSetRelayMuted(const std::string& req);
  std::string HandleSetRelayCompensation(const std::string& req);
  std::string HandleRelayPingStart(const std::string& req);
  std::string HandleRelayPingPoll(const std::string& req);
  std::string HandleMeters(const std::string& req);
  std::string HandleCpuLoad(const std::string& req);
  std::string HandleGetTap(const std::string& req);
  // Polled from the JS layer's regular meter/tap poll: reports (and clears) a
  // pending RtAudio stream-level error, e.g. a second process touching the
  // same shared device forcing a mid-stream reconfiguration. The caller is
  // expected to Stop()/Close() and surface the message - see
  // AudioIO::TakeStreamError's own doc comment for why this can't be done
  // from inside the RtAudio error callback itself.
  std::string HandleTakeStreamError(const std::string& req);
  std::string HandleSetBypass(const std::string& req);
  std::string HandleSetBlockTrim(const std::string& req);
  std::string HandleLoadIrWav(const std::string& req);
  std::string HandleUnloadIr(const std::string& req);
  std::string HandleSetInputGain(const std::string& req);
  std::string HandleSetInputChannel(const std::string& req);
  std::string HandleSetOutputChannel(const std::string& req);
  std::string HandleSetMasterLevel(const std::string& req);
  std::string HandleSetMasterMuted(const std::string& req);
  std::string HandleSetTunerMuted(const std::string& req);
  // Multi-I/O rail ports (#697), core metronome & global mixer (#700).
  std::string HandleSetRailInputConfig(const std::string& req);
  std::string HandleSetRailOutputConfig(const std::string& req);
  std::string HandleSetModelOversampling(const std::string& req);
  std::string HandleSetRailLiveState(const std::string& req);
  std::string HandleMetronome(const std::string& req);
  std::string HandleGlobalMixer(const std::string& req);
  // DI audition (issue #273): wavBase64 -> decoded/resampled mono, then play/stop.
  std::string HandleLoadDIWav(const std::string& req);
  std::string HandlePlayDI(const std::string& req);
  std::string HandleStopDI(const std::string& req);

  // Backing-track player (issue #205): one entry point, dispatched on "op".
  // loadBegin {frames, channels, sampleRate} / loadWrite {offset, pcm16Base64
  // (interleaved little-endian int16)} / loadEnd / unload / play / pause /
  // seek {frame} / setSpeed {value} / setSemitones {value} / setVolume
  // {value} / setLoop {start, end, enabled} / status.
  std::string HandlePlayer(const std::string& req);

  // Hardware duplex capture & optional local `nam` CLI bridge (issue #503).
  std::string HandleCapture(const std::string& req);

  // Gapless staged switching (issue #367) - see MutationTarget above.
  std::string HandleStageBegin(const std::string& req);
  std::string HandleStageCommit(const std::string& req);
  std::string HandleStageDiscard(const std::string& req);
  std::string HandleSwitchActive(const std::string& req);

  // Preset scenes (issue #712), dispatched on "op": enable / recall {scene} /
  // setLevel {scene, level} / setLabel {scene, name} / write {scene,
  // writes: [{method, ...that handler's args}]}, which leaves the playing scene
  // alone. All take "stage".
  std::string HandleScenes(const std::string& req);

  // Small secret store (issue #146) backing the Tone3000 refresh token so it
  // survives an app restart - see secure_storage.h. Independent of the
  // graph/audio state above, so these run straight on the webview thread
  // like the read-only queries do, no Call()/Mutate() needed.
  // Native MIDI input (issue #594; see midi_input.h). midiInputs starts the
  // MIDI backend on first use and lists the ports; midiSelectInput picks one
  // ("" / null = all); midiPoll drains the messages queued for the UI.
  std::string HandleMidiInputs(const std::string& req);
  std::string HandleMidiSelectInput(const std::string& req);
  std::string HandleMidiSetDevices(const std::string& req);
  std::string HandleMidiAllNotesOff(const std::string& req);
  std::string HandleMidiPoll(const std::string& req);
  // Tests drive the router directly, as a fake MIDI backend would.
  MidiRouter& MidiRouterForTest() { return *midi_router_; }

  std::string HandleSecureStore(const std::string& req);
  std::string HandleSecureLoad(const std::string& req);
  std::string HandleSecureDelete(const std::string& req);

 private:
  // Control executor ------------------------------------------------------
  // Submit a task to the control thread (fire-and-forget).
  void Submit(std::function<void()> task);
  // Submit and block until the task has run on the control thread. Runs it at
  // once when called from there (a handler inside HandleScenes' write).
  void Call(std::function<void()> task);
  void ControlLoop();

  // Run `mutation` on the control thread inside a suspend handshake, then
  // reset the graph (topology ops need it; model loads self-reset). This is
  // how every graph-affecting bridge call reaches the core.
  void Mutate(const std::function<void()>& mutation, bool reset_after);
  // Same, but against a MutationTarget: live targets suspend exactly like
  // Mutate; staged targets run unsuspended (the staged engine is never
  // processed before its commit, so there is nothing to suspend) and reset
  // the staged graph directly instead.
  void MutateOn(const MutationTarget& target, const std::function<void()>& mutation,
                bool reset_after);
  // Live-graph target (blocks_/edges_/... + graph_).
  MutationTarget LiveTarget();
  // Fills *out with the staged-graph target; false when no staged graph is
  // open (the caller reports "call stageBegin first").
  bool StagedTarget(MutationTarget* out);
  // Resolves a staged-capable handler's target from its "stage" request flag.
  // Returns "" on success or an error string (no staged graph open). Control
  // thread only (reads the bookkeeping maps).
  std::string ResolveTarget(bool stage, MutationTarget* out);
  // For loading into it from the calling thread, which must not be the control
  // thread (issue #730, see openaxe/live_load.h).
  openaxe::LiveGraph Live(bool stage);

  // Id/position bookkeeping (control-thread only) ------------------------
  std::string GenBlockId();
  std::string GenEdgeId();
  void DropEdgesTouching(const std::string& block_id);
  void DropEdgesTouchingOn(const std::string& block_id, std::map<std::string, EdgeRecord>& edges,
                           std::map<std::string, int32_t>& edge_ids,
                           std::map<int32_t, std::string>& edge_ids_rev);

  // State -----------------------------------------------------------------
  AudioIO audio_;
  OpenAxeGraph* graph_ = nullptr;
  openaxe::LoopFiles loop_files_{{[this] { return graph_; }, [this] { return graph_sample_rate_; },
                                  [this](const std::function<void()>& fn) { Call([&] { Mutate(fn, false); }); }}};
  // Staged graph under construction (issue #367) plus its own bookkeeping.
  // Only ever touched on the control thread, like the live maps. A
  // successful StageCommit adopts these maps into the live ones and clears
  // the handle (the core consumes it); the destructor destroys an
  // abandoned one.
  OpenAxeGraph* staged_ = nullptr;
  std::map<std::string, BlockRecord> staged_blocks_;
  std::map<std::string, EdgeRecord> staged_edges_;
  std::map<std::string, int32_t> staged_edge_ids_;
  std::map<int32_t, std::string> staged_edge_ids_rev_;

  std::thread control_thread_;
  std::mutex queue_mutex_;
  std::condition_variable queue_cv_;
  std::deque<std::function<void()>> queue_;
  std::atomic<bool> control_stop_{false};

  // Only touched on the control thread (see class comment).
  std::map<std::string, BlockRecord> blocks_;
  std::map<std::string, EdgeRecord> edges_;
  std::map<std::string, int32_t> edge_ids_;   // js edge id -> core edge id
  std::map<int32_t, std::string> edge_ids_rev_;
  std::atomic<int> auto_block_id_{1};
  std::atomic<int> auto_edge_id_{1};

  // MIDI input (issue #594). The router exists from construction (it holds
  // no hardware); the libremidi side starts on the first midiInputs call.
  // Both are torn down at the top of the destructor, before the graph they
  // feed is destroyed.
  std::unique_ptr<MidiRouter> midi_router_;
  std::unique_ptr<MidiInput> midi_input_;
  std::mutex midi_mutex_;  // guards midi_input_'s lazy start

  double graph_sample_rate_ = 48000.0;
  int32_t graph_block_ = 512;

  // Optional local `nam` CLI training worker state (issue #503 Phase 5).
  std::mutex cli_mutex_;
  std::thread cli_thread_;
  std::atomic<bool> cli_running_{false};
  std::atomic<bool> cli_cancel_{false};
  std::atomic<int> cli_pid_{-1};
  bool cli_done_ = false;
  int cli_exit_code_ = -1;
  std::string cli_log_;
  std::string cli_nam_json_;
  std::string cli_error_;
};

}  // namespace openaxe_desktop