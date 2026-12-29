#include "audio.h"

// On Windows, windows.h (pulled in by miniaudio.h) defines function-like
// min/max macros that break std::min/std::max on MSVC (error C2589). JUCE's
// CMake setup defined NOMINMAX for us; now we define it ourselves before
// anything can include windows.h. The CMake WIN32 compile definition below
// is the primary guard - this covers any other include path.
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#endif

#define MINIAUDIO_IMPLEMENTATION
#include "miniaudio.h"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <map>
#include <mutex>
#include <thread>
#include <utility>

#if defined(__ANDROID__)
#include <dlfcn.h>
#include <fstream>
#include <sched.h>
#include <unistd.h>
#endif

#include "platform.h"

namespace openaxe_desktop {

namespace {
// Sizes the monitor-tap ring buffers. Called from a non-audio thread
// (SetGraph/Open) so the audio thread never allocates.
void InitTap(RtCallbackState& state) {
  for (auto& ch : state.tap_in) ch.assign(RtCallbackState::kTapCapacity, 0.0f);
  for (auto& ch : state.tap_out) ch.assign(RtCallbackState::kTapCapacity, 0.0f);
  for (auto& ch : state.tap_tuner) ch.assign(RtCallbackState::kTapCapacity, 0.0f);
}

// Captures the most recent in/out frames into the ring buffer. Runs on the
// audio thread; wait-free (seqlock write side - see RtCallbackState::tap_seq).
// `tuner` is the input the tuner follows; null means the primary input.
void CaptureTap(RtCallbackState& state, const float* const* in, float* const* out,
                unsigned int n_frames, const float* const* tuner = nullptr) {
  // Uninitialized tap buffers (e.g. in unit tests that don't go through
  // SetGraph) are never written - the audio thread must not allocate.
  if (state.tap_in[0].size() != RtCallbackState::kTapCapacity) return;
  // Mark "write in progress" (odd) before touching the ring buffer, and
  // "stable" (even) after. The fence keeps the ring writes from becoming
  // visible before the odd value: a release on the increment itself would only
  // order what comes before it, which ARM64 takes advantage of. It pairs with
  // the acquire fence in ReadTapRing, so a reader who observes the same even
  // sequence either side of its own read has a consistent snapshot. No lock is
  // ever taken here - this thread never waits on a reader, no matter how long
  // the reader takes.
  const float* const* tuner_src = tuner ? tuner : in;
  const bool has_tuner = state.tap_tuner[0].size() == RtCallbackState::kTapCapacity;
  state.tap_seq.fetch_add(1, std::memory_order_relaxed);
  std::atomic_thread_fence(std::memory_order_release);
  const unsigned int cap = RtCallbackState::kTapCapacity;
  const unsigned int write_pos = state.tap_write_pos.load(std::memory_order_relaxed);
  const unsigned int count = state.tap_count.load(std::memory_order_relaxed);
  for (unsigned int i = 0; i < n_frames; ++i) {
    const unsigned int idx = (write_pos + i) % cap;
    if (in && in[0]) state.tap_in[0][idx] = in[0][i];
    if (in && in[1]) state.tap_in[1][idx] = in[1][i];
    if (has_tuner && tuner_src && tuner_src[0]) state.tap_tuner[0][idx] = tuner_src[0][i];
    if (has_tuner && tuner_src && tuner_src[1]) state.tap_tuner[1][idx] = tuner_src[1][i];
    if (out && out[0]) state.tap_out[0][idx] = out[0][i];
    if (out && out[1]) state.tap_out[1][idx] = out[1][i];
  }
  state.tap_write_pos.store((write_pos + n_frames) % cap, std::memory_order_relaxed);
  state.tap_count.store(std::min(cap, count + n_frames), std::memory_order_relaxed);
  state.tap_seq.fetch_add(1, std::memory_order_release);
}

// Sentinel meaning "platform default device" for Open().
constexpr unsigned int kDefaultDevice = 0xFFFFFFFFu;

// Smallest duplex period used for kLowestLatencyBuffer (0): the minimum
// practical full-duplex block. A heavy NAM model can overrun a block this
// small, so it stays an explicit opt-in rather than the default.
constexpr unsigned int kMinPeriodFrames = 64;
// Conversion scratch capacity: covers any backend period with headroom. Sized
// on non-audio threads (Open); the data callback chunks if a backend ever
// hands it more than this.
constexpr unsigned int kMaScratchCap = 8192;

const char* BackendApiName(ma_backend backend) {
  const char* name = ma_get_backend_name(backend);
  return (name && name[0] != '\0') ? name : "miniaudio";
}

// Max channels across a device's native formats. An entry with channels == 0
// means "any channel count supported" - treat as stereo-capable (2). Zero
// entries (no detailed info) also means unknown: assume stereo-capable so the
// device still opens rather than being skipped.
//
// NOTE: miniaudio reports one nativeDataFormats list per device, shared across
// both directions, so this is a best-effort upper bound rather than a
// per-direction probe (JUCE used to create each device to ask). A rare duplex
// interface advertising 2ch-out / 1ch-in under one info is reported as 2-in;
// Open() then requests 2 capture channels and miniaudio clamps or resamples in
// the callback, so this stays cosmetic (device-list display) rather than a
// hard failure.
int MaxChannelsOf(const ma_device_info& info) {
  if (info.nativeDataFormatCount == 0) return 2;
  int max_ch = 0;
  for (ma_uint32 i = 0; i < info.nativeDataFormatCount; ++i) {
    const ma_uint32 ch = info.nativeDataFormats[i].channels;
    if (ch == 0) return 2;
    max_ch = std::max(max_ch, static_cast<int>(ch));
  }
  return max_ch > 0 ? max_ch : 2;
}

bool SupportsRate(const ma_device_info& info, double rate) {
  if (info.nativeDataFormatCount == 0) return true;
  const auto want = static_cast<ma_uint32>(rate);
  for (ma_uint32 i = 0; i < info.nativeDataFormatCount; ++i) {
    const ma_uint32 sr = info.nativeDataFormats[i].sampleRate;
    if (sr == 0 || sr == want) return true;
  }
  return false;
}

// Device-preferred rate: 48 kHz when offered, else the highest offered, else
// 48 kHz when anything goes (sampleRate == 0 entries) or nothing is known.
unsigned int PreferredRateOf(const ma_device_info& info) {
  if (info.nativeDataFormatCount == 0) return 48000;
  bool any = false;
  unsigned int best = 0;
  for (ma_uint32 i = 0; i < info.nativeDataFormatCount; ++i) {
    const ma_uint32 sr = info.nativeDataFormats[i].sampleRate;
    if (sr == 0) {
      any = true;
      continue;
    }
    best = std::max(best, sr);
  }
  // 48 kHz if offered (checked separately so a higher max doesn't win).
  for (ma_uint32 i = 0; i < info.nativeDataFormatCount; ++i) {
    if (info.nativeDataFormats[i].sampleRate == 48000) return 48000;
  }
  if (best != 0) return best;
  if (any) return 48000;
  return 48000;
}

double FallbackRate(double want, const ma_device_info& info) {
  if (SupportsRate(info, want)) return want;
  return static_cast<double>(PreferredRateOf(info));
}

std::mutex g_android_audio_mutex;
AndroidAudioProperties g_android_audio_props;
std::vector<AndroidAudioDevice> g_android_audio_devices;

#if defined(__ANDROID__)
struct AdpfApi {
  using GetManagerFn = void* (*)();
  using CreateSessionFn = void* (*)(void*, const int32_t*, size_t, int64_t);
  using ReportActualFn = int (*)(void*, int64_t);
  using CloseSessionFn = void (*)(void*);

  GetManagerFn get_manager = nullptr;
  CreateSessionFn create_session = nullptr;
  ReportActualFn report_actual = nullptr;
  CloseSessionFn close_session = nullptr;
  bool loaded = false;

