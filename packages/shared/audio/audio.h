#pragma once

#include <array>
#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "openaxe/api.h"
#include "openaxe/tap_sample.h"

// Forward-declared rather than #including miniaudio.h: the single-header
// backend lives in third_party/miniaudio, and anything that just #includes
// this header - the tests - must not need its full definition, only these
// type names behind a unique_ptr (fine without a complete type - see
// audio.cpp, which defines MINIAUDIO_IMPLEMENTATION and includes the real
// header, for every actual use). Only ma_context/ma_device are named here:
// both are tagged structs in miniaudio.h (`typedef struct ma_context
// ma_context`), so a plain struct forward works. The other miniaudio types
// used in audio.cpp (ma_device_info, ma_device_id, ma_device_notification)
// are anonymous typedefs with no tag and cannot be forward-declared, so they
// never appear in this header.
struct ma_context;
struct ma_device;

// The audio I/O layer of the shells that own a device (desktop, and the planned
// mobile apps; issue #15 M1, shared since #560): a thin wrapper over
// miniaudio (public domain / MIT-0, single header, no dependencies) that
// opens a low-latency full-duplex stream and drives the shared C++ DSP
// core's openaxe_graph directly from the real-time callback - same process,
// zero IPC, no Web Audio anywhere in the path.
//
// Previously wrapped JUCE's juce_audio_devices, then RtAudio before that.
// JUCE modules are AGPLv3-or-commercial, so any closed-source Pro desktop
// binary using them needs a paid JUCE licence; miniaudio removes the last
// copyleft component from the desktop shell (issue #374). The RtAudio
// CoreAudio-backend crash (garbage input pointer during its internal duplex
// bridging) does not apply: miniaudio ships its own from-scratch
// per-platform backends with basic duplex drift compensation between
// independently-clocked capture/render devices.
//
// Platform backends, selected at context init (see the ctor):
//   macOS   CoreAudio
//   Windows WASAPI (shared mode; exclusive is a future opt-in)
//   Linux   ALSA + PulseAudio + JACK (same order miniaudio probes)
//   Android AAudio, then OpenSL ES
//
// Real-time thread priority is handled by the backend itself.

