// Rig documents from before channels, version 2, as version 3 (issue #732). Such a
// document keeps the settings of an amp or cab in each of its eight scenes; now they
// are channels A to D of the block, and a scene keeps a letter.
//
// tests/data/channel_conversion.json has examples. A block that needs more than four
// settings and has no room for a second copy keeps its first four.
#pragma once

#include <cstdint>

#include "json.h"

namespace openaxe::state {

// Rewrites a version 2 document in place. Returns the scenes that lost a setting, bit s
// for scene s; 0 when every scene sounds as it did.
uint32_t ConvertToChannels(json::Value& root);

}  // namespace openaxe::state