  bool Ready() const {
    return get_manager && create_session && report_actual && close_session;
  }
};

const AdpfApi& GetAdpfApi() {
  static AdpfApi api = [] {
    AdpfApi a;
    if (void* lib = dlopen("libandroid.so", RTLD_NOW | RTLD_LOCAL)) {
      a.get_manager = reinterpret_cast<AdpfApi::GetManagerFn>(
          dlsym(lib, "APerformanceHint_getManager"));
      a.create_session = reinterpret_cast<AdpfApi::CreateSessionFn>(
          dlsym(lib, "APerformanceHint_createSession"));
      a.report_actual = reinterpret_cast<AdpfApi::ReportActualFn>(
          dlsym(lib, "APerformanceHint_reportActualWorkDuration"));
      a.close_session = reinterpret_cast<AdpfApi::CloseSessionFn>(
          dlsym(lib, "APerformanceHint_closeSession"));
    }
    a.loaded = true;
    return a;
  }();
  return api;
}

// Finds the highest-clocked (BIG / performance) CPU cores on Android so the
// real-time AAudio thread isn't scheduled on a slow little core (e.g. Cortex-A55).
// Called in Open() on a non-audio thread — never touches the filesystem on the RT thread.
std::vector<int> DetectBigCores() {
  std::vector<std::pair<int, long long>> freqs;
  long long max_freq = 0;
  for (int cpu = 0; cpu < 64; ++cpu) {
    std::ifstream f("/sys/devices/system/cpu/cpu" + std::to_string(cpu) +
                    "/cpufreq/cpuinfo_max_freq");
    long long khz = 0;
    if (f >> khz && khz > 0) {
      freqs.emplace_back(cpu, khz);
      if (khz > max_freq) max_freq = khz;
    }
  }
  std::vector<int> big;
  if (max_freq <= 0 || freqs.size() <= 1) return big;
  // Treat cores within 90% of max_freq as performance cores (handles 1+3+4 and 2+6 topologies).
  const long long threshold = (max_freq * 9) / 10;
  for (const auto& [cpu, khz] : freqs) {
    if (khz >= threshold) big.push_back(cpu);
  }
  // If every core is identical, skip pinning so the OS has full freedom.
  if (big.size() == freqs.size()) big.clear();
  return big;
}

// Enable ARM64 Flush-to-Zero (FPCR.FZ, bit 24) so denormal floats in IIR filters
// and neural layers never cause microarchitectural slowdowns on the audio thread.
inline void EnableArm64FlushToZero() {
#if defined(__aarch64__)
  uint64_t fpcr = 0;
  asm volatile("mrs %0, fpcr" : "=r"(fpcr));
  constexpr uint64_t kFzBit = 1ull << 24;
  if ((fpcr & kFzBit) == 0) {
    fpcr |= kFzBit;
    asm volatile("msr fpcr, %0" : : "r"(fpcr));
  }
#endif
}
#endif
}  // namespace

void SetAndroidAudioProperties(const AndroidAudioProperties& props) {
  std::lock_guard<std::mutex> lock(g_android_audio_mutex);
  g_android_audio_props = props;
}

AndroidAudioProperties GetAndroidAudioProperties() {
  std::lock_guard<std::mutex> lock(g_android_audio_mutex);
  return g_android_audio_props;
}

void SetAndroidAudioDevices(std::vector<AndroidAudioDevice> devices) {
  std::lock_guard<std::mutex> lock(g_android_audio_mutex);
  g_android_audio_devices = std::move(devices);
}

std::vector<AndroidAudioDevice> GetAndroidAudioDevices() {
  std::lock_guard<std::mutex> lock(g_android_audio_mutex);
  return g_android_audio_devices;
}

// Maps the UI's ioStore strings to a routing mode. Unknown names (including
// "") degrade to kStereo: passthrough is the safe answer when the two sides
// ever disagree about which modes exist.
InputChannelMode InputChannelModeFromName(const std::string& name) {
  if (name == "l") return InputChannelMode::kLeft;
  if (name == "r") return InputChannelMode::kRight;
  if (name == "sum") return InputChannelMode::kSum;
  if (name.rfind("ch", 0) == 0 && name.size() > 2) return InputChannelMode::kLeft;
  return InputChannelMode::kStereo;
}

namespace {
bool ParseChannelNumber(const char* p, size_t len, int* out_zero_based) {
  if (len == 0) return false;
  int val = 0;
  for (size_t i = 0; i < len; ++i) {
    if (p[i] < '0' || p[i] > '9') return false;
    val = val * 10 + (p[i] - '0');
    if (val > RtCallbackState::kMaxIoChannels) return false;
  }
  if (val < 1 || val > RtCallbackState::kMaxIoChannels) return false;
  *out_zero_based = val - 1;
  return true;
}

void ParseInputChannelRoute(const std::string& name, InputChannelMode* mode_out, int* ch_l,
                            int* ch_r) {
  *ch_l = 0;
  *ch_r = 1;
  if (name == "l") {
    *mode_out = InputChannelMode::kLeft;
    return;
  }
  if (name == "r") {
    *mode_out = InputChannelMode::kRight;
    *ch_l = 1;
    return;
  }
  if (name == "sum") {
    *mode_out = InputChannelMode::kSum;
    return;
  }
  if (name == "stereo") {
    *mode_out = InputChannelMode::kStereo;
    return;
  }
  if (name.rfind("ch", 0) == 0 && name.size() > 2) {
    int ch = 0;
    if (ParseChannelNumber(name.c_str() + 2, name.size() - 2, &ch)) {
      *mode_out = (ch == 1) ? InputChannelMode::kRight : InputChannelMode::kLeft;
      *ch_l = ch;
      return;
    }
  }
  if (name.rfind("pair", 0) == 0 && name.size() > 4) {
    const size_t dash = name.find('-', 4);
    if (dash != std::string::npos) {
      int a = 0;
      int b = 0;
      if (ParseChannelNumber(name.c_str() + 4, dash - 4, &a) &&
          ParseChannelNumber(name.c_str() + dash + 1, name.size() - (dash + 1), &b)) {
        *mode_out = InputChannelMode::kStereo;
        *ch_l = a;
        *ch_r = b;
        return;
      }
    }
  }
  *mode_out = InputChannelMode::kStereo;
}

void ParseOutputChannelRoute(const std::string& name, OutputChannelMode* mode_out, int* ch_l,
                             int* ch_r) {
  *ch_l = 0;
  *ch_r = 1;
  if (name == "l") {
    *mode_out = OutputChannelMode::kMono;
    *ch_l = 0;
    return;
  }
  if (name == "r") {
    *mode_out = OutputChannelMode::kMono;
    *ch_l = 1;
    return;
  }
  if (name == "sum") {
    *mode_out = OutputChannelMode::kSum;
    return;
  }
  if (name == "stereo") {
    *mode_out = OutputChannelMode::kStereo;
    return;
  }
  if (name.rfind("ch", 0) == 0 && name.size() > 2) {
    int ch = 0;
    if (ParseChannelNumber(name.c_str() + 2, name.size() - 2, &ch)) {
      *mode_out = OutputChannelMode::kMono;
      *ch_l = ch;
      return;
    }
  }
  if (name.rfind("pair", 0) == 0 && name.size() > 4) {
    const size_t dash = name.find('-', 4);
    if (dash != std::string::npos) {
      int a = 0;
      int b = 0;
      if (ParseChannelNumber(name.c_str() + 4, dash - 4, &a) &&
          ParseChannelNumber(name.c_str() + dash + 1, name.size() - (dash + 1), &b)) {
        *mode_out = OutputChannelMode::kStereo;
        *ch_l = a;
        *ch_r = b;
        return;
      }
    }
  }
  *mode_out = OutputChannelMode::kStereo;
}

std::string FormatInputChannelRoute(InputChannelMode mode, int ch_l, int ch_r) {
  switch (mode) {
    case InputChannelMode::kLeft:
      return ch_l >= 2 ? ("ch" + std::to_string(ch_l + 1)) : "l";
    case InputChannelMode::kRight:
      return "r";
    case InputChannelMode::kSum:
      return "sum";
    case InputChannelMode::kStereo:
    default:
      if (ch_l != 0 || ch_r != 1) {
        return "pair" + std::to_string(ch_l + 1) + "-" + std::to_string(ch_r + 1);
      }
      return "stereo";
  }
}

std::string FormatOutputChannelRoute(OutputChannelMode mode, int ch_l, int ch_r) {
  switch (mode) {
    case OutputChannelMode::kMono:
      if (ch_l == 0) return "l";
      if (ch_l == 1) return "r";
      return "ch" + std::to_string(ch_l + 1);
    case OutputChannelMode::kSum:
      return "sum";
    case OutputChannelMode::kStereo:
    default:
      if (ch_l != 0 || ch_r != 1) {
        return "pair" + std::to_string(ch_l + 1) + "-" + std::to_string(ch_r + 1);
      }
      return "stereo";
  }
}
}  // namespace

static TapFrame ReadTapRing(const RtCallbackState& state,
                            const std::array<std::vector<openaxe::TapSample>, 2>& src,
                            unsigned int max_frames) {
  const unsigned int cap = RtCallbackState::kTapCapacity;
  TapFrame out;
  // Seqlock read side: retry if the writer (the audio thread) was mid-update
  // either at the start or end of this copy. The writer never sees or waits
  // on this loop - only this reader ever retries.
  for (;;) {
    const uint64_t s1 = state.tap_seq.load(std::memory_order_acquire);
    if (s1 & 1u) continue;
    const unsigned int write_pos = state.tap_write_pos.load(std::memory_order_relaxed);
    const unsigned int n =
        std::min({max_frames, state.tap_count.load(std::memory_order_relaxed), cap});
    out.l.resize(n);
    out.r.resize(n);
    out.frames = n;
    for (unsigned int i = 0; i < n; ++i) {
      // Oldest of the window is `write_pos - n`; read forward from there.
      const unsigned int idx = (write_pos + cap - n + i) % cap;
      out.l[i] = src[0][idx];
      out.r[i] = src[1][idx];
    }
    // Keeps the copy above from sinking past the re-check: an acquire load
    // would only order what comes after it. Pairs with CaptureTap's fence.
    std::atomic_thread_fence(std::memory_order_acquire);
    const uint64_t s2 = state.tap_seq.load(std::memory_order_relaxed);
    if (s1 == s2) break;
  }
  return out;
}

TapFrame ReadTap(const RtCallbackState& state, bool input, unsigned int max_frames) {
  return ReadTapRing(state, input ? state.tap_in : state.tap_out, max_frames);
}

TapFrame ReadTunerTap(const RtCallbackState& state, unsigned int max_frames) {
  if (state.tap_tuner[0].size() != RtCallbackState::kTapCapacity) return {};
  return ReadTapRing(state, state.tap_tuner, max_frames);
}

namespace {
// Adds one block of the live input to the DI recording, if there is one.
// di_rec_busy and di_rec_active are sequentially consistent on both sides, so
// once StopDIRecording sees busy == false no callback touches the buffer.
void RecordDI(RtCallbackState& state, const float* const* in, int in_ch, unsigned int n_frames) {
  state.di_rec_busy.store(true);
  if (state.di_rec_active.load()) {
    const auto mode =
        static_cast<InputChannelMode>(state.di_rec_mode.load(std::memory_order_relaxed));
    const auto channel = [&](const std::atomic<int>& index) -> const float* {
      const int c = index.load(std::memory_order_relaxed);
      return c >= 0 && c < in_ch ? in[c] : nullptr;
    };
    const float* l = channel(state.di_rec_ch_l);
    const float* r = mode == InputChannelMode::kStereo || mode == InputChannelMode::kSum
                         ? channel(state.di_rec_ch_r)
                         : nullptr;
    if (!l) l = in_ch > 0 ? in[0] : nullptr;

    const size_t pos = state.di_rec_pos.load(std::memory_order_relaxed);
    const size_t size = state.di_rec_buffer.size();
    const size_t n = std::min<size_t>(n_frames, size - std::min(pos, size));
    float peak = state.di_rec_peak.load(std::memory_order_relaxed);
    for (size_t i = 0; i < n; ++i) {
      float s = l ? l[i] : 0.0f;
      if (r) s = (s + r[i]) * 0.5f;
      state.di_rec_buffer[pos + i] = s;
      peak = std::max(peak, s < 0.0f ? -s : s);
    }
    state.di_rec_peak.store(peak, std::memory_order_relaxed);
    state.di_rec_pos.store(pos + n);
    if (pos + n >= size) state.di_rec_active.store(false);
  }
  state.di_rec_busy.store(false);
}
}  // namespace

int RtProcessCallback(void* output_buffer, void* input_buffer, unsigned int n_frames,
                      void* user_data) {
  auto* state = static_cast<RtCallbackState*>(user_data);
  state->callbacks.fetch_add(1, std::memory_order_relaxed);
  state->frames_processed.fetch_add(n_frames, std::memory_order_relaxed);

  // The stream errored since it opened (see AudioIO::HandleStreamError,
  // typically a device disconnect from a second process touching the same
  // shared hardware mid-stream). Checked before touching input_buffer/
  // output_buffer at all - once the backend has reported a stream-level
  // error there is no guarantee left that those buffers still match
  // input_channels/output_channels (or are even valid), so this returns
  // without reading or writing anything, rather than risk an out-of-bounds
  // access on data whose shape may have changed underneath it. The app-level
  // Stop()/Close() (driven by TakeStreamError, polled from the JS layer)
  // tears the stream down properly shortly after.
  if (state->stream_error.load(std::memory_order_acquire)) return 0;

  // Buffers are arrays of `input_channels`/`output_channels` deinterleaved
  // pointers, up to RtCallbackState::kMaxIoChannels.
  const int in_ch = std::clamp(state->input_channels, 0, RtCallbackState::kMaxIoChannels);
  const int out_ch = std::clamp(state->output_channels, 0, RtCallbackState::kMaxIoChannels);
  const float* in_all[RtCallbackState::kMaxIoChannels]{};
  float* out_all[RtCallbackState::kMaxIoChannels]{};
  if (input_buffer && in_ch >= 1) {
    auto** in = static_cast<float**>(input_buffer);
    for (int c = 0; c < in_ch; ++c) in_all[c] = in[c];
  }
  if (output_buffer && out_ch >= 1) {
    auto** out = static_cast<float**>(output_buffer);
    for (int c = 0; c < out_ch; ++c) out_all[c] = out[c];
  }
  const float* in_l = in_all[0];
  const float* in_r = in_ch >= 2 ? in_all[1] : nullptr;
  float* out_l = out_all[0];
  float* out_r = out_ch >= 2 ? out_all[1] : nullptr;
  const float* in_ptrs[2] = {in_l, in_r};
  float* out_ptrs[2] = {out_l, out_r};

  RecordDI(*state, in_all, in_ch, n_frames);

  // Hardware duplex capture (issue #503): bypasses the rig graph to prevent
  // feedback loops, sends the reference sweep on the chosen output channel(s),
  // and records the raw return channel sample-locked in the same callback.
  if (state->capture_active.load(std::memory_order_acquire)) {
    for (int c = 0; c < out_ch; ++c) {
      if (out_all[c]) std::memset(out_all[c], 0, static_cast<size_t>(n_frames) * sizeof(float));
    }

    const size_t pos = state->capture_pos.load(std::memory_order_relaxed);
    const size_t total = state->capture_total_frames.load(std::memory_order_relaxed);
    const uint32_t send_mask = state->capture_send_mask.load(std::memory_order_relaxed);
    const int ret_ch = state->capture_return_channel.load(std::memory_order_relaxed);
    const float send_gain = state->capture_send_gain.load(std::memory_order_relaxed);
    const float* ret_src =
        (ret_ch >= 0 && ret_ch < in_ch && in_all[ret_ch]) ? in_all[ret_ch] : in_l;

    const size_t avail = pos < total ? total - pos : 0;
    const size_t n = std::min(static_cast<size_t>(n_frames), avail);
    float peak = state->capture_live_peak.load(std::memory_order_relaxed);
    uint32_t clips = 0;

    for (size_t i = 0; i < n; ++i) {
      const float send_s = state->capture_send[pos + i] * send_gain;
      for (int c = 0; c < out_ch; ++c) {
        if (((send_mask >> c) & 1u) && out_all[c]) out_all[c][i] = send_s;
      }
      const float rec_s = ret_src ? ret_src[i] : 0.0f;
      state->capture_recorded[pos + i] = rec_s;
      const float abs_s = rec_s < 0.0f ? -rec_s : rec_s;
      if (abs_s > peak) peak = abs_s;
      if (abs_s >= 0.999f) ++clips;
    }

    state->capture_live_peak.store(peak, std::memory_order_relaxed);
    if (clips > 0) state->capture_clip_count.fetch_add(clips, std::memory_order_relaxed);
    const size_t next_pos = pos + n;
    state->capture_pos.store(next_pos, std::memory_order_relaxed);
    if (next_pos >= total) {
      state->capture_active.store(false, std::memory_order_release);
      state->capture_done.store(true, std::memory_order_release);
    }

    const float* raw_tap[2] = {ret_src ? ret_src : in_l, in_r ? in_r : in_l};
    CaptureTap(*state, raw_tap, out_ptrs, n_frames);
    return 0;
  }

  // Input channel routing (supports 'l', 'r', 'stereo', 'sum', 'chN', 'pairA-B').
  int eff_in_ch = std::min(in_ch, 2);
  if (!state->di_playing.load(std::memory_order_relaxed) && in_l && in_ch >= 2) {
    const auto mode = static_cast<InputChannelMode>(
        state->input_channel_mode.load(std::memory_order_relaxed));
    const int req_l = state->input_channel_l.load(std::memory_order_relaxed);
    const int req_r = state->input_channel_r.load(std::memory_order_relaxed);
    const int ch_l = (req_l >= 0 && req_l < in_ch) ? req_l : 0;
    const int ch_r = (req_r >= 0 && req_r < in_ch) ? req_r : 1;

    if (mode != InputChannelMode::kStereo && state->in_scratch[0].size() >= n_frames) {
      float* mono = state->in_scratch[0].data();
      switch (mode) {
        case InputChannelMode::kRight: {
          const float* src = (in_ch >= 2 && in_all[1]) ? in_all[1] : nullptr;
          if (src) {
            for (unsigned int i = 0; i < n_frames; ++i) mono[i] = src[i];
          } else {
            for (unsigned int i = 0; i < n_frames; ++i) mono[i] = 0.0f;
          }
          break;
        }
        case InputChannelMode::kSum: {
          const float* src_l = in_all[ch_l];
          const float* src_r = in_all[ch_r];
          for (unsigned int i = 0; i < n_frames; ++i) {
            mono[i] = ((src_l ? src_l[i] : 0.0f) + (src_r ? src_r[i] : 0.0f)) * 0.5f;
          }
          break;
        }
        case InputChannelMode::kLeft:
        default: {
          const float* src = in_all[ch_l] ? in_all[ch_l] : in_l;
          for (unsigned int i = 0; i < n_frames; ++i) mono[i] = src[i];
          break;
        }
      }
      in_ptrs[0] = mono;
      in_ptrs[1] = nullptr;
      in_l = mono;
      in_r = nullptr;
      eff_in_ch = 1;
    } else if (mode == InputChannelMode::kStereo && (ch_l != 0 || ch_r != 1)) {
      in_ptrs[0] = in_all[ch_l];
      in_ptrs[1] = in_all[ch_r];
      in_l = in_ptrs[0];
      in_r = in_ptrs[1];
      eff_in_ch = in_r ? 2 : 1;
    }
  }

  // DI audition (issue #273): when active, replaces live input with the
  // looping DI buffer, still through input_gain and the graph/tap.
  const float gain = state->input_gain.load(std::memory_order_relaxed);
  if (state->di_playing.load(std::memory_order_relaxed)) {
    const size_t size = state->di_buffer.size();
    if (size > 0 && state->in_scratch[0].size() >= n_frames) {
      size_t pos = state->di_pos.load(std::memory_order_relaxed);
      for (unsigned int i = 0; i < n_frames; ++i) {
        const float s = state->di_buffer[(pos + i) % size];
        state->in_scratch[0][i] = s * gain;
      }
      in_ptrs[0] = state->in_scratch[0].data();
      in_l = in_ptrs[0];
      if (in_ch >= 2 && state->in_scratch[1].size() >= n_frames) {
        for (unsigned int i = 0; i < n_frames; ++i) state->in_scratch[1][i] = state->in_scratch[0][i];
        in_ptrs[1] = state->in_scratch[1].data();
        in_r = in_ptrs[1];
      } else if (in_ch >= 2) {
        in_ptrs[1] = nullptr;
        in_r = nullptr;
      }
      size_t new_pos = pos + n_frames;
      if (state->di_loop.load(std::memory_order_relaxed)) {
        new_pos %= size;
      } else if (new_pos >= size) {
        new_pos = size;
        state->di_playing.store(false, std::memory_order_relaxed);
      }
      state->di_pos.store(new_pos, std::memory_order_relaxed);
    } else if (size == 0) {
      // No DI data — treat as silence but keep playing flag so UI doesn't spin.
      if (state->in_scratch[0].size() >= n_frames) {
        for (unsigned int i = 0; i < n_frames; ++i) state->in_scratch[0][i] = 0.0f;
        in_ptrs[0] = state->in_scratch[0].data();
        in_l = in_ptrs[0];
        if (in_ch >= 2 && state->in_scratch[1].size() >= n_frames) {
          for (unsigned int i = 0; i < n_frames; ++i) state->in_scratch[1][i] = 0.0f;
          in_ptrs[1] = state->in_scratch[1].data();
          in_r = in_ptrs[1];
        }
      }
    }
  } else if (in_l && gain != 1.0f && state->in_scratch[0].size() >= n_frames &&
             (!in_r || state->in_scratch[1].size() >= n_frames)) {
    // Input TRIM (issue #115) for live input at non-unity — same scratch
    // path as DI, but from the live buffer.
    for (unsigned int i = 0; i < n_frames; ++i) state->in_scratch[0][i] = in_l[i] * gain;
    in_ptrs[0] = state->in_scratch[0].data();
    if (in_r) {
      for (unsigned int i = 0; i < n_frames; ++i) state->in_scratch[1][i] = in_r[i] * gain;
      in_ptrs[1] = state->in_scratch[1].data();
    }
    in_l = in_ptrs[0];
  }

  // The monitor tap mirrors what the rig processes: post-routing, post-TRIM,
  // post-DI (all of the above rewrite in_ptrs). A routed-mono input reads
  // back on both tap channels (like the web's up-mixed mono trim output), so
  // input meters and the tuner agree with the graph.
  const float* tap_in[2] = {in_ptrs[0], in_ptrs[1] ? in_ptrs[1] : in_ptrs[0]};

  // Suspended (graph mutation in progress): write silence and signal the
  // control thread that this callback observed the pause.
  if (state->suspend.load(std::memory_order_acquire)) {
    state->suspended_callbacks.fetch_add(1, std::memory_order_release);
    for (int c = 0; c < out_ch; ++c) {
      if (out_all[c]) std::memset(out_all[c], 0, static_cast<size_t>(n_frames) * sizeof(float));
    }
    CaptureTap(*state, tap_in, out_ptrs, n_frames);
    return 0;
  }

  const auto out_mode = static_cast<OutputChannelMode>(
      state->output_channel_mode.load(std::memory_order_relaxed));
  const int req_out_l = state->output_channel_l.load(std::memory_order_relaxed);
  const int req_out_r = state->output_channel_r.load(std::memory_order_relaxed);
  const bool use_routed_output =
      !(out_mode == OutputChannelMode::kStereo && req_out_l == 0 && req_out_r == 1 &&
        out_ch <= 2) &&
      state->out_scratch[0].size() >= n_frames && state->out_scratch[1].size() >= n_frames;

  float* rig_out_ptrs[2] = {out_ptrs[0], out_ptrs[1]};
  int rig_out_ch = std::min(out_ch, 2);
  if (use_routed_output) {
    rig_out_ptrs[0] = state->out_scratch[0].data();
    rig_out_ptrs[1] = state->out_scratch[1].data();
    rig_out_ch = 2;
  }

  // Hardware Send/Return relays (issue #566) see every raw device channel:
  // Returns read in_all (pre-routing, pre-TRIM - the interface as it is),
  // Sends write hw_out, mixed into the device output at the end.
  float* hw_out[RtCallbackState::kMaxIoChannels]{};
  int hw_out_ch = 0;
  if (state->hw_out_scratch[0].size() >= n_frames) {
    hw_out_ch = out_ch;
    for (int c = 0; c < hw_out_ch; ++c) hw_out[c] = state->hw_out_scratch[static_cast<size_t>(c)].data();
  }
  bool hw_written = false;
  const float* tuner_tap[2]{};
  bool has_tuner_tap = false;

  if (state->graph_ready.load(std::memory_order_acquire) && state->graph && n_frames > 0 &&
      rig_out_ptrs[0]) {
    if (in_l) {
      openaxe_process_io(state->graph, in_ptrs, eff_in_ch, rig_out_ptrs, rig_out_ch, in_all,
                         in_ch, hw_out, hw_out_ch, static_cast<int32_t>(n_frames));
    } else {
      // Output-only stream: feed silence into the graph.
      openaxe_process_io(state->graph, nullptr, 0, rig_out_ptrs, rig_out_ch, nullptr, 0, hw_out,
                         hw_out_ch, static_cast<int32_t>(n_frames));
    }
    hw_written = hw_out_ch > 0;

    // The tuner can follow IN 2..4 instead of the primary input.
    const int tuner_port = state->tuner_port.load(std::memory_order_relaxed);
    if (tuner_port > 0 && state->tuner_scratch[0].size() >= n_frames) {
      openaxe_copy_rail_input(state->graph, tuner_port, state->tuner_scratch[0].data(),
                              state->tuner_scratch[1].data(), static_cast<int32_t>(n_frames));
      tuner_tap[0] = state->tuner_scratch[0].data();
      tuner_tap[1] = state->tuner_scratch[1].data();
      has_tuner_tap = true;
    }
    const bool has_gmix = state->global_mixer != nullptr &&
                          state->mix_out_l[0].size() >= n_frames;
    if (has_gmix) {
      // Render Metronome, Player, and Tabs into isolated stereo scratch buffers
      // and sum all 4 rig output ports + buses through OpenAxeGlobalMixer
      // (issues #700, #697).
      float* met_l = state->met_scratch[0].data();
      float* met_r = state->met_scratch[1].data();
      if (state->metronome) {
        openaxe_metronome_render(state->metronome, met_l, met_r, static_cast<int32_t>(n_frames));
      } else {
        std::memset(met_l, 0, static_cast<size_t>(n_frames) * sizeof(float));
        std::memset(met_r, 0, static_cast<size_t>(n_frames) * sizeof(float));
      }

      float* plr_ptrs[2] = {state->plr_scratch[0].data(), state->plr_scratch[1].data()};
      std::memset(plr_ptrs[0], 0, static_cast<size_t>(n_frames) * sizeof(float));
      std::memset(plr_ptrs[1], 0, static_cast<size_t>(n_frames) * sizeof(float));
      float* tab_ptrs[2] = {state->tab_scratch[0].data(), state->tab_scratch[1].data()};
      std::memset(tab_ptrs[0], 0, static_cast<size_t>(n_frames) * sizeof(float));
      std::memset(tab_ptrs[1], 0, static_cast<size_t>(n_frames) * sizeof(float));
      if (state->player) {
        const bool on_tabs = state->player_on_tabs.load(std::memory_order_relaxed);
        openaxe_player_render(state->player, on_tabs ? tab_ptrs : plr_ptrs, 2,
                              static_cast<int32_t>(n_frames));
      }
      if (state->synth) {
        openaxe_synth_render(state->synth, tab_ptrs, 2, static_cast<int32_t>(n_frames));
      }

      const float* rig_l_ports[RtCallbackState::kMaxRailOutputs]{};
      const float* rig_r_ports[RtCallbackState::kMaxRailOutputs]{};
      float* out_l_ports[RtCallbackState::kMaxRailOutputs]{};
      float* out_r_ports[RtCallbackState::kMaxRailOutputs]{};
      for (int p = 0; p < RtCallbackState::kMaxRailOutputs; ++p) {
        openaxe_copy_rail_output(state->graph, p, state->rig_port_l[static_cast<size_t>(p)].data(),
                                 state->rig_port_r[static_cast<size_t>(p)].data(),
                                 static_cast<int32_t>(n_frames));
        rig_l_ports[p] = state->rig_port_l[static_cast<size_t>(p)].data();
        rig_r_ports[p] = state->rig_port_r[static_cast<size_t>(p)].data();
        out_l_ports[p] = state->mix_out_l[static_cast<size_t>(p)].data();
        out_r_ports[p] = state->mix_out_r[static_cast<size_t>(p)].data();
      }

      openaxe_global_mixer_process_multi(state->global_mixer, rig_l_ports, rig_r_ports,
                                         met_l, met_r, plr_ptrs[0], plr_ptrs[1],
                                         tab_ptrs[0], tab_ptrs[1],
                                         out_l_ports, out_r_ports, static_cast<int32_t>(n_frames));

      // Port 0 (Main OUT 1) -> rig_out_ptrs (handled by use_routed_output below).
      if (rig_out_ch == 1 && rig_out_ptrs[0]) {
        for (unsigned int i = 0; i < n_frames; ++i) {
          rig_out_ptrs[0][i] = 0.5f * (out_l_ports[0][i] + out_r_ports[0][i]);
        }
      } else if (rig_out_ch >= 2 && rig_out_ptrs[0] && rig_out_ptrs[1]) {
        std::memcpy(rig_out_ptrs[0], out_l_ports[0], static_cast<size_t>(n_frames) * sizeof(float));
        std::memcpy(rig_out_ptrs[1], out_r_ports[0], static_cast<size_t>(n_frames) * sizeof(float));
      }

      // Ports 1..3 (Aux / Cue OUT 2..4) -> sum into hw_out according to each port's hw_code.
      if (hw_out_ch > 0) {
        for (int p = 1; p < RtCallbackState::kMaxRailOutputs; ++p) {
          const int code = openaxe_get_rail_output_hw_code(state->graph, p);
          int left = -1;
          int right = -1;
          if (code >= 1 && code <= RtCallbackState::kMaxIoChannels) {
            left = right = code - 1;
          } else if (code > OPENAXE_RELAY_HW_PAIR_BASE &&
                     code - OPENAXE_RELAY_HW_PAIR_BASE < RtCallbackState::kMaxIoChannels) {
            left = (code - OPENAXE_RELAY_HW_PAIR_BASE) - 1;
            right = left + 1;
          }
          if (left < 0 || left >= hw_out_ch || right >= hw_out_ch) continue;
          if (left == right) {
            if (hw_out[left]) {
              for (unsigned int i = 0; i < n_frames; ++i) {
                hw_out[left][i] += 0.5f * (out_l_ports[p][i] + out_r_ports[p][i]);
              }
            }
          } else {
            if (hw_out[left]) {
              for (unsigned int i = 0; i < n_frames; ++i) hw_out[left][i] += out_l_ports[p][i];
            }
            if (hw_out[right]) {
              for (unsigned int i = 0; i < n_frames; ++i) hw_out[right][i] += out_r_ports[p][i];
            }
          }
        }
      }
    } else {
      // Backing track (issue #205): added after the rig, before the output tap
      // so the output meters see what the user hears.
      if (state->player) {
        openaxe_player_render(state->player, rig_out_ptrs, rig_out_ch,
                              static_cast<int32_t>(n_frames));
      }
      if (state->synth) {
        openaxe_synth_render(state->synth, rig_out_ptrs, rig_out_ch,
                             static_cast<int32_t>(n_frames));
      }
    }
  } else {
    if (rig_out_ptrs[0])
      std::memset(rig_out_ptrs[0], 0, static_cast<size_t>(n_frames) * sizeof(float));
    if (rig_out_ptrs[1])
      std::memset(rig_out_ptrs[1], 0, static_cast<size_t>(n_frames) * sizeof(float));
  }

  if (use_routed_output) {
    for (int c = 0; c < out_ch; ++c) {
      if (out_all[c]) std::memset(out_all[c], 0, static_cast<size_t>(n_frames) * sizeof(float));
    }
    const int dst_l = (req_out_l >= 0 && req_out_l < out_ch) ? req_out_l : 0;
    const int dst_r =
        (req_out_r >= 0 && req_out_r < out_ch) ? req_out_r : (out_ch >= 2 ? 1 : 0);
    if (out_mode == OutputChannelMode::kStereo) {
      if (out_all[dst_l]) {
        std::memcpy(out_all[dst_l], rig_out_ptrs[0], static_cast<size_t>(n_frames) * sizeof(float));
      }
      if (out_ch >= 2 && dst_r != dst_l && out_all[dst_r] && rig_out_ptrs[1]) {
        std::memcpy(out_all[dst_r], rig_out_ptrs[1], static_cast<size_t>(n_frames) * sizeof(float));
      }
    } else {
      for (unsigned int i = 0; i < n_frames; ++i) {
        const float mono =
            (rig_out_ptrs[0][i] + (rig_out_ptrs[1] ? rig_out_ptrs[1][i] : rig_out_ptrs[0][i])) *
            0.5f;
        if (out_all[dst_l]) out_all[dst_l][i] = mono;
        if (out_mode == OutputChannelMode::kSum && dst_r != dst_l && out_all[dst_r]) {
          out_all[dst_r][i] = mono;
        }
      }
    }
  } else {
    for (int c = 2; c < out_ch; ++c) {
      if (out_all[c]) std::memset(out_all[c], 0, static_cast<size_t>(n_frames) * sizeof(float));
    }
  }

  if (hw_written) {
    for (int c = 0; c < out_ch; ++c) {
      if (!out_all[c]) continue;
      const float* src = hw_out[c];
      for (unsigned int i = 0; i < n_frames; ++i) out_all[c][i] += src[i];
    }
  }

  CaptureTap(*state, tap_in, rig_out_ptrs, n_frames, has_tuner_tap ? tuner_tap : nullptr);
  return 0;
}

// miniaudio delivers interleaved f32 frames; the DSP core consumes
// deinterleaved per-channel pointers (see RtProcessCallback). Deinterleave
// into the pre-sized scratch, run the graph, interleave back - allocating
// nothing. Chunked so an unexpectedly large backend period can never overrun
// the scratch.
void AudioIO::DataCallback(struct ma_device* p_device, void* p_output, const void* p_input,
                           unsigned int frame_count) {
  if (!p_device || frame_count == 0) return;
  auto* self = static_cast<AudioIO*>(p_device->pUserData);
  if (!self) return;
  RtCallbackState& state = self->state_;
  // Stamp before anything else, so the MIDI thread measures from where this
  // period's audio starts. steady_clock::now() is a vDSO/commpage read, no
  // syscall or lock.
  const auto cb_start = std::chrono::steady_clock::now();
  state.clock_frames.store(frame_count, std::memory_order_relaxed);
  state.clock_rate.store(p_device->sampleRate, std::memory_order_relaxed);
  state.clock_start_ns.store(
      std::chrono::duration_cast<std::chrono::nanoseconds>(cb_start.time_since_epoch()).count(),
      std::memory_order_release);
#if defined(__ANDROID__)
  EnableArm64FlushToZero();
  // Bind the AAudio callback thread to BIG cores + ADPF session on first run
  // so Android's scheduler keeps DSP work off little cores (issue #562).
  const auto& adpf = GetAdpfApi();
  void* adpf_session = self->adpf_session_.load(std::memory_order_acquire);
  if (self->adpf_tid_.load(std::memory_order_acquire) == 0) {
    const int32_t tid = static_cast<int32_t>(gettid());
    int32_t expected = 0;
    if (self->adpf_tid_.compare_exchange_strong(expected, tid, std::memory_order_acq_rel)) {
      if (!self->big_core_ids_.empty()) {
        cpu_set_t mask;
        CPU_ZERO(&mask);
        for (int cpu : self->big_core_ids_) CPU_SET(cpu, &mask);
        sched_setaffinity(0, sizeof(mask), &mask);
      }
      if (adpf.Ready() && self->adpf_target_ns_ > 0) {
        if (void* mgr = adpf.get_manager()) {
          if (void* sess = adpf.create_session(mgr, &tid, 1, self->adpf_target_ns_)) {
            self->adpf_session_.store(sess, std::memory_order_release);
            adpf_session = sess;
          }
        }
      }
    }
  }
#endif
  const int in_ch = std::clamp(state.input_channels, 0, RtCallbackState::kMaxIoChannels);
  const int out_ch = std::clamp(state.output_channels, 0, RtCallbackState::kMaxIoChannels);
  const float* in_interleaved = static_cast<const float*>(p_input);
  float* out_interleaved = static_cast<float*>(p_output);

  // Stream-level error (device unplugged / rerouted / interrupted - see
  // HandleStreamError): RtProcessCallback refuses to touch buffers whose shape
  // may have changed underneath it, so it would leave the scratch holding the
  // previous callback's output. Write silence here instead of replaying that
  // stale audio until the JS layer tears the stream down.
  if (state.stream_error.load(std::memory_order_acquire)) {
    if (out_interleaved && out_ch >= 1) {
      std::memset(out_interleaved, 0,
                  static_cast<size_t>(frame_count) * static_cast<size_t>(out_ch) *
                      sizeof(float));
    }
    return;
  }

  unsigned int done = 0;
  while (done < frame_count) {
    // Cap the chunk so it always fits BOTH scratch pools: the interleave
    // buffers (ma_in_/ma_out_, sized >= kMaScratchCap by the ctor/Open) and
    // in_scratch, which RtProcessCallback's routing/DI/TRIM read and which
    // SetGraph sizes from the *requested* block. A backend's native period can
    // exceed that (e.g. WASAPI-shared mode has a ~10ms floor), and when a
    // chunk outgrew in_scratch the routing/DI/TRIM guards silently degraded to
    // passthrough - the mono input picker, TRIM and DI audition would all drop.
    // Chunking to in_scratch here keeps those paths live on real hardware.
    unsigned int cap = kMaScratchCap;
    if (!state.in_scratch[0].empty()) {
      cap = std::min(cap, static_cast<unsigned int>(state.in_scratch[0].size()));
    }
    unsigned int n = std::min(cap, frame_count - done);
    // Scratch is sized in Open(); if a unit test drives the state without
    // Open (no scratch), fall back to silence rather than allocate here.
    if (self->ma_in_[0].size() < n || self->ma_out_[0].size() < n) {
      if (out_interleaved) {
        std::memset(out_interleaved + static_cast<size_t>(done) * static_cast<size_t>(out_ch), 0,
                    static_cast<size_t>(n) * static_cast<size_t>(out_ch) * sizeof(float));
      }
      // Still count the frames through the backend-agnostic path so tap /
      // suspend / stream-error semantics stay identical (it handles null
      // buffers as silence).
      float* null_out[2] = {nullptr, nullptr};
      RtProcessCallback(null_out, nullptr, n, &state);
      done += n;
      continue;
    }

    const float* chunk_in[RtCallbackState::kMaxIoChannels]{};
    float* chunk_out[RtCallbackState::kMaxIoChannels]{};
    if (in_interleaved && in_ch >= 1) {
      // Every channel: besides the routed main input, IN 2..4 and hardware
      // Return blocks can each read any of them.
      for (int c = 0; c < in_ch; ++c) {
        for (unsigned int i = 0; i < n; ++i) {
          self->ma_in_[c][i] = in_interleaved[(static_cast<size_t>(done) + i) * in_ch + c];
        }
        chunk_in[c] = self->ma_in_[c].data();
      }
    }
    if (out_ch >= 1) {
      for (int c = 0; c < out_ch; ++c) {
        chunk_out[c] = self->ma_out_[c].data();
      }
    }

    float* in_ptrs[RtCallbackState::kMaxIoChannels]{};
    for (int c = 0; c < in_ch; ++c) in_ptrs[c] = const_cast<float*>(chunk_in[c]);
    RtProcessCallback(chunk_out, in_ptrs, n, &state);

    if (out_interleaved && out_ch >= 1) {
      for (unsigned int i = 0; i < n; ++i) {
        for (int c = 0; c < out_ch; ++c) {
          out_interleaved[(static_cast<size_t>(done) + i) * out_ch + c] = chunk_out[c][i];
        }
      }
    }
    done += n;
  }
#if defined(__ANDROID__)
  if (adpf.Ready() && adpf_session != nullptr) {
    const int64_t actual_ns = std::chrono::duration_cast<std::chrono::nanoseconds>(
                                  std::chrono::steady_clock::now() - cb_start)
                                  .count();
    if (actual_ns > 0) adpf.report_actual(adpf_session, actual_ns);
  }
#endif
}

void AudioIO::NotificationCallback(const void* p_notification_void) {
  const auto* p_notification =
      static_cast<const ma_device_notification*>(p_notification_void);
  if (!p_notification || !p_notification->pDevice) return;
  auto* self = static_cast<AudioIO*>(p_notification->pDevice->pUserData);
  if (!self) return;
  switch (p_notification->type) {
    // miniaudio keeps the device's configured sample rate / format across a
    // reroute (it resamples the new hardware to them), so the graph - reset at
    // Open()'s rate - stays valid; only the error is surfaced here, never a
    // stop/close from this callback (the JS layer tears down via TakeStreamError
    // and reopens).
    case ma_device_notification_type_rerouted:
      self->HandleStreamError("audio device rerouted (unplugged or default changed)");
      break;
    case ma_device_notification_type_interruption_began:
      self->HandleStreamError("audio device interrupted");
      break;
    default:
      break;  // started/stopped/interruption_ended/unlocked are not errors
  }
}

AudioIO::AudioIO() {
#if defined(__APPLE__)
  const ma_backend backends[] = {ma_backend_coreaudio};
#elif defined(_WIN32)
  const ma_backend backends[] = {ma_backend_wasapi};
#elif defined(__ANDROID__)
  // OpenSL ES only where AAudio is missing or broken.
  const ma_backend backends[] = {ma_backend_aaudio, ma_backend_opensl};
#else
  const ma_backend backends[] = {ma_backend_alsa, ma_backend_pulseaudio, ma_backend_jack};
#endif
  auto ctx = std::make_unique<ma_context>();
  ma_context_config config = ma_context_config_init();
  const ma_result res =
      ma_context_init(backends, static_cast<ma_uint32>(sizeof(backends) / sizeof(backends[0])),
                      &config, ctx.get());
  if (res == MA_SUCCESS) {
    context_ = std::move(ctx);
    context_ok_ = true;
  } else {
    WriteLog("audio: miniaudio context init failed");
  }
  for (auto& v : ma_in_) v.assign(kMaScratchCap, 0.0f);
  for (auto& v : ma_out_) v.assign(kMaScratchCap, 0.0f);
  state_.player = openaxe_player_create();
  state_.synth = openaxe_synth_create();
  state_.metronome = openaxe_metronome_create();
  state_.global_mixer = openaxe_global_mixer_create();
}

AudioIO::~AudioIO() {
  if (device_) {
    ma_device_uninit(device_.get());
    device_.reset();
  }
#if defined(__ANDROID__)
  CloseAdpfSession();
#endif
  if (context_) {
    ma_context_uninit(context_.get());
    context_.reset();
  }
  context_ok_ = false;
  openaxe_player_destroy(state_.player);
  state_.player = nullptr;
  openaxe_synth_destroy(state_.synth);
  state_.synth = nullptr;
  openaxe_metronome_destroy(state_.metronome);
  state_.metronome = nullptr;
  openaxe_global_mixer_destroy(state_.global_mixer);
  state_.global_mixer = nullptr;
}

void AudioIO::HandleStreamError(const std::string& text) {
  WriteLog("audio: stream error: " + text);

  // Do this first and unconditionally - even if a racing Close() flips the
  // stream shut right after, an audio callback that's already in flight (or
  // one more that sneaks in before the backend fully tears down) must not
  // keep trusting input_channels/output_channels against buffers whose real
  // shape may have just changed.
  state_.stream_error.store(true, std::memory_order_release);

  std::lock_guard<std::mutex> lock(error_mutex_);
  pending_stream_error_ = text.empty() ? "audio stream error" : text;
  has_pending_stream_error_ = true;
}

bool AudioIO::TakeStreamError(std::string* message) {
  std::lock_guard<std::mutex> lock(error_mutex_);
  if (!has_pending_stream_error_) return false;
  has_pending_stream_error_ = false;
  if (message) *message = pending_stream_error_;
  return true;
}

unsigned int AudioIO::HashDeviceId(const std::string& name) {
  // FNV-1a 32-bit: a pure function of the name, so ListDevices() and
  // ResolveDeviceName() never need a cached id->name table between them (and
  // ids incidentally stay stable across relaunches, though nothing requires
  // that - see the header's AudioDeviceInfo comment).
  uint32_t h = 0x811C9DC5u;
  for (unsigned char c : name) {
    h ^= c;
    h *= 0x01000193u;
  }
  if (h == kDefaultDevice) h ^= 1u;  // never collide with the sentinel
  return h;
}

bool AudioIO::ResolveDeviceName(unsigned int id, bool input, std::string* name) const {
  if (!context_ok_ || !context_) return false;
  ma_device_info* p_playback = nullptr;
  ma_uint32 playback_count = 0;
  ma_device_info* p_capture = nullptr;
  ma_uint32 capture_count = 0;
  if (ma_context_get_devices(context_.get(), &p_playback, &playback_count, &p_capture,
                             &capture_count) != MA_SUCCESS) {
    return false;
  }

  const ma_device_info* list = input ? p_capture : p_playback;
  const ma_uint32 count = input ? capture_count : playback_count;
  if (id == kDefaultDevice) {
    for (ma_uint32 i = 0; i < count; ++i) {
      if (list[i].isDefault) {
        *name = list[i].name;
        return true;
      }
    }
    if (count > 0) {
      *name = list[0].name;
      return true;
    }
    return false;
  }

  for (ma_uint32 i = 0; i < count; ++i) {
    if (HashDeviceId(list[i].name) == id) {
      *name = list[i].name;
      return true;
    }
  }
  return false;
}

std::vector<AudioDeviceInfo> AudioIO::ListDevices() const {
  std::vector<AudioDeviceInfo> devices;
  if (!context_ok_ || !context_) return devices;
  const std::string api = BackendApiName(context_->backend);

#if defined(__ANDROID__)
  // On Android, AAudio does not enumerate devices natively in C++; Kotlin
  // supplies the AudioManager.getDevices() table (issue #562).
  const auto android_devs = GetAndroidAudioDevices();
  if (!android_devs.empty()) {
    std::map<std::string, AudioDeviceInfo> by_name;
    for (const auto& ad : android_devs) {
      if (ad.name.empty()) continue;
      auto it = by_name.find(ad.name);
      if (it == by_name.end()) {
        AudioDeviceInfo d;
        d.id = HashDeviceId(ad.name);
        d.name = ad.name;
        d.api = api;
        d.is_input = false;
        d.is_output = false;
        d.preferred_sample_rate = ad.preferred_sample_rate > 0 ? ad.preferred_sample_rate : 48000;
        it = by_name.emplace(ad.name, std::move(d)).first;
      }
      if (ad.is_input) {
        it->second.is_input = true;
        it->second.input_channels =
            std::max(it->second.input_channels,
                     std::clamp(ad.input_channels > 0 ? ad.input_channels : 1, 1,
                                RtCallbackState::kMaxIoChannels));
      }
      if (ad.is_output) {
        it->second.is_output = true;
        it->second.output_channels =
            std::max(it->second.output_channels,
                     std::clamp(ad.output_channels > 0 ? ad.output_channels : 2, 1,
                                RtCallbackState::kMaxIoChannels));
      }
      if (ad.is_default) it->second.is_default = true;
    }
    for (auto& [name, d] : by_name) {
      devices.push_back(std::move(d));
    }
    return devices;
  }
#endif

  ma_device_info* p_playback = nullptr;
  ma_uint32 playback_count = 0;
  ma_device_info* p_capture = nullptr;
  ma_uint32 capture_count = 0;
  if (ma_context_get_devices(context_.get(), &p_playback, &playback_count, &p_capture,
                             &capture_count) != MA_SUCCESS) {
    return devices;
  }

  // A single physical interface may be reported by the backend under one
  // shared name for both directions (a true duplex device) or under separate
  // input/output names (common for USB interfaces such as the FM3). Enumerate
  // the union of every name and record which directions each provides, so all
  // interfaces show up regardless of how the backend exposes them. Open() then
  // combines an input endpoint and an output endpoint - even two names of the
  // same device - into one duplex stream.
  std::map<std::string, AudioDeviceInfo> by_name;
  auto ensure = [&](const char* name, bool is_input, const ma_device_info& info) {
    const std::string key(name ? name : "");
    if (key.empty()) return;
    auto it = by_name.find(key);
    if (it == by_name.end()) {
      AudioDeviceInfo d;
      d.id = HashDeviceId(key);
      d.name = key;
      d.api = api;
      d.is_input = false;
      d.is_output = false;
      it = by_name.emplace(key, std::move(d)).first;
    }
    if (is_input) {
      it->second.is_input = true;
      const int ch = std::min(RtCallbackState::kMaxIoChannels, MaxChannelsOf(info));
      it->second.input_channels = std::max(it->second.input_channels, ch);
    } else {
      it->second.is_output = true;
      const int ch = std::min(RtCallbackState::kMaxIoChannels, MaxChannelsOf(info));
      it->second.output_channels = std::max(it->second.output_channels, ch);
    }
    if (info.isDefault) it->second.is_default = true;
    const unsigned int pref = PreferredRateOf(info);
    if (pref != 0 && (it->second.preferred_sample_rate == 0 ||
                      pref == 48000 || it->second.preferred_sample_rate != 48000)) {
      // Prefer 48 kHz when any side offers it, else keep the first seen.
      if (it->second.preferred_sample_rate == 0 || pref == 48000) {
        it->second.preferred_sample_rate = pref;
      }
    }
  };

  for (ma_uint32 i = 0; i < capture_count; ++i) ensure(p_capture[i].name, true, p_capture[i]);
  for (ma_uint32 i = 0; i < playback_count; ++i)
    ensure(p_playback[i].name, false, p_playback[i]);

  for (auto& [name, d] : by_name) {
    if (d.is_input && d.input_channels <= 0) continue;
    if (d.is_output && d.output_channels <= 0) continue;
    // A capture-only entry still reports output_channels 0 (and vice versa);
    // fill the missing side's count from the present side only for display
    // parity with the old backend is not needed - keep 0 for the absent side
    // so the JS layer can tell directions apart. The union entry itself is
    // always kept: Open() pairs endpoints across names.
    if (d.preferred_sample_rate == 0) d.preferred_sample_rate = 48000;
    devices.push_back(std::move(d));
  }
  return devices;
}

bool AudioIO::Open(unsigned int input_device, unsigned int output_device, double sample_rate,
                   unsigned int buffer_frames) {
  std::lock_guard<std::mutex> lock(io_mutex_);
  last_error_.clear();
  state_.stream_error.store(false, std::memory_order_release);
  {
    std::lock_guard<std::mutex> error_lock(error_mutex_);
    has_pending_stream_error_ = false;
  }
  if (device_) {
    ma_device_uninit(device_.get());
    device_.reset();
  }
  if (!context_ok_ || !context_) {
    last_error_ = "no audio backend available";
    return false;
  }

  // Fresh enumeration for both directions; never rely on a cached table.
  ma_device_info* p_playback = nullptr;
  ma_uint32 playback_count = 0;
  ma_device_info* p_capture = nullptr;
  ma_uint32 capture_count = 0;
  if (ma_context_get_devices(context_.get(), &p_playback, &playback_count, &p_capture,
                             &capture_count) != MA_SUCCESS) {
    last_error_ = "failed to enumerate audio devices";
    return false;
  }

  auto find = [&](unsigned int id, bool input, const ma_device_info** out) -> bool {
    const ma_device_info* list = input ? p_capture : p_playback;
    const ma_uint32 count = input ? capture_count : playback_count;
    if (count == 0) return false;
    if (id == kDefaultDevice) {
      for (ma_uint32 i = 0; i < count; ++i) {
        if (list[i].isDefault) {
          *out = &list[i];
          return true;
        }
      }
      *out = &list[0];
      return true;
    }
    for (ma_uint32 i = 0; i < count; ++i) {
      if (HashDeviceId(list[i].name) == id) {
        *out = &list[i];
        return true;
      }
    }
    return false;
  };

  const ma_device_info* in_info = nullptr;
  const ma_device_info* out_info = nullptr;
  ma_device_id in_id{};
  ma_device_id out_id{};
  bool has_explicit_in_id = false;
  bool has_explicit_out_id = false;
  std::string in_name;
  std::string out_name;
  int in_ch = 2;
  int out_ch = 2;
  double rate = sample_rate > 0.0 ? sample_rate : 48000.0;
  unsigned int frames =
      (buffer_frames == kLowestLatencyBuffer) ? kMinPeriodFrames : buffer_frames;

#if defined(__ANDROID__)
  const auto android_props = GetAndroidAudioProperties();
  const auto android_devs = GetAndroidAudioDevices();
  auto find_android = [&](unsigned int id, bool input, AndroidAudioDevice* out) -> bool {
    if (android_devs.empty()) return false;
    if (id == kDefaultDevice) {
      for (const auto& d : android_devs) {
        if ((input ? d.is_input : d.is_output) && d.is_default) {
          *out = d;
          return true;
        }
      }
      for (const auto& d : android_devs) {
        if (input ? d.is_input : d.is_output) {
          *out = d;
          return true;
        }
      }
      return false;
    }
    for (const auto& d : android_devs) {
      if ((input ? d.is_input : d.is_output) && HashDeviceId(d.name) == id) {
        *out = d;
        return true;
      }
    }
    return false;
  };

  AndroidAudioDevice android_in{};
  AndroidAudioDevice android_out{};
  if (!android_devs.empty()) {
    if (find_android(input_device, true, &android_in)) {
      in_name = android_in.name;
      in_ch = std::clamp(android_in.input_channels > 0 ? android_in.input_channels : 1, 1,
                         RtCallbackState::kMaxIoChannels);
      if (input_device != kDefaultDevice && android_in.android_id > 0) {
        in_id.aaudio = android_in.android_id;
        has_explicit_in_id = true;
      }
    } else if (input_device != kDefaultDevice) {
      last_error_ = "requested audio input device not found";
      return false;
    }
    if (find_android(output_device, false, &android_out)) {
      out_name = android_out.name;
      out_ch = std::clamp(android_out.output_channels > 0 ? android_out.output_channels : 2, 1,
                          RtCallbackState::kMaxIoChannels);
      if (output_device != kDefaultDevice && android_out.android_id > 0) {
        out_id.aaudio = android_out.android_id;
        has_explicit_out_id = true;
      }
    } else if (output_device != kDefaultDevice) {
      last_error_ = "requested audio output device not found";
      return false;
    }
  } else {
    if (!find(input_device, true, &in_info) || !find(output_device, false, &out_info)) {
      last_error_ = "requested audio device not found";
      return false;
    }
    in_id = in_info->id;
    out_id = out_info->id;
    has_explicit_in_id = (input_device != kDefaultDevice);
    has_explicit_out_id = (output_device != kDefaultDevice);
    in_name = in_info->name;
    out_name = out_info->name;
    in_ch = std::min(RtCallbackState::kMaxIoChannels, MaxChannelsOf(*in_info));
    out_ch = std::min(RtCallbackState::kMaxIoChannels, MaxChannelsOf(*out_info));
  }

  // Prefer the device-native sample rate and burst size for AAudio's fast path (issue #562).
  if (android_props.native_sample_rate > 0) {
    rate = static_cast<double>(android_props.native_sample_rate);
  }
  if (android_props.frames_per_buffer > 0) {
    const unsigned int burst = android_props.frames_per_buffer;
    if (buffer_frames == kLowestLatencyBuffer || frames <= burst) {
      frames = burst;
    } else {
      // Snap up to an integer multiple of the AAudio burst size.
      frames = ((frames + burst - 1) / burst) * burst;
    }
  }
#else
  if (!find(input_device, true, &in_info) || !find(output_device, false, &out_info)) {
    last_error_ = "requested audio device not found";
    return false;
  }

  // An input endpoint and an output endpoint may legitimately be different
  // device names (a single USB interface like the FM3 is often exposed under
  // separate input/output names, and some setups use different physical
  // devices for each). miniaudio's duplex device bridges them into one stream
  // with basic drift compensation between independently-clocked devices. The
  // one genuine hazard is an acoustic feedback loop (live mic straight into
  // open speakers); that's a user-facing choice we no longer try to police
  // here.
  in_id = in_info->id;
  out_id = out_info->id;
  has_explicit_in_id = (input_device != kDefaultDevice);
  has_explicit_out_id = (output_device != kDefaultDevice);
  in_name = in_info->name;
  out_name = out_info->name;

  // Open the full physical channel count (up to kMaxIoChannels) so users on
  // multi-channel interfaces (e.g. FM3 USB Ch 1-4) can select arbitrary
  // input/output channels or pairs. Falls back to stereo if multi-channel init
  // is refused by an OS/driver quirk.
  in_ch = std::min(RtCallbackState::kMaxIoChannels, MaxChannelsOf(*in_info));
  out_ch = std::min(RtCallbackState::kMaxIoChannels, MaxChannelsOf(*out_info));
  if (in_ch <= 0 || out_ch <= 0) {
    last_error_ = "input/output device has no usable channels";
    return false;
  }

  rate = FallbackRate(sample_rate, *out_info);
#endif

  auto try_init = [&](int try_in, int try_out, ma_share_mode share_mode,
                      bool set_aaudio_buf_cap, std::unique_ptr<ma_device>* out_dev,
                      ma_result* out_res) -> bool {
    ma_device_config config = ma_device_config_init(ma_device_type_duplex);
    config.sampleRate = static_cast<ma_uint32>(rate);
    config.periodSizeInFrames = frames;
    config.periods = 3;
    config.performanceProfile = ma_performance_profile_low_latency;
    config.dataCallback = DataCallback;
    config.notificationCallback = [](const ma_device_notification* p) {
      AudioIO::NotificationCallback(p);
    };
    config.pUserData = this;
    config.playback.format = ma_format_f32;
    config.playback.channels = static_cast<ma_uint32>(try_out);
    config.playback.shareMode = share_mode;
    config.capture.format = ma_format_f32;
    config.capture.channels = static_cast<ma_uint32>(try_in);
    config.capture.shareMode = share_mode;
    config.capture.pDeviceID = has_explicit_in_id ? &in_id : nullptr;
    config.playback.pDeviceID = has_explicit_out_id ? &out_id : nullptr;
#if defined(__ANDROID__)
    config.periods = 4;
    config.aaudio.usage = ma_aaudio_usage_media;
    config.aaudio.contentType = ma_aaudio_content_type_music;
    config.aaudio.inputPreset = android_props.supports_unprocessed
                                    ? ma_aaudio_input_preset_unprocessed
                                    : ma_aaudio_input_preset_voice_performance;
    config.aaudio.noAutoStartAfterReroute = MA_TRUE;
    config.aaudio.allowSetBufferCapacity = set_aaudio_buf_cap ? MA_TRUE : MA_FALSE;
#else
    (void)set_aaudio_buf_cap;
#endif
    state_.input_channels = try_in;
    state_.output_channels = try_out;
    auto dev = std::make_unique<ma_device>();
    const ma_result r = ma_device_init(context_.get(), &config, dev.get());
    *out_res = r;
    if (r == MA_SUCCESS) {
      *out_dev = std::move(dev);
      return true;
    }
    return false;
  };

  std::unique_ptr<ma_device> dev;
  ma_result res = MA_ERROR;
#if defined(__ANDROID__)
  // Prefer AAudio exclusive mode + explicit buffer capacity for lowest latency
  // (without allowSetBufferCapacity miniaudio leaves AAudio at its multi-thousand-frame
  // default capacity, pushing round-trip latency over 100 ms). Fall back to
  // shared / driver-default capacity if refused by the device (issue #562).
  ma_share_mode opened_mode = ma_share_mode_exclusive;
  bool used_buf_cap = true;
  if (!try_init(in_ch, out_ch, ma_share_mode_exclusive, true, &dev, &res)) {
    opened_mode = ma_share_mode_shared;
    if (!try_init(in_ch, out_ch, ma_share_mode_shared, true, &dev, &res)) {
      used_buf_cap = false;
      opened_mode = ma_share_mode_exclusive;
      if (!try_init(in_ch, out_ch, ma_share_mode_exclusive, false, &dev, &res)) {
        opened_mode = ma_share_mode_shared;
        if (!try_init(in_ch, out_ch, ma_share_mode_shared, false, &dev, &res) &&
            (in_ch > 2 || out_ch > 2)) {
          const int fb_in = std::min(2, in_ch);
          const int fb_out = std::min(2, out_ch);
          if (try_init(fb_in, fb_out, ma_share_mode_shared, false, &dev, &res)) {
            in_ch = fb_in;
            out_ch = fb_out;
          }
        }
      }
    }
  }
  if (dev) {
    const unsigned int cap_p = dev->capture.internalPeriodSizeInFrames;
    const unsigned int play_p = dev->playback.internalPeriodSizeInFrames;
    const double est_ms =
        dev->sampleRate > 0 ? 1000.0 * static_cast<double>(cap_p + play_p) / dev->sampleRate : 0.0;
    WriteLog("audio: AAudio opened rate=" + std::to_string(dev->sampleRate) +
             " reqPeriod=" + std::to_string(frames) +
             " inPeriod=" + std::to_string(cap_p) +
             " outPeriod=" + std::to_string(play_p) +
             " estLatMs=" + std::to_string(static_cast<int>(est_ms + 0.5)) +
             " bufCap=" + (used_buf_cap ? "set" : "default") +
             " share=" + (opened_mode == ma_share_mode_exclusive ? "exclusive" : "shared") +
             " preset=" + (android_props.supports_unprocessed ? "unprocessed" : "voice_performance") +
             " in=" + std::to_string(in_ch) + "ch out=" + std::to_string(out_ch) + "ch");
  }
#else
  if (!try_init(in_ch, out_ch, ma_share_mode_shared, false, &dev, &res) &&
      (in_ch > 2 || out_ch > 2)) {
    const int fb_in = std::min(2, in_ch);
    const int fb_out = std::min(2, out_ch);
    if (try_init(fb_in, fb_out, ma_share_mode_shared, false, &dev, &res)) {
      in_ch = fb_in;
      out_ch = fb_out;
    }
  }
#endif
  if (!dev) {
    last_error_ = std::string("failed to open audio device: ") + ma_result_description(res);
    return false;
  }

  device_ = std::move(dev);
  input_device_id_ = HashDeviceId(in_name);
  output_device_id_ = HashDeviceId(out_name);
  sample_rate_ = static_cast<double>(device_->sampleRate);
  buffer_frames_ = frames;
#if defined(__ANDROID__)
  CloseAdpfSession();
  big_core_ids_ = DetectBigCores();
  adpf_target_ns_ = sample_rate_ > 0.0
                        ? static_cast<int64_t>(1e9 * static_cast<double>(frames) / sample_rate_)
                        : 0;
  if (!big_core_ids_.empty()) {
    std::string cores;
    for (size_t i = 0; i < big_core_ids_.size(); ++i) {
      if (i > 0) cores += ",";
      cores += std::to_string(big_core_ids_[i]);
    }
    WriteLog("audio: will pin AAudio callback thread to BIG core(s) [" + cores + "]");
  }
#endif
  // Conversion scratch: sized here (non-audio thread) so the callback never
  // allocates. Generous headroom over the requested period.
  const unsigned int scratch = std::max(frames * 2u, kMaScratchCap);
  for (int c = 0; c < RtCallbackState::kMaxIoChannels; ++c) {
    if (c < in_ch) ma_in_[c].assign(scratch, 0.0f);
    else ma_in_[c].clear();
    if (c < out_ch) ma_out_[c].assign(scratch, 0.0f);
    else ma_out_[c].clear();
  }
  return true;
}

void AudioIO::Close() {
  std::lock_guard<std::mutex> lock(io_mutex_);
  if (device_) {
    ma_device_uninit(device_.get());
    device_.reset();
    state_.graph_ready.store(false, std::memory_order_release);
  }
#if defined(__ANDROID__)
  CloseAdpfSession();
#endif
}

#if defined(__ANDROID__)
void AudioIO::CloseAdpfSession() {
  if (void* sess = adpf_session_.exchange(nullptr, std::memory_order_acq_rel)) {
    const auto& adpf = GetAdpfApi();
    if (adpf.Ready()) adpf.close_session(sess);
  }
  adpf_tid_.store(0, std::memory_order_release);
}
#endif

bool AudioIO::IsOpen() const {
  std::lock_guard<std::mutex> lock(io_mutex_);
  return device_ != nullptr;
}

bool AudioIO::IsRunning() const {
  std::lock_guard<std::mutex> lock(io_mutex_);
  return device_ != nullptr && ma_device_is_started(device_.get()) == MA_TRUE;
}

void AudioIO::SetGraph(OpenAxeGraph* graph, double sample_rate, unsigned int max_block_size) {
  InitTap(state_);  // non-audio thread, so the audio thread never allocates
  // Same reasoning for the TRIM scratch buffers (see RtCallbackState::
  // in_scratch). Sized generously: a backend may hand the callback a larger
  // block than the requested period (see DataCallback), so cover the full
  // interleave chunk cap too - the mono-routing/DI/TRIM guards inside
  // RtProcessCallback must never fail on a real chunk, or mono routing
  // silently degrades to stereo passthrough (a guitar on input 1 then comes
  // out left-heavy instead of centered).
  const unsigned int scratch = std::max(std::max(max_block_size, 1u) * 2, kMaScratchCap);
  for (auto& ch : state_.in_scratch) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.out_scratch) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.hw_out_scratch) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.tuner_scratch) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.met_scratch) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.plr_scratch) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.tab_scratch) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.rig_port_l) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.rig_port_r) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.mix_out_l) ch.assign(scratch, 0.0f);
  for (auto& ch : state_.mix_out_r) ch.assign(scratch, 0.0f);
  // openaxe_reset is documented not real-time safe - this must be called
  // from a non-audio thread before Start(). Rebuild the graph while the
  // stream is stopped (or before it starts), then publish the pointer via
  // the acquire/release pair the callback reads.
  if (graph) {
    openaxe_reset(graph, sample_rate, static_cast<int32_t>(max_block_size));
    openaxe_set_rail_aux_hw_bypass(graph, state_.global_mixer ? 1 : 0);
    openaxe_set_bar_clock(graph, state_.metronome);
  }
  // The player clamps to its reset block size, so cover the largest chunk
  // the callback can hand it (see DataCallback's kMaScratchCap chunking).
  if (state_.player && sample_rate > 0) {
    openaxe_player_reset(state_.player, sample_rate,
                         static_cast<int32_t>(std::max(max_block_size, kMaScratchCap)));
  }
  if (state_.synth && sample_rate > 0) {
    openaxe_synth_reset(state_.synth, sample_rate,
                        static_cast<int32_t>(std::max(max_block_size, kMaScratchCap)));
  }
  if (state_.metronome && sample_rate > 0) {
    openaxe_metronome_reset(state_.metronome, sample_rate);
  }
  if (state_.global_mixer && sample_rate > 0) {
    openaxe_global_mixer_reset(state_.global_mixer, sample_rate);
  }
  state_.graph = graph;
  state_.graph_ready.store(graph != nullptr, std::memory_order_release);
}

