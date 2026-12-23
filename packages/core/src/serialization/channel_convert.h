// Rig documents from before channels, version 2, as version 3 (issue #732). Such a
// document keeps the settings of an amp or cab in each of its eight scenes; now they
// are channels A to D of the block, and a scene keeps a letter.
//
// The presets of the web app have the same rules in apps/web/src/presets/toChannels.ts,
// and tests/data/channel_conversion.json tests both. One thing differs: a document
// cannot split in two. A block that needs more than four settings and has no room for a
// second copy keeps its first four.
#pragma once

#include <cstdint>

#include "json.h"

namespace openaxe::state {

// Rewrites a version 2 document in place. Returns the scenes that lost a setting, bit s
// for scene s; 0 when every scene sounds as it did.
uint32_t ConvertToChannels(json::Value& root);

}  // namespace openaxe::state