namespace openaxe_desktop {

// Mirrors the web app's IODevice (apps/web/src/state/ioStore.ts): an id and a
// label per endpoint. miniaudio identifies devices by ma_device_id struct,
// but the id here is a hash of the name (see HashDeviceId in audio.cpp) -
// stable within a session and, incidentally, across relaunches, but the JS
// layer already treats device ids as ephemeral/not persisted across sessions
// (see ioStore.ts), so that's not a requirement.
struct AudioDeviceInfo {
  unsigned int id = 0;  // hash of the device name - see HashDeviceId
  std::string name;
  bool is_default = false;
  int input_channels = 0;
  int output_channels = 0;
  unsigned int preferred_sample_rate = 0;
  std::string api;  // e.g. "CoreAudio", "WASAPI", "ALSA", "PulseAudio", "JACK"
  // Directions the device provides. ListDevices() enumerates the union of
  // every backend-reported name and records which directions each has, so a
  // true duplex device sets both, while an interface exposed under separate
  // input/output names (e.g. the FM3) may set only one here and be paired up
  // at Open() time.
  bool is_input = true;
  bool is_output = true;
};

// Android-specific audio properties from AudioManager (issue #562).
struct AndroidAudioProperties {
  unsigned int native_sample_rate = 0;  // PROPERTY_OUTPUT_SAMPLE_RATE
  unsigned int frames_per_buffer = 0;   // PROPERTY_OUTPUT_FRAMES_PER_BUFFER
  bool supports_unprocessed = false;    // PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED
};

// One audio endpoint reported by Android's AudioManager.getDevices() (issue #562).
// AAudio cannot enumerate devices natively in C++; Kotlin pushes this table and
// AudioIO::Open() passes android_id through ma_device_id.aaudio.
struct AndroidAudioDevice {
  int32_t android_id = 0;
  std::string name;
  bool is_input = false;
  bool is_output = false;
  bool is_default = false;
  int input_channels = 0;
  int output_channels = 0;
  unsigned int preferred_sample_rate = 48000;
};

void SetAndroidAudioProperties(const AndroidAudioProperties& props);
AndroidAudioProperties GetAndroidAudioProperties();
void SetAndroidAudioDevices(std::vector<AndroidAudioDevice> devices);
std::vector<AndroidAudioDevice> GetAndroidAudioDevices();

// Which of the input device's channels actually feed the rig.
//
// A guitar is one cable on a stereo pair: it arrives on one side while the
// other side is silence (or a second instrument), so feeding the pair through
// untouched runs the rig on a half-silent signal - one-sided output that is
// not what the player wants and not what the web app does either.
//
// These mirror the web's modes exactly (see buildChannelRouter in
// apps/web/src/hooks/useAudioEngine.ts) and the VST3's InputChannelMode (see
// packages/vst3/src/input_routing.h), so the same ioStore choice means the
// same thing in a browser tab, in a DAW, and in this shell:
//
//   kStereo — pass the input through untouched.
//   kLeft   — channel 1 only, as mono.
//   kRight  — channel 2 only, as mono.
//   kSum    — both channels averaged to mono.
//
// "As mono" means one channel handed to openaxe_process, which the core
// duplicates to both of its internal channels - centered stereo out.
enum class InputChannelMode { kStereo = 0, kLeft = 1, kRight = 2, kSum = 3 };

// Output channel routing across physical device channels:
//   kStereo — route stereo rig (L, R) onto output_channel_l / output_channel_r.
//   kMono   — sum stereo rig to mono onto output_channel_l (other channels muted).
//   kSum    — sum stereo rig to mono onto both output_channel_l and output_channel_r.
enum class OutputChannelMode { kStereo = 0, kMono = 1, kSum = 2 };

// Maps the UI's ioStore strings ('stereo' | 'l' | 'r' | 'sum' | 'chN' | 'pairA-B') to a mode.
// Legacy capture send codes (0=Out 1, 1=Out 2, 2=Out 1+2, 3=Out 3, 4=Out 4,
// 5=Out 3+4) -> output channel bitmask. Returns 0 for an unknown code.
uint32_t CaptureSendMaskFromLegacy(int code);

InputChannelMode InputChannelModeFromName(const std::string& name);

// The audio callback state + handler. A free function + plain struct so the
// DSP-in-callback wiring is directly unit-testable without hardware (tests
// call RtProcessCallback with fake buffers).
struct RtCallbackState {
  OpenAxeGraph* graph = nullptr;  // owned by the app; guarded by graph_ready
  // Backing-track player (issue #205), owned by AudioIO. Rendered after the
  // graph into the same output buffers; null in unit tests that don't set it.
  OpenAxePlayer* player = nullptr;
  // Mixer channel of the loaded track: true = TABS (a rendered score or its
  // recording shares this player), false = PLAYER.
  std::atomic<bool> player_on_tabs{false};
  // Built-in C++20 SoundFont2 tab synth, rendered right after player.
  OpenAxeMidiSynth* synth = nullptr;
  // Core metronome & global mixer (issues #700, #697).
  OpenAxeMetronome* metronome = nullptr;
  OpenAxeGlobalMixer* global_mixer = nullptr;
  std::atomic<bool> graph_ready{false};
  // Pause flag set by the control thread while it mutates the graph (topology
  // edits, NAM model loads, algorithm swaps). The audio callback, on observing
  // it, writes silence and bumps suspended_callbacks - the control thread waits
  // for that bump so it knows no openaxe_process is still in flight before
  // touching the graph. See AudioIO::BeginSuspend/EndSuspend.
  std::atomic<bool> suspend{false};
  std::atomic<unsigned int> suspended_callbacks{0};
  std::atomic<unsigned int> callbacks{0};
  std::atomic<unsigned int> frames_processed{0};
  // The device callback's clock (issue #594): steady_clock ns at the top of
  // the latest device callback, its frame count and the device rate. The
  // MIDI input thread schedules synth notes against it (ScheduleMidiOffset in
  // midi_input.h). clock_start_ns == 0 until the first callback.
  std::atomic<int64_t> clock_start_ns{0};
  std::atomic<uint32_t> clock_frames{0};
  std::atomic<uint32_t> clock_rate{0};