void AudioIO::SetInputGain(float gain) {
  state_.input_gain.store(gain, std::memory_order_relaxed);
}

void AudioIO::SetTunerPort(int port) {
  state_.tuner_port.store(port, std::memory_order_relaxed);
}

float AudioIO::InputGain() const { return state_.input_gain.load(std::memory_order_relaxed); }

void AudioIO::SetInputChannelMode(const std::string& mode) {
  InputChannelMode parsed = InputChannelMode::kStereo;
  int ch_l = 0;
  int ch_r = 1;
  ParseInputChannelRoute(mode, &parsed, &ch_l, &ch_r);
  state_.input_channel_l.store(ch_l, std::memory_order_relaxed);
  state_.input_channel_r.store(ch_r, std::memory_order_relaxed);
  state_.input_channel_mode.store(static_cast<int>(parsed), std::memory_order_relaxed);
}

std::string AudioIO::InputChannelModeName() const {
  return FormatInputChannelRoute(
      static_cast<InputChannelMode>(state_.input_channel_mode.load(std::memory_order_relaxed)),
      state_.input_channel_l.load(std::memory_order_relaxed),
      state_.input_channel_r.load(std::memory_order_relaxed));
}

void AudioIO::SetOutputChannelMode(const std::string& mode) {
  OutputChannelMode parsed = OutputChannelMode::kStereo;
  int ch_l = 0;
  int ch_r = 1;
  ParseOutputChannelRoute(mode, &parsed, &ch_l, &ch_r);
  state_.output_channel_l.store(ch_l, std::memory_order_relaxed);
  state_.output_channel_r.store(ch_r, std::memory_order_relaxed);
  state_.output_channel_mode.store(static_cast<int>(parsed), std::memory_order_relaxed);
}

