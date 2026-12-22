// What Android supplies for the shared bridge (packages/shared/bridge/platform.h).
#include <android/log.h>

#include <string>

#include "midi_input.h"
#include "platform.h"

namespace openaxe_desktop {

void WriteLog(const std::string& line) {
  __android_log_write(ANDROID_LOG_INFO, "OpenAxe", line.c_str());
}

// Android's picker can't block. File import goes through the UI (#563).
std::string PickModelFile() { return ""; }

// No MIDI ports yet: they come from MidiManager in #564.
struct MidiInput::Impl {};
MidiInput::MidiInput(MidiRouter&) {}
MidiInput::~MidiInput() = default;
bool MidiInput::Start() { return false; }
std::string MidiInput::Backend() const { return ""; }

}  // namespace openaxe_desktop
