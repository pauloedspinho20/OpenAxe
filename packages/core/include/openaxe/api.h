#pragma once

// ── ABI naming (issue #311) ────────────────────────────────────────────
// Product-prefixed identifiers are `openaxe_*` / `OpenAxe*` / `OPENAXE_*`
// (renamed from `openaxe_*` in #311). They are baked into the committed
// WASM artifacts (`apps/web/public/wasm-core/openaxe_core.{js,wasm}` +
// `openAxeRigWorklet.js`), so any future rename must be atomic: api.h +
// `EXPORTED_FUNCTIONS` + `scripts/check-wasm-exports.mjs` + WASM rebuild +
// recommit. Genuine Neural Amp Modeler names (`NamAmp`, `NamLoadError`,
// `NamModelInfo`, `.nam`, `third_party/nam-core`, `NAM_SAMPLE_FLOAT`, …)
// keep their spelling — use anchored patterns (`openaxe_`, `OPENAXE_`,
// `OpenAxe`, `openAxe`), never bare `nam`.

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Opaque handle wrapping a openaxe::engine::AudioEngine (topology +
// live DSP + real-time processing). This is the public C ABI every platform
// target (#15 desktop, #16 VST3, #17 mobile, #22 web/WASM) links against.
typedef struct OpenAxeGraph OpenAxeGraph;

// ── Threading contract (issue #211) ──────────────────────────────────────
// Every function here is exactly one of two tiers, stated on the declaration:
//
//   Tier 1 - safe to call from ANY thread, concurrently with
//   openaxe_process, lock-free: openaxe_get_param /
//   openaxe_set_param (EXCEPT the Amp-family slim-size param, which is
//   Tier 2), openaxe_block_param_count / _param_info (only where those
//   read the DSP's param table, and those are control-thread calls - see the
//   notes on them), openaxe_set_reverb_control, the bypass/trim/master-bus
//   calls, metering, and the automation-slot param get/set.
//
//   Tier 2 - structural / DSP-swapping: everything else that builds or
//   replaces a block's DSP, rewrites its param table, loads a model/IR, or
//   changes the topology. These mutate shared non-atomic BlockState fields,
//   so the caller MUST ensure openaxe_process is not running when it
//   calls them - no process() call in flight and none starting until they
//   return. The audio path itself stays lock-free; the exclusion is the
//   caller's job. The two shipping shells each do it in their own way:
//     - the desktop app wraps every Tier-2 call in its suspend handshake
//       (StudioBridge::Mutate -> AudioIO::BeginSuspend/EndSuspend);
//     - the web app runs inside the AudioWorklet, where control messages
//       and process() share one thread and so can never race.
//   A future shell must provide an equivalent handshake before calling any
//   Tier-2 function.

// Never returns NULL.
OpenAxeGraph* openaxe_graph_create(void);
// NULL is a no-op.
void openaxe_graph_destroy(OpenAxeGraph* graph);

// Mirrors openaxe::graph::BlockKind (block.h) 1:1 - kept as its own C
// enum (rather than exposing the C++ enum class directly) so this header
// has no C++-only dependency. api.cpp translates via an explicit switch,
// not ordinal identity, so block.h stays free to reorder its own enum.
typedef enum OpenAxeBlockKind {
  OPENAXE_BLOCK_NOISE_GATE,
  OPENAXE_BLOCK_COMPRESSOR,
  OPENAXE_BLOCK_EQ,
  OPENAXE_BLOCK_CHORUS,
  OPENAXE_BLOCK_FLANGER,
  OPENAXE_BLOCK_PHASER,
  OPENAXE_BLOCK_TREMOLO,
  OPENAXE_BLOCK_DELAY,
  OPENAXE_BLOCK_REVERB,
  OPENAXE_BLOCK_AMP,
  OPENAXE_BLOCK_AMP_CAB,
  OPENAXE_BLOCK_PEDAL,
  OPENAXE_BLOCK_OUTBOARD,
  OPENAXE_BLOCK_SPACE,
  OPENAXE_BLOCK_CAB,
  OPENAXE_BLOCK_MIXER,
  OPENAXE_BLOCK_RING_MOD,
  OPENAXE_BLOCK_FILTER,
  OPENAXE_BLOCK_PITCH_SHIFTER,
  OPENAXE_BLOCK_GRANULAR_DELAY,
  OPENAXE_BLOCK_ROTARY,
  // Send/Return relays (issue #274; generalized in #566) - appended (never
  // re-ordered) so the web worklet's ordinal KIND_TO_CORE map keeps its
  // meaning. They keep the ordinals of the old SEND_1/RETURN_1 kinds; the old
  // SEND_2/RETURN_2 ordinals are retired (a saved rig names kinds by string,
  // and the state loader migrates "send-2"/"return-2"). Which Return a Send
  // feeds is a per-block relay link - see openaxe_set_relay_link.
  OPENAXE_BLOCK_SEND,
  OPENAXE_BLOCK_RETURN,
  // Mono Synth (epic #588): a Minimoog-style monosynth played by MIDI or by
  // the pitch of the block's input. Takes the retired SEND_2 ordinal (23):
  // documents name kinds by string, so no saved rig can mean send-2 by it. Not the SoundFont tab-playback synth
  // (openaxe_synth_*, OpenAxeMidiSynth) - that one is not a grid block.
  OPENAXE_BLOCK_SYNTH,
  // Looper (epic #710). A rig holds one at most: adding a second returns -1.
  OPENAXE_BLOCK_LOOPER,
  // Three-band compressor (issue #796).
  OPENAXE_BLOCK_MULTIBAND_COMPRESSOR,
  // Poly Synth: eight two-oscillator voices played by MIDI or by the pitch of
  // the block's input.
  OPENAXE_BLOCK_POLY_SYNTH,
  // FM Synth (epic #854): sixteen six-operator voices, played as the Poly Synth
  // is. The block's input can modulate them too.
  OPENAXE_BLOCK_FM_SYNTH,
} OpenAxeBlockKind;

// Only meaningful for OPENAXE_BLOCK_REVERB blocks - selects which of the
// 4 permissive reverb algorithms (plus the spring tank, issue #372)
// backs the block. New reverb blocks default to Hall.
typedef enum OpenAxeReverbAlgorithm {
  OPENAXE_REVERB_HALL,
  OPENAXE_REVERB_ROOM,
  OPENAXE_REVERB_PLATE,
  OPENAXE_REVERB_EARLY_REFLECTIONS,
  OPENAXE_REVERB_SPRING,
} OpenAxeReverbAlgorithm;

// Only meaningful for OPENAXE_BLOCK_DELAY blocks - selects which delay
// character backs the block. New delay blocks default to
// OPENAXE_DELAY_DIGITAL.
typedef enum OpenAxeDelayModel {
  OPENAXE_DELAY_DIGITAL,
  OPENAXE_DELAY_ANALOG,
  OPENAXE_DELAY_TAPE,
} OpenAxeDelayModel;

// openaxe_load_nam_model's result - mirrors openaxe::dsp::NamLoadError.
typedef enum OpenAxeLoadResult {
  OPENAXE_LOAD_OK = 0,
  OPENAXE_LOAD_FILE_NOT_FOUND = 1,
  OPENAXE_LOAD_INVALID_FORMAT = 2,
} OpenAxeLoadResult;

// Reserved block-id sentinels for the two fixed rail endpoints - never real
// block ids (openaxe_add_block never returns these). Pass these directly
// as from_block/to_block to openaxe_connect to wire the graph's external
// input/output.
#define OPENAXE_IN_RAIL (-1)
#define OPENAXE_OUT_RAIL (-2)

// ── Topology ────────────────────────────────────────────────────────────
// Not real-time safe: constructs/destroys live DSP objects and (re)allocates
// buffers. Do not call concurrently with openaxe_process.

// Returns the new block's id (>= 0).
// Canonical wire name for a block kind, e.g. "noise-gate" for
// OPENAXE_BLOCK_NOISE_GATE. Returns nullptr for an unknown value.
//
// These strings are the contract between the C++ core and every front end: the
// web app, the desktop bridge and the plugin bridge all speak them. They lived
// as a hand-maintained table in each bridge (issue #300 J3), so adding a block
// kind meant editing the same 27 rows in two places — and the plugin's copy had
// been rewritten as a 27-branch if/else chain besides. Mobile would have made
// it four copies.
const char* openaxe_block_kind_name(OpenAxeBlockKind kind);

// Inverse of the above. Returns 0 on success and fills *out_kind; returns
// non-zero for an unknown name, leaving *out_kind untouched.
int32_t openaxe_block_kind_from_name(const char* name, OpenAxeBlockKind* out_kind);

int32_t openaxe_add_block(OpenAxeGraph* graph, OpenAxeBlockKind kind, int32_t row, int32_t col);
// No-op if block_id is unknown.
void openaxe_remove_block(OpenAxeGraph* graph, int32_t block_id);
// No-op if block_id is unknown. May silently drop edges left-to-right
// ordering no longer permits, mirroring GraphRig.ts's moveBlock.
void openaxe_move_block(OpenAxeGraph* graph, int32_t block_id, int32_t row, int32_t col);
// Returns the new edge's id (>= 0), or -1 if the connection was rejected
// (self-jack, wrong column order, port out of range, or target already
// connected - see graph_validation.h for exact rules).
int32_t openaxe_connect(OpenAxeGraph* graph, int32_t from_block, int32_t from_port,
                            int32_t to_block, int32_t to_port);
// No-op if edge_id is unknown.
void openaxe_disconnect(OpenAxeGraph* graph, int32_t edge_id);

// ── Lifecycle / processing ─────────────────────────────────────────────

// Not real-time safe. Must be called at least once before
// openaxe_process, and again whenever sample_rate/max_block_size change
// or the topology changes (add/remove/connect/disconnect).
void openaxe_reset(OpenAxeGraph* graph, double sample_rate, int32_t max_block_size);

// Real-time safe once openaxe_reset has been called. input/output are
// arrays of input_channels/output_channels buffers, each num_frames samples
// (num_frames must be <= the max_block_size passed to openaxe_reset).
// input_channels/output_channels may be 1 or 2 regardless of the graph's
// internal stereo representation: mono input duplicates to both internal
// channels; mono output averages the internal stereo pair down.
void openaxe_process(OpenAxeGraph* graph, const float* const* input, int32_t input_channels,
                         float* const* output, int32_t output_channels, int32_t num_frames);

// openaxe_process plus the audio interface's raw channels, for hardware
// Send/Return relays (issue #566; see openaxe_set_relay_hardware). hw_in is
// hw_in_channels deinterleaved device inputs (read by hardware Returns);
// hw_out is hw_out_channels buffers the call OVERWRITES - zeroed, then every
// hardware Send summed in - for the caller to mix into the device output.
// Either side may be null/0. Up to 16 channels per side are used. During a
// staged switch only the incoming rig sees the hardware.
void openaxe_process_io(OpenAxeGraph* graph, const float* const* input, int32_t input_channels,
                        float* const* output, int32_t output_channels,
                        const float* const* hw_in, int32_t hw_in_channels,
                        float* const* hw_out, int32_t hw_out_channels, int32_t num_frames);

// ── Gapless staged switching (issue #367) ───────────────────────────────
// A/B rig switching without silence gaps, clicks, or audio-thread stalls:
//
//   1. openaxe_staged_graph_create(parent) returns a second graph handle.
//      Build the next rig into it with the ordinary entry points above
//      (add blocks, set params, load models/IRs, connect, reset, even
//      openaxe_load_state) - they resolve to the staged engine, which is
//      never processed before the commit, so staging needs no audio
//      suspension and needs no Tier-2 exclusion against openaxe_process on
//      the parent (it must still be serialized against other control-thread
//      calls, like every Tier-2 call). NULL when parent is null.
//   2. openaxe_staged_graph_commit(parent, staged, fade_ms, drain_ms) makes
//      the staged rig live: the next openaxe_process buffer picks it up and
//      crossfades old->new (equal-power, fade_ms, clamped 0..500) while the
//      old rig's input fades to silence, then keeps the old rig rendering
//      silent-input tails under the new rig for drain_ms (clamped 0..5000)
//      before retiring it - reverb/delay tails ring out instead of cutting.
//      Session-level state (master bus, tuner mute, automation slots, MIDI
//      mappings) carries over; block params/bypass/trims do not (the staged
//      preset defines its own rig). The commit itself is lock-free with
//      respect to openaxe_process (a single atomic publish).
//      Returns 1 on success, 0 when rejected (null/foreign handle, staged
//      never reset, or sample-rate/block-size mismatch between staged and
//      parent - reset the staged handle with the parent's values), -1 when
//      busy (a previous switch is still fading/draining - retry).
//      On success the staged handle is CONSUMED (deleted) - do not touch it
//      again. On 0/-1 the caller still owns it: destroy it to abandon the
//      stage, or fix up / retry and commit again.
//   3. openaxe_switch_active(parent) reports 1 while a fade or tail drain is
//      in flight, else 0.
//
// Destroying a staged handle without committing (openaxe_graph_destroy)
// abandons the stage and leaves the parent untouched. openaxe_reset on the
// parent abandons any in-flight switch. openaxe_process on a staged handle
// runs its engine standalone (harmless, pointless) - process the parent.
OpenAxeGraph* openaxe_staged_graph_create(OpenAxeGraph* parent);
int32_t openaxe_staged_graph_commit(OpenAxeGraph* parent, OpenAxeGraph* staged, int32_t fade_ms,
                                    int32_t drain_ms);
int32_t openaxe_switch_active(OpenAxeGraph* graph);

// ── Params (generic across every block kind; Tier 1, lock-free) ────────
// param_count/param_info read the block's atomic count and live DSP table:
// they are safe from any thread for the count itself (issue #211), and the
// info read visits the DSP's param table, so it must not race a Tier-2
// algorithm/model swap (the desktop routes it through its control thread).

// 0 for an unknown block or a kind with no wrapped DSP yet.
int32_t openaxe_block_param_count(OpenAxeGraph* graph, int32_t block_id);
// Returns 0 (false) and leaves outputs untouched if block_id/index is invalid.
int32_t openaxe_block_param_info(OpenAxeGraph* graph, int32_t block_id, int32_t index,
                                     const char** out_name, const char** out_symbol, float* out_min,
                                     float* out_max, const char** out_unit);
// 0.0 for an unknown block/index.
float openaxe_get_param(OpenAxeGraph* graph, int32_t block_id, int32_t index);
// No-op for an unknown block/index. Lock-free (safe from any thread) for
// every param except an Amp-family block's Slim Size, which synchronously
// forwards to NamAmp::SetSlimSize - that one is Tier 2 (not real-time safe,
// NAMCore may reallocate), so it must not run concurrently with
// openaxe_process; the desktop bridge routes it through its suspend
// handshake (issue #211).
void openaxe_set_param(OpenAxeGraph* graph, int32_t block_id, int32_t index, float value);

// ── NAM model management (off the audio thread) ────────────────────────

OpenAxeLoadResult openaxe_load_nam_model(OpenAxeGraph* graph, int32_t block_id,
                                               const char* file_path);
// Same, from the .nam file's JSON content in memory rather than a path. This is
// the entry point a browser needs (no filesystem) and the one a plugin uses when
// restoring host state; the desktop app uses it too, so its webview never has to
// stage a temp file. Same non-real-time contract as the path form.
OpenAxeLoadResult openaxe_load_nam_model_json(OpenAxeGraph* graph, int32_t block_id,
                                                   const char* json);

void openaxe_unload_nam_model(OpenAxeGraph* graph, int32_t block_id);
// Returns 0/1; 0 for an unknown or non-Amp-family block.
int32_t openaxe_block_has_model(OpenAxeGraph* graph, int32_t block_id);

// Metadata of the capture loaded into a block: 1 on success, 0 for an unknown
// block, a non-amp kind, or no model loaded. Every out-param is optional (pass
// null to skip). Flags are 0/1; `sample_rate` is the model's trained rate (-1 if
// it doesn't declare one); `loudness_db` and the two dBu levels are only
// meaningful when their has_* flag is 1. A slimmable capture can trade fidelity
// for CPU at `slim_breakpoint_count` discrete sizes - read them with
// openaxe_block_model_slim_breakpoints.
int32_t openaxe_block_model_info(OpenAxeGraph* graph, int32_t block_id, double* out_sample_rate,
                                    int32_t* out_has_loudness, double* out_loudness_db,
                                    int32_t* out_has_input_level, double* out_input_level_dbu,
                                    int32_t* out_has_output_level, double* out_output_level_dbu,
                                    int32_t* out_is_slimmable, int32_t* out_slim_breakpoint_count);

// Copies up to `max_count` slim-size breakpoints into `out_values` and returns
// how many were written (0 when the block has no slimmable model). Split from
// openaxe_block_model_info so the ABI never has to hand back a pointer into
// engine-owned storage.
int32_t openaxe_block_model_slim_breakpoints(OpenAxeGraph* graph, int32_t block_id,
                                                double* out_values, int32_t max_count);

// ── Reverb algorithm choice ─────────────────────────────────────────────

// No-op if block_id is unknown or not a OPENAXE_BLOCK_REVERB block. Tier
// 2 - reconstructs the underlying wrapper instance (destroying and rebuilding
// the DSP object openaxe_process visits), so it must not run concurrently
// with openaxe_process; suspend audio around it.
void openaxe_set_reverb_algorithm(OpenAxeGraph* graph, int32_t block_id,
                                      OpenAxeReverbAlgorithm algorithm);

// ── Send/Return relay links (issue #566) ────────────────────────────────

// Every Send owns a bus number (>= 1, unique among Sends; AddBlock assigns
// the next free one). A Return reads the bus it names, 0 meaning unlinked
// (silent). Several Returns may read one Send. Setting a Send's bus to a
// number another Send owns swaps the two Sends' buses; a Send's bus cannot be
// 0.
// Removing a Send unlinks every block that read it. A noise gate or compressor
// may name a bus too: it then listens to that Send instead of its own input (its
// key, issue #723), which 0 gives back. If the block itself feeds the Send, it
// listens to its own input. Returns 1 on success, 0 for an unknown block, any
// other kind, or a refused value.
// Tier 2 - it rebuilds the routing tables, so it must not run concurrently
// with openaxe_process; suspend audio around it like any topology change.
int32_t openaxe_set_relay_link(OpenAxeGraph* graph, int32_t block_id, int32_t link);
// The block's relay link (a Send's bus, the bus a Return or a key reads), 0 for
// an unlinked Return, no key, an unknown block or any other kind.
int32_t openaxe_get_relay_link(OpenAxeGraph* graph, int32_t block_id);

// Hardware I/O of a relay (issue #566), as a code: 0 = none,
// 1..16 = one mono interface channel (1-based), OPENAXE_RELAY_HW_PAIR_BASE + N
// = the stereo pair N, N+1 (1-based, N <= 15). A Send writes its output to
// that output channel (a mono channel gets L+R averaged); a Return reads
// that input channel instead of a bus - setting a Return's hardware clears
// its link and vice versa. The audio itself flows through
// openaxe_process_io. Returns 1 on success, 0 for an unknown block, a
// non-relay kind or an invalid code. Tier 2.
#define OPENAXE_RELAY_HW_PAIR_BASE 100
int32_t openaxe_set_relay_hardware(OpenAxeGraph* graph, int32_t block_id, int32_t code);
int32_t openaxe_get_relay_hardware(OpenAxeGraph* graph, int32_t block_id);

// Mute a relay's output (issue #566). A hardware Return starts muted in the
// UI until the user confirms the outboard loop; its input meter keeps
// showing what arrives. Returns 1 on success, 0 for an unknown block or a
// non-relay kind. Lock-free.
int32_t openaxe_set_relay_muted(OpenAxeGraph* graph, int32_t block_id, int32_t muted);
int32_t openaxe_get_relay_muted(OpenAxeGraph* graph, int32_t block_id);

// Delay compensation (issue #566): a Return on an interface input reports
// `ms` (normally its measured round trip; 0 = off, clamped to 500) as its
// latency, and every other path that meets it downstream - a Mixer's other
// inputs - is delayed to match, so a dry path stays aligned with the outboard
// one. Ignored while the Return reads a bus. Returns 1 on success, 0 for an
// unknown block, a non-Return or a negative value. Tier 2.
int32_t openaxe_set_relay_compensation(OpenAxeGraph* graph, int32_t block_id, float ms);
float openaxe_get_relay_compensation(OpenAxeGraph* graph, int32_t block_id);
// A block's output latency in samples as compensation sees it (0 for none).
int32_t openaxe_get_block_latency(OpenAxeGraph* graph, int32_t block_id);

// Hardware latency ping (issue #566): plays a short probe tone out of
// interface output `out_code` and records interface input `in_code` (both
// relay hardware codes) through openaxe_process_io, then measures the round
// trip by cross-correlation. Hardware Sends/Returns go silent while it runs
// (about 1.2 s). Start returns 1 when armed, 0 for an invalid code or before
// openaxe_reset. Tier 2 (allocates).
int32_t openaxe_relay_ping_start(OpenAxeGraph* graph, int32_t out_code, int32_t in_code);
// The ping's state: 0 idle, 1 running, 2 measured, 3 failed (no clear echo).
// When measured, writes the round trip to the non-null out-params. Not
// real-time safe: the first poll after the recording runs the analysis.
#define OPENAXE_RELAY_PING_IDLE 0
#define OPENAXE_RELAY_PING_RUNNING 1
#define OPENAXE_RELAY_PING_MEASURED 2
#define OPENAXE_RELAY_PING_FAILED 3
int32_t openaxe_relay_ping_poll(OpenAxeGraph* graph, int32_t* out_latency_samples,
                                double* out_latency_ms, float* out_correlation);

// ── Delay model choice ──────────────────────────────────────────────────

// No-op if block_id is unknown or not a OPENAXE_BLOCK_DELAY block. Tier 2
// - rewrites the block's param table and re-seeds its smoothing/ramp state,
// so it must not run concurrently with openaxe_process.
// ── Cab impulse responses ──────────────────────────────────────────────
// Install an IR on a OPENAXE_BLOCK_CAB block: `samples` is mono float audio
// at the graph's own sample rate, `frames` its length. Nothing is resampled here,
// so a caller with a 44.1kHz IR in a 48kHz graph should resample first. Passing
// null/0 clears it (the block returns to passthrough), and it is a no-op for
// every other block kind. The samples are copied, so the caller may free them
// immediately. An IR longer than 10 seconds is cut there, with a short fade.
//
// Not real-time safe - it allocates and transforms the IR - so suspend audio
// around it, exactly like model loading. Convolution itself adds no latency.
void openaxe_load_ir(OpenAxeGraph* graph, int32_t block_id, const float* samples,
                        int32_t frames);
// Install an IR from the bytes of a WAV file. The core decodes it (8/16/24/32-bit
// PCM or 32/64-bit float, any channel count, folded to mono) and resamples it to
// the graph's rate when they differ, so every front end gets the same result from
// the same file. Returns the number of samples installed, or 0 if the block isn't
// a cab or the file can't be decoded - which is also how an unsupported or
// corrupt file reports itself, rather than by throwing. Cut at 10 seconds, as above.
//
// This is what a desktop app or plugin uses: only a browser has
// AudioContext.decodeAudioData to hand it float samples instead. Not real-time
// safe; suspend audio around it.
int32_t openaxe_load_ir_wav(OpenAxeGraph* graph, int32_t block_id, const uint8_t* bytes,
                               int32_t size);
void openaxe_unload_ir(OpenAxeGraph* graph, int32_t block_id);
// Length in samples of the IR installed on the block, 0 if none.
int32_t openaxe_block_ir_length(OpenAxeGraph* graph, int32_t block_id);

// The user-facing reverb controls (see openaxe::engine::ReverbControl):
// room size and damping are abstractions over the current algorithm's decay
// and high cut, and the rest resolve to whichever symbol that algorithm uses
// (Hall's pre-delay is `delay`, Room's is `predelay`, ...). No-op for
// non-reverb blocks and for controls the current algorithm lacks. Tier 1:
// resolves through a per-block atomic cache installed with the algorithm, so
// it is safe from any thread and never races a set_reverb_algorithm on
// another thread (issue #211). Every front end should drive reverb through
// this rather than reimplementing the per-algorithm mapping over
// openaxe_set_param.
typedef enum {
  OPENAXE_REVERB_ROOM_SIZE = 0,   // 0..0.97
  OPENAXE_REVERB_DAMPING = 1,     // 0..1
  OPENAXE_REVERB_WIDTH = 2,       // percent
  OPENAXE_REVERB_PREDELAY = 3,    // ms
  OPENAXE_REVERB_SPIN = 4,        // Hz
  OPENAXE_REVERB_WANDER = 5,      // ms
  OPENAXE_REVERB_EARLY_SEND = 6,  // percent
  OPENAXE_REVERB_DRY_LEVEL = 7,   // percent
  OPENAXE_REVERB_WET_LEVEL = 8,   // percent, 0..150 (the reverb, not the dry)
  OPENAXE_REVERB_DUCK = 9,        // percent: turn the reverb down while playing
} OpenAxeReverbControl;

void openaxe_set_reverb_control(OpenAxeGraph* graph, int32_t block_id,
                                  OpenAxeReverbControl control, float value);

void openaxe_set_delay_model(OpenAxeGraph* graph, int32_t block_id,
                                 OpenAxeDelayModel model);

// ── Mono Synth block config (#592) ──────────────────────────────────────
// The synth block's structured settings, one field at a time (its 31
// continuous/switch settings are ordinary params). Values per field:
//   OSCn_RANGE   0 lo, 1 32', 2 16', 3 8', 4 4', 5 2'
//   OSCn_WAVE    0 triangle, 1 shark, 2 saw, 3 square, 4 wide pulse,
//                5 narrow pulse, 6 reverse saw (OSC3 only; it has no shark)
//   OSC3_KEY_TRACK, NOISE_COLOR (0 white, 1 pink), TRIGGER (0 single, 1 multi): 0/1
//   SOURCE       0 MIDI, 1 input pitch, 2 both
//   MIDI_CHANNEL 0 omni, 1..16
//   KEY_PRIORITY 0 last, 1 low, 2 high
//   TRACK_PROFILE 0 guitar, 1 baritone/7-string, 2 bass
//   PITCH_MODE   0 quantize, 1 bend, 2 free
//   AMP_SOURCE   0 contour, 1 input dynamics
//   OCTAVE       -2..+2
//   INPUT_MODE   0 rig, 1 hex pickup (#597 - not accepted yet, reads back 0)
//   HEX_CHANNEL1..6  interface input channel per string, low string first
// Out-of-range values are clamped. Real-time safe (Tier 1): the change
// takes effect at the start of the block's next processed buffer. No-op / 0
// for unknown ids, other kinds and unknown fields. Ordinals are ABI.
typedef enum OpenAxeSynthConfigField {
  OPENAXE_SYNTH_OSC1_RANGE = 0,
  OPENAXE_SYNTH_OSC2_RANGE = 1,
  OPENAXE_SYNTH_OSC3_RANGE = 2,
  OPENAXE_SYNTH_OSC1_WAVE = 3,
  OPENAXE_SYNTH_OSC2_WAVE = 4,
  OPENAXE_SYNTH_OSC3_WAVE = 5,
  OPENAXE_SYNTH_OSC3_KEY_TRACK = 6,
  OPENAXE_SYNTH_NOISE_COLOR = 7,
  OPENAXE_SYNTH_SOURCE = 8,
  OPENAXE_SYNTH_MIDI_CHANNEL = 9,
  OPENAXE_SYNTH_KEY_PRIORITY = 10,
  OPENAXE_SYNTH_TRIGGER = 11,
  OPENAXE_SYNTH_TRACK_PROFILE = 12,
  OPENAXE_SYNTH_PITCH_MODE = 13,
  OPENAXE_SYNTH_AMP_SOURCE = 14,
  OPENAXE_SYNTH_OCTAVE = 15,
  OPENAXE_SYNTH_INPUT_MODE = 16,
  OPENAXE_SYNTH_HEX_CHANNEL1 = 17,  // ..HEX_CHANNEL1 + 5
  OPENAXE_SYNTH_CONFIG_FIELD_COUNT = 23,
} OpenAxeSynthConfigField;

// The same call's fields on an OPENAXE_BLOCK_POLY_SYNTH block:
//   OSC_x_RANGE  0 32', 1 16', 2 8', 3 4', 4 2'
//   OSC_x_SHAPE  bits, summed: 1 saw, 2 triangle, 4 pulse (0..7)
//   LFO_SHAPE    0 triangle, 1 square
//   SOURCE, MIDI_CHANNEL, TRACK_PROFILE, PITCH_MODE, OCTAVE: as above
//   the rest     0/1 switches
typedef enum OpenAxePolySynthConfigField {
  OPENAXE_POLY_SYNTH_OSC_A_RANGE = 0,
  OPENAXE_POLY_SYNTH_OSC_B_RANGE = 1,
  OPENAXE_POLY_SYNTH_OSC_A_SHAPE = 2,
  OPENAXE_POLY_SYNTH_OSC_B_SHAPE = 3,
  OPENAXE_POLY_SYNTH_SYNC = 4,  // oscillator B restarts A
  OPENAXE_POLY_SYNTH_UNISON = 5,
  OPENAXE_POLY_SYNTH_LFO_SHAPE = 6,
  OPENAXE_POLY_SYNTH_LFO_PITCH = 7,
  OPENAXE_POLY_SYNTH_LFO_PW = 8,
  OPENAXE_POLY_SYNTH_LFO_FILTER = 9,
  OPENAXE_POLY_SYNTH_PMOD_PITCH = 10,  // poly-mod -> oscillator A
  OPENAXE_POLY_SYNTH_PMOD_FILTER = 11,
  OPENAXE_POLY_SYNTH_SOURCE = 12,
  OPENAXE_POLY_SYNTH_MIDI_CHANNEL = 13,
  OPENAXE_POLY_SYNTH_TRACK_PROFILE = 14,
  OPENAXE_POLY_SYNTH_PITCH_MODE = 15,
  OPENAXE_POLY_SYNTH_OCTAVE = 16,
  OPENAXE_POLY_SYNTH_CONFIG_FIELD_COUNT = 17,
} OpenAxePolySynthConfigField;

// The same call's fields on an OPENAXE_BLOCK_FM_SYNTH block. Each operator has the
// first 22, operator n's at (n - 1) * OPENAXE_FM_OPERATOR_FIELD_COUNT. Values are
// the DX7's own, 0..99, unless noted; those of a new block and the ranges are in
// dsp/fm_synth.h.
//   CURVE    0 -lin, 1 -exp, 2 +exp, 3 +lin      MODE  0 ratio, 1 fixed frequency
//   DETUNE   -7..7                               ON    0/1
//   WAVE     0 sine, 1 squared, 2 half, 3 half squared, 4 to 7 the same at double speed, then silent
//   ALGORITHM 1..32      LFO_WAVE 0 triangle, 1 saw down, 2 saw up, 3 square, 4 sine, 5 random
//   LFO_DIVISION 0 free, then 1/1, 1/2, 1/4, 1/4 dotted, 1/8, 1/8 dotted, 1/8 triplet, 1/16
//   INPUT_TARGET what input_mod reaches: 0 the carriers, 1 the top modulators
//   SOURCE, MIDI_CHANNEL, TRACK_PROFILE, PITCH_MODE: as above
typedef enum OpenAxeFmSynthConfigField {
  OPENAXE_FM_SYNTH_OP_RATE1 = 0,
  OPENAXE_FM_SYNTH_OP_RATE2 = 1,
  OPENAXE_FM_SYNTH_OP_RATE3 = 2,
  OPENAXE_FM_SYNTH_OP_RATE4 = 3,
  OPENAXE_FM_SYNTH_OP_LEVEL1 = 4,
  OPENAXE_FM_SYNTH_OP_LEVEL2 = 5,
  OPENAXE_FM_SYNTH_OP_LEVEL3 = 6,
  OPENAXE_FM_SYNTH_OP_LEVEL4 = 7,
  OPENAXE_FM_SYNTH_OP_BREAK_POINT = 8,
  OPENAXE_FM_SYNTH_OP_LEFT_DEPTH = 9,
  OPENAXE_FM_SYNTH_OP_RIGHT_DEPTH = 10,
  OPENAXE_FM_SYNTH_OP_LEFT_CURVE = 11,
  OPENAXE_FM_SYNTH_OP_RIGHT_CURVE = 12,
  OPENAXE_FM_SYNTH_OP_RATE_SCALING = 13,
  OPENAXE_FM_SYNTH_OP_AMP_SENS = 14,
  OPENAXE_FM_SYNTH_OP_VEL_SENS = 15,
  OPENAXE_FM_SYNTH_OP_MODE = 16,
  OPENAXE_FM_SYNTH_OP_COARSE = 17,
  OPENAXE_FM_SYNTH_OP_FINE = 18,
  OPENAXE_FM_SYNTH_OP_DETUNE = 19,
  OPENAXE_FM_SYNTH_OP_WAVE = 20,
  OPENAXE_FM_SYNTH_OP_ON = 21,
  OPENAXE_FM_OPERATOR_FIELD_COUNT = 22,
  OPENAXE_FM_SYNTH_ALGORITHM = 132,
  OPENAXE_FM_SYNTH_OSC_SYNC = 133,
  OPENAXE_FM_SYNTH_PITCH_RATE1 = 134,
  OPENAXE_FM_SYNTH_PITCH_RATE2 = 135,
  OPENAXE_FM_SYNTH_PITCH_RATE3 = 136,
  OPENAXE_FM_SYNTH_PITCH_RATE4 = 137,
  OPENAXE_FM_SYNTH_PITCH_LEVEL1 = 138,
  OPENAXE_FM_SYNTH_PITCH_LEVEL2 = 139,
  OPENAXE_FM_SYNTH_PITCH_LEVEL3 = 140,
  OPENAXE_FM_SYNTH_PITCH_LEVEL4 = 141,
  OPENAXE_FM_SYNTH_LFO_WAVE = 142,
  OPENAXE_FM_SYNTH_LFO_SYNC = 143,
  OPENAXE_FM_SYNTH_LFO_DELAY = 144,
  OPENAXE_FM_SYNTH_LFO_PITCH_SENS = 145,
  OPENAXE_FM_SYNTH_LFO_DIVISION = 146,
  OPENAXE_FM_SYNTH_FILTER_ON = 147,
  OPENAXE_FM_SYNTH_FILTER_KEYS = 148,
  OPENAXE_FM_SYNTH_TRANSPOSE = 149,
  OPENAXE_FM_SYNTH_FINE_TUNE = 150,
  OPENAXE_FM_SYNTH_BEND_RANGE = 151,
  OPENAXE_FM_SYNTH_UNISON = 152,
  OPENAXE_FM_SYNTH_INPUT_TARGET = 153,
  OPENAXE_FM_SYNTH_SOURCE = 154,
  OPENAXE_FM_SYNTH_MIDI_CHANNEL = 155,
  OPENAXE_FM_SYNTH_TRACK_PROFILE = 156,
  OPENAXE_FM_SYNTH_PITCH_MODE = 157,
  OPENAXE_FM_SYNTH_CONFIG_FIELD_COUNT = 158,
} OpenAxeFmSynthConfigField;

void openaxe_set_synth_block_config(OpenAxeGraph* graph, int32_t block_id, int32_t field,
                                    int32_t value);
int32_t openaxe_get_synth_block_config(OpenAxeGraph* graph, int32_t block_id, int32_t field);

// An FM Synth's whole patch at once: all OPENAXE_FM_SYNTH_CONFIG_FIELD_COUNT fields
// and all its params, by index. Field by field, a note could start on half of it.
// Notes that sound fade out on the old patch. Same rules as the setter above.
// Returns 0, with nothing changed, for another kind, an unknown id, other counts
// or a param that is not finite.
int32_t openaxe_set_fm_synth_patch(OpenAxeGraph* graph, int32_t block_id, const int32_t* fields, int32_t field_count,
                                   const float* params, int32_t param_count);
// How loud each operator is in the loudest voice, 0..1 over 90 dB, as of the last
// processed buffer. `out_levels` takes six. Returns 1 for an FM Synth block, else 0.
// Real-time safe.
int32_t openaxe_get_fm_operator_levels(OpenAxeGraph* graph, int32_t block_id, float* out_levels);
// Hear one operator (0..5) of an FM Synth alone, with what modulates it; -1 ends
// it. For an editor while it is open: in no scene, and never saved. Returns 1 for
// an FM Synth block, else 0. Real-time safe.
int32_t openaxe_set_fm_solo(OpenAxeGraph* graph, int32_t block_id, int32_t op);

// What the synth block's pitch tracker hears, as of the last processed
// buffer (for a tuner-style readout): the input's frequency in Hz (0 when
// nothing confident), confidence 0..1 and 1 while a tracked note sounds.
// Every out-param is optional. Returns 1 for a synth block, else 0 (outs
// untouched). Real-time safe.
int32_t openaxe_get_synth_block_tracking(OpenAxeGraph* graph, int32_t block_id, float* out_hz,
                                         float* out_confidence, int32_t* out_gate);

// MIDI into synth blocks (#593) - the note path, separate from (and called
// alongside) openaxe_midi_handle_message's mapping/learn path. `data` holds
// raw bytes: one message, several, or a fragment (running status, SysEx
// skipped, realtime bytes anywhere). Every message is stamped
// `sample_offset` frames from the start of the next openaxe_process call;
// an offset beyond that call's length plays in a later call (up to 2 s
// ahead), so a host that splits its block, or a front end that schedules
// against a timestamp, stays sample-accurate. Each synth block takes the
// messages on its own MIDI channel (omni by default): notes, pitch bend,
// CC1/2/11/64/120/121/123 and channel pressure; 0xFC (stop) and 0xFF
// (reset) release every note. Real-time safe and lock-free (Tier 1) from
// ONE producer thread at a time - the audio thread itself is fine. When the
// queue is full the oldest message is dropped, never blocking.
void openaxe_synth_block_midi(OpenAxeGraph* graph, const uint8_t* data, int32_t size,
                              int32_t sample_offset);
// Releases every synth block's held notes at the next openaxe_process
// (transport stop, panic). Same rules as openaxe_synth_block_midi.
void openaxe_synth_block_all_notes_off(OpenAxeGraph* graph);
// Messages dropped to overflow so far (saturates at INT32_MAX). Diagnostics.
int32_t openaxe_synth_block_midi_dropped(OpenAxeGraph* graph);

// ── Looper (epic #710) ──────────────────────────────────────────────────
// What each command does depends on the state; the table is in
// docs/plans/looper-block.md, section 5.2.
typedef enum OpenAxeLooperCommand {
  OPENAXE_LOOPER_RECORD = 0,
  OPENAXE_LOOPER_PLAY = 1,
  OPENAXE_LOOPER_OVERDUB = 2,
  OPENAXE_LOOPER_STOP = 3,
  OPENAXE_LOOPER_UNDO = 4,  // and redo
  OPENAXE_LOOPER_CLEAR = 5,
  OPENAXE_LOOPER_HALF_SPEED = 6,  // these three switch over at each command
  OPENAXE_LOOPER_REVERSE = 7,
  OPENAXE_LOOPER_ONCE = 8,
  // One footswitch for everything. Send the release too: a switch held for a
  // second clears. One that has no release message sends both at once.
  OPENAXE_LOOPER_CYCLE_PRESS = 9,
  OPENAXE_LOOPER_CYCLE_RELEASE = 10,
  OPENAXE_LOOPER_COMMAND_COUNT = 11,
} OpenAxeLooperCommand;

typedef enum OpenAxeLooperState {
  OPENAXE_LOOPER_EMPTY = 0,
  OPENAXE_LOOPER_RECORDING = 1,
  OPENAXE_LOOPER_PLAYING = 2,
  OPENAXE_LOOPER_OVERDUBBING = 3,
  OPENAXE_LOOPER_STOPPED = 4,
  OPENAXE_LOOPER_ARMED = 5,  // with Sync on: starts at a bar line to come
} OpenAxeLooperState;

// The fields openaxe_looper_status fills, in order.
typedef enum OpenAxeLooperStatusField {
  OPENAXE_LOOPER_STATUS_STATE = 0,       // OpenAxeLooperState
  OPENAXE_LOOPER_STATUS_POSITION = 1,    // frames into the loop
  OPENAXE_LOOPER_STATUS_LENGTH = 2,      // frames; grows while recording
  OPENAXE_LOOPER_STATUS_MAX_LENGTH = 3,  // frames; 0: no memory for a loop
  OPENAXE_LOOPER_STATUS_HALF_SPEED = 4,
  OPENAXE_LOOPER_STATUS_REVERSE = 5,
  OPENAXE_LOOPER_STATUS_ONCE = 6,
  OPENAXE_LOOPER_STATUS_CAN_UNDO = 7,
  OPENAXE_LOOPER_STATUS_CAN_REDO = 8,
  OPENAXE_LOOPER_STATUS_UNSAVED = 9,  // holds audio that was neither saved nor loaded
  // Beats until what was asked for happens at the bar line: the count-in or a start
  // (state ARMED), or the end of the loop (state RECORDING). 0 when nothing waits.
  OPENAXE_LOOPER_STATUS_BEATS_LEFT = 10,
  // What a loop recorded with Sync holds; 0 bars for any other.
  OPENAXE_LOOPER_STATUS_BARS = 11,
  OPENAXE_LOOPER_STATUS_NUMERATOR = 12,
  OPENAXE_LOOPER_STATUS_DENOMINATOR = 13,
  // Sync is on, and those bars are not as long as the loop at the tempo there is now.
  OPENAXE_LOOPER_STATUS_OFF_GRID = 14,
  OPENAXE_LOOPER_STATUS_FIELD_COUNT = 15,
} OpenAxeLooperStatusField;

// Sends the rig's Looper an OpenAxeLooperCommand, to act `sample_offset` frames
// into the next openaxe_process call, or into a later one (up to 2 s ahead).
// Does nothing in a rig without a Looper. Real-time safe, from any thread.
void openaxe_looper_command(OpenAxeGraph* graph, int32_t command, int32_t sample_offset);
// The same for a footswitch: `pressed` 1 when it goes down, 0 when it is let go,
// with a command from OPENAXE_LOOPER_RECORD to OPENAXE_LOOPER_CYCLE_PRESS.
// `has_release` says that this switch is known to send a message when let go; for
// one that is not, a press counts as let go at once, and it cannot be held to clear.
void openaxe_looper_pedal(OpenAxeGraph* graph, int32_t command, int32_t pressed, int32_t has_release,
                          int32_t sample_offset);
// The Looper as of the last processed buffer: fills the first `count` fields of
// OpenAxeLooperStatusField. Returns 0, leaving `out` alone, in a rig without
// one. Real-time safe, from any thread.
int32_t openaxe_looper_status(OpenAxeGraph* graph, int32_t* out, int32_t count);

// Saving and loading a loop (issue #717), a piece at a time and without a stop in
// what plays. `audio` is interleaved stereo at the engine's sample rate.
typedef enum OpenAxeLoopTransfer {
  // Returns the loop's length, 0 without one. A layer still being played is left out.
  // A layer started while reading does not change what is read; a second one ends it.
  OPENAXE_LOOP_READ_BEGIN = 0,
  OPENAXE_LOOP_READ = 1,      // `frames` from `offset`; returns `frames`, or 0
  OPENAXE_LOOP_READ_END = 2,  // `offset` 1: the loop is saved now
  // Discards the loop for one of `frames`, fading it out, or cutting it off when
  // `offset` is 1. Returns 1, or 0 for a length the Looper cannot hold.
  OPENAXE_LOOP_LOAD_BEGIN = 3,
  OPENAXE_LOOP_LOAD_WRITE = 4,  // `frames` to `offset`; returns `frames`, or 0
  // The loop is there, stopped at the top. `offset` is the bars it holds, 0 when not
  // known, and `frames` its meter: numerator * 256 + denominator.
  OPENAXE_LOOP_LOAD_END = 5,
  OPENAXE_LOOP_LOAD_CANCEL = 6,
  OPENAXE_LOOP_TRANSFER_COUNT = 7,
} OpenAxeLoopTransfer;
// The two BEGINs: a fade of a few milliseconds is still running, ask again.
#define OPENAXE_LOOP_BUSY (-1)
// openaxe_looper_transfer_wait: nothing is processing audio.
#define OPENAXE_LOOP_NOT_RUN (-2)

// On the audio thread between openaxe_process calls, or while nothing is processed.
// Returns 0 in a rig without a Looper.
int32_t openaxe_looper_transfer(OpenAxeGraph* graph, int32_t op, int32_t offset, float* audio, int32_t frames);
// The same from the control thread while audio runs: openaxe_process does it, a part
// per buffer, and this waits. OPENAXE_LOOP_NOT_RUN after `timeout_ms`; then nothing
// is processed, so suspend processing and call openaxe_looper_transfer.
int32_t openaxe_looper_transfer_wait(OpenAxeGraph* graph, int32_t op, int32_t offset, float* audio, int32_t frames,
                                     int32_t timeout_ms);
// Frames [from, from + count) of a loop stretched from `frames` to `out_frames`, for a
// Looper at another sample rate. Reads across the seam. Any thread, not real-time safe.
void openaxe_loop_resample(const float* audio, int32_t frames, int32_t out_frames, int32_t from, float* out,
                           int32_t count);

// ── Bypass / master bus ─────────────────────────────────────────────────
// Real-time safe (lock-free atomics) - no graph mutation, safe to call from
// any thread including concurrently with openaxe_process.

// No-op if block_id is unknown. While bypassed, the block's DSP is skipped
// and its port-0 input passes through to its output unchanged. A reverb or
// delay is first left to ring out under that signal.
void openaxe_set_bypass(OpenAxeGraph* graph, int32_t block_id, int32_t bypassed);
int32_t openaxe_is_bypassed(OpenAxeGraph* graph, int32_t block_id);

// Per-block Input/Output trim, 1.0 = unity, no-op if block_id is unknown.
// This is what a UI's per-block Input/Output level knobs should drive on
// every block kind. Do NOT use the Amp family's input_level/output_level
// params for that: those carry the loaded NAM model's own dBu calibration
// (openaxe_load_nam_model seeds them from the model file), so writing a
// volume value there silently recalibrates the amp instead of trimming it.
// Applied whether or not the block is bypassed.
void openaxe_set_block_input_trim(OpenAxeGraph* graph, int32_t block_id, float gain);
float openaxe_get_block_input_trim(OpenAxeGraph* graph, int32_t block_id);
void openaxe_set_block_output_trim(OpenAxeGraph* graph, int32_t block_id, float gain);
float openaxe_get_block_output_trim(OpenAxeGraph* graph, int32_t block_id);

// Scales the final output bus (post-graph, pre-host). 1.0 = unity.
void openaxe_set_master_level(OpenAxeGraph* graph, float level);
float openaxe_get_master_level(OpenAxeGraph* graph);
// Independent of master level and of the tuner mute below - the output bus
// is silent while either mute source is set, so toggling one off doesn't
// clobber the other's state.
void openaxe_set_master_muted(OpenAxeGraph* graph, int32_t muted);
int32_t openaxe_is_master_muted(OpenAxeGraph* graph);
void openaxe_set_tuner_muted(OpenAxeGraph* graph, int32_t muted);
int32_t openaxe_is_tuner_muted(OpenAxeGraph* graph);

// ── Multi-I/O rail ports (issue #697) ──────────────────────────────────
// Logical rail ports 0..3 (IN 1..4 / OUT 1..4). Lock-free (Tier 1).
// hw_code follows OPENAXE_RELAY_HW_PAIR_BASE: 0 = default/unmapped,
// 1..16 = mono channel (1-based), 100+N = stereo pair N,N+1 (1-based).
void openaxe_set_rail_input_config(OpenAxeGraph* graph, int32_t port, int32_t hw_code, float trim,
                                   int32_t muted);
void openaxe_set_rail_output_config(OpenAxeGraph* graph, int32_t port, int32_t hw_code, float level,
                                    int32_t muted);
// Outputs in use leave the rig together: each waits for the one with the slowest
// path. 1 takes this port out of that, so it plays as early as it can and no other
// waits for it. OUT 2..4 are in use when the interface has their hw_code. Default 0.
void openaxe_set_rail_output_low_latency(OpenAxeGraph* graph, int32_t port, int32_t low_latency);
// Run every capture at twice its sample rate (issue #574): far less aliasing, for twice
// the CPU of each and 0.5 ms more delay, which the figure below includes.
// A setting of the graph, kept across staged switches; default 0. Loads every model
// again, so Tier 2 and as slow as that.
void openaxe_set_model_oversampling(OpenAxeGraph* graph, int32_t on);
int32_t openaxe_get_model_oversampling(OpenAxeGraph* graph);
// How many samples after the input the rig plays on OUT 1, waiting for other outputs
// included. Changes with the rig, the sample rate and the settings above; a plugin tells
// its host. From any thread, but not while the rig is being edited.
int32_t openaxe_get_rig_latency(OpenAxeGraph* graph);
// 1: a bypassed block with latency still plays that much later, so that the figure above
// holds whatever is bypassed. For plugins, whose host lines tracks up by it. 0, the
// default: it plays at once, which feels better live. Also in the rigs that replace this
// one. Not together with processing.
void openaxe_set_bypass_keeps_time(OpenAxeGraph* graph, int32_t keeps_time);
int32_t openaxe_get_rail_output_hw_code(OpenAxeGraph* graph, int32_t port);
void openaxe_set_rail_aux_hw_bypass(OpenAxeGraph* graph, int32_t bypass);
void openaxe_copy_rail_output(OpenAxeGraph* graph, int32_t port, float* out_l, float* out_r,
                              int32_t num_frames);
// Audio thread only, after openaxe_process*: what the rig heard on that input.
void openaxe_copy_rail_input(OpenAxeGraph* graph, int32_t port, float* out_l, float* out_r,
                             int32_t num_frames);
// Tier 1. audition_port 0..3 plays the primary input (a DI take) into that rail
// port alone and silences the rest; -1 restores live routing. live_muted
// silences the ports that read the interface directly (IN 2..4).
void openaxe_set_rail_live_state(OpenAxeGraph* graph, int32_t audition_port, int32_t live_muted);

// ── Metering ────────────────────────────────────────────────────────────

// Meters hold a peak for 75-150 ms, so polling every 50 ms catches all of them.
// Reading one does not reset it.
//
// Recent peak |sample| of the block's output, 0 for an unknown block.
float openaxe_get_meter(OpenAxeGraph* graph, int32_t block_id);
// Recent post-input-trim peak - what the block's
// DSP actually received - 0 for an unknown block. Pairs with
// openaxe_get_meter for per-block IN/OUT gain-staging meters.
float openaxe_get_input_meter(OpenAxeGraph* graph, int32_t block_id);
// Recent peak of one mixer input (0-based), after its
// level, pan, phase, mute and solo and before the inputs are summed. -1 for a block
// that is not a mixer, or an input it does not have.
float openaxe_get_mixer_input_meter(OpenAxeGraph* graph, int32_t block_id, int32_t input);
// Analysis tap for a block's real-time analyser (details dialog). Off by
// default, so an unwatched block pays nothing; enable it while a view is open.
// openaxe_get_block_samples copies the most recent `count` mono samples
// ((L+R)/2, oldest first; count is capped at the tap size, 4096) of the block's
// input (tap 0, post input trim) or output (tap 1, post output trim) into `out`
// and returns how many it wrote - 0 for an unknown block, a tap that is off, or
// one that has not yet accumulated `count` frames. Safe from any thread.
void openaxe_set_block_tap(OpenAxeGraph* graph, int32_t block_id, int32_t enabled);
// The same for the master bus, taken before the master mute (so an output analyser keeps
// working while muted) but after the master level. Off by default.
void openaxe_set_master_tap(OpenAxeGraph* graph, int32_t enabled);
int32_t openaxe_get_master_samples(OpenAxeGraph* graph, float* out, int32_t count);
int32_t openaxe_get_block_samples(OpenAxeGraph* graph, int32_t block_id, int32_t tap, float* out,
                                  int32_t count);
// Fraction of real-time budget the last openaxe_process call used.
float openaxe_get_cpu_load(OpenAxeGraph* graph);
// Compressor (and gate) gain reduction in dB (≤0, 0 = no reduction), 0 for unknown/non-dynamics blocks. Tier 1.
float openaxe_get_gain_reduction(OpenAxeGraph* graph, int32_t block_id);
// One band's gain reduction in dB (≤0), for a multiband compressor. A positive
// value means "no such band": past the last one, or any other block. Tier 1.
float openaxe_get_band_gain_reduction(OpenAxeGraph* graph, int32_t block_id, int32_t band);
// Noise-gate openness 0..1 (1 = fully open), 0 for unknown/non-gate blocks. Tier 1.
float openaxe_get_gate_gain(OpenAxeGraph* graph, int32_t block_id);

// ── Automation slot map (issue #121) ─────────────────────────────────────
// VST3/AU/CLAP hosts need a fixed, session-stable parameter list; rigs are
// dynamic grids addressed by (block_id, index). A fixed pool of
// OPENAXE_AUTOMATION_SLOT_COUNT slots mediates: slot 0 is permanently the
// master bus (level/mute), slots 1..15 bind to live blocks. Host parameter id
// <-> slot addressing is laid out in
// packages/vst3/generated/automation_param_map.h (generated from
// param_schema.json's "pluginAutomation" section); bindings ride the rig
// state document ("automationSlots") and survive save/load.
//
// Values cross every function here normalized 0..1 and map linearly onto the
// resolved param's [min, max] - native units never leave core. Bind/unbind
// are control-thread calls; param get/set are lock-free like their
// (block_id, index) counterparts.

#define OPENAXE_AUTOMATION_SLOT_COUNT 16
#define OPENAXE_AUTOMATION_PARAMS_PER_SLOT 32

// Binds `slot` to `block_id` and returns 1. Slot values already written
// through that slot re-apply onto the new target through its own ranges;
// untouched entries leave the block alone. Returns 0 for slot 0 (permanently
// the master bus), out-of-range slots, and unknown blocks. Not real-time safe.
int32_t openaxe_bind_automation_slot(OpenAxeGraph* graph, int32_t slot,
                                        int32_t block_id);
// Clears a binding (remembered values survive a later rebind). Returns 1 on
// success, 0 for slot 0 / out-of-range / already-unbound. Not real-time safe.
int32_t openaxe_unbind_automation_slot(OpenAxeGraph* graph, int32_t slot);

// The block bound to `slot`: its id, or -1 if unbound, -2 if out of range,
// -3 for slot 0 (exists, permanently something else).
int32_t openaxe_automation_slot_block(OpenAxeGraph* graph, int32_t slot);

// Number of live entries `slot` exposes: 2 for the master slot, the frozen
// stride (OPENAXE_AUTOMATION_PARAMS_PER_SLOT) for block slots, 0 otherwise.
int32_t openaxe_automation_slot_param_count(OpenAxeGraph* graph, int32_t slot);

// Dynamic descriptor of one entry: the bound block's param table row (name/
// symbol/min/max/unit), or the master slot's fixed descriptors. Returns 0 and
// leaves outputs untouched when the entry resolves to nothing - unbound slot,
// entry beyond the block's own table, bad indices. Optional out-params (pass
// NULL to skip), mirroring openaxe_block_param_info.
int32_t openaxe_automation_slot_param_info(OpenAxeGraph* graph, int32_t slot,
                                              int32_t entry, const char** out_name,
                                              const char** out_symbol, float* out_min,
                                              float* out_max, const char** out_unit);

// Write one entry, normalized 0..1 (clamped). Applies to the bound target
// where one resolves; always updates what the slot remembers either way.
void openaxe_set_automation_param_normalized(OpenAxeGraph* graph, int32_t slot,
                                                int32_t entry, float normalized);
// Read one entry as 0..1: live from the bound target where one resolves, else
// the last value written through the slot. 0.0 for invalid indices.
float openaxe_get_automation_param_normalized(OpenAxeGraph* graph, int32_t slot,
                                                 int32_t entry);

// ── Scenes (issue #711) ─────────────────────────────────────────────────
// Eight versions of one rig. Each scene keeps its own params, bypass, I/O trims,
// relay mute, reverb algorithm / delay model, Synth config and output level.
// Blocks, cables, models, IRs, relay links and an amp's calibration and slim size
// are shared by all of them.
//
// Every per-block setter and getter in this header works on the current scene,
// from the moment openaxe_recall_scene returns. A block added while scenes are on
// is the same in all of them, except that an effect, pedal, outboard, space or
// synth starts bypassed in the other seven.
#define OPENAXE_SCENE_COUNT 8

// Give the rig its eight scenes, all copies of how it is now. Tier 2: suspend
// audio around it. No-op when it has them. openaxe_load_state turns scenes on or
// off to match the document, so call this after loading one from before scenes.
void openaxe_enable_scenes(OpenAxeGraph* graph);
int32_t openaxe_scenes_enabled(OpenAxeGraph* graph);

// Switch scene, 0..OPENAXE_SCENE_COUNT-1. Real-time safe, any thread, also while
// openaxe_process runs: the next buffer starts the change, tails ring out, and the
// last of several calls wins. Returns 0 if out of range or scenes are off.
int32_t openaxe_recall_scene(OpenAxeGraph* graph, int32_t scene);
// 0 while scenes are off.
int32_t openaxe_current_scene(OpenAxeGraph* graph);

// Linear gain after the rig and before the master level, 0 to about 3.98 (+12 dB),
// 1 by default. Real-time safe. No-op while scenes are off.
void openaxe_set_scene_level(OpenAxeGraph* graph, int32_t scene, float level);
float openaxe_get_scene_level(OpenAxeGraph* graph, int32_t scene);

// Edit a scene that is not playing: until openaxe_end_scene_edit, the per-block
// setters and getters called on this thread work on `scene`. What plays, and what
// other threads edit, does not change. Returns 0, with nothing begun, if another
// thread is doing this, out of range, or while scenes are off. Not for the audio thread.
int32_t openaxe_begin_scene_edit(OpenAxeGraph* graph, int32_t scene);
void openaxe_end_scene_edit(OpenAxeGraph* graph);

// A scene's name, UTF-8, kept for the UI in openaxe_serialize_state.
// Not for the audio thread. No-op while scenes are off.
void openaxe_set_scene_label(OpenAxeGraph* graph, int32_t scene, const char* name);

// Give the current scene another reverb algorithm or delay model without
// interrupting the sound, unlike openaxe_set_reverb_algorithm and
// openaxe_set_delay_model: the old one rings out, and going back to a type finds
// its params as this scene left them. Control thread: may allocate, but needs no
// suspend. Returns 0 for another kind of block, while scenes are off, or before
// openaxe_reset.
int32_t openaxe_select_reverb_algorithm(OpenAxeGraph* graph, int32_t block_id,
                                        OpenAxeReverbAlgorithm algorithm);
int32_t openaxe_select_delay_model(OpenAxeGraph* graph, int32_t block_id, OpenAxeDelayModel model);
// What the current scene uses, to show after a recall. Real-time safe. Hall for
// another kind of block.
OpenAxeReverbAlgorithm openaxe_get_reverb_algorithm(OpenAxeGraph* graph, int32_t block_id);
// Free the types no scene uses any more. Tier 2: it cuts their tails.
void openaxe_release_unused_types(OpenAxeGraph* graph);

// ── Channels (issue #727) ───────────────────────────────────────────────
// Four models or IRs, each with its own params, calibration and I/O trims, in every
// amp, amp+cab, pedal, outboard, space and cab block. A scene then keeps only which channel
// the block is on and its bypass, and an edit is heard in every scene on that
// channel. Model, IR, param and trim calls work on the current scene's channel.
//
// openaxe_serialize_state stores all channels, as schemaVersion 3. openaxe_load_state
// turns channels on. The settings an older document has for each scene become channels,
// with a second copy of a block that needs more than four (issue #732).
#define OPENAXE_CHANNEL_COUNT 4

// Tier 2: suspend audio around it. Before openaxe_enable_scenes: returns 0, with
// nothing changed, if the rig has scenes and blocks. What a block has now becomes
// channel 0.
int32_t openaxe_enable_channels(OpenAxeGraph* graph);
// Tier 2. Only for a rig without blocks: returns 0, with nothing changed, otherwise.
int32_t openaxe_disable_channels(OpenAxeGraph* graph);
int32_t openaxe_channels_enabled(OpenAxeGraph* graph);
// Put the block on another channel in the current scene. The switch is over within
// 50 ms, without a gap, or with a short fade out and in where two models would take
// too long to run. A channel never used before starts as a copy of the one it was
// on, sharing its model or IR. Control thread: may allocate, but needs no suspend.
// Returns 0 for another kind of block, out of range, or while channels are off.
int32_t openaxe_select_channel(OpenAxeGraph* graph, int32_t block_id, int32_t channel);
// The current scene's channel; -1 for a block without. Real-time safe.
int32_t openaxe_get_channel(OpenAxeGraph* graph, int32_t block_id);
// 0 = it would start as a copy. Real-time safe.
int32_t openaxe_channel_used(OpenAxeGraph* graph, int32_t block_id, int32_t channel);
// Until openaxe_end_channel_edit, calls on this thread for this block work on
// `channel`, whatever its scene is on; loading a model or IR there still needs a suspend.
// Returns 0, with nothing begun, where openaxe_select_channel would, or while
// another edit is open. Not for the audio thread.
int32_t openaxe_begin_channel_edit(OpenAxeGraph* graph, int32_t block_id, int32_t channel);
void openaxe_end_channel_edit(OpenAxeGraph* graph);

// ── Loading without a pause (issue #730) ────────────────────────────────
// A model or IR made ready away from the rig, then put in place at once. A desktop
// shell or plugin does the first part on a thread of its own while audio plays; the
// web, which has only the audio thread, does one openaxe_asset_step per buffer.
//
//   OpenAxeAsset* a = openaxe_asset_begin_model(json, size, rate, block, -1.0);
//   if (openaxe_asset_finish(a) == 1) openaxe_asset_commit(g, block_id, -1, a, 0);
//   openaxe_asset_destroy(a);
typedef struct OpenAxeAsset OpenAxeAsset;

// `sample_rate` and `max_block_size` must be the graph's. The data is copied; size 0
// makes an asset that unloads. `slim_size` < 0 keeps the model's own. NULL for a bad
// argument or a file over the size limit.
OpenAxeAsset* openaxe_asset_begin_model(const char* json, int32_t size, double sample_rate, int32_t max_block_size,
                                        double slim_size);
OpenAxeAsset* openaxe_asset_begin_ir_wav(const uint8_t* bytes, int32_t size, double sample_rate,
                                         int32_t max_block_size);
// Mono samples at `sample_rate`.
OpenAxeAsset* openaxe_asset_begin_ir(const float* samples, int32_t length, double sample_rate,
                                     int32_t max_block_size);
// As openaxe_get_model_oversampling says for the graph it is meant for, before the first
// step. Otherwise the commit has to change it, and answers NEEDS_SUSPEND first.
void openaxe_asset_set_oversampling(OpenAxeAsset* asset, int32_t on);
// What openaxe_load_state's documents and relinking know it by. Either may be NULL.
void openaxe_asset_set_source(OpenAxeAsset* asset, const char* name, const char* path);
// 0 = more to do, 1 = ready, -1 = not a usable file. Any thread, one at a time.
int32_t openaxe_asset_step(OpenAxeAsset* asset);
int32_t openaxe_asset_finish(OpenAxeAsset* asset);  // all the steps left
void openaxe_asset_destroy(OpenAxeAsset* asset);    // committed or not; NULL is a no-op

typedef enum OpenAxeCommitResult {
  OPENAXE_COMMIT_DONE = 0,
  OPENAXE_COMMIT_REJECTED = 1,       // not ready, wrong block, or another rate or block size
  OPENAXE_COMMIT_BUSY = 2,           // an earlier one is still fading: try again in a few ms
  OPENAXE_COMMIT_NEEDS_SUSPEND = 3,  // call again with `suspended`
} OpenAxeCommitResult;
// Put it in a channel, or in the one the current scene uses (-1); a block without
// channels takes only -1. With `suspended` 0 this is a control-thread call that needs
// no suspend, and a channel that plays crossfades to it. It answers NEEDS_SUSPEND
// while channels are off, or where the block's delay grows. With `suspended` 1 it is
// Tier 2, quick, and never BUSY.
OpenAxeCommitResult openaxe_asset_commit(OpenAxeGraph* graph, int32_t block_id, int32_t channel, OpenAxeAsset* asset,
                                         int32_t suspended);
// Mark a channel whose asset is on its way: a scene that chooses it keeps its old
// sound until the commit, or until this clears the mark. Tier 1. Returns 0 for a
// block without channels.
int32_t openaxe_set_channel_loading(OpenAxeGraph* graph, int32_t block_id, int32_t channel, int32_t loading);
// Empty a channel (issue #731): it is unused again, and choosing it starts a new copy.
// Returns 0 if it was unused, or while a scene is on it. A control-thread call that
// needs no suspend.
int32_t openaxe_clear_channel(OpenAxeGraph* graph, int32_t block_id, int32_t channel);

// ── Rig state (de)serialization (issue #119) ─────────────────────────────
// The one preset/scene model for host chunks, preset files, and (eventually)
// IndexedDB - see packages/core/README.md's "Rig state wire format" for the
// schema and versioning policy. Both are control-thread calls: they allocate,
// and load rebuilds the topology. Suspend audio around them.

// Serializes the entire graph: blocks (kind, row/col, every param by SYMBOL,
// bypass, in/out trim, reverb algorithm, delay model), edges, master
// level/mute, all eight scenes with the current one when scenes are on, and all
// four channels of a block when channels are on.
// Writes a NUL-terminated JSON document into out_json (capacity
// bytes) and returns the number of bytes written INCLUDING the terminator.
// When out_json is NULL, returns the required capacity instead and writes
// nothing - the usual two-call sizing pattern:
//
//   int32_t needed = openaxe_serialize_state(g, NULL, 0);
//   char* buf = malloc(needed);
//   openaxe_serialize_state(g, buf, needed);
//
// Returns -1 if capacity is too small (the required size still holds) or
// out_json is non-NULL with capacity <= 0. Not real-time safe.
int32_t openaxe_serialize_state(OpenAxeGraph* graph, char* out_json, int32_t capacity);

// Same document, with control over asset embedding (issue #120). With
// embed_assets non-zero, every loaded NAM capture and cab IR is embedded into
// the document as base64, making it self-contained: loading it on a machine
// that has never seen the source files restores the rig bit-identically. With
// zero, blocks record only each asset's name, content hash and source path,
// and loading falls back to those paths - smaller documents for callers that
// keep a model library alongside their presets. A plugin writing a host chunk
// wants embedding; a desktop app writing a small .preset next to a model
// library may not. Same two-call pattern and return conventions as above;
// not real-time safe.
int32_t openaxe_serialize_state_ex(OpenAxeGraph* graph, int32_t embed_assets,
                                      char* out_json, int32_t capacity);

// Names of the assets a load could not resolve (issue #120): neither an
// embedded payload nor the recorded source path produced a usable asset for
// some block. Count is 0 when everything restored (or nothing was loaded
// yet); entries are the assets' display names, "(unnamed model)" /
// "(unnamed IR)" when a block carried none. A UI offers relinking here -
// matching by content hash is what the document suggests. The list reflects
// the most recent openaxe_load_state call on this graph and stays valid
// until the next one.
int32_t openaxe_state_missing_asset_count(OpenAxeGraph* graph);
const char* openaxe_state_missing_asset(OpenAxeGraph* graph, int32_t index);

// Block kinds the most recent openaxe_load_state could not place (#313),
// de-duped: either this build was compiled without the kind
// (packages/core/effects.config.json marked it compiled:false), or the
// document names a kind from a newer OpenAxe. Either way the block is dropped
// and the rest of the rig still restores, so a UI should tell the user which
// pedals went missing rather than silently losing them. Entries are the wire
// kind strings ("ring-mod", ...). Same lifetime rule as the missing-asset
// list: valid until the next load on this graph.
int32_t openaxe_state_unsupported_block_count(OpenAxeGraph* graph);
const char* openaxe_state_unsupported_block(OpenAxeGraph* graph, int32_t index);

// The scenes that sound different after the most recent openaxe_load_state, bit s for
// scene s, because a document from before channels had more than four settings for a
// block and its grid was full. 0 for any other document. A UI should name them.
int32_t openaxe_state_changed_scenes(OpenAxeGraph* graph);

// Whether this build contains the DSP for `kind` - the runtime view of
// effects.config.json. A front end asserts its own generated block list
// against this at startup, which is what stops a stale prebuilt WASM from
// silently disagreeing with the checked-in config. Returns 1 or 0; an
// out-of-range kind is 0.
int32_t openaxe_block_kind_compiled(OpenAxeBlockKind kind);

// ── EQ response curve (issue #644) ─────────────────────────────────────
// Pure function - no graph, no state. Allocates, so not for the audio thread.

// Magnitude in dB of an EQ block with these settings at each frequency, from the same
// filters the audio runs: both modes, the cuts and Mix, but not the output level. `params`
// are all of the block's values in param-index order. Returns `count`, or 0 for bad
// arguments, too few params, or a build without the EQ.
int32_t openaxe_eq_response(const float* params, int32_t num_params, double sample_rate,
                            const float* frequencies, float* out_db, int32_t count);

// ── Tuner — pitch detection + note mapping (issue #123) ────────────────
// Pure functions over a buffer — no graph, no state. Safe from any thread.
// These are the one detector every front end shares: web, desktop, plugin,
// mobile. The web tuner's previous TS autocorrelation (apps/web/src/tuner/)
// now forwards to these through WASM; the native path calls them directly.

// Returns the detected fundamental in Hz, or 0 when no confident pitch was
// found (silence, noise, chord). `samples` is mono float audio at
// `sample_rate`. Returns 0 for null/empty buffers or invalid rates. The
// searched range is 25..1500 Hz — a 5-string bass's low B up to past a
// guitar's high frets — matching the TS defaults pitchDetect.ts used.
float openaxe_detect_pitch(const float* samples, int32_t count, double sample_rate);

// Hz → note/cents mapping so all four front ends display the same reading.
// `frequency` must be > 0. `reference_a4` is the A4 concert pitch (440).
// Returns 1 on success, 0 if frequency <= 0 or any required out pointer is
// null. `out_name` points at static storage (one of "C","C#",...,"B") and
// stays valid forever; `out_octave` is the octave number; `out_cents` is
// -50..50, 0 = dead on.
int32_t openaxe_frequency_to_note(float frequency, double reference_a4,
                                     const char** out_name, int32_t* out_octave,
                                     int32_t* out_cents);

// ── MIDI mapping (issue #124) ──────────────────────────────────────────
// The mapping model moved from TypeScript (apps/web/src/midi/*) into core
// so every front end reuses it. Front ends supply only the transport (Web
// MIDI on web, the host's event list in a plugin, CoreMIDI/ALSA on desktop).
// Bindings ride the rig state document ("midiMappings") and survive a DAW
// project reload (#119). Channel filtering is per-mapping (the match includes
// the channel); `selectedInputId` remains a front-end-only preference.
//
// Mutation (add/remove/clear, arm/cancel learn) is control-thread only
// (Tier 2): it mutates the mapping vector. Handle is safe from any thread
// (takes a shared lock) — a host's process callback forwards raw MIDI bytes
// plus a per-event sample offset and lets core resolve and apply the binding.
// A Looper action lands `sample_offset` frames into the next openaxe_process
// call; a scene change happens at once.

typedef enum OpenAxeMidiMessageType {
  OPENAXE_MIDI_NOTEON = 0,
  OPENAXE_MIDI_CC = 1,
  OPENAXE_MIDI_PC = 2,
} OpenAxeMidiMessageType;

typedef enum OpenAxeMidiActionKind {
  OPENAXE_MIDI_ACTION_SLOT = 0,        // slot 0-7, whatever scene is current
  OPENAXE_MIDI_ACTION_SCENE = 1,       // scene 0-63, absolute jump
  OPENAXE_MIDI_ACTION_NEXT_SCENE = 2,
  OPENAXE_MIDI_ACTION_PREV_SCENE = 3,
  OPENAXE_MIDI_ACTION_NEXT_SLOT = 4,
  OPENAXE_MIDI_ACTION_PREV_SLOT = 5,
  // A press on the rig's Looper; `slot` carries the OpenAxeLooperCommand, from
  // OPENAXE_LOOPER_RECORD to OPENAXE_LOOPER_CYCLE_PRESS.
  OPENAXE_MIDI_ACTION_LOOPER = 6,
} OpenAxeMidiActionKind;

// How many mappings are stored.
int32_t openaxe_midi_mapping_count(OpenAxeGraph* graph);
// One mapping by index. Returns 1 on success, 0 for out-of-range. Every
// out-param is optional (pass NULL to skip).
int32_t openaxe_midi_get_mapping(OpenAxeGraph* graph, int32_t index,
                                    OpenAxeMidiMessageType* out_type,
                                    int32_t* out_channel, int32_t* out_number,
                                    OpenAxeMidiActionKind* out_kind,
                                    int32_t* out_slot, int32_t* out_scene);
// Adds a binding, deduping like the web's midiStore.completeLearn: any
// existing mapping whose action key == the new action's key, or whose match
// key == the new match's key, is removed first. Returns 1 on success, 0 for
// invalid match/action. Control-thread only.
int32_t openaxe_midi_add_mapping(OpenAxeGraph* graph,
                                    OpenAxeMidiMessageType type,
                                    int32_t channel, int32_t number,
                                    OpenAxeMidiActionKind kind,
                                    int32_t slot, int32_t scene);
// The same for a Looper action, with whether the switch sends a message when let
// go (see openaxe_looper_pedal). Control-thread only.
int32_t openaxe_midi_add_looper_mapping(OpenAxeGraph* graph, OpenAxeMidiMessageType type,
                                        int32_t channel, int32_t number, int32_t command,
                                        int32_t has_release);
// Removes every mapping and cancels any active learn. Control-thread only.
void openaxe_midi_clear_mappings(OpenAxeGraph* graph);

// Arms learn for `action`; returns 1 on success, 0 for invalid action. Control-thread only.
int32_t openaxe_midi_arm_learn(OpenAxeGraph* graph, OpenAxeMidiActionKind kind,
                                  int32_t slot, int32_t scene);
void openaxe_midi_cancel_learn(OpenAxeGraph* graph);
int32_t openaxe_midi_is_learning(OpenAxeGraph* graph);
// The action currently being learned, or 0 if none. Every out-param optional.
int32_t openaxe_midi_get_learn_target(OpenAxeGraph* graph,
                                         OpenAxeMidiActionKind* out_kind,
                                         int32_t* out_slot, int32_t* out_scene);

// Pure helpers, no graph — mirrors message.ts / actions.ts.
int32_t openaxe_midi_parse_message(const uint8_t* data, int32_t size,
                                      OpenAxeMidiMessageType* out_type,
                                      int32_t* out_channel, int32_t* out_number,
                                      int32_t* out_value);
int32_t openaxe_midi_is_trigger_edge(OpenAxeMidiMessageType type, int32_t value);
int32_t openaxe_midi_message_matches(OpenAxeMidiMessageType msg_type,
                                        int32_t msg_channel, int32_t msg_number,
                                        OpenAxeMidiMessageType match_type,
                                        int32_t match_channel, int32_t match_number);

// Feeds raw MIDI bytes through the mapping. `sample_offset` is the per-event
// offset within the current audio block (0 = block start), which a Looper
// action keeps to. Returns 0 for "no match / not trigger / not parseable", 1 for
// "dispatched a bound action", 2 for "learn completed" (the message was
// consumed to create a binding, not dispatched). When it returns 1 or 2,
// out params (all optional) echo what fired or was learned.
//
// While the rig has its eight scenes, a slot action is a scene change, and this
// makes it: SLOT recalls that scene, NEXT_SLOT / PREV_SLOT step round the eight.
// A Looper action is carried out here too, with or without a Looper in the rig.
int32_t openaxe_midi_handle_message(OpenAxeGraph* graph,
                                       const uint8_t* data, int32_t size,
                                       int32_t sample_offset,
                                       OpenAxeMidiActionKind* out_kind,
                                       int32_t* out_slot, int32_t* out_scene,
                                       OpenAxeMidiMessageType* out_match_type,
                                       int32_t* out_match_channel,
                                       int32_t* out_match_number);
// How many scene changes openaxe_midi_handle_message has made. A front end that
// polls it reads openaxe_current_scene when it moves. Safe from any thread.
int32_t openaxe_midi_scene_changes(OpenAxeGraph* graph);

// openaxe_load_state's result.
typedef enum OpenAxeLoadStateResult {
  OPENAXE_LOAD_STATE_OK = 0,
  // Not valid JSON.
  OPENAXE_LOAD_STATE_PARSE_ERROR = 1,
  // schemaVersion newer than this build knows - never guessed at.
  OPENAXE_LOAD_STATE_UNSUPPORTED_VERSION = 2,
  // Wrong root shape / missing required fields.
  OPENAXE_LOAD_STATE_BAD_DOCUMENT = 3,
} OpenAxeLoadStateResult;

// Rebuilds the graph from a previously serialized document. Clears the
// existing topology first. Returns 0 on success, non-zero for a malformed or
// unsupported-version document (in which cases the existing graph is left
// untouched). Malformed individual entries inside an otherwise valid document
// are NOT failures: they are skipped with a warning and the rest restores -
// mirroring applyPreset's partial-failure tolerance (#64). Unknown param
// symbols and dangling edges skip the same way. Block assets (models/IRs)
// restore from their embedded payload first, then their recorded path; ones
// that resolve neither leave their block or channel empty and are reported through
// openaxe_state_missing_asset_count / _missing_asset. Not real-time safe -
// suspend audio around it.
OpenAxeLoadStateResult openaxe_load_state(OpenAxeGraph* graph, const char* json);


// ── Backing-track player (issue #205) ──────────────────────────────────
// A stereo audio track (backing track, song stem) played next to the rig with
// pitch-preserving speed (0.25..2x), transposition (+-12 semitones), an A-B
// loop and its own volume. It is a separate handle, not a grid block: it has
// no routing path into the rig and survives staged rig switches untouched.
// Front ends call openaxe_player_render right after openaxe_process on the
// same output buffers, which ADDS the track into them - so it reaches the same
// device as the rig on every shell. Positions/lengths are in frames at the
// track's own sample rate (openaxe_player_source_rate).
//
// Tier 2 (not concurrently with openaxe_player_render): create/destroy,
// reset, load_begin, unload. load_write/load_end are safe concurrently with
// render (the buffer is unpublished until load_end). Everything else is
// Tier 1. Decoding is the front end's job (decodeAudioData on web/webview).
typedef struct OpenAxePlayer OpenAxePlayer;

// Never returns NULL.
OpenAxePlayer* openaxe_player_create(void);
// NULL is a no-op.
void openaxe_player_destroy(OpenAxePlayer* player);
// Must be called before render and whenever the engine rate/block size
// change. Keeps the loaded track and position.
void openaxe_player_reset(OpenAxePlayer* player, double sample_rate, int32_t max_block_size);
// Stops playback and allocates num_frames x num_channels (1|2) at
// source_rate. 1 on success, 0 for bad arguments (over 20 minutes at 48 kHz,
// channels not 1/2, rate outside 8k..384k).
int32_t openaxe_player_load_begin(OpenAxePlayer* player, int32_t num_frames, int32_t num_channels,
                                  double source_rate);
// Copies num_frames interleaved float frames at frame_offset. Returns frames
// written (0 when no load is in progress).
int32_t openaxe_player_load_write(OpenAxePlayer* player, int32_t frame_offset,
                                  const float* interleaved, int32_t num_frames);
// Publishes the track at position 0 with the loop cleared. 1 on success.
int32_t openaxe_player_load_end(OpenAxePlayer* player);
void openaxe_player_unload(OpenAxePlayer* player);
int32_t openaxe_player_has_track(OpenAxePlayer* player);
int32_t openaxe_player_length(OpenAxePlayer* player);
double openaxe_player_source_rate(OpenAxePlayer* player);

void openaxe_player_play(OpenAxePlayer* player);
void openaxe_player_pause(OpenAxePlayer* player);
int32_t openaxe_player_is_playing(OpenAxePlayer* player);
void openaxe_player_seek(OpenAxePlayer* player, int32_t frame);
// Audible (latency-compensated) position.
int32_t openaxe_player_position(OpenAxePlayer* player);
void openaxe_player_set_speed(OpenAxePlayer* player, float speed);
void openaxe_player_set_semitones(OpenAxePlayer* player, float semitones);
void openaxe_player_set_volume(OpenAxePlayer* player, float volume);
// enabled == 0 or end <= start plays straight through and stops at the end.
void openaxe_player_set_loop(OpenAxePlayer* player, int32_t start_frame, int32_t end_frame,
                             int32_t enabled);
// Peak |sample| of the last rendered block (post-volume).
float openaxe_player_get_meter(OpenAxePlayer* player);
// Count-in before the next play: `clicks` metronome clicks `interval_seconds`
// apart in output time (fold tempo and speed in), accenting every
// `accent_every`-th. clicks <= 0 disables it.
void openaxe_player_set_count_in(OpenAxePlayer* player, int32_t clicks, float interval_seconds,
                                 int32_t accent_every);
// 1 while a count-in is sounding (the track has not started yet).
int32_t openaxe_player_is_counting(OpenAxePlayer* player);

// Real-time safe. ADDS the track into output (output_channels 1|2 buffers of
// num_frames, num_frames <= the reset's max_block_size).
void openaxe_player_render(OpenAxePlayer* player, float* const* output, int32_t output_channels,
                           int32_t num_frames);

// ── Native C++ SoundFont2 MIDI synthesizer (tab playback) ──────────────────
// Real-time C++20 SoundFont2 synth with dedicated per-track channels,
// zero-rerender live mute/solo/volume/pan/program/metronome, and built-in
// room reverb + stereo chorus. Front ends call openaxe_synth_render right
// after openaxe_player_render on the same output buffers.
//
// Tier 2 (not concurrently with openaxe_synth_render): create/destroy, reset,
// sf2_load_begin/sf2_load_end/sf2_unload, load_song, unload_song.
// sf2_load_write writes into an unpublished staging buffer between begin/end.
// Everything else is Tier 1 (lock-free atomics).
typedef struct OpenAxeMidiSynth OpenAxeMidiSynth;

OpenAxeMidiSynth* openaxe_synth_create(void);
void openaxe_synth_destroy(OpenAxeMidiSynth* synth);
void openaxe_synth_reset(OpenAxeMidiSynth* synth, double sample_rate, int32_t max_block_size);

int32_t openaxe_synth_sf2_load_begin(OpenAxeMidiSynth* synth, int32_t total_bytes);
int32_t openaxe_synth_sf2_load_write(OpenAxeMidiSynth* synth, int32_t offset,
                                     const uint8_t* data, int32_t count);
int32_t openaxe_synth_sf2_load_end(OpenAxeMidiSynth* synth);
void openaxe_synth_sf2_unload(OpenAxeMidiSynth* synth);
int32_t openaxe_synth_has_sf2(OpenAxeMidiSynth* synth);

int32_t openaxe_synth_load_song(OpenAxeMidiSynth* synth, double duration_sec, int32_t track_count,
                                const int32_t* track_is_percussion, const double* event_times,
                                const int32_t* event_data, int32_t event_count,
                                const double* click_times, const int32_t* click_accents,
                                int32_t click_count);
void openaxe_synth_unload_song(OpenAxeMidiSynth* synth);
int32_t openaxe_synth_has_song(OpenAxeMidiSynth* synth);
double openaxe_synth_duration(OpenAxeMidiSynth* synth);

void openaxe_synth_play(OpenAxeMidiSynth* synth);
void openaxe_synth_pause(OpenAxeMidiSynth* synth);
int32_t openaxe_synth_is_playing(OpenAxeMidiSynth* synth);
void openaxe_synth_seek(OpenAxeMidiSynth* synth, double seconds);
double openaxe_synth_position(OpenAxeMidiSynth* synth);
void openaxe_synth_set_speed(OpenAxeMidiSynth* synth, float speed);
void openaxe_synth_set_semitones(OpenAxeMidiSynth* synth, int32_t semitones);
void openaxe_synth_set_volume(OpenAxeMidiSynth* synth, float volume);
void openaxe_synth_set_loop(OpenAxeMidiSynth* synth, double start_sec, double end_sec,
                            int32_t enabled);
void openaxe_synth_set_count_in(OpenAxeMidiSynth* synth, int32_t clicks, float interval_seconds,
                                int32_t accent_every);
int32_t openaxe_synth_is_counting(OpenAxeMidiSynth* synth);
void openaxe_synth_set_metronome(OpenAxeMidiSynth* synth, int32_t enabled, float volume);

void openaxe_synth_set_track_mute(OpenAxeMidiSynth* synth, int32_t track, int32_t muted);
void openaxe_synth_set_track_solo(OpenAxeMidiSynth* synth, int32_t track, int32_t solo);
void openaxe_synth_set_track_volume(OpenAxeMidiSynth* synth, int32_t track, float volume);
void openaxe_synth_set_track_pan(OpenAxeMidiSynth* synth, int32_t track, float pan);
void openaxe_synth_set_track_program(OpenAxeMidiSynth* synth, int32_t track, int32_t program);

void openaxe_synth_set_reverb_mix(OpenAxeMidiSynth* synth, float mix);
void openaxe_synth_set_chorus_mix(OpenAxeMidiSynth* synth, float mix);
float openaxe_synth_get_meter(OpenAxeMidiSynth* synth);

void openaxe_synth_render(OpenAxeMidiSynth* synth, float* const* output, int32_t output_channels,
                          int32_t num_frames);

// ── Core Metronome (issues #700) ───────────────────────────────
// Sample-accurate click generator in packages/core so Web (WASM) and Desktop
// (miniaudio) share identical timing, feed OpenAxeGlobalMixer directly, and
// support multi-output cue routing.
// Tier 2: create/destroy/reset. Tier 1 (lock-free): everything else.
typedef struct OpenAxeMetronome OpenAxeMetronome;

OpenAxeMetronome* openaxe_metronome_create(void);
void openaxe_metronome_destroy(OpenAxeMetronome* metronome);
void openaxe_metronome_reset(OpenAxeMetronome* metronome, double sample_rate);
void openaxe_metronome_set_enabled(OpenAxeMetronome* metronome, int32_t enabled);
int32_t openaxe_metronome_is_enabled(OpenAxeMetronome* metronome);
void openaxe_metronome_set_bpm(OpenAxeMetronome* metronome, float bpm);
void openaxe_metronome_set_time_signature(OpenAxeMetronome* metronome, int32_t numerator,
                                          int32_t denominator);
void openaxe_metronome_set_volume(OpenAxeMetronome* metronome, float volume);
float openaxe_metronome_get_meter(OpenAxeMetronome* metronome);
void openaxe_metronome_render(OpenAxeMetronome* metronome, float* out_l, float* out_r,
                              int32_t num_frames);

// In a plugin: the host's transport at the start of the next buffer, on the audio
// thread. `quarters` is the song position and `bar_start` where its bar began, both in
// quarter notes. From then on it replaces set_bpm and set_time_signature. The clicks
// stay off, apart from the Looper's count-in.
void openaxe_metronome_set_host(OpenAxeMetronome* metronome, int32_t playing, double bpm, int32_t numerator,
                                int32_t denominator, double quarters, double bar_start);
// Gives the rig's Looper the metronome's bar to follow (issue #718), also in the rigs
// that replace this one. Render the metronome once after every openaxe_process, also
// while it is off: that moves the bar on, and clicks the count-in. NULL, or never
// called: Sync does nothing. Not together with processing; outlive the graph's use of it.
void openaxe_set_bar_clock(OpenAxeGraph* graph, OpenAxeMetronome* metronome);

// ── Global Mixer (issues #700, #697) ───────────────────────────
// Sums Rig, Metronome, Player, and Tabs across up to 4 stereo output ports
// (OUT 1..4) with per-channel level/pan/mute/solo/cue-port, Master level/mute,
// de-zipper smoothing, and peak metering. Hidden/uninstantiated in plugins.
// Tier 2: create/destroy/reset. Tier 1 (lock-free): everything else.
typedef struct OpenAxeGlobalMixer OpenAxeGlobalMixer;

#define OPENAXE_GMIX_RIG 0
#define OPENAXE_GMIX_METRONOME 1
#define OPENAXE_GMIX_PLAYER 2
#define OPENAXE_GMIX_TABS 3
#define OPENAXE_GMIX_CHANNEL_COUNT 4

OpenAxeGlobalMixer* openaxe_global_mixer_create(void);
void openaxe_global_mixer_destroy(OpenAxeGlobalMixer* mixer);
void openaxe_global_mixer_reset(OpenAxeGlobalMixer* mixer, double sample_rate);
void openaxe_global_mixer_reset_params(OpenAxeGlobalMixer* mixer);
void openaxe_global_mixer_set_channel_level(OpenAxeGlobalMixer* mixer, int32_t channel,
                                            float level);
void openaxe_global_mixer_set_channel_pan(OpenAxeGlobalMixer* mixer, int32_t channel, float pan);
void openaxe_global_mixer_set_channel_mute(OpenAxeGlobalMixer* mixer, int32_t channel,
                                           int32_t muted);
void openaxe_global_mixer_set_channel_solo(OpenAxeGlobalMixer* mixer, int32_t channel,
                                           int32_t solo);
void openaxe_global_mixer_set_channel_output_port(OpenAxeGlobalMixer* mixer, int32_t channel,
                                                  int32_t port);
void openaxe_global_mixer_set_master_level(OpenAxeGlobalMixer* mixer, float level);
void openaxe_global_mixer_set_master_mute(OpenAxeGlobalMixer* mixer, int32_t muted);
// A true-peak limiter at -1 dB on every output (issue #723). Off by default; it delays them
// all alike, by about 1 ms.
void openaxe_global_mixer_set_limiter(OpenAxeGlobalMixer* mixer, int32_t enabled);
// Post-fader peak of one side: 0 = left, 1 = right.
float openaxe_global_mixer_get_channel_meter(OpenAxeGlobalMixer* mixer, int32_t channel,
                                             int32_t side);
float openaxe_global_mixer_get_master_meter(OpenAxeGlobalMixer* mixer, int32_t side);
void openaxe_global_mixer_process(OpenAxeGlobalMixer* mixer,
                                  const float* rig_l, const float* rig_r,
                                  const float* met_l, const float* met_r,
                                  const float* plr_l, const float* plr_r,
                                  const float* tab_l, const float* tab_r,
                                  float* out_l, float* out_r, int32_t num_frames);
void openaxe_global_mixer_process_multi(OpenAxeGlobalMixer* mixer,
                                        const float* const* rig_l_ports,
                                        const float* const* rig_r_ports,
                                        const float* met_l, const float* met_r,
                                        const float* plr_l, const float* plr_r,
                                        const float* tab_l, const float* tab_r,
                                        float* const* out_l_ports,
                                        float* const* out_r_ports,
                                        int32_t num_frames);

// ── Capture / re-amping diagnostics & alignment (issue #503) ───────────
// Pure control-thread helpers shared across Web (WASM), Desktop, and Plugin.
typedef struct OpenAxeCaptureAnalysis {
  int32_t delay_samples;
  int32_t end_delay_samples;
  int32_t clock_drift_samples;
  int32_t input_clipped_samples;
  int32_t output_clipped_samples;
  int32_t aligned_length;
  int32_t polarity_inverted;
  int32_t valid;
  float delay_ms;
  float peak_correlation;
  float input_peak_db;
  float output_peak_db;
  float noise_floor_db;
  float snr_db;
  float loudness_db;
  // Appended (keeps earlier offsets): see CaptureAnalysis in capture_align.h.
  int32_t drift_anchor_samples;
  int32_t drift_span_samples;
  int32_t reference_detected;
} OpenAxeCaptureAnalysis;

// Analyzes a mono input/output capture pair. Returns 1 on valid analysis, 0 on
// invalid arguments or failure. Not real-time safe (allocates FFT buffers).
int32_t openaxe_capture_analyze(const float* input, int32_t input_len,
                                const float* output, int32_t output_len,
                                double sample_rate, int32_t max_lag_samples,
                                OpenAxeCaptureAnalysis* out_analysis);

// Generates a deterministic reference sweep/excitation signal. If out_samples
// is NULL, returns the required sample count without writing. Otherwise writes
// up to max_samples and returns the number of samples written.
int32_t openaxe_capture_generate_reference(double sample_rate,
                                           float duration_seconds,
                                           float* out_samples,
                                           int32_t max_samples);

// Generates the short hardware-check probe tone (see GenerateProbeTone). Same
// NULL-size-query / write semantics as openaxe_capture_generate_reference.
int32_t openaxe_capture_generate_probe(double sample_rate,
                                       float duration_seconds,
                                       float* out_samples,
                                       int32_t max_samples);

// Computes Error-to-Signal Ratio between target and prediction buffers.
float openaxe_capture_compute_esr(const float* target, const float* prediction,
                                    int32_t num_samples);

#ifdef __cplusplus
}
#endif