std::string AudioIO::OutputChannelModeName() const {
  return FormatOutputChannelRoute(
      static_cast<OutputChannelMode>(state_.output_channel_mode.load(std::memory_order_relaxed)),
      state_.output_channel_l.load(std::memory_order_relaxed),
      state_.output_channel_r.load(std::memory_order_relaxed));
}

void AudioIO::SetDIBuffer(const std::vector<float>& samples) {
  // Called with di_playing==false, so the audio thread isn't reading.
  state_.di_playing.store(false, std::memory_order_release);
  state_.di_pos.store(0, std::memory_order_release);
  state_.di_buffer = samples;
}

void AudioIO::PlayDI(bool loop) {
  if (state_.di_buffer.empty()) return;
  state_.di_pos.store(0, std::memory_order_release);
  state_.di_loop.store(loop, std::memory_order_release);
  state_.di_playing.store(true, std::memory_order_release);
}

void AudioIO::StopDI() {
  state_.di_playing.store(false, std::memory_order_release);
  state_.di_pos.store(0, std::memory_order_release);
}

bool AudioIO::IsDIPlaying() const {
  return state_.di_playing.load(std::memory_order_relaxed);
}

bool AudioIO::StartDIRecording(const std::string& channel, double max_seconds) {
  std::lock_guard<std::mutex> lock(io_mutex_);
  last_error_.clear();
  if (!device_ || ma_device_is_started(device_.get()) != MA_TRUE) {
    last_error_ = "audio device is not running";
    return false;
  }
  if (state_.input_channels < 1) {
    last_error_ = "no input device is open";
    return false;
  }
  if (state_.di_rec_active.load()) {
    last_error_ = "a DI recording is already running";
    return false;
  }
  InputChannelMode mode = InputChannelMode::kLeft;
  int ch_l = 0;
  int ch_r = 1;
  ParseInputChannelRoute(channel, &mode, &ch_l, &ch_r);
  // One that ended by itself may still have its last callback in here.
  while (state_.di_rec_busy.load()) std::this_thread::yield();
  di_rec_rate_ = sample_rate_ > 0.0 ? sample_rate_ : 48000.0;
  state_.di_rec_buffer.assign(static_cast<size_t>(di_rec_rate_ * max_seconds), 0.0f);
  state_.di_rec_pos.store(0);
  state_.di_rec_peak.store(0.0f);
  state_.di_rec_mode.store(static_cast<int>(mode));
  state_.di_rec_ch_l.store(ch_l);
  state_.di_rec_ch_r.store(ch_r);
  state_.di_rec_active.store(true);
  return true;
}

