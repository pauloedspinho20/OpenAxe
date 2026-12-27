// Loads models and IRs into a graph that is playing (issue #730), for the desktop app
// and the plugin. The slow part runs on the calling thread while audio goes on; only
// putting the result in place touches the graph. A block with channels never pauses
// for that. One without pauses audio for as long as it takes to swap a pointer.
#pragma once

#include <chrono>
#include <cstdint>
#include <functional>
#include <string>
#include <thread>
#include <vector>

#include "openaxe/api.h"

namespace openaxe {

// How a shell reaches its graph.
struct LiveGraph {
  // The graph's sample rate and block size, as last given to openaxe_reset.
  std::function<void(double* sample_rate, int32_t* max_block_size)> format;
  // Runs `call` where the shell makes its control-thread calls, with audio paused if
  // `pause`. May leave it out, if the graph is gone.
  std::function<void(bool pause, const std::function<void(OpenAxeGraph*)>& call)> run;
  bool silent = false;  // a rig still being built, which plays nothing
};

enum class LiveLoad { kDone, kBadFile, kRejected };

// `begin(sample_rate, max_block_size)` returns a new OpenAxeAsset. `channel` -1 is the
// one the current scene uses.
template <typename Begin>
LiveLoad LoadLive(const LiveGraph& live, int32_t block_id, int32_t channel, Begin&& begin) {
  using namespace std::chrono_literals;
  // Twice, in case the audio device changes its rate meanwhile.
  for (int attempt = 0; attempt < 2; ++attempt) {
    double rate = 0.0;
    int32_t block = 0;
    live.format(&rate, &block);
    OpenAxeAsset* const asset = begin(rate, block);
    live.run(false, [&](OpenAxeGraph* graph) {
      openaxe_asset_set_oversampling(asset, openaxe_get_model_oversampling(graph));
    });
    if (openaxe_asset_finish(asset) != 1) {
      openaxe_asset_destroy(asset);
      return LiveLoad::kBadFile;
    }
    OpenAxeCommitResult result = OPENAXE_COMMIT_REJECTED;
    bool pause = live.silent;
    for (int waits = 0;; ++waits) {
      result = OPENAXE_COMMIT_REJECTED;
      live.run(pause, [&](OpenAxeGraph* graph) {
        result = openaxe_asset_commit(graph, block_id, channel, asset, pause ? 1 : 0);
      });
      if (pause || result == OPENAXE_COMMIT_DONE || result == OPENAXE_COMMIT_REJECTED) break;
      // An earlier one takes 50 ms to fade. Much longer means that nothing plays.
      if (result == OPENAXE_COMMIT_BUSY && waits < 40) {
        std::this_thread::sleep_for(5ms);
      } else {
        pause = true;
      }
    }
    openaxe_asset_destroy(asset);
    if (result == OPENAXE_COMMIT_DONE) return LiveLoad::kDone;
    double new_rate = 0.0;
    int32_t new_block = 0;
    live.format(&new_rate, &new_block);
    if (new_rate == rate && new_block == block) break;
  }
  return LiveLoad::kRejected;
}

// What a saved rig calls a model or IR, and how it finds it again: a file's path, or
// the web app's id for it. Either may be empty.
struct AssetSource {
  std::string name;
  std::string path;
};

inline OpenAxeLoadResult LoadModelLive(const LiveGraph& live, int32_t block_id, int32_t channel,
                                       const std::string& json, const AssetSource& source = {}) {
  if (json.empty()) return OPENAXE_LOAD_INVALID_FORMAT;
  const LiveLoad done = LoadLive(live, block_id, channel, [&](double rate, int32_t block) {
    OpenAxeAsset* const asset =
        openaxe_asset_begin_model(json.data(), static_cast<int32_t>(json.size()), rate, block, -1.0);
    openaxe_asset_set_source(asset, source.name.empty() ? nullptr : source.name.c_str(), source.path.c_str());
    return asset;
  });
  if (done == LiveLoad::kDone) return OPENAXE_LOAD_OK;
  if (done == LiveLoad::kBadFile) return OPENAXE_LOAD_INVALID_FORMAT;
  // A graph that was never reset, or not an amp: the plain load knows what to say.
  OpenAxeLoadResult result = OPENAXE_LOAD_FILE_NOT_FOUND;
  if (channel < 0) {
    live.run(true, [&](OpenAxeGraph* graph) { result = openaxe_load_nam_model_json(graph, block_id, json.c_str()); });
  }
  return result;
}

// The IR's length in samples, or 0 if it could not be loaded.
inline int32_t LoadIrLive(const LiveGraph& live, int32_t block_id, int32_t channel, const uint8_t* wav, size_t size,
                          const AssetSource& source = {}) {
  if (size == 0) return 0;
  const LiveLoad done = LoadLive(live, block_id, channel, [&](double rate, int32_t block) {
    OpenAxeAsset* const asset = openaxe_asset_begin_ir_wav(wav, static_cast<int32_t>(size), rate, block);
    openaxe_asset_set_source(asset, source.name.empty() ? nullptr : source.name.c_str(), source.path.c_str());
    return asset;
  });
  int32_t length = 0;
  if (done == LiveLoad::kDone) {
    live.run(false, [&](OpenAxeGraph* graph) {
      const bool other = channel >= 0 && openaxe_begin_channel_edit(graph, block_id, channel) == 1;
      length = openaxe_block_ir_length(graph, block_id);
      if (other) openaxe_end_channel_edit(graph);
    });
  } else if (done == LiveLoad::kRejected && channel < 0) {
    live.run(true, [&](OpenAxeGraph* graph) {
      length = openaxe_load_ir_wav(graph, block_id, wav, static_cast<int32_t>(size));
    });
  }
  return length;
}

inline void UnloadModelLive(const LiveGraph& live, int32_t block_id, int32_t channel) {
  const LiveLoad done = LoadLive(live, block_id, channel, [](double rate, int32_t block) {
    return openaxe_asset_begin_model(nullptr, 0, rate, block, -1.0);
  });
  if (done != LiveLoad::kDone && channel < 0) {
    live.run(true, [&](OpenAxeGraph* graph) { openaxe_unload_nam_model(graph, block_id); });
  }
}

inline void UnloadIrLive(const LiveGraph& live, int32_t block_id, int32_t channel) {
  const LiveLoad done = LoadLive(live, block_id, channel, [](double rate, int32_t block) {
    return openaxe_asset_begin_ir_wav(nullptr, 0, rate, block);
  });
  if (done != LiveLoad::kDone && channel < 0) {
    live.run(true, [&](OpenAxeGraph* graph) { openaxe_unload_ir(graph, block_id); });
  }
}

}  // namespace openaxe
