#pragma once

// iPlug2 plugin wrapping packages/core (issues #125, #126, #127).
// Audio path responsibilities (issue #126):
//   - ProcessBlock is lock-free: no allocation, no mutex, no IO. Only the
//     FTZ/DAZ guard and openaxe_process are on the hot path.
//   - All Tier-2 mutations (topology, model/IR loads, algorithm switches,
//     openaxe_reset) are serialized against ProcessBlock via the suspend
//     handshake below — ported from packages/shared/audio/audio.cpp's
//     AudioIO::BeginSuspend/EndSuspend (fix for #43/#53/#59). ProcessBlock
//     observes suspend_requested_ and silences + bumps suspend_ack_; the
//     control thread waits for that ack before touching the graph.
//   - Host block sizes larger than the last openaxe_reset's max_block_size
//     are handled by chunking inside ProcessBlock (never by re-resetting on
//     the audio thread — that would allocate).
//   - Reported latency is the rig's own (openaxe_get_rig_latency), 0 for most rigs
//     and as built (PLUG_LATENCY). The host is told from OnIdle.
//   - Bus arrangements 1-1 2-2 (core folds mono/stereo itself).

#include <array>
#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "IPlug_include_in_plug_hdr.h"

#include "openaxe/api.h"
#include "openaxe/live_load.h"
#include "openaxe/monitor_tap.h"

#include "editor.h"
#include "host_midi_queue.h"
#include "latency_report.h"

namespace openaxe_vst3 {
class VstBridge;
class HttpServer;
class WebViewSession;
class ScopedX11ErrorTrap;
}

const int kNumPresets = 2;  // Clean Boost, Ambient Swell — generated from same rows as web

class OpenAxePlugin final : public iplug::Plugin {
 public:
  explicit OpenAxePlugin(const iplug::InstanceInfo& info);
  ~OpenAxePlugin() override;

#if IPLUG_DSP
  void ProcessBlock(iplug::sample** inputs, iplug::sample** outputs, int nFrames) override;
  void OnReset() override;
  void OnActivate(bool enable) override;
  void OnParamChange(int paramIdx) override;
  bool SerializeState(iplug::IByteChunk& chunk) const override;
  int UnserializeState(const iplug::IByteChunk& chunk, int startPos) override;
  void ProcessMidiMsg(const iplug::IMidiMsg& msg) override;
  // Main-thread pump. Applies Tier-2 parameter writes the audio thread parked
  // in deferred_writes_ (issue #300 C1).
  void OnIdle() override;
#endif

#ifdef OPENAXE_HAS_WEBVIEW
  void OnUIClose() override;
#endif

#if defined(WEBVIEW_EDITOR_DELEGATE) && defined(OPENAXE_HAS_WEBVIEW)
  // Linux editor shell: iPlug2 hosts its webview only as an editor delegate
  // there (WebKitGTK in a GtkPlug; no IWebViewControl), so the plugin itself
  // is the IWebView. These forward to the same WebViewSession the macOS /
  // Windows IWebViewControl uses — see webview_session.h.
  void OnWebViewReady() override;
  void OnWebContentLoaded() override;
  void OnMessageFromWebView(const char* json) override;
  void* OpenWindow(void* pParent) override;
  void CloseWindow() override;
#endif

  // Portable JSON round-trip (same document as the host chunk, just on disk)
  // — web ↔ desktop ↔ plugin share this. Useful for .json preset import/export
  // and for tests that don't have an IByteChunk.
  bool SavePortableJson(const std::string& path) const;
  int LoadPortableJson(const std::string& path);

  // Missing assets from the last Restore/UnserializeState (#120). Empty when
  // everything resolved; otherwise display names for UI relink affordance.
  std::vector<std::string> GetMissingAssets() const;

  // ── Asset loading (issue #129) ────────────────────────────────────────
  // All Tier-2 (suspended). Prefer in-memory JSON/WAV forms so a restored
  // session never stages a temp file (#47). Size guards before core (#69).
  // Dialog helpers remember last dir per type.
  int LoadNamModelFromPath(int32_t block_id, const std::string& path, std::string* error = nullptr);
  int LoadNamModelFromJson(int32_t block_id, const std::string& json, std::string* error = nullptr);
  int LoadIrWavFromPath(int32_t block_id, const std::string& path, std::string* error = nullptr);
  int LoadIrWavFromBytes(int32_t block_id, const std::vector<uint8_t>& wav_bytes, std::string* error = nullptr,
                         int32_t channel = -1, const openaxe::AssetSource& source = {});
  // Dialog → load (returns LoadResult as int; *error has readable message).
  // Empty path / cancel returns Cancelled without touching the graph.
  int PickAndLoadNamModel(int32_t block_id, std::string* error = nullptr);
  int PickAndLoadIrWav(int32_t block_id, std::string* error = nullptr);
  // For UI display: sample rate / loudness / slim breakpoints etc.
  // Returns false when block has no model.
  bool GetModelInfo(int32_t block_id, double* out_sample_rate, int* out_has_loudness,
                    double* out_loudness_db, int* out_is_slimmable, int* out_bp_count) const;