AudioIO::DIRecordingStatus AudioIO::GetDIRecordingStatus() {
  std::lock_guard<std::mutex> lock(io_mutex_);
  DIRecordingStatus s;
  s.active = state_.di_rec_active.load();
  s.frames = state_.di_rec_pos.load();
  s.sample_rate = di_rec_rate_;
  s.peak = state_.di_rec_peak.exchange(0.0f);
  return s;
}

std::vector<float> AudioIO::StopDIRecording(double* sample_rate) {
  std::lock_guard<std::mutex> lock(io_mutex_);
  state_.di_rec_active.store(false);
  while (state_.di_rec_busy.load()) std::this_thread::yield();
  std::vector<float> take = std::move(state_.di_rec_buffer);
  state_.di_rec_buffer = {};
  take.resize(std::min(take.size(), state_.di_rec_pos.exchange(0)));
  if (sample_rate) *sample_rate = di_rec_rate_;
  return take;
}

uint32_t CaptureSendMaskFromLegacy(int code) {
  switch (code) {
    case 0: return 0x1;
    case 1: return 0x2;
    case 2: return 0x3;
    case 3: return 0x4;
    case 4: return 0x8;
    case 5: return 0xC;
    default: return 0;
  }
}

bool AudioIO::StartHardwareCapture(const std::vector<float>& reference, uint32_t send_mask,
                                   int return_channel, float send_gain) {
  std::lock_guard<std::mutex> lock(io_mutex_);
  last_error_.clear();
  if (!device_ || ma_device_is_started(device_.get()) != MA_TRUE) {
    last_error_ = "audio device is not running";
    return false;
  }
  if (reference.empty()) {
    last_error_ = "reference buffer is empty";
    return false;
  }
  if (state_.capture_active.load(std::memory_order_acquire)) {
    last_error_ = "hardware capture is already active";
    return false;
  }

  constexpr uint32_t kValidBits = (1u << RtCallbackState::kMaxIoChannels) - 1u;
  if (send_mask == 0 || (send_mask & ~kValidBits) != 0) {
    last_error_ = "invalid send channel";
    return false;
  }
  if (return_channel < 0 || return_channel >= RtCallbackState::kMaxIoChannels) {
    last_error_ = "invalid return channel";
    return false;
  }
  int highest_send = 0;
  for (int c = 0; c < RtCallbackState::kMaxIoChannels; ++c) {
    if ((send_mask >> c) & 1u) highest_send = c;
  }
  if (highest_send >= state_.output_channels) {
    last_error_ = "selected output device has only " + std::to_string(state_.output_channels) +
                  " channel(s)";
    return false;
  }
  if (return_channel >= state_.input_channels) {
    last_error_ = "selected input device does not expose that return channel";
    return false;
  }

  state_.capture_done.store(false, std::memory_order_release);
  state_.capture_send = reference;
  state_.capture_recorded.assign(reference.size(), 0.0f);
  state_.capture_pos.store(0, std::memory_order_relaxed);
  state_.capture_total_frames.store(reference.size(), std::memory_order_relaxed);
  state_.capture_send_mask.store(send_mask, std::memory_order_relaxed);
  state_.capture_return_channel.store(return_channel, std::memory_order_relaxed);
  state_.capture_send_gain.store(std::clamp(send_gain, 0.0f, 1.0f), std::memory_order_relaxed);
  state_.capture_live_peak.store(0.0f, std::memory_order_relaxed);
  state_.capture_clip_count.store(0, std::memory_order_relaxed);
  state_.capture_active.store(true, std::memory_order_release);
  return true;
}

