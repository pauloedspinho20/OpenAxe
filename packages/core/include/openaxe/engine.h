#pragma once

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <shared_mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

#include "openaxe/block.h"
#include "openaxe/dsp/delay.h"
#include "openaxe/bar_clock.h"
#include "openaxe/dsp/looper.h"
#include "openaxe/dsp/nam_amp.h"
#include "openaxe/dsp/synth_midi_queue.h"
#include "openaxe/graph_rig.h"
#include "openaxe/midi.h"

// The real-time audio wiring layer graph_rig.h's own doc comment defers to a
// "separate later concern" - this is that layer. GraphRig stays exactly as
// merged in #28 (topology bookkeeping only, string ids); AudioEngine wraps
// one, adding a live DSP object per block, pre-allocated per-block buffers,
// and the actual sample-by-sample signal routing extern "C" needs.
//
// Four DSP families are wrapped anywhere in this codebase yet: NamAmp
// (backs the 5 structurally-identical "gear" kinds), the 4 permissive reverb
// algorithms (issue #372; all back the single kReverb kind - algorithm choice is a
// per-block setting this layer owns, see SetReverbAlgorithm), the
// hand-written modulation/delay wrappers (kChorus/kFlanger/kPhaser/kDelay),
// and the DSPark-based dynamics/EQ wrappers (kCompressor/
// kEq/kNoiseGate/kTremolo - issue #22's last four still-native effect
// kinds). kCab/kMixer pass audio through unchanged rather than
// erroring - none of them are a DSP effect kind, so a full rig is
// buildable/testable today with no gap to fill in.
namespace openaxe::dsp {
class FmSynthBlock;
}

namespace openaxe::engine {

// Int ids only at this layer - portable across C/WASM/FFI, no string
// ownership questions crossing the extern "C" boundary. Translated to
// GraphRig's string ids internally via std::to_string.
using BlockId = int32_t;

// What AddBlock returns when it refuses: today only for a kind this build has
// no DSP for (effects.config.json's compiled:false - see generated/
// enabled_blocks.h). Negative, so it can never collide with a real id, and it
// matches Connect's existing -1-on-failure convention. Also for a second Looper.
inline constexpr BlockId kInvalidBlockId = -1;
using EdgeId = int32_t;

// Reserved sentinels for the two rail endpoints (never real block ids -
// AddBlock never returns these).
inline constexpr BlockId kInRailId = -1;
inline constexpr BlockId kOutRailId = -2;

// Hard ceilings on user-supplied asset bytes reaching the DSP core - issue
// #69's numbers, now enforced here so every front end (and above all the
// state loader, whose embedded payloads arrive from untrusted project files,
// #120) inherits them rather than re-deriving them. A .nam model JSON may be
// 32 MiB; a cab IR WAV 8 MiB. Loaders reject anything larger.
inline constexpr size_t kMaxModelBytes = 32u * 1024u * 1024u;
inline constexpr size_t kMaxIrBytes = 8u * 1024u * 1024u;

// Longest IR a cab block installs; the rest is cut, with a short fade. File size
// alone does not bound an IR, since resampling can multiply its length. Ten seconds
// is longer than a large hall's decay, and at 192 kHz it still fits kMaxIrBytes as
// the 32-bit float WAV that LoadIr keeps for saving.
inline constexpr double kMaxIrSeconds = 10.0;

// ── Automation slot map (issue #121) ─────────────────────────────────────
// VST3/AU/CLAP hosts require a fixed parameter list declared once at
// construction with ids that persist across sessions, but rigs are dynamic
// grids addressed by (block_id, index). A fixed pool of slots mediates:
// hosts automate (slot, entry) pairs whose meaning resolves through whatever
// block is currently bound to that slot. The numbers below mirror
// packages/core/param_schema.json's "pluginAutomation" section - the single
// source of truth, from which packages/vst3/generated/automation_param_map.h
// is generated and static_asserts these very constants agree.
//
// Both numbers are frozen API surface: changing either remaps every host
// parameter id (a saved DAW project's lanes would land elsewhere). See
// packages/vst3/README.md's design note before touching them.
inline constexpr int kAutomationSlotCount = 16;
// Frozen stride with headroom over today's widest table (eq, 26 with its graphic
// mode; raised from 20 while the plugin was still a scaffold).
// Frames kept per block by the analysis tap (a power of two); also the largest
// FFT the real-time analyser can run.
inline constexpr uint32_t kBlockTapSize = 4096;
inline constexpr int kAutomationParamsPerSlot = 32;

// Scenes per preset (issue #711), and the loudest a scene's output level goes.
inline constexpr int kSceneCount = 8;
// Channels of an amp, amp+cab, pedal, outboard, space or cab block (issue #725).
inline constexpr int kChannelCount = 4;
inline constexpr float kMaxSceneLevel = 3.9810717f;  // +12 dB
// Slot 0 is permanently the master bus - it never binds to a block.
inline constexpr int kMasterAutomationSlot = 0;

// Slot 0's fixed descriptors, verbatim copies of the schema section's
// masterSlot.params (the generated header asserts they agree element-wise).
// Values cross the ABI normalized 0..1 and map linearly onto [min, max].
inline constexpr int kMasterAutomationParamCount = 2;
inline constexpr const char* kMasterAutomationSymbols[kMasterAutomationParamCount] = {"level",
                                                                                       "muted"};
inline constexpr const char* kMasterAutomationLabels[kMasterAutomationParamCount] = {
    "Master Level", "Master Mute"};
inline constexpr float kMasterAutomationMin[kMasterAutomationParamCount] = {0.0f, 0.0f};
inline constexpr float kMasterAutomationMax[kMasterAutomationParamCount] = {1.5f, 1.0f};
inline constexpr const char* kMasterAutomationUnits[kMasterAutomationParamCount] = {"x", ""};

enum class ReverbAlgorithm {
  kHall,
  kRoom,
  kPlate,
  kEarlyReflections,
  kSpring,
};

// The user-facing reverb controls, as a UI presents them - deliberately not a
// 1:1 view of any single algorithm's param table. The four algorithms
// expose overlapping but differently-named and differently-shaped controls
// (Hall's pre-delay is `delay`, Room's is `predelay`, Early Reflections has
// none; damping is `high_cut` on Hall/Plate/ER but `in_high_cut` on Room),
// and two of the controls are abstractions with no core symbol at all
// (kRoomSize maps onto decay time, kDamping onto the high cut). Resolving all
// of that lives here, in one place, so every front end - the web worklet, the
// desktop bridge, a future VST3 editor - drives the same mapping instead of
// each reimplementing it. Controls an algorithm doesn't have are no-ops.
enum class ReverbControl {
  kRoomSize,   // 0..0.97, mapped onto the algorithm's decay time (0.1..10s)
  kDamping,    // 0..1, mapped onto the algorithm's high cut (16000..1000Hz)
  kWidth,      // percent
  kPredelay,   // ms
  kSpin,       // Hz
  kWander,     // ms
  kEarlySend,  // percent
  kDryLevel,   // percent
  kWetLevel,   // percent, 0..150: the reverb itself, dry untouched
  kDuck,       // percent: turn the reverb down while the input plays
};

inline constexpr int kLooperStatusFieldCount = 15;  // api.h's OpenAxeLooperStatusField

inline constexpr int kReverbControlCount = 10;  // one per ReverbControl value

struct ParamDescriptor {
  const char* name;
  const char* symbol;
  float min_value;
  float max_value;
  const char* unit;
};

struct ConnectOutcome {
  bool ok = false;
  EdgeId id = -1;  // valid iff ok
};

// One block's placeable state, copied out for callers that enumerate the rig
// (state serialization today; anything else tomorrow) without touching the
// engine's internals. id is the engine's own int id.
// The audio interface's raw channels, for hardware Send/Return relays (issue
// #566). Deinterleaved, num_frames samples each; null entries are skipped.
struct HardwareIo {
  const float* const* in = nullptr;
  int in_channels = 0;
  float* const* out = nullptr;
  int out_channels = 0;
  // Set by RigSwitch for the retiring engine: only the rail inputs read `in`
  // (hardware Returns belong to the live engine), each frame scaled by
  // rail_gain so they fade out with the rest of the old rig.
  bool rails_only = false;
  const float* rail_gain = nullptr;  // num_frames long, null = unity
};

// Outcome of a hardware latency ping (issue #566).
struct RelayPingResult {
  enum class State { kIdle = 0, kRunning = 1, kMeasured = 2, kFailed = 3 };
  State state = State::kIdle;
  int latency_samples = 0;
  double latency_ms = 0.0;
  // Peak normalised cross-correlation in [0, 1]; below kMinCorrelation the
  // ping fails (nothing came back, or only noise).
  float correlation = 0.0f;
};

// Relay hardware codes (issue #566), shared with the ABI
// (OPENAXE_RELAY_HW_*): 0 = none, 1..kMaxHardwareChannels = one mono channel
// (1-based), kRelayHwPairBase + N = the stereo pair N, N+1 (1-based).
inline constexpr int kMaxHardwareChannels = 16;
inline constexpr int kRelayHwPairBase = 100;

// Decode a relay hardware code into 0-based channels. False for 0 (none)
// and for anything out of range; `right == left` for a mono channel.
constexpr bool DecodeRelayHardware(int code, int& left, int& right) {
  if (code >= 1 && code <= kMaxHardwareChannels) {
    left = right = code - 1;
    return true;
  }
  const int first = code - kRelayHwPairBase;
  if (first >= 1 && first < kMaxHardwareChannels) {
    left = first - 1;
    right = first;
    return true;
  }
  return false;
}

struct BlockSnapshot {
  BlockId id;
  graph::BlockKind kind;
  int row;
  int col;
};

// One edge's endpoints as int ids (rails use their kInRailId/kOutRailId
// sentinels), same purpose as BlockSnapshot.
struct EdgeSnapshot {
  EdgeId id;
  BlockId from_block;
  int from_port;
  BlockId to_block;
  int to_port;
};

// A block's retained asset source, copied out for state serialization (#120):
// the exact bytes the current asset was loaded from, plus whatever name/path
// metadata travelled with it. `json` is the .nam document for amp-family
// blocks, `wav_bytes` the WAV file bytes for cab blocks; name is a display
// label and path the best-effort source location (both empty when unknown -
// e.g. anything loaded through openaxe_load_nam_model_json). Returned by
// value: multi-megabyte copies, but serialization is a control-thread call
// and the alternative hands out pointers into engine-owned storage.
struct ModelAssetSource {
  std::string json;
  std::string name;
  std::string path;
};

struct IrAssetSource {
  std::vector<uint8_t> wav_bytes;
  std::string name;
  std::string path;
};

// ── Concurrency contract (issue #211) ────────────────────────────────────
// The methods fall into exactly two tiers, and the doc comment on each one
// says which it is. The invariant the two tiers rest on: Process() reads
// shared BlockState through (a) the atomic param/flag mirror and (b) plain
// fields that are only ever written while the mutation protocol below is in
// force - never while Process() could be running.
//
//   Tier 1 - real-time safe, callable from ANY thread concurrently with
//   Process(): the generic param get/set (SetParam/GetParam/ParamCount/
//   ParamInfo - the param mirror is std::atomic), SetReverbControl (resolves
//   through cached per-block atomics, see ReverbControlSlot), bypass, I/O
//   trims, master level/mutes, meters, cpu load, the synth block's config
//   fields and tracking readout (per-block atomics, see SetSynthConfigField).
//   These take no locks and never touch the DSP objects.
//
//   Tier 2 - structural / DSP-swapping: AddBlock/RemoveBlock/MoveBlock/
//   Connect/Disconnect, Reset, ClearTopology, LoadNamModel/LoadNamModelJson/
//   UnloadNamModel, LoadIr/LoadIrWav/UnloadIr, SetReverbAlgorithm,
//   SetDelayModel, the automation-slot bind/unbind, SetModelSourceInfo/
//   SetIrSourceInfo, the state loader, and SetParam on an Amp-family block's
//   slim-size param (which forwards synchronously into NAMCore). Every one
//   of these constructs/destroys DSP objects, reallocates, or rewrites
//   shared plain fields (param_count, the DspVariant, smoothing[], the ramp
//   state, IR/convolution buffers, the tone stack), so they MUST be
//   serialized against Process(): the caller must ensure no Process() call
//   is in flight and none begins until the mutation is done.
//
//   CommitAsset without `suspended` is the exception (#730): it changes which model
//   a channel plays while Process() runs, on the thread that makes the Tier-2 calls.
//   It fills a lane nobody reads yet, publishes it through an atomic, and frees the
//   old one only after process_count_ shows that Process() has moved off it.
//
//   The two front ends that exist today each guarantee that in their own
//   way, and no code inside this class assumes one over the other:
//     - apps/web: the core runs inside the AudioWorklet; every control
//       message is dispatched on the same render thread as process(), so
//       mutations interleave between callbacks and can never race one.
//     - apps/desktop: StudioBridge::Mutate wraps every Tier-2 call in the
//       suspend handshake (AudioIO::BeginSuspend/EndSuspend) - it raises a
//       flag the audio callback observes, waits until a callback confirms it
//       (no openaxe_process in flight), runs the mutation, then lifts the
//       flag. That handshake is the chosen protocol for a host that runs the
//       audio thread separately from its control thread; a future VST3/mobile
//       shell must provide an equivalent (or the same one) before calling any
//       Tier-2 method.
//
//   The audio path itself is always lock-free: Process() takes no mutex,
//   allocates nothing, and its only cross-thread reads are atomics. The plain
//   fields it reads (kind, the DspVariant, smoothing[], smoothed[], ramp_*,
//   tone, cab, the per-block buffers) are either immutable after AddBlock or
//   written exclusively under the Tier-2 protocol. Fields that are purely
//   control-thread data (the asset-source strings/bytes) are never read by
//   Process() at all.
class AudioEngine {
 public:
  AudioEngine();
  ~AudioEngine();
  AudioEngine(const AudioEngine&) = delete;
  AudioEngine& operator=(const AudioEngine&) = delete;