  // Report a parameter the *editor* changed to the host (issue #300 E5).
  //
  // HandleSetParam wrote straight to the core, so the host never learned that
  // anything moved: turning a knob in the plugin's own UI recorded no
  // automation, showed no movement in the DAW's parameter list, and could be
  // overwritten by the host's stale value on the next block. Automation you can
  // read but not write is only half a parameter surface.
  //
  // `block` and `param_index` are the core's own; this resolves them to a host
  // parameter id through the automation slot map and returns false when the
  // block is not currently bound to a slot (only 15 slots exist, so most blocks
  // in a large rig are not automatable — that is expected, not an error).
  //
  // UI thread only: it drives iPlug2's begin/set/end gesture, which is what
  // hosts latch onto when recording automation.
  bool NotifyHostParamChangedFromUI(int32_t block, int32_t param_index, float real_value);

  // Which of the host's input channels reach the rig ('stereo' | 'l' | 'r' |
  // 'sum'; see input_routing.h). Set from the UI thread, read on the audio
  // thread, so it is one relaxed atomic rather than anything the audio thread
  // could block on. Persisted in the host chunk, since it is part of how the
  // track is set up rather than a UI preference.
  void SetInputChannelModeName(const std::string& name);
  std::string InputChannelModeNameValue() const;

  // Monitor tap for the UI's meters, scope and tuner (issue #300 E4c). The
  // plugin's getTap used to return empty arrays, so anything fed by waveform
  // data read flat inside a DAW. Written by ProcessBlock, read by the bridge on
  // the UI thread; the seqlock inside means the audio thread never waits.
  // The DAW's MIDI since the last call, for the plugin window.
  std::vector<std::array<uint8_t, 3>> DrainHostMidi() { return host_midi_.Drain(); }

  // What the window asked the engine not to act on; nothing once it closes.
  void SetMidiHold(openaxe_vst3::MidiHold hold) { midi_hold_.store(hold, std::memory_order_relaxed); }

  openaxe_vst3::MidiHold HeldMidi() const { return midi_hold_.load(std::memory_order_relaxed); }

  // For what the bridge does to the graph while audio goes on: a host may reset it from
  // another thread. Never held while waiting for ProcessBlock.
  std::unique_lock<std::recursive_mutex> LockGraph() const {
    return std::unique_lock<std::recursive_mutex>(graph_mutex_);
  }

  openaxe::TapFrame ReadTap(bool input, unsigned int max_frames) const {
    return tap_.Read(input, max_frames);
  }

  // Editor shell (issue #132) — webview hosting the shared React app.
  // Exposed for state persistence and host window embedding; the audio path
  // never touches the editor (open/close must not disturb audio).
  openaxe_vst3::editor::Editor& GetEditor();
  const openaxe_vst3::editor::Editor& GetEditor() const;

  // Suspend handshake — control thread only. Mirrors
  // packages/shared/audio/audio.cpp's BeginSuspend/EndSuspend contract (see
  // AudioEngine's Tier 2 docs): BeginSuspend raises suspend_requested_ and
  // waits for ProcessBlock to observe it (bump suspend_ack_), guaranteeing no
  // openaxe_process is in flight before the caller mutates the graph.
  // Returns false on timeout (audio thread stalled); mutation is still safe
  // in that case, matching the desktop fallback of stopping the stream.
  bool BeginSuspend() const;
  void EndSuspend() const;

  // Control-thread helper that mutates the graph under the handshake (e.g. for
  // future model loads / topology edits from the UI thread). Runs `fn` while
  // suspended and resets if sample-rate or block-size changed.
  template <typename Fn>
  void WithSuspend(Fn&& fn) const {
    const bool suspended = BeginSuspend();
    (void)suspended;
    {
      std::lock_guard<std::recursive_mutex> lock(graph_mutex_);
      fn();
    }
    EndSuspend();
  }
  template <typename Fn>
  void WithSuspend(Fn&& fn) {
    static_cast<const OpenAxePlugin*>(this)->WithSuspend(std::forward<Fn>(fn));
  }

  // For loading into the graph while it plays (issue #730).
  openaxe::LiveGraph Live() const {
    openaxe::LiveGraph live;
    live.format = [this](double* rate, int32_t* block) {
      *rate = sample_rate_.load(std::memory_order_acquire);
      *block = max_block_size_.load(std::memory_order_acquire);
    };
    live.run = [this](bool pause, const std::function<void(OpenAxeGraph*)>& call) {
      if (pause) {
        WithSuspend([&] { call(graph_); });
      } else {
        std::lock_guard<std::recursive_mutex> lock(graph_mutex_);
        call(graph_);
      }
    };
    return live;
  }

  private:
   // Tier-2 parameter writes deferred off the audio thread (issue #300 C1).
   // Producer: OnParamChange (audio thread) — lock-free, wait-free, no alloc.
   // Consumer: OnIdle (main thread) — suspends and mutates the graph.
   static constexpr int kNoHostParam = -1;
   // One slot per Tier-2 host param. The schema has a handful (the Amp
   // family's slim_size), so 32 is generous headroom; see
   // QueueDeferredParamWrite for the drop-on-overflow rationale.
   static constexpr size_t kDeferredWriteSlots = 32;
   struct DeferredWrite {
     std::atomic<int> host_id{kNoHostParam};
     std::atomic<float> normalized{0.0f};
     std::atomic<bool> pending{false};
   };
   std::array<DeferredWrite, kDeferredWriteSlots> deferred_writes_{};
   void QueueDeferredParamWrite(int host_id, float normalized);
   void DrainDeferredParamWrites();