void AudioIO::StopHardwareCapture() {
  state_.capture_active.store(false, std::memory_order_release);
}

AudioIO::HardwareCaptureStatus AudioIO::GetHardwareCaptureStatus() const {
  std::lock_guard<std::mutex> lock(io_mutex_);
  HardwareCaptureStatus s;
  s.active = state_.capture_active.load(std::memory_order_acquire);
  s.done = state_.capture_done.load(std::memory_order_acquire);
  s.pos = state_.capture_pos.load(std::memory_order_relaxed);
  s.total = state_.capture_total_frames.load(std::memory_order_relaxed);
  s.live_peak = state_.capture_live_peak.load(std::memory_order_relaxed);
  s.clip_count = state_.capture_clip_count.load(std::memory_order_relaxed);
  s.sample_rate = sample_rate_;
  return s;
}

bool AudioIO::TakeHardwareCaptureData(std::vector<float>& out_send,
                                      std::vector<float>& out_recorded,
                                      double& out_sample_rate) {
  std::lock_guard<std::mutex> lock(io_mutex_);
  if (state_.capture_active.load(std::memory_order_acquire) ||
      !state_.capture_done.load(std::memory_order_acquire) ||
      state_.capture_send.empty()) {
    return false;
  }
  out_send = state_.capture_send;
  out_recorded = state_.capture_recorded;
  out_sample_rate = sample_rate_;
  return true;
}

