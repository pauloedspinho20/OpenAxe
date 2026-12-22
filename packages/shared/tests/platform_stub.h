#pragma once

#include <string>

// What the stub platform does when the bridge asks (platform_stub.cpp).
namespace platform_stub {
inline std::string picked_file;       // what PickModelFile returns
inline std::string midi_port = "Stub Keys";  // the port MidiInput finds on Start
}  // namespace platform_stub