   // The rig's latency (issue #723). StoreLatency is what the host reads when it asks;
   // call it with graph_mutex_ held. ReportLatency tells it to ask again.
   openaxe_vst3::LatencyReport latency_report_;
   void StoreLatency();
   void ReportLatency();

   mutable OpenAxeGraph* graph_ = nullptr;
   // A host may reset the graph from another thread than the one that changes it.
   // Never taken by ProcessBlock.
   mutable std::recursive_mutex graph_mutex_;
   // Audio thread only: the host transport's state at the last ProcessBlock,
   // to release synth notes on a stop edge (#593).
   bool transport_was_running_ = false;
   // The host's bar, for the Looper's Sync, and the clicks of its count-in (#718).
   OpenAxeMetronome* metronome_ = nullptr;
   void FollowHostTransport();
   // Read by ProcessBlock on the audio thread, written by OnReset/OnActivate,
   // read by UnserializeState/LoadPortableJson on the main thread — so they
   // must be atomic rather than plain scalars (issue #300 C4).
   mutable std::atomic<double> sample_rate_{48000.0};
   mutable std::atomic<int> max_block_size_{0};
   // openaxe_vst3::InputChannelMode as an int — the header for it is not
   // included here to keep plugin.h free of another dependency, and the enum
   // is a plain 0..3.
   std::atomic<int> input_channel_mode_{0};

   // Channel-conversion scratch, sized in OnReset. Previously these were
   // 2 x 8192 float arrays declared on the audio-thread stack in two separate
   // branches of ProcessBlock — up to ~256 KB of frame that compilers reserve
   // in the prologue, on a thread with a modest stack (issue #300 C2).
   // The core's ABI accepts 1 or 2 channels regardless of graph topology
   // (openaxe/api.h), and PLUG_CHANNEL_IO is "1-1 2-2".
   static constexpr int kMaxChans = 2;
   mutable openaxe::MonitorTap tap_;
   openaxe_vst3::HostMidiQueue host_midi_;
   std::atomic<openaxe_vst3::MidiHold> midi_hold_{openaxe_vst3::MidiHold::kNone};

   mutable std::vector<float> scratch_in_;
   mutable std::vector<float> scratch_out_;
   mutable std::vector<float> scratch_click_;
   mutable int scratch_frames_ = 0;
   void EnsureScratch(int frames) const;

   // Suspend handshake state — same shape as RtCallbackState::suspend +
   // suspended_callbacks in packages/shared/audio/audio.h. Audio thread only reads
   // suspend_requested_ and bumps suspend_ack_; control thread only writes
   // suspend_requested_ and waits on suspend_ack_.
   mutable std::atomic<bool> suspend_requested_{false};
   mutable std::atomic<unsigned> suspend_ack_{0};
   // Up by one when ProcessBlock is entered and again when it returns, so odd inside it.
   std::atomic<uint64_t> process_steps_{0};
   // process_steps_ when a suspend last found the host not processing.
   static constexpr uint64_t kNotIdle = ~uint64_t{0};
   mutable std::atomic<uint64_t> idle_at_{kNotIdle};

   // Editor shell — owned here, borrowed graph pointer (no audio thread touch
   // on open/close). Mutable so SerializeState (const) can read editor size
   // for chunk inclusion.
   mutable std::unique_ptr<openaxe_vst3::editor::Editor> editor_;

   // Webview bridge + loopback HTTP server for the React UI (like desktop's
   // HttpServer). Serves apps/web/dist over 127.0.0.1 so WKWebView can load
   // it with subresources (file:// is sandboxed). The bridge exposes the same
   // window.openAxe.* surface the desktop does.
   //
   // Guarded, not just left unused, in the headless configuration: VstBridge
   // and HttpServer are only forward-declared here, and std::unique_ptr needs
   // the complete type to instantiate its deleter at destruction. Leaving the
   // members in place without the webview fails to compile with
   // "invalid application of 'sizeof' to an incomplete type".
#ifdef OPENAXE_HAS_WEBVIEW
   std::unique_ptr<openaxe_vst3::VstBridge> bridge_;
   // The UI server is process-wide (openaxe_vst3::SharedUiServer), not owned
   // per instance — this only records whether this instance holds a reference
   // to release.
   bool uiServerAcquired_ = false;
   unsigned short uiPort_ = 0;
   std::string uiRoot_;
#if defined(WEBVIEW_EDITOR_DELEGATE)
   std::unique_ptr<openaxe_vst3::WebViewSession> webSession_;
   // Held from OpenWindow to CloseWindow - see OpenAxePlugin::OpenWindow.
   std::unique_ptr<openaxe_vst3::ScopedX11ErrorTrap> editorTrap_;
#endif
#endif
};