bool AudioIO::Start() {
  std::lock_guard<std::mutex> lock(io_mutex_);
  last_error_.clear();
  if (!device_) {
    last_error_ = "no audio device open";
    return false;
  }
  // Failures surface synchronously here; runtime disconnects surface
  // asynchronously via NotificationCallback/HandleStreamError (polled through
  // TakeStreamError), not a return code after start.
  if (ma_device_start(device_.get()) != MA_SUCCESS) {
    last_error_ = "failed to start audio device";
    return false;
  }
  return true;
}

bool AudioIO::Stop() {
  std::lock_guard<std::mutex> lock(io_mutex_);
  last_error_.clear();
  if (device_) ma_device_stop(device_.get());
  return true;
}

double AudioIO::SampleRate() const {
  std::lock_guard<std::mutex> lock(io_mutex_);
  return sample_rate_;
}

void AudioIO::CallbackClock(int64_t* start_ns, uint32_t* frames, uint32_t* rate) const {
  if (start_ns) *start_ns = state_.clock_start_ns.load(std::memory_order_acquire);
  if (frames) *frames = state_.clock_frames.load(std::memory_order_relaxed);
  if (rate) *rate = state_.clock_rate.load(std::memory_order_relaxed);
}

unsigned int AudioIO::BufferFrames() const {
  std::lock_guard<std::mutex> lock(io_mutex_);
  return buffer_frames_;
}