  // Set by AudioIO's device error callback (a different thread - see
  // AudioIO::HandleStreamError) when the stream hits a runtime error after
  // opening, most commonly a device disconnect: a second process (e.g.
  // a browser tab also using the same physical mic/speakers) forcing the OS
  // to reconfigure a device this stream is mid-callback on. The callback
  // checks this exactly like `suspend` - writes silence and stops calling
  // openaxe_process - so it never keeps reading/writing buffers against
  // input_channels/output_channels that may no longer match what the backend
  // is actually handing it. Cleared only by the next successful Open().
  std::atomic<bool> stream_error{false};

  // Maximum physical channels deinterleaved per direction by AudioIO.
  static constexpr int kMaxIoChannels = 16;

  // Actual channel counts of the open stream, set by AudioIO::Open before the
  // stream starts.
  int input_channels = 2;
  int output_channels = 2;

  // Input channel routing (the web UI's ioStore.inputChannel, default 'l').
  // Supports 'l', 'r', 'stereo', 'sum', plus arbitrary 'chN' / 'pairA-B' on
  // multi-channel interfaces via atomic channel indices.
  std::atomic<int> input_channel_mode{static_cast<int>(InputChannelMode::kLeft)};
  std::atomic<int> input_channel_l{0};
  std::atomic<int> input_channel_r{1};

  // Output channel routing (the web UI's ioStore.outputChannel, default 'stereo').
  // Allows sending the stereo rig to specific output channels (e.g. Ch 3+4 or mono Ch 3).
  std::atomic<int> output_channel_mode{static_cast<int>(OutputChannelMode::kStereo)};
  std::atomic<int> output_channel_l{0};
  std::atomic<int> output_channel_r{1};

  // Scratch buffers used when output channel routing remaps the stereo rig
  // onto higher channels or mono outputs without mutating driver buffers.
  std::array<std::vector<float>, 2> out_scratch;

  // Hardware Send outputs (issue #566): openaxe_process_io overwrites one
  // buffer per device output channel, which the callback then mixes into
  // the device output on top of the rig's main pair.
  std::array<std::vector<float>, kMaxIoChannels> hw_out_scratch;

  // Scratch buffers for OpenAxeGlobalMixer (issues #700, #697): pre-allocated
  // in SetGraph so the real-time callback never allocates.
  static constexpr int kMaxRailOutputs = 4;
  std::array<std::vector<float>, 2> met_scratch;
  std::array<std::vector<float>, 2> plr_scratch;
  std::array<std::vector<float>, 2> tab_scratch;
  std::array<std::vector<float>, kMaxRailOutputs> rig_port_l;
  std::array<std::vector<float>, kMaxRailOutputs> rig_port_r;
  std::array<std::vector<float>, kMaxRailOutputs> mix_out_l;
  std::array<std::vector<float>, kMaxRailOutputs> mix_out_r;

  // Input TRIM (the web UI's ioStore.inputGain), 1 = unity. The web engine
  // applies this with a GainNode between the input source and the rig; the
  // desktop shell owns its own device I/O, so it applies the same scalar here
  // instead (issue #115). Scaling happens before both openaxe_process and
  // the monitor tap, so the input meter and tuner see post-trim signal exactly
  // as they do on the web (where they hang off the GainNode's output).
  //
  // Atomic because the UI thread writes it while the audio thread reads it;
  // the callback never scales the backend's own input buffers in place (those
  // belong to the driver) - it copies into in_scratch, which is sized by
  // SetGraph on a non-audio thread so the callback never allocates.
  std::atomic<float> input_gain{1.0f};
  std::array<std::vector<float>, 2> in_scratch;

  // DI audition — replaces live input when playing (issue #273). The UI
  // thread writes di_buffer/di_playing via SetDIBuffer/PlayDI/StopDI;
  // the audio thread only reads when di_playing is true, so no lock is
  // taken on the real-time path. Loads happen while stopped, so the
  // audio thread never sees a torn write.
  std::vector<float> di_buffer;  // mono, graph sample rate
  std::atomic<size_t> di_pos{0};
  std::atomic<bool> di_playing{false};
  std::atomic<bool> di_loop{true};

  // DI recording: a mono take of the live input before TRIM, so playing it back
  // (which applies TRIM) sounds as it did live. The rig keeps playing. The
  // callback writes di_rec_buffer up to di_rec_pos and never allocates;
  // di_rec_busy lets StopDIRecording wait for a callback that is still writing.
  std::vector<float> di_rec_buffer;
  std::atomic<size_t> di_rec_pos{0};
  std::atomic<int> di_rec_mode{0};  // an InputChannelMode
  std::atomic<int> di_rec_ch_l{0};
  std::atomic<int> di_rec_ch_r{1};
  std::atomic<float> di_rec_peak{0.0f};  // since the last status
  std::atomic<bool> di_rec_active{false};
  std::atomic<bool> di_rec_busy{false};