  // ── Topology ──────────────────────────────────────────────────────────
  BlockId AddBlock(graph::BlockKind kind, int row, int col);
  void RemoveBlock(BlockId id);                       // no-op if unknown
  void MoveBlock(BlockId id, int row, int col);        // no-op if unknown
  ConnectOutcome Connect(BlockId from_block, int from_port, BlockId to_block, int to_port);
  void Disconnect(EdgeId id);                          // no-op if unknown

  // ── Rig-state enumeration / clearing (issue #119) ─────────────────────
  // Everything state (de)serialization needs that isn't already reachable
  // through the per-block accessors below. All control-thread only - none of
  // it is real-time safe (ListBlocks/ListEdges allocate; ClearTopology frees).
  // Every block, sorted by id for deterministic output. Rails are never
  // included.
  std::vector<BlockSnapshot> ListBlocks() const;
  // Every edge, sorted by id for deterministic output.
  std::vector<EdgeSnapshot> ListEdges() const;
  // Removes every block (and with them every edge). Ids keep counting - they
  // are never reused within an engine's lifetime. LoadState uses this to
  // rebuild the rig from a document, mirroring applyPreset's clear-first
  // behaviour.
  void ClearTopology();

  // ── Lifecycle / processing ───────────────────────────────────────────
  // (Re)allocates every block's scratch buffers and resets every live DSP
  // object. Must be called at least once before Process(), and again
  // whenever sample_rate/max_block_size change or the topology changes.
  void Reset(double sample_rate, int max_block_size);

  // Real-time safe. input/output are `channels`-length arrays of
  // num_frames-sample buffers; channels may be 1 or 2 regardless of the
  // graph's internal (always-stereo) representation - mono input duplicates
  // to both internal channels, mono output averages the internal stereo
  // down. num_frames must be <= the max_block_size passed to Reset().
  //
  // `hardware` (issue #566) carries the audio interface's raw channels for
  // hardware Send/Return relays: a Return set to a hardware input reads
  // hardware.in, a Send set to a hardware output writes hardware.out. Every
  // hardware.out channel is overwritten (zeroed, then the Sends summed in);
  // the caller mixes it into the device output. Empty = no hardware I/O.
  void Process(const float* const* input, int input_channels, float* const* output,
               int output_channels, int num_frames, const HardwareIo& hardware = {});

  // ── Params (generic, Tier 1 / lock-free) ─────────────────────────────
  // All four are safe to call from any thread, concurrently with Process().
  // The one exception is SetParam on an Amp-family block's slim-size param,
  // which forwards synchronously into NAMCore and is Tier 2.
  // Nullopt for an unknown block. Thread-safe, like the accessors below.
  std::optional<graph::BlockKind> KindOf(BlockId id) const;
  int ParamCount(BlockId id) const;
  std::optional<ParamDescriptor> ParamInfo(BlockId id, int index) const;
  float GetParam(BlockId id, int index) const;
  void SetParam(BlockId id, int index, float value);

  // ── NAM model management (Tier 2 - not real-time safe) ───────────────
  // Constructs/resets DSP and reallocates inside NAMCore, so these must not
  // run concurrently with Process() (see the class comment's Tier-2
  // protocol). Callers suspend the audio thread around them.
  std::optional<dsp::NamLoadError> LoadNamModel(BlockId id, const std::string& file_path);

  // Same, from the .nam file's JSON content in memory - the form a browser or a
  // plugin restoring host state has (see dsp::NamAmp::LoadModelFromJson).
  std::optional<dsp::NamLoadError> LoadNamModelJson(BlockId id, const std::string& json_text);
  void UnloadNamModel(BlockId id);
  bool BlockHasModel(BlockId id) const;

  // Metadata of the capture loaded into an amp-family block, or nullopt for
  // unknown blocks, non-amp kinds and blocks with no model. Returned by value:
  // the caller may outlive the next load, and this crosses into the ABI layer.
  std::optional<dsp::NamModelInfo> BlockModelInfo(BlockId id) const;

  // Install an impulse response on a kCab block: mono float samples at the
  // engine's own sample rate (nothing is resampled here - a caller holding a
  // 44.1kHz IR for a 48kHz graph should resample first). Passing nullptr or
  // length <= 0 clears it, which returns the block to passthrough. No-op for
  // every other kind. Tier 2: it allocates and transforms the IR.
  //
  // The installed IR is leveled to unit energy when its energy exceeds unity
  // (attenuate-only, issue #365): peak-normalized commercial IRs otherwise
  // carry ~+20 dB of broadband convolution gain into the block. Quiet IRs
  // install verbatim. The retained save/restore source keeps the original
  // samples; restore re-runs this same leveling. An IR longer than kMaxIrSeconds
  // is cut to that length, in the retained source too.
  void LoadIr(BlockId id, const float* samples, int length);