std::string AudioIO::LastError() const {
  std::lock_guard<std::mutex> lock(io_mutex_);
  return last_error_;
}

long AudioIO::StreamLatencyFrames() const {
  std::lock_guard<std::mutex> lock(io_mutex_);
  if (!device_) return 0;
  const long in_lat = static_cast<long>(device_->capture.internalPeriodSizeInFrames);
  const long out_lat = static_cast<long>(device_->playback.internalPeriodSizeInFrames);
  if (in_lat > 0 && out_lat > 0) return in_lat + out_lat;
  return static_cast<long>(buffer_frames_) * 2;
}

bool AudioIO::BeginSuspend() {
  std::lock_guard<std::mutex> lock(io_mutex_);
  // If the stream isn't running there is no audio thread touching the graph,
  // so there is nothing to synchronize with.
  if (!device_ || ma_device_is_started(device_.get()) != MA_TRUE) return true;

  const unsigned int before = state_.suspended_callbacks.load(std::memory_order_acquire);
  state_.suspend.store(true, std::memory_order_release);

  // Wait for a callback that saw the pause: that guarantees every earlier
  // openaxe_process call has completed (the audio thread is now inside
  // the silence branch and stays there until EndSuspend).
  for (int i = 0; i < 2000; ++i) {
    if (state_.suspended_callbacks.load(std::memory_order_acquire) > before) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }

  // Timed out - the device is stalling. Force the stream off; with no audio
  // thread running, mutating the graph afterwards is safe.
  ma_device_stop(device_.get());
  return false;
}

void AudioIO::EndSuspend() {
  std::lock_guard<std::mutex> lock(io_mutex_);
  state_.suspend.store(false, std::memory_order_release);
}

bool AudioIO::RunWhileStopped(const std::function<void()>& task) {
  std::lock_guard<std::mutex> lock(io_mutex_);
  if (device_ && ma_device_is_started(device_.get()) == MA_TRUE) return false;
  task();
  return true;
}

}  // namespace openaxe_desktop