  // Monitor tap: ring buffers holding the most recent input (pre-graph) and
  // output (post-graph) stereo frames, captured by the audio thread and read
  // by the UI/control thread to drive facade analysers (block/input meters,
  // the tuner). Capacity is a full FFT window - the tuner's autocorrelation
  // needs ~4096 samples at 48kHz to resolve low bass.
  //
  // Guarded by a seqlock (tap_seq), not a mutex: the audio thread is the sole
  // writer and must never block on anything a non-real-time thread could hold
  // (a reader's resize()/copy behind a plain mutex is exactly the kind of
  // unbounded work that can stall or glitch the audio callback - see issue
  // #43). tap_seq is odd while a write is in progress, even otherwise; readers
  // retry if they observe odd or see the value change mid-read. Everything it
  // guards is a relaxed atomic, because a read that will be retried still
  // overlaps the write. packages/shared/src/monitor_tap.cpp is the plugin's copy
  // of this ring: mirror changes there.
  static constexpr unsigned int kTapCapacity = 4096;
  std::atomic<uint64_t> tap_seq{0};
  std::array<std::vector<openaxe::TapSample>, 2> tap_in;   // [0]=L, [1]=R, pre-graph
  std::array<std::vector<openaxe::TapSample>, 2> tap_out;  // [0]=L, [1]=R, post-graph
  // What the tuner listens to: tap_in's signal, or rail input `tuner_port`
  // when the UI points the tuner at IN 2..4.
  std::array<std::vector<openaxe::TapSample>, 2> tap_tuner;
  std::array<std::vector<float>, 2> tuner_scratch;
  std::atomic<int> tuner_port{0};
  std::atomic<unsigned int> tap_write_pos{0};  // ring write index
  std::atomic<unsigned int> tap_count{0};      // min(total written, capacity)

  // Hardware duplex capture (issue #503): pre-allocated by StartHardwareCapture
  // while capture_active == false; real-time callback reads capture_send and
  // writes capture_recorded with zero allocation or locks.
  std::vector<float> capture_send;
  std::vector<float> capture_recorded;
  std::atomic<size_t> capture_pos{0};
  std::atomic<size_t> capture_total_frames{0};
  // Bitmask of 0-based output channels that receive the reference signal
  // (bit 0 = Out 1, bit 1 = Out 2, ... up to kMaxIoChannels).
  std::atomic<uint32_t> capture_send_mask{0x1};
  // 0-based input channel recorded as the return.
  std::atomic<int> capture_return_channel{0};
  std::atomic<float> capture_send_gain{1.0f};
  std::atomic<float> capture_live_peak{0.0f};
  std::atomic<uint32_t> capture_clip_count{0};
  std::atomic<bool> capture_active{false};
  std::atomic<bool> capture_done{false};
};

// A copy of the tap window, oldest-to-newest.
struct TapFrame {
  std::vector<float> l;
  std::vector<float> r;
  unsigned int frames = 0;
};

// Read up to `max_frames` of the most recent input (`input=true`) or output
// (`input=false`) frames from the ring buffer, oldest-to-newest. Lock-free
// (seqlock): never blocks, and never blocks the audio thread either - it only
// retries its own copy if the writer was mid-update.
TapFrame ReadTap(const RtCallbackState& state, bool input, unsigned int max_frames);
// The tuner's input (see RtCallbackState::tap_tuner), read the same way.
TapFrame ReadTunerTap(const RtCallbackState& state, unsigned int max_frames);

// The real-time audio callback. Runs on the audio thread: allocates nothing,
// only calls openaxe_process(). If no graph is attached yet it writes
// silence to the output. Backend-agnostic (plain buffer pointers), called
// from AudioIO's miniaudio data callback in audio.cpp.
int RtProcessCallback(void* output_buffer, void* input_buffer, unsigned int n_frames,
                      void* user_data);

class AudioIO {
 public:
  AudioIO();
  ~AudioIO();

  AudioIO(const AudioIO&) = delete;
  AudioIO& operator=(const AudioIO&) = delete;