  // Install an IR from the bytes of a WAV file, decoding and - if the file's rate
  // differs from the engine's - resampling it first. Returns the number of
  // samples installed, or 0 if the block isn't a cab or the file can't be
  // decoded. This is the entry point for every platform without an
  // AudioContext.decodeAudioData to lean on (desktop, plugin, mobile). Not
  // real-time safe. Same unit-energy leveling as LoadIr; the retained bytes
  // stay the original file. An IR longer than kMaxIrSeconds is cut to that length.
  int LoadIrWav(BlockId id, const uint8_t* bytes, size_t size);
  void UnloadIr(BlockId id);
  // Length of the IR installed on the block, 0 if none (or not a cab).
  int IrLength(BlockId id) const;

  // Only meaningful for kReverb blocks; no-op otherwise. Tier 2: it
  // reconstructs the underlying wrapper instance (destroys + rebuilds the
  // DspVariant alternative Process() visits), so it must not run concurrently
  // with Process().
  void SetReverbAlgorithm(BlockId id, ReverbAlgorithm algorithm);

  // Apply one user-facing reverb control to whichever algorithm currently
  // backs the block (see ReverbControl). No-op for non-reverb blocks and for
  // controls the current algorithm doesn't have. Real-time safe and callable
  // from any thread: the control's target param (index + clamp range) is
  // resolved once when the algorithm is installed (AddBlock /
  // SetReverbAlgorithm) into a per-block atomic cache, so this never reads
  // the live DspVariant - a knob drag on one thread can't race an algorithm
  // swap on another (issue #211). It ends in the same atomic SetParam a raw
  // index write would.
  void SetReverbControl(BlockId id, ReverbControl control, float value);

  // Send/Return relay links (issue #566). A Send's link is its bus number
  // (>= 1, unique among Sends - AddBlock assigns max+1); a Return's is the bus
  // it reads, 0 = unlinked. A gate's or compressor's is the bus it listens to
  // instead of its own input (its key, issue #723), 0 = its own input. Several
  // blocks may read one Send. A Send taking a bus another Send owns swaps buses
  // with it. A key its own block feeds is kept, but the block listens to its own
  // input while that lasts. Returns false for an unknown id, any other kind, a
  // Send bus <= 0 or a negative link. Tier 2: it rebuilds the routing tables, so
  // it must not run concurrently with Process().
  bool SetRelayLink(BlockId id, int link);
  // Hardware I/O of a relay (issue #566): a Send's interface output, or the
  // interface input a Return reads, as a RelayHardware code (0 = none). A
  // Return reads either a bus or the hardware, never both: setting one
  // clears the other. False for an unknown id, a non-relay kind or an
  // invalid code. Tier 2 like SetRelayLink.
  bool SetRelayHardware(BlockId id, int code);
  int GetRelayHardware(BlockId id) const;
  // Mute a relay's output (issue #566): a muted Return outputs silence while
  // its IN meter still shows what arrives, so an outboard loop can be checked
  // before it reaches the rig. Muted Sends feed nothing. False for an unknown
  // id or a non-relay kind. Lock-free (an atomic flag).
  bool SetRelayMuted(BlockId id, bool muted);
  bool GetRelayMuted(BlockId id) const;
  // Delay compensation (issue #566): a Return on an interface input reports
  // `ms` (its measured round trip, clamped to 0..kMaxRelayCompensationMs) as
  // its latency, and every other path meeting it downstream - a Mixer's other
  // inputs - is delayed by the difference, so dry and outboard line up.
  // 0 = off. Only a hardware Return has latency; the value is kept but
  // ignored otherwise. Tier 2 (rebuilds the edge delay lines).
  bool SetRelayCompensation(BlockId id, float ms);
  float GetRelayCompensation(BlockId id) const;
  // Latency of a block's output, in samples, as compensation sees it.
  int BlockLatencySamples(BlockId id) const;
  static constexpr float kMaxRelayCompensationMs = 500.0f;

  // ── Hardware latency ping (issue #566) ────────────────────────────────
  // Round-trip measurement through outboard gear: a short probe tone plays
  // out of interface output `out_code` (a RelayHardware code) while
  // interface input `in_code` is recorded; PollRelayPing cross-correlates
  // the two. While it runs every hardware Send is silenced and every
  // hardware Return reads silence, so the probe never reaches the rig.
  // Tier 2 (allocates). False for an invalid code or before Reset().
  bool StartRelayPing(int out_code, int in_code);
  // Not real-time safe (runs the analysis once the recording is complete).
  RelayPingResult PollRelayPing();
  // 0 for an unknown id, an unlinked Return, a block without a key, or any other kind.
  int GetRelayLink(BlockId id) const;

  // Only meaningful for kDelay blocks; no-op otherwise. Tier 2: it rewrites
  // param_count and re-seeds the smoothing policy / ramp state (issue #211),
  // so it must not run concurrently with Process().
  void SetDelayModel(BlockId id, dsp::Delay::Model model);

  // ── Scenes (issue #711) ───────────────────────────────────────────────
  // Eight versions of the same rig: each scene keeps its own values, bypass,
  // I/O trims, relay mute, reverb algorithm / delay model, Synth config and output
  // level. Blocks, cables, models, IRs, relay links and an amp's calibration and
  // slim size are shared by all of them.
  //
  // Every per-block setter and getter here works on the current scene, from the
  // moment RecallScene returns - also while no audio runs, so a loader can walk
  // through the scenes and fill them in. An edit that races a recall lands whole
  // in one scene or the other, never on another type's param.
  //
  // A block added later is the same in every scene, but an effect, pedal,
  // outboard, space or synth is on in the current one only.

  // Give the rig its eight scenes, all copies of how it is now. Tier 2; until
  // then there is one, and it costs nothing extra. Idempotent.
  void EnableScenes();
  bool ScenesEnabled() const { return scenes_enabled_.load(std::memory_order_acquire); }
  // Back to a rig with one scene, for a document that holds none. Only when it
  // has no blocks (after ClearTopology). Tier 2.
  void DisableScenes();
  // Lock-free, any thread. Process() moves every block over at the start of its
  // next buffer: effects crossfade to the new values, bypass and trims fade, tails
  // ring out. The last of several calls wins. False before EnableScenes or out of range.
  bool RecallScene(int scene);
  int CurrentScene() const { return scene_.current.load(std::memory_order_acquire); }
  // Make the calling thread's per-block setters and getters work on `scene`, while
  // the current one plays on and every other thread keeps editing that. Lock-free.
  // One thread at a time: false while another holds it. End it from the same thread.
  bool BeginSceneEdit(int scene);
  void EndSceneEdit();
  // What to call a scene, for the UI and the rig document. Any thread but audio.
  void SetSceneLabel(int scene, std::string name);
  std::string GetSceneLabel(int scene) const;
  // Linear gain after the rig and before the master level, 0..kMaxSceneLevel.
  // Lock-free; glides over 10 ms. No-op before EnableScenes.
  void SetSceneLevel(int scene, float gain);
  float GetSceneLevel(int scene) const;

  // ── Channels (issue #727) ─────────────────────────────────────────────
  // Four models or IRs, each with its own knobs, calibration and I/O trims, in
  // every block that holds one. A scene then stores which channel a block is on
  // and its bypass, and an edit is heard in every scene on that channel. Switching
  // is over within 50 ms, without a gap, unless there is no time to run two models
  // at once: then the block fades out and back in.
  //
  // Tier 2. For a rig without scenes yet: returns false if it has them. What each
  // block has now becomes channel 0. ClearTopology, then DisableChannels, undoes it.
  bool EnableChannels();
  void DisableChannels();  // no-op while the rig has blocks
  bool ChannelsEnabled() const { return channels_enabled_.load(std::memory_order_acquire); }
  // Put the scene being edited on another channel. One never used before starts as
  // a copy of the one it was on, model included. Control thread, but may run while
  // Process() does. False for other kinds, out of range, or before EnableChannels.
  bool SelectChannel(BlockId id, int channel);
  int GetChannel(BlockId id) const;  // of the scene being edited; -1 = has none
  bool ChannelUsed(BlockId id, int channel) const;
  // Make `to` the same as `from`, sharing its model or IR. Tier 2. False for other
  // kinds, out of range, or when `from` was never used.
  bool CopyChannel(BlockId id, int from, int to);
  // What a saved rig keeps of one channel; nullopt for one never used. An amp's
  // calibration is among the params only while it is set.
  struct ChannelSnapshot {
    float input_trim = 1.0f;
    float output_trim = 1.0f;
    std::vector<std::pair<const char*, float>> params;  // by symbol
    std::optional<ModelAssetSource> model;
    std::optional<IrAssetSource> ir;
  };
  std::optional<ChannelSnapshot> ReadChannel(BlockId id, int channel) const;
  // Like BeginSceneEdit, for one channel of one block, heard or not. Also fills a
  // channel never used before. One at a time, and not inside another.
  bool BeginChannelEdit(BlockId id, int channel);
  void EndChannelEdit();
  // A channel whose model or IR is still on its way (#730). A scene that chooses it
  // goes on playing what it has until CommitAsset or this clears the mark. Tier 1.
  bool SetChannelLoading(BlockId id, int channel, bool loading);
  // Back to never used (#731), so that choosing it starts a new copy. Refused while a
  // scene is on it. Control thread, no suspend needed.
  bool ClearChannel(BlockId id, int channel);

