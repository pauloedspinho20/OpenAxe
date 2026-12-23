#pragma once

#include <string>
#include <vector>

#include "bridge.h"

// Every window.openAxe.* method, by name (issue #560). A shell connects this
// table to its webview and knows nothing about single methods: desktop binds
// each entry with webview::bind, a mobile shell passes the name and the JSON
// through one native call to Dispatch.

namespace openaxe_desktop {

struct BridgeMethod {
  const char* name;  // "openAxe.addBlock"
  // Exactly one is set. The library handlers are pure filesystem work and need
  // no bridge state, so the plugin binds the same functions.
  std::string (StudioBridge::*handler)(const std::string& req);
  std::string (*library_handler)(const std::string& req);
};

const std::vector<BridgeMethod>& BridgeMethods();

std::string CallMethod(StudioBridge& bridge, const BridgeMethod& method, const std::string& req);

// Calls a method by name: a JSON array of arguments in, a JSON value out. An
// unknown name returns {"ok": false, "error": ...}. Any thread but the audio
// one; calls that change the graph block until it has changed.
std::string Dispatch(StudioBridge& bridge, const std::string& name, const std::string& req);

}  // namespace openaxe_desktop