  // Enumerate every audio endpoint (input and/or output), recording which
  // direction(s) each provides independently. A single physical interface may
  // appear under one shared name for both directions (true duplex) or under
  // separate input/output names; both show up. Open() accepts an input
  // endpoint and an output endpoint that need not be the same device (see
  // Open()'s duplex init - the old RtAudio CoreAudio crash doing this, issue
  // #53, does not apply to miniaudio's own CoreAudio backend). Never throws.
  std::vector<AudioDeviceInfo> ListDevices() const;

  // Open a full-duplex stream. input_device/output_device are the ids
  // ListDevices() returned (see AudioDeviceInfo::id); pass 0xFFFFFFFF
  // (kDefaultDeviceId) for the platform default input/output - Open()
  // resolves it to the actual default device before opening. Up to 2 input
  // channels are opened (the rig is stereo internally); which of them feed
  // the rig is SetInputChannelMode's job, below. Returns false on failure
  // (see LastError).
  //
  // Latency:
  // - buffer_frames is the block size to request; the backend may adjust it
  //   (read BufferFrames() afterwards for what it actually granted).
  // - buffer_frames == kLowestLatencyBuffer (0) asks the backend for the
  //   smallest block the device supports (64 frames - the minimum practical
  //   duplex period). That is the lowest achievable round-trip, but a heavy
  //   NAM model can overrun a very small block, so it stays an explicit
  //   opt-in rather than the default.
  // - sample_rate falls back to the device's preferred rate when the
  //   requested one isn't in its supported list, which both avoids an open
  //   failure and keeps the OS from resampling underneath us (miniaudio
  //   resamples in-app when the two sides disagree).
  static constexpr unsigned int kLowestLatencyBuffer = 0;
  bool Open(unsigned int input_device, unsigned int output_device, double sample_rate,
            unsigned int buffer_frames);
  // Stop (if running) and close the stream.
  void Close();
  bool IsOpen() const;
  bool IsRunning() const;

  // Attach the DSP graph driven from the audio callback. Calls
  // openaxe_reset (not real-time safe) so it must be called before
  // Start(), from a non-audio thread. Passing nullptr detaches.
  void SetGraph(OpenAxeGraph* graph, double sample_rate, unsigned int max_block_size);

  // Backing-track player (issue #205). Lives as long as this AudioIO; its
  // Tier-2 calls (load_begin/unload) need the same suspend handshake as
  // graph mutations - see StudioBridge::HandlePlayer.
  OpenAxePlayer* Player() const { return state_.player; }
  void SetPlayerOnTabs(bool on_tabs) {
    state_.player_on_tabs.store(on_tabs, std::memory_order_relaxed);
  }
  // Built-in C++20 SoundFont2 tab synth. Same lifecycle/suspend contract as Player().
  OpenAxeMidiSynth* Synth() const { return state_.synth; }
  OpenAxeMetronome* Metronome() const { return state_.metronome; }
  OpenAxeGlobalMixer* GlobalMixer() const { return state_.global_mixer; }

  // Input TRIM applied to the incoming signal before the graph and before the
  // monitor tap (see RtCallbackState::input_gain). 1 = unity. Safe to call
  // from any thread at any time, including while the stream is running -
  // it's a single atomic store, no suspend handshake needed.
  void SetInputGain(float gain);
  // Rail input (0..3) the tuner tap follows. Safe from any thread.
  void SetTunerPort(int port);
  float InputGain() const;

  // Input channel routing: which of the device's input channels feed the rig
  // ('stereo' | 'l' | 'r' | 'sum' - the ioStore strings the UI persists).
  // Mirrors the web's buildChannelRouter and the VST3's setInputChannel, so
  // the same picker means the same thing everywhere. Safe to call from any
  // thread at any time, including while the stream is running - like the
  // input gain it's a single atomic store, no suspend handshake needed. An
  // unknown mode degrades to stereo passthrough (see InputChannelModeFromName).
  void SetInputChannelMode(const std::string& mode);
  // The active routing as an ioStore string, for diagnostics.
  std::string InputChannelModeName() const;

  // Output channel routing: which of the device's output channels receive the
  // rig output ('stereo' | 'l' | 'r' | 'sum' | 'chN' | 'pairA-B').
  void SetOutputChannelMode(const std::string& mode);
  std::string OutputChannelModeName() const;