  // ── Loading without a pause (issue #730) ──────────────────────────────
  // A model or IR made ready on its own, away from any rig: in small steps, on any
  // thread, while Process() runs. CommitAsset then only has to put it in place.
  class PreparedAsset {
   public:
    // For this sample rate and block size only. An empty document or IR unloads.
    static std::unique_ptr<PreparedAsset> Model(std::string json, double sample_rate, int max_block_size,
                                                double slim_size = -1.0);
    static std::unique_ptr<PreparedAsset> IrWav(std::vector<uint8_t> bytes, double sample_rate, int max_block_size);
    static std::unique_ptr<PreparedAsset> Ir(std::vector<float> samples, double sample_rate, int max_block_size);
    ~PreparedAsset();
    enum class Status { kMore, kReady, kFailed };
    Status Step();
    Status Finish();  // all steps left
    // Before the first step. A rig that is set otherwise changes it on commit, which
    // then needs a suspend.
    void SetModelOversampling(bool on);
    std::string name, path;  // kept with the asset, see SetModelSourceInfo

   private:
    friend class AudioEngine;
    struct State;
    explicit PreparedAsset(std::unique_ptr<State> state);
    std::unique_ptr<State> state_;
  };
  enum class CommitResult {
    kDone,
    kRejected,      // not ready, the wrong kind of block, or another rate or block size
    kBusy,          // an earlier one is still fading: try again in a few ms
    kNeedsSuspend,  // call again with `suspended`
  };
  // Put a ready asset into a channel, or into a block without channels (-1: the one
  // being edited). Without `suspended` this may run while Process() does, on the
  // control thread: a channel that plays then crossfades to it, as in a switch. It
  // needs channels, and answers kNeedsSuspend where the block's delay would grow.
  // With `suspended` it is Tier 2 and always works. Takes the asset only on kDone.
  CommitResult CommitAsset(BlockId id, int channel, std::unique_ptr<PreparedAsset>& asset, bool suspended);

  // Share of real time the whole rig may take, as measured, before a switch fades
  // out and in instead of running both models. Any thread; mostly for tests.
  void SetChannelLoadLimit(float share) { channel_load_limit_.store(share, std::memory_order_relaxed); }

  // Change the current scene's ReverbAlgorithm or dsp::Delay::Model without
  // interrupting the sound: the old type rings out while the new one plays.
  // Each scene remembers the values it gave each type. Allocates when no scene
  // has used the type yet, on the control thread, but may run while Process()
  // does; not concurrently with other control-thread calls. False for other
  // kinds, an unknown type, or before EnableScenes and Reset.
  bool SetBlockType(BlockId id, int type);
  // Free the types no scene uses any more. Tier 2: it cuts their tails.
  void ReleaseUnusedTypes();
  // How many DSPs the block's last buffer ran, counting the ones ringing or
  // fading out under the current one. 0 = bypassed and silent, or a kind that
  // never needs more than one.
  int RunningLanes(BlockId id) const;

  // One scene of one block, whichever scene is current. Allocates; reads only
  // what SetParam and friends write, so audio may keep running.
  struct SceneSnapshot {
    int type = 0;  // ReverbAlgorithm or dsp::Delay::Model; 0 for other kinds
    bool bypassed = false;
    bool relay_muted = false;
    float input_trim = 1.0f;
    float output_trim = 1.0f;
    std::vector<std::pair<const char*, float>> params;  // by symbol, without shared ones
    std::vector<int32_t> synth_config;  // synth kinds only, by their config field
  };
  std::optional<SceneSnapshot> ReadScene(BlockId id, int scene) const;

  // ── Per-block state readers for serialization (issue #119) ───────────
  // The algorithm/model choices are not params - they decide which DSP object
  // backs the block - so they need their own getters. Defaults (kHall /
  // kDigital) for unknown ids and for blocks of other kinds, mirroring how
  // AddBlock seeds new blocks.
  ReverbAlgorithm GetReverbAlgorithm(BlockId id) const;
  dsp::Delay::Model GetDelayModel(BlockId id) const;

  // Synth block config (#592): one field at a time, by dsp::SynthConfigField,
  // dsp::PolySynthField or dsp::FmField ordinal. Tier 1: the config lives in per-block
  // atomics that the audio thread applies at the start of its next block, so
  // these may be called from any thread while Process() runs. The value is
  // sanitized (clamped; a hex input mode falls back to rig for now). No-op /
  // 0 for other kinds, unknown ids and unknown fields.
  void SetSynthConfigField(BlockId id, int field, int32_t value);
  int32_t GetSynthConfigField(BlockId id, int field) const;
  // An FM Synth's whole patch: every dsp::FmField and every param. The audio thread
  // takes it in one piece, as another patch: what sounds fades out on the old one.
  // Tier 1. False, with nothing changed, for another kind, unknown ids, wrong
  // counts or a param that is not a number.
  bool SetSynthPatch(BlockId id, const int32_t* fields, int field_count, const float* params, int param_count);
  // How loud each of an FM Synth's six operators is in the loudest voice, 0..1
  // over 90 dB, as of the last processed block. Tier 1.
  bool GetFmOperatorLevels(BlockId id, float* levels) const;
  // Hear one operator (0..5) alone, or none (-1). Never saved. Tier 1.
  bool SetFmSolo(BlockId id, int op);
  // The tracker's view of a synth block's input, as of the last processed
  // block: frequency (0 if nothing confident), confidence 0..1 and whether a
  // tracked note is sounding. Tier 1. False for other kinds/unknown ids.
  bool GetSynthTracking(BlockId id, float* hz, float* confidence, bool* gate) const;

  // MIDI into synth blocks (#593). Raw bytes (one message, several or a
  // fragment; running status, SysEx skipped), stamped `sample_offset` frames
  // from the start of the next Process() call - an offset past that call's
  // length carries into the following ones, so a host that splits its block
  // or a front end that schedules ahead stays sample-accurate (capped at
  // 2 s ahead). Process() drains them and hands each to every synth block,
  // which filters by its own MIDI channel. Tier 1, lock-free and
  // allocation-free, from ONE producer thread at a time; a full queue drops
  // the oldest message (SynthMidiDropped counts them).
  void PushSynthMidi(const uint8_t* data, int size, int sample_offset);
  // Releases every synth block's notes at the start of the next Process()
  // (transport stop, panic). Tier 1, same producer rule.
  void SynthAllNotesOff();
  uint64_t SynthMidiDropped() const;

  // The rig's Looper (#715). Commands act `sample_offset` frames into the next
  // Process() call, or a later one (up to 2 s ahead), and are dropped in a rig
  // without one. Tier 1, lock-free, from any number of threads.
  void PushLooperCommand(dsp::LooperCommand command, int sample_offset);
  // The same from a footswitch, which may or may not say when it is let go; only
  // the Cycle action cares. Any thread.
  void PressLooperPedal(dsp::LooperCommand command, bool has_release, int sample_offset);
  void ReleaseLooperPedal(dsp::LooperCommand command, int sample_offset);
  // Fills the first `count` fields, in api.h's OpenAxeLooperStatusField order,
  // as of the last processed buffer. False without a Looper. Tier 1.
  bool GetLooperStatus(int32_t* out, int count) const;
  // The bar the Looper follows when its Sync is on (#718), or null. Goes on to the
  // next rig with the session state. Not while Process() runs.
  void SetBarClock(core::BarClock* clock) { bar_clock_.store(clock, std::memory_order_relaxed); }
  // Moves a loop out of or into the Looper (#717); see dsp::LoopTransfer. On the
  // audio thread between Process() calls, or while nothing is processed.
  int TransferLoop(dsp::LoopTransfer op, int offset, float* audio, int frames);
  // The same from one other thread, which waits while Process() does it. False when
  // that did not happen within `timeout_ms`: nothing is processing audio.
  bool TransferLoopWhileProcessing(dsp::LoopTransfer op, int offset, float* audio, int frames, int timeout_ms,
                                   int* result);

  // Whether an amp-family block's input/output-level param currently holds a
  // value worth serializing: true when the loaded model itself defined the
  // calibration or the caller wrote it explicitly, false when the slot is
  // empty. Serialization skips these two symbols while inactive, because
  // restoring them would flip the active flag and fabricate a dBu override
  // over whatever model gets loaded later.
  bool IsAmpInputLevelActive(BlockId id) const;
  bool IsAmpOutputLevelActive(BlockId id) const;

  // ── Asset-source retention for state embedding (issue #120) ──────────
  // What serialization needs to make a saved rig self-contained. Both are
  // control-thread reads that copy out retained source bytes (see the struct
  // comments); nullopt when the block doesn't exist, is the wrong kind, or
  // has no asset loaded.
  std::optional<ModelAssetSource> BlockModelAsset(BlockId id) const;
  std::optional<IrAssetSource> BlockIrAsset(BlockId id) const;

