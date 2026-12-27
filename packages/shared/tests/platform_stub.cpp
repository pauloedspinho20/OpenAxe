#include "platform_stub.h"

#include <cstdio>
#include <memory>

#include "midi_input.h"
#include "platform.h"

// The smallest platform the shared bridge runs on: logs to stderr, "picks" the
// file a test chose, and has one MIDI port. Also the template for a new shell.
namespace openaxe_desktop {

void WriteLog(const std::string& line) { std::fprintf(stderr, "%s\n", line.c_str()); }

std::string PickModelFile() { return platform_stub::picked_file; }

struct MidiInput::Impl {
  MidiRouter& router;
  bool started = false;
};

MidiInput::MidiInput(MidiRouter& router) : impl_(new Impl{router}) {}

MidiInput::~MidiInput() {
  if (impl_->started) impl_->router.RemovePort(platform_stub::midi_port, 1);
}

bool MidiInput::Start() {
  impl_->router.AddPort(platform_stub::midi_port, 1);
  impl_->started = true;
  return true;
}

std::string MidiInput::Backend() const { return impl_->started ? "stub" : ""; }

}  // namespace openaxe_desktop