  // DI audition (issue #273): replaces live input with a looping buffer
  // when active, still through input_gain and the graph.
  void SetDIBuffer(const std::vector<float>& samples);
  void PlayDI(bool loop);
  void StopDI();
  bool IsDIPlaying() const;

  // DI recording: `channel` is an input channel mode ("l", "sum", "ch3", ...).
  // It ends by itself after `max_seconds`.
  struct DIRecordingStatus {
    bool active = false;
    size_t frames = 0;
    double sample_rate = 48000.0;
    float peak = 0.0f;  // since the last call
  };
  bool StartDIRecording(const std::string& channel, double max_seconds);
  DIRecordingStatus GetDIRecordingStatus();
  // Ends the recording and hands over what there is. Empty when there is none.
  std::vector<float> StopDIRecording(double* sample_rate);

  // Hardware duplex capture / re-amping (issue #503).
  struct HardwareCaptureStatus {
    bool active = false;
    bool done = false;
    size_t pos = 0;
    size_t total = 0;
    float live_peak = 0.0f;
    uint32_t clip_count = 0;
    double sample_rate = 48000.0;
  };
  // `send_mask`: bitmask of output channels to drive; `return_channel`: input
  // channel to record. Both are validated against the open stream.
  bool StartHardwareCapture(const std::vector<float>& reference, uint32_t send_mask,
                            int return_channel, float send_gain);
  void StopHardwareCapture();
  HardwareCaptureStatus GetHardwareCaptureStatus() const;
  bool TakeHardwareCaptureData(std::vector<float>& out_send,
                               std::vector<float>& out_recorded,
                               double& out_sample_rate);

  // Start/stop the stream. Start() arms the callback's graph pointer, so it
  // is not real-time safe; call it from the UI thread before audio flows.
  bool Start();
  bool Stop();

  // Suspend/resume the audio callback around graph mutations. BeginSuspend
  // blocks until a callback has observed the pause (so any in-flight
  // openaxe_process has fully returned), then the caller may safely run
  // openaxe_* topology/model/algorithm calls. EndSuspend lifts the pause.
  // Both are no-ops thread-safely if the stream isn't running. BeginSuspend
  // returns false only if it timed out waiting (it force-stops the stream
  // first, so mutating the graph is still safe afterwards).
  bool BeginSuspend();
  void EndSuspend();

  // Run `task` only if the stream is stopped, and keep it from starting until
  // the task returns, so the task may call openaxe_process itself. Returns false,
  // without running it, when audio is flowing. The task must not call AudioIO.
  bool RunWhileStopped(const std::function<void()>& task);

  double SampleRate() const;
  // The device callback's clock (see RtCallbackState::clock_start_ns).
  // Lock-free; callable from any thread.
  void CallbackClock(int64_t* start_ns, uint32_t* frames, uint32_t* rate) const;
  unsigned int BufferFrames() const;
  std::string LastError() const;

  // True (and clears the flag) if the stream hit a runtime error since the
  // last call - see RtCallbackState::stream_error. The caller (the bridge,
  // polled from the JS layer) is expected to Stop()/Close() the now-silent
  // stream and surface `message`; it must not call Stop/Close from inside
  // the device error callback itself (may run on a non-owning thread mid
  // teardown - see HandleStreamError).
  bool TakeStreamError(std::string* message);

  // Diagnostics (also surfaced to the UI via the M2 bridge): number of
  // callbacks and sample frames processed since the stream opened.
  unsigned int CallbackCount() const { return state_.callbacks.load(); }
  unsigned int FramesProcessed() const { return state_.frames_processed.load(); }

  // Copy of the monitor tap (see ReadTap). Safe from any thread.
  TapFrame GetTap(bool input, unsigned int max_frames) const {
    return ReadTap(state_, input, max_frames);
  }
  TapFrame GetTunerTap(unsigned int max_frames) const { return ReadTunerTap(state_, max_frames); }

  // The OS/device-reported I/O latency in frames (0 if no stream is open).
  long StreamLatencyFrames() const;