  // Record display name / source path metadata alongside a block's current
  // asset. The state loader calls these after restoring from a document so a
  // re-serialization reproduces it byte for byte (a payload-restored model
  // keeps the name/path the document recorded, not nothing). No-op for
  // unknown ids or wrong kinds; not real-time safe.
  void SetModelSourceInfo(BlockId id, const std::string& name, const std::string& path);
  void SetIrSourceInfo(BlockId id, const std::string& name, const std::string& path);

  // ── Automation slots (issue #121) ──────────────────────────────────────
  // The stable (slot, entry) surface plugin hosts automate instead of raw
  // (block_id, index). See the constants above and packages/vst3/README.md's
  // design note for the full model; in short:
  //
  //  - Slot 0 is permanently the master bus: its kMasterAutomationParamCount
  //    entries are level/mute, resolved against the master bus itself.
  //  - Slots 1..kAutomationSlotCount-1 bind to one live block each. Entry i of
  //    a bound slot IS index i of that block's param table - display name,
  //    range and unit resolve dynamically via ParamInfo, so hosts get generic
  //    "Param N" placeholders at construction and real titles once bound
  //    (formats' title-change notifications cover the swap).
  //  - Values cross this boundary normalized 0..1 and map linearly onto the
  //    resolved param's [min, max]. Writes go through to the bound block
  //    immediately; reads resolve live from it, so web/bridge knob moves show
  //    up on the host side too.
  //  - Each slot remembers the last normalized value written through it. On
  //    rebind, only those remembered entries are applied onto the new target
  //    through ITS ranges - an automation lane's value survives rebinding to
  //    a different kind without jumping, and untouched params keep whatever
  //    the newly-bound block already had.
  //
  // Bind/unbind/list are control-thread calls (they mutate slot bookkeeping,
  // which Process() never touches); param get/set are lock-free like their
  // (block, index) counterparts and safe from host parameter threads - with the
  // same one exception SetParam documents: a write whose entry resolves to an
  // Amp-family block's slim size is Tier 2 (it reallocates inside NAMCore) and
  // is deliberately NOT forwarded by this lock-free path. A host automating
  // that entry must resolve the bound block and route openaxe_set_param on it
  // through its suspend handshake instead (the VST3 layer does - see
  // packages/vst3/src/automation_params.cpp).

  // Binds `slot` to `block` and returns true. Rejects the master slot
  // (permanently the bus), out-of-range slots, and unknown blocks.
  bool BindAutomationSlot(int slot, BlockId block);
  // Clears a binding. The slot's remembered values survive for a later
  // rebind. Refuses slot 0; false for out-of-range slots and slot 0.
  bool UnbindAutomationSlot(int slot);
  // Block currently bound to `slot`, or -1 if unbound / -2 if the slot is
  // out of range. Slot 0 reports -3: not bindable, not "unbound".
  BlockId AutomationSlotBlock(int slot) const;
  // How many live entries `slot` exposes: the master slot's fixed count, the
  // frozen stride for block slots (entries beyond the bound block's own param
  // count resolve to nothing), 0 for out-of-range slots.
  int AutomationSlotParamCount(int slot) const;
  // Dynamic descriptor for one entry - the bound block's ParamInfo, or the
  // master slot's fixed descriptors, or nullopt when the entry resolves to
  // nothing (unbound slot, entry beyond the block's table, bad indices).
  std::optional<ParamDescriptor> AutomationParamInfo(int slot, int entry) const;
  // Write one entry, normalized 0..1 (clamped). Goes through to the bound
  // target immediately where one resolves; always updates the slot's
  // remembered value either way.
  void SetAutomationParamNormalized(int slot, int entry, float value);
  // Read one entry as 0..1: live from the bound target where one resolves,
  // otherwise the slot's remembered value.
  float GetAutomationParamNormalized(int slot, int entry) const;

  // Every currently-bound block slot (never the master slot), ascending by
  // slot number - what serialization walks. Control-thread only.
  struct AutomationSlotSnapshot {
    int slot;
    BlockId block;
    int type;  // see SetAutomationSlotType
  };
  // With scenes, a reverb or delay slot's entries keep the meaning they had when
  // it was bound: they are the params of that type, found by symbol in whichever
  // type the current scene uses. One that type lacks does nothing (issue #711).
  // This picks another type, for a loader; false for other kinds.
  bool SetAutomationSlotType(int slot, int type);
  std::vector<AutomationSlotSnapshot> ListBoundAutomationSlots() const;

  // ── Bypass / master bus (real-time safe, lock-free) ──────────────────
  // No-op if id is unknown. While bypassed, the block's DSP is skipped and
  // its port-0 input passes through to its output unchanged, after a 10 ms
  // crossfade. The DSP keeps running, unheard, until it holds no old audio; a
  // reverb or delay is instead left to ring out under that signal.
  void SetBypass(BlockId id, bool bypassed);
  bool IsBypassed(BlockId id) const;

  // Per-block I/O staging gain, 1.0 = unity. These are the user-facing
  // Input/Output trims every block kind shows in the UI - deliberately NOT
  // the Amp family's input_level/output_level params, which carry the NAM
  // model's own dBu calibration and must not be repurposed as a volume
  // control. Applied to the block's summed port-0 input and to its output
  // whether or not the block is bypassed, since they stage what enters and
  // leaves the block rather than what its DSP does.
  void SetInputTrim(BlockId id, float gain);
  float GetInputTrim(BlockId id) const;
  void SetOutputTrim(BlockId id, float gain);
  float GetOutputTrim(BlockId id) const;

  // Scales the final output bus (post-graph, pre-host). 1.0 = unity.
  void SetMasterLevel(float level);
  float GetMasterLevel() const;
  // Independent of master level and of SetTunerMuted - the output bus is
  // silent while either mute source is set, so toggling one off doesn't
  // clobber the other's state.
  void SetMasterMuted(bool muted);
  bool IsMasterMuted() const;
  void SetTunerMuted(bool muted);
  bool IsTunerMuted() const;

  // ── MIDI mapping (issue #124) ─────────────────────────────────────
  // Mirrors apps/web/src/midi/{types,message,actions,midiConfigStore}.ts.
  // Front ends supply only the transport (Web MIDI on web, the host's event
  // list in a plugin, CoreMIDI/ALSA on desktop); the mapping model itself
  // lives here so every front end reuses it. Bindings ride the rig state
  // document (see serialization) and survive a DAW project reload.
  //
  // Binding mutation (Add/Remove/Clear, Arm/CancelLearn) is control-thread
  // only (Tier 2): it mutates the mapping vector. HandleMidiMessage is safe
  // from any thread (takes a shared lock) — a host's process callback forwards
  // raw MIDI bytes plus a per-event sample offset and lets core resolve and
  // apply the binding. The `sample_offset` is accepted for sample-accurate
  // scheduling; this implementation resolves immediately (the offset is
  // currently unused, since scene/slot actions are control-thread work — a
  // future change can queue per-offset actions without changing the ABI).
  //
  // Learn mode: ArmMidiLearn stores the target action. The next trigger-edge
  // HandleMidiMessage call that parses to a MidiMatch binds it (deduping the
  // same action key and the same match key, mirroring midiStore.completeLearn)
  // and returns kLearnCompleted instead of dispatching.

  // Every mapping, in insertion order (what serialization walks).
  std::vector<midi::MidiMapping> ListMidiMappings() const;
  // How many mappings are stored.
  size_t MidiMappingCount() const;
  // One mapping by index, or nullopt for out-of-range.
  std::optional<midi::MidiMapping> MidiMappingAt(size_t index) const;
  // Adds a binding, deduping as midiStore does: any existing mapping whose
  // action key == the new action's key, or whose match key == the new match's
  // key, is removed first. Returns true on success (false for invalid match/action).
  bool AddMidiMapping(const midi::MidiMatch& match, const midi::MidiAction& action,
                      bool has_release = false);
  // Removes every mapping and cancels any active learn.
  void ClearMidiMappings();

  // Arms learn for `action`; returns false for invalid actions.
  bool ArmMidiLearn(const midi::MidiAction& action);
  void CancelMidiLearn();
  bool IsMidiLearning() const;
  std::optional<midi::MidiAction> MidiLearnTarget() const;

  struct MidiHandleResult {
    enum Kind { kNone = 0, kDispatched = 1, kLearnCompleted = 2 } kind = kNone;
    // When kind != kNone, the action that fired or was learned.
    std::optional<midi::MidiAction> action;
    // Echo of the match that triggered it (useful for UI feedback).
    std::optional<midi::MidiMatch> match;
  };
  // Feeds raw MIDI bytes through the mapping. `sample_offset` is the per-event
  // offset within the current audio block (0 = block start). Currently
  // dispatched immediately; a future implementation may schedule per offset
  // without ABI change. Returns kNone when the bytes don't parse, aren't a
  // trigger edge, or have no binding; kDispatched when a binding matched;
  // kLearnCompleted when learn mode was active and consumed the message.
  MidiHandleResult HandleMidiMessage(const uint8_t* data, size_t size,
                                     int32_t sample_offset = 0);
  int32_t MidiSceneChanges() const { return midi_scene_changes_.load(std::memory_order_acquire); }

  // ── Session-state carryover for gapless switching (issue #367) ──────
  // Copies session-level (non-preset) state from `other` into this engine:
  // the master bus (level/mutes), the tuner mute, the automation-slot pool
  // (bindings + remembered lane values), and the MIDI mappings + learn
  // target. Block params, bypass, trims and assets are deliberately NOT
  // copied - the staged preset defines its own rig; only the session around
  // it carries over.
  //
  // A slot binding carries over only when this engine has a block with the
  // same id AND the same kind (the deterministic builders front ends use
  // assign the same ids to the same topology, so same-topology switches keep
  // their host automation intact). Otherwise the slot keeps its remembered
  // lane values but unbinds - the host sees its usual unbound placeholder,
  // and rebinding later still carries the lane's position (mirroring
  // Unbind's survive-the-mirror semantics).
  //
  // Safe to call while `other` is being processed: the master fields are
  // atomics, MIDI is read under the shared lock, and Process() never touches
  // the automation pool. Control-thread only on `this` (the staged engine is
  // never processed before its commit).
  void ImportSessionStateFrom(const AudioEngine& other);

  // ── Metering ──────────────────────────────────────────────────────────
  float GetMeter(BlockId id) const;   // recent peak |sample|, held for 75-150 ms; 0 if unknown
  float GetInputMeter(BlockId id) const;  // peak |sample| at the block's input (post input trim), 0 if unknown
  // Peak of one mixer input after its strip, before the sum; -1 if there is none.
  float GetMixerInputMeter(BlockId id, int input) const;

  // ── Multi-I/O rail ports (issue #697) ────────────────────────────────
  // Logical ports 0..kMaxRailInputs-1 (IN 1..4) and 0..kMaxRailOutputs-1
  // (OUT 1..4). All setters/getters are Tier 1 (lock-free atomics) and
  // carried across gapless switches in ImportSessionStateFrom.
  // hw_code follows DecodeRelayHardware: 0 = default/unmapped, 1..16 = mono
  // interface channel (1-based), 100+N = stereo pair N,N+1 (1-based).
  void SetRailInputConfig(int port, int hw_code, float trim, bool muted);
  void SetRailOutputConfig(int port, int hw_code, float level, bool muted);
  void SetRailOutputLowLatency(int port, bool low_latency);
  // Run every capture in the rig at twice its rate, see dsp::NamAmp::SetOversampling.
  // Loads each again, so Tier 2; carried across gapless switches.
  void SetModelOversampling(bool on);
  bool ModelOversampling() const { return model_oversampling_; }
  // How late OUT 1 is, its wait for other outputs included.
  int LatencySamples() const;
  // Only for tests that send a constant through a rig, or compare it bit by bit: false
  // leaves out the DC blocker on the outputs, in every engine.
  static inline bool blocks_dc = true;
  // Delay what goes around a bypassed block by the latency of the block. Tier 2.
  void SetBypassKeepsTime(bool keeps_time);
  int GetRailOutputHwCode(int port) const;
  // When true, Process() populates rail_out_{l,r}_[0..3] without summing
  // ports 1..3 directly into hardware.out (used when OpenAxeGlobalMixer owns
  // final multi-port mixing + hardware output summing). Default false.
  void SetRailAuxHwBypass(bool bypass);
  // Real-time safe copy of the last Process() call's rail output port buffer
  // (post per-port level/mute and preset level/mute).
  void CopyRailOutput(int port, float* out_l, float* out_r, int num_frames) const;
  // The same for a rail input port (post trim and mutes), for the tuner tap.
  void CopyRailInput(int port, float* out_l, float* out_r, int num_frames) const;
  // Process thread only: the rail output buffers of the last Process() call,
  // so RigSwitch can blend the retiring engine into them. False if out of range.
  bool RailOutputBuffers(int port, int num_frames, float*& left, float*& right);
  // Who feeds the rail inputs. audition_port >= 0 sends the primary `input`
  // (a DI take) to that port alone and silences every other one; -1 is normal
  // live routing. live_muted silences ports that read the interface directly,
  // which the front end's own input trim cannot reach (issue #422).
  void SetRailLiveState(int audition_port, bool live_muted);
  // Analysis tap: off by default. See BlockState::tap_enabled.
  void SetMasterTap(bool enabled);
  int GetMasterSamples(float* out, int count) const;
  void SetBlockTap(BlockId id, bool enabled);
  int GetBlockSamples(BlockId id, int tap, float* out, int count) const;
  float GetCpuLoad() const;           // fraction of real-time budget the last Process() call used
  float GetGainReduction(BlockId id) const;  // compressor GR in dB (≤0), 0 if unknown/not a compressor. Tier 1.
  float GetBandGainReduction(BlockId id, int band) const;  // the same for one band, positive if there is none. Tier 1.
  float GetGateGain(BlockId id) const;       // gate openness 0..1 (1 = open), 0 if unknown/not a gate. Tier 1.

 private:
  struct BlockState;  // defined in engine.cpp (holds the live-DSP variant)

  // A flattened, pre-resolved copy of one GraphRig edge (int ids instead of
  // Jack/string), rebuilt by RecomputeRouting() whenever topology changes so
  // Process() only ever reads it - no GraphRig lookups or allocation on the
  // real-time path. `implicit` marks a Send->Return link synthesized by
  // RecomputeRouting (issue #274): not a drawn cable (never persisted, never
  // validated by CanConnect), and exempt from the column-order rule.
  struct RoutingEdge {
    BlockId from;
    int from_port;
    BlockId to;
    int to_port;
    bool implicit = false;
    // Delay compensation (issue #566): samples this edge is held back so it
    // meets the destination's slowest input in time, and its line in
    // edge_lines_ (-1 = undelayed). Set by RecomputeRouting.
    int delay = 0;
    int line = -1;
  };

  // A per-edge delay line for latency compensation: write-then-read ring of
  // delay + 1 samples per channel.
  struct EdgeDelayLine {
    std::vector<float> l;
    std::vector<float> r;
    size_t pos = 0;
  };
  // Give every incoming edge the delay that aligns it with its block's
  // slowest input, and tell each OUT port how late its path is (latency = hardware Return compensation, accumulated along
  // the topological order). Part of RecomputeRouting.
  void ComputeLatencyCompensation();
  std::vector<EdgeDelayLine> edge_lines_;

  // Holds one OUT port back so that it leaves with the slowest one (#723).
  struct PortDelay {
    // One place the line is read from.
    struct Tap {
      int delay = -1;  // negative: not processed yet, start at the target
      int ready = 0;   // frames since there was sound that far back, up to a fade's worth
    };
    std::atomic<int> latency{0};  // of the path that ends here
    std::atomic<bool> wired{false};
    // Only ever grows, and keeps its sound, so an edit to the rig does not cut it off.
    std::vector<float> l;
    std::vector<float> r;
    size_t pos = 0;
    int filled = 0;
    Tap tap;
    Tap old;       // being faded out
    int fade = 0;  // frames of that left
    void Grow(size_t room);
    void Restart() {
      filled = 0;
      tap = {};
      fade = 0;
    }
  };
  std::array<PortDelay, graph::kMaxRailOutputs> port_delays_;
  // The offset that BlockDc takes out of each OUT port (#573). Audio thread only.
  struct DcOffset {
    double l = 0.0;
    double r = 0.0;
  };
  std::array<DcOffset, graph::kMaxRailOutputs> dc_offsets_;
  void BlockDc(int port, const float*& left, const float*& right, int num_frames);
  // Output channels of the interface, audio thread only. A rig on its way out is not
  // given the interface any more, but still plays: it goes by the last count.
  std::atomic<int> interface_outputs_{0};
  // How many samples each OUT port waits for a slower one. Any thread.
  std::array<int, graph::kMaxRailOutputs> PortWaits() const;
  // Passes a port's sound through its delay, into the port's own buffers.
  void DelayPort(int port, int target, const float*& left, const float*& right, int num_frames, int fade_frames);

  // A gain on its way to a new value, audio thread only.
  struct GainGlide {
    float now = -1.0f;  // negative: not processed yet, start at the target
    float target = 0.0f;
    float step = 0.0f;
    // Aim at `to`, `frames` samples away; at once when not `gliding` already.
    void Aim(float to, bool glide, int frames) {
      if (now < 0.0f || (!glide && now == target)) {
        now = target = to;
      } else if (to != target) {
        target = to;
        step = (to > now ? to - now : now - to) / static_cast<float>(frames > 0 ? frames : 1);
      }
    }
    bool Unity() const { return now == 1.0f && target == 1.0f; }
    bool Settled() const { return now == target; }
    float Next() {
      if (now < target) now = now + step < target ? now + step : target;
      else if (now > target) now = now - step > target ? now - step : target;
      return now;
    }
  };