 private:
  // miniaudio data callback trampoline: deinterleaves the backend's
  // interleaved f32 frames into per-channel pointers, forwards to
  // RtProcessCallback, then interleaves the result back. Defined in audio.cpp.
  static void DataCallback(struct ma_device* p_device, void* p_output, const void* p_input,
                           unsigned int frame_count);
  // miniaudio notification callback trampoline: forwards reroute /
  // interruption events to HandleStreamError. Never stops/closes the stream
  // itself - only records the error for TakeStreamError to pick up later.
  // Takes void so this header never needs ma_device_notification (an
  // anonymous typedef in miniaudio.h that cannot be forward-declared).
  static void NotificationCallback(const void* p_notification);

  // Recorded on the device (notification callback); miniaudio invokes it from
  // whichever internal thread noticed the problem - not necessarily the audio
  // thread, and not synchronized with io_mutex_. Never opens/closes/starts/
  // stops the stream itself - only records the error for TakeStreamError to
  // pick up later from a normal caller thread. Only reroute/interruption
  // notifications are treated as real errors (an explicit Stop() also fires a
  // stopped notification, which is not an error).
  void HandleStreamError(const std::string& text);

  // Hashes a device name into the stable-within-a-session numeric id
  // AudioDeviceInfo::id/Open() use (see audio.h's top comment). Pure
  // function, defined in audio.cpp.
  static unsigned int HashDeviceId(const std::string& name);

  // Resolves an id (from ListDevices() or the kDefaultDevice sentinel) back
  // to the device name it came from, by freshly re-enumerating - never
  // relies on a cached id->name table, so it can't go stale between a
  // ListDevices() call and the Open() that follows it. Returns false (name
  // untouched) if no currently-present device matches.
  bool ResolveDeviceName(unsigned int id, bool input, std::string* name) const;

  // The miniaudio context (selected backends per platform, constructed once
  // in the ctor). Mutable so ListDevices()/ResolveDeviceName can stay const
  // even though enumeration isn't const. Null when context init failed -
  // every method degrades to empty/false rather than crashing.
  std::unique_ptr<struct ma_context> context_;
  bool context_ok_ = false;

  // Serializes stream control (Open/Close/Start/Stop) and BeginSuspend's
  // stop() against queries, since the webview thread and the control thread
  // both call into this object. Never taken by the audio callback.
  mutable std::mutex io_mutex_;

  // Declared BEFORE device_ so it is destroyed LAST. The audio callback and
  // the webview bridge both reach into this struct by reference; its lifetime
  // must outlive both the miniaudio audio thread (owned by device_) and any
  // in-flight callback. Destroying it first freed the tap/in_scratch vectors
  // while a still-referencing thread could touch them - the exit-time heap
  // corruption (free_list_checksum_botch) / use-after-free in the bridge.
  RtCallbackState state_;

  // Created fresh by Open(), destroyed by Close(). Mutable for the same
  // reason as context_ (StreamLatencyFrames() etc. stay const). The
  // deinterleave scratch (ma_in_/ma_out_) is sized by Open() on a non-audio
  // thread so the data callback never allocates; the callback processes in
  // chunks if a backend ever hands it more frames than the scratch holds.
  mutable std::unique_ptr<struct ma_device> device_;
  mutable std::array<std::vector<float>, RtCallbackState::kMaxIoChannels> ma_in_;
  mutable std::array<std::vector<float>, RtCallbackState::kMaxIoChannels> ma_out_;

  unsigned int input_device_id_ = 0;
  unsigned int output_device_id_ = 0;
  double sample_rate_ = 48000.0;
  unsigned int buffer_frames_ = 128;
  std::string last_error_;
  double di_rec_rate_ = 48000.0;

  // Separate from io_mutex_ - HandleStreamError must never risk blocking on
  // a lock an Open()/Close() call already holds while tearing the stream
  // down, since miniaudio may invoke it from within that same teardown.
  mutable std::mutex error_mutex_;
  bool has_pending_stream_error_ = false;
  std::string pending_stream_error_;

#if defined(__ANDROID__)
  // Dynamic ADPF performance hint session (API 33+, loaded via dlsym) plus
  // BIG-core CPU affinity mask computed in Open() so the AAudio callback
  // thread runs on performance cores instead of little cores (issue #562).
  std::atomic<void*> adpf_session_{nullptr};
  std::atomic<int32_t> adpf_tid_{0};
  int64_t adpf_target_ns_ = 0;
  std::vector<int> big_core_ids_;
  void CloseAdpfSession();
#endif
};

}  // namespace openaxe_desktop