  // Scenes (issue #711).
  struct SceneSelection {
    std::atomic<int> current{0};
    // Who edits another scene, and which. `editor` is set before `edited`.
    std::atomic<int> edited{kNoEdit};
    std::atomic<std::thread::id> editor{};
    static constexpr int kNoEdit = -1;
    static constexpr int kClaimed = -2;
    // The scene the calling thread edits.
    int ForThisThread() const {
      const int other = edited.load(std::memory_order_acquire);
      if (other >= 0 && editor.load(std::memory_order_relaxed) == std::this_thread::get_id()) return other;
      return current.load(std::memory_order_acquire);
    }
  };
  SceneSelection scene_;
  // Which channel of which block one thread edits, whatever its scene is on.
  // `block` and `editor` are set before `edited`.
  struct ChannelEdit {
    std::atomic<int> edited{SceneSelection::kNoEdit};
    std::atomic<std::thread::id> editor{};
    std::atomic<const BlockState*> block{nullptr};
    // -1 unless the calling thread edits a channel of `of`.
    int ForThisThread(const BlockState* of) const {
      const int channel = edited.load(std::memory_order_acquire);
      return channel >= 0 && block.load(std::memory_order_relaxed) == of &&
                     editor.load(std::memory_order_relaxed) == std::this_thread::get_id()
                 ? channel
                 : -1;
    }
  };
  ChannelEdit channel_edit_;
  std::atomic<bool> channels_enabled_{false};
  // Odd while Process() runs; tells the control thread when a lane is out of use.
  std::atomic<uint64_t> process_count_{0};
  // What a capture at the usual rate is late by here. Every amp is at least this late,
  // so that its first model can arrive without shifting the timing.
  int usual_model_latency_ = 0;
  bool model_oversampling_ = false;
  std::atomic<float> channel_load_limit_{0.8f};
  // Audio thread only, as shares of real time: the rig without any second model
  // (negative = not measured), and the second models running in this buffer.
  float steady_load_ = -1.0f;
  float switch_load_ = 0.0f;
  mutable std::mutex scene_labels_mutex_;
  std::array<std::string, kSceneCount> scene_labels_;
  std::atomic<bool> scenes_enabled_{false};
  std::array<std::atomic<float>, kSceneCount> scene_levels_{1.0f, 1.0f, 1.0f, 1.0f,
                                                            1.0f, 1.0f, 1.0f, 1.0f};
  GainGlide scene_glide_;

  // Unguarded: only for Process()'s routing loop (the audio thread), which
  // relies on the suspend handshake around AddBlock/RemoveBlock (not this
  // mutex) to guarantee block_states_ never mutates while Process() runs.
  BlockState* FindBlock(BlockId id);
  const BlockState* FindBlock(BlockId id) const;
  // Guarded by block_states_mutex_: for the generic param/meter accessors
  // (ParamCount/ParamInfo/GetParam/SetParam/GetMeter), which the bridge calls
  // directly from the webview thread - bypassing the control-thread executor
  // entirely for latency - so they need their own protection against
  // AddBlock/RemoveBlock running concurrently on the control thread (issue
  // #52: found by a stress test hammering both at once under ThreadSanitizer).
  // Only guards the map lookup itself (a shared/read lock either way); the
  // returned pointer's atomic members are safe to mutate concurrently on
  // their own.
  BlockState* FindBlockThreadSafe(BlockId id);
  const BlockState* FindBlockThreadSafe(BlockId id) const;
  void EnsureBuffers(BlockState& state);
  // Size the block's dry-delay ring to its DSP's reported latency (control
  // thread; call after the DSP's Reset so the latency is current) and clear it.
  void ConfigureDryDelay(BlockState& state);
  // Delay state.input_{l,r}[0][start, start+len) by that ring, in place
  // (audio thread, allocation-free).
  static void DelayDry(BlockState& state, int start, int len);
  void SeedParamsFromDsp(BlockState& state);
  // Re-resolve every user-facing ReverbControl onto the reverb block's
  // currently installed algorithm: for each control, the target param index
  // and its clamp range, published into BlockState::reverb_control_slots'
  // atomics (issue #211). Called under the Tier-2 protocol from AddBlock and
  // SetReverbAlgorithm, so SetReverbControl - which may run on any thread,
  // even the audio thread - never has to read the live DspVariant.
  void RefreshReverbControlSlots(BlockState& state);
  // Shared tail of LoadNamModel/LoadNamModelJson - see the definition.
  void AdoptLoadedModel(BlockState& state, dsp::NamAmp& amp);
  static void SeedModelParams(BlockState& state, const dsp::NamAmp& amp);
  void ApplyRealtimeParams(BlockState& state);
  void ApplyFmPatch(BlockState& state, dsp::FmSynthBlock& synth);
  void RunDsp(BlockState& state, int start, int num_frames);
  struct SceneSettings;
  struct ChannelSettings;
  struct CabVoice;
  struct Lane;
  struct TailMix;
  void AllocateScenes(BlockState& state);
  bool PrepareLane(BlockState& state, int type);
  static void SelectType(BlockState& state, int type);
  static void DropUnusedLanes(BlockState& state);
  static std::unique_ptr<Lane> CloneLane(const Lane& lane, double sample_rate);
  void AllocateChannels(BlockState& state);
  static bool FillChannel(BlockState& state, int channel);
  void InstallIr(BlockState& state, const std::vector<float>& samples, std::vector<uint8_t> source_wav);
  bool GiveOwnVoice(BlockState& state);
  static bool SameAsset(const Lane& a, const Lane& b);
  void RetireLanes(BlockState& state);
  static std::optional<ModelAssetSource> ModelAssetOf(const Lane& lane, const ChannelSettings& settings);
  static std::optional<IrAssetSource> IrAssetOf(const Lane& lane, const ChannelSettings& settings);
  static int FreeVoiceFor(const BlockState& state, int channel);
  std::unique_ptr<Lane> NewVoice(const Lane& like) const;
  template <typename Load>
  std::optional<dsp::NamLoadError> LoadModelInto(BlockState& state, const std::string& path, Load&& load);
  void SplitVoice(BlockState& state);
  static void ShareVoice(BlockState& state);
  void SetSlimSize(BlockState& state, float value);
  static void DropUnusedVoices(BlockState& state);
  void PrepareChannelLanes(BlockState& state);
  void AlignModels(BlockState& state);
  void TakeChannel(BlockState& state, int scene, int num_frames);
  void SwitchChannels(BlockState& state, int num_frames);
  static void DelayBypassed(BlockState& state, float gain, int num_frames);
  void Follow(float& load, double spent_s, int num_frames) const;
  void TakeScene(BlockState& state, int scene);
  static void SettleLanes(BlockState& state);
  // One pass of the playing lane over the block's buffers: params eased and
  // applied, DSP, engine mix and level. `dry_l/r`, if given, is the input already
  // delayed to meet a wet path that lags it.
  struct RunOptions {
    bool bypassed = false;
    bool measure_tail = false;
    bool ringing = false;
    const float* dry_l = nullptr;
    const float* dry_r = nullptr;
  };
  void RunLane(BlockState& state, int num_frames, const RunOptions& options);
  void CrossfadeLanes(BlockState& state, int num_frames, RunOptions options);
  bool RunRingingLanes(BlockState& state, int num_frames);
  bool SplitTailBypass(BlockState& state, bool bypassed, int num_frames);
  void JoinTailBypass(BlockState& state, bool bypassed, int num_frames);
  bool BeginFadeBypass(BlockState& state, bool bypassed, int num_frames);
  void FadeBypass(BlockState& state, bool bypassed, int num_frames);
  static bool MakesStereo(const BlockState& state, const std::vector<RoutingEdge>& incoming);
  void FoldAmpInput(BlockState& state, bool stereo_in, int num_frames);
  // Post-IR low-cut/high-cut for cab blocks (issue #373), smoothed so moving
  // them does not click. See the definition in engine.cpp.
  static void ApplyCabCuts(BlockState& state, float* out_l, float* out_r, int num_frames);
  // Copy the schema-derived smoothing policy + the live ramp state for `state`
  // from its current param mirror (issue #122). Called on the control thread
  // whenever the param surface changes - AddBlock, reverb algorithm switch,
  // model load - so the first block after a change eases from the current
  // value rather than from zero.
  void SeedSmoothing(BlockState& state);
  // The descriptor for one param of an installed DSP object's own table
  // (index assumed valid). Shares the single std::visit over the live
  // DspVariant between ParamInfo and RefreshReverbControlSlots.
  static std::optional<ParamDescriptor> ParamInfoOf(const BlockState& state, int index);
  static std::optional<ParamDescriptor> ParamInfoOf(const BlockState& state, const Lane& lane, int index);
  // How many sub-blocks to split a buffer into for the SetParam-style ramp
  // (generic DSP wrappers and the amp tone stack). See definition in engine.cpp.
  static int SubBlocksForSmoothing(int num_frames, double sample_rate, const BlockState& state);
  // Advance a splitter's fan-out ramps by one buffer and freeze the snapshot
  // its consumers replay from (issue #122). See definition in engine.cpp.

  // One automation slot's bookkeeping (issue #121). `mirror` holds this
  // slot's last known normalized value per entry - written through the slot,
  // or refreshed from the bound block when read (hence mutable: it's a
  // cache of observable truth, not part of the engine's logical const state).
  // `dirty` flags entries actually written through the slot, and ONLY those
  // re-apply onto a newly bound target - so rebinding carries an automation
  // lane's position without stomping untouched params of the new block.
  // Process() never reads any of this - control-thread data.
  struct AutomationSlotState {
    bool bound = false;
    BlockId block = -1;
    int type = 0;  // the block's type when bound
    mutable float mirror[kAutomationParamsPerSlot] = {};
    bool dirty[kAutomationParamsPerSlot] = {};
  };
  // Pushes the slot's remembered values into its bound block (no-op entries:
  // unbound, param index beyond the block's table), for Bind.
  void ApplySlotMirror(AutomationSlotState& state);
  // Just one of them, for Set: a scene keeps its own values for the others.
  void ApplySlotEntry(const AutomationSlotState& state, int entry);
  // What an entry is called, and which param of the bound block it reaches now
  // (-1 = none). They differ only when a scene uses another type.
  std::optional<ParamDescriptor> SlotEntryInfo(const AutomationSlotState& state, int entry) const;
  int SlotEntryParam(const AutomationSlotState& state, int entry) const;

  // Rebuilds exec_order_ (blocks sorted by column) and routing_ (flattened
  // edges) from rig_'s current topology. Called after every topology
  // mutation; never called from Process().
  void RecomputeRouting();
  int ColumnOfBlock(BlockId id) const;
  static BlockId ParseGraphId(const std::string& graph_id);
  static std::string GraphIdOf(BlockId id);
  // RecomputeRouting's exec-order phase: a topological sort of exec_order_
  // honoring every routing_ edge (cables + implicit Send->Return links). The
  // links are the one exception to the column rule - a Return may sit left of
  // its Send - so a plain column sort is not always a valid order. Ready nodes
  // are picked by ascending column (then id) to stay deterministic and close
  // to the old behaviour. Cables alone are always acyclic, so a cycle must
  // contain an implicit link, which RebuildExecOrder drops and retries.
  std::vector<BlockId> TopologicalOrder() const;
  void RebuildExecOrder();
  // Whether routing_ leads from one block to the other.
  bool Reaches(BlockId from, BlockId to) const;

  graph::GraphRig rig_;
  std::unordered_map<BlockId, std::unique_ptr<BlockState>> block_states_;  // Guards block_states_ against AddBlock/RemoveBlock (control thread, write)
  // racing FindBlockThreadSafe (webview thread, read) - see its doc comment.
  // Never taken by Process()/FindBlock() on the audio thread.
  mutable std::shared_mutex block_states_mutex_;
  BlockId next_block_id_ = 0;
  EdgeId next_edge_id_ = 0;
  double sample_rate_ = 48000.0;
  int max_block_size_ = 0;
  std::atomic<float> cpu_load_{0.0f};
  std::atomic<float> master_level_{1.0f};
  std::atomic<bool> master_muted_{false};
  // Master-bus analysis tap (output spectrum): mono (L+R)/2 of the final bus x master
  // level, taken BEFORE the mute so the analyser keeps showing the rig's output while
  // it is muted. Off by default; single writer (audio thread), snapshot reader.
  std::atomic<bool> master_tap_enabled_{false};
  std::atomic<uint32_t> master_tap_pos_{0};
  std::array<float, kBlockTapSize> master_tap_{};
  std::atomic<bool> tuner_muted_{false};

  std::vector<BlockId> exec_order_;
  std::vector<RoutingEdge> routing_;
  // Incoming edges grouped per exec_order_ block (incoming_[i] holds every
  // edge whose destination is exec_order_[i]), built alongside routing_ in
  // RecomputeRouting(). Process()'s per-block hot loop iterates only
  // incoming_[bi] instead of rescanning the whole flat routing_ (issue #66),
  // turning the routing walk from O(B·E) into O(E). Same lifecycle/threading
  // guarantees as routing_: only ever read by Process(), rebuilt under the
  // suspend handshake on every topology change.
  std::vector<std::vector<RoutingEdge>> incoming_;
  std::array<std::vector<float>, graph::kMaxRailInputs> rail_in_l_;
  std::array<std::vector<float>, graph::kMaxRailInputs> rail_in_r_;
  std::array<std::vector<float>, graph::kMaxRailOutputs> rail_out_l_;
  std::array<std::vector<float>, graph::kMaxRailOutputs> rail_out_r_;
  std::vector<float> scene_gain_;  // the scene's output level, per sample
  std::vector<float> port_gain_;   // one port's gain on its way to a new one, per sample

  struct RailInputConfig {
    std::atomic<int> hw_code{0};
    std::atomic<float> trim{1.0f};
    std::atomic<bool> muted{false};
    GainGlide glide;  // trim and mute
  };
  struct RailOutputConfig {
    std::atomic<int> hw_code{0};
    std::atomic<float> level{1.0f};
    std::atomic<bool> muted{false};
    std::atomic<bool> low_latency{false};
    GainGlide glide;  // master level, this port's level, and every mute
  };
  std::array<RailInputConfig, graph::kMaxRailInputs> rail_in_cfg_;
  std::array<RailOutputConfig, graph::kMaxRailOutputs> rail_out_cfg_;
  // Fills port_gain_ while `glide` is on its way to `target`; null once it is there.
  const float* GlidePort(GainGlide& glide, float target, int num_frames, int glide_frames);
  // The next buffer starts at its levels and delays instead of moving to them. Tier 2.
  void RestartPorts();
  std::atomic<bool> rail_aux_hw_bypass_{false};
  std::atomic<int> rail_audition_port_{-1};
  std::atomic<bool> rail_live_muted_{false};

  // Synth MIDI (#593): the producer-side queue, and the audio thread's
  // offset-sorted list of drained events not yet past (offsets relative to
  // the current Process() call; rebased at the start of each call).
  static constexpr int kMaxPendingSynthMidi = 1024;
  std::unique_ptr<dsp::SynthMidiQueue> synth_midi_ = std::make_unique<dsp::SynthMidiQueue>();
  std::array<dsp::SynthMidiQueue::Event, kMaxPendingSynthMidi> synth_pending_{};
  int synth_pending_count_ = 0;
  int synth_last_frames_ = 0;
  uint64_t synth_pending_dropped_ = 0;  // audio thread; folded into SynthMidiDropped
  std::atomic<uint64_t> synth_pending_dropped_pub_{0};
  void PrepareSynthMidi(int num_frames);
  void DeliverSynthMidi(BlockState& state, int start, int end);

  // Looper commands (#715) on their way to the audio thread, one per slot, 0 when
  // free. Several threads may send them (screen, MIDI), unlike synth MIDI. A full
  // queue (nothing is processing audio) drops the new one.
  static constexpr uint32_t kLooperQueue = 64;
  std::array<std::atomic<uint64_t>, kLooperQueue> looper_queue_{};
  std::atomic<uint32_t> looper_written_{0};
  std::atomic<uint32_t> looper_read_{0};
  std::atomic<bool> has_looper_{false};
  std::atomic<core::BarClock*> bar_clock_{nullptr};
  bool bypass_keeps_time_ = false;
  std::array<std::atomic<int32_t>, kLooperStatusFieldCount> looper_status_{};
  void DrainLooperCommands(dsp::Looper* looper);
  void PublishLooper(const dsp::Looper& looper);
  // A transfer handed to the audio thread, which takes it (kPosted to kRunning), does
  // a part of it per buffer, and hands it back (kPosted, or kDone).
  enum class LoopRequestState : uint8_t { kIdle, kPosted, kRunning, kDone };
  struct LoopRequest {
    dsp::LoopTransfer op = dsp::LoopTransfer::kReadBegin;
    int offset = 0;
    float* audio = nullptr;
    int frames = 0;
    int moved = 0;
    int result = 0;
  };
  std::atomic<LoopRequestState> loop_request_state_{LoopRequestState::kIdle};
  LoopRequest loop_request_;
  void ServeLoopRequest(dsp::Looper& looper, int num_frames);

  // Hardware latency ping (issue #566). Start allocates and arms (Tier 2);
  // Process() plays/records while ping_state_ is kRunning and flips it to
  // kRecorded when done; PollRelayPing() analyses on the control thread.
  static constexpr int kPingIdle = 0;
  static constexpr int kPingRunning = 1;
  static constexpr int kPingRecorded = 2;
  static constexpr int kPingAnalysed = 3;
  // Process()'s share of a running ping: play the probe, record the input.
  void RunRelayPing(const HardwareIo& hardware, int hw_in_channels, int hw_out_channels,
                    int num_frames);
  std::vector<float> ping_probe_;
  std::vector<float> ping_recorded_;
  int ping_out_l_ = 0;
  int ping_out_r_ = 0;
  int ping_in_ = 0;
  int ping_pos_ = 0;
  std::atomic<int> ping_state_{0};
  RelayPingResult ping_result_;

  // The automation slot pool (issue #121), index == slot number. Slot 0 is
  // the master bus and stays permanently unbound - its entries resolve
  // against master level/mute without touching this state's block field.
  std::array<AutomationSlotState, kAutomationSlotCount> automation_slots_;

  // MIDI mapping model (issue #124) — CC/PC/note-on → action bindings plus
  // learn state. Control-thread mutations (Add/Remove/Clear, Arm/CancelLearn)
  // take midi_mutex_ exclusively; HandleMidiMessage takes it shared for
  // reading and, when learning, upgrades to exclusive to bind.
  mutable std::shared_mutex midi_mutex_;
  std::vector<midi::MidiMapping> midi_mappings_;
  std::atomic<int32_t> midi_scene_changes_{0};
  std::optional<midi::MidiAction> midi_learn_target_;
};

}  // namespace openaxe::engine
