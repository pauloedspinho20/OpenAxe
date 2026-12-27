#pragma once

#include <string>

// What each shell implements for the shared bridge and audio layer (issue #560).
// The sources in packages/shared/{audio,bridge} are compiled into the shell, so
// these are plain functions the shell defines, not callbacks it registers. The
// third one is the MidiInput class in midi_input.h.
//
//   desktop  apps/desktop/src/{debug_log,file_dialog,midi_input}.cpp
//   android  apps/android/app/src/main/cpp/platform_android.cpp
//   tests    packages/shared/tests/platform_stub.cpp

namespace openaxe_desktop {

// Writes one line to the shell's log. Never called on the audio thread.
void WriteLog(const std::string& line);

// Asks the user for a .nam file, blocking until they choose. Returns its path,
// or "" when they cancel or the shell has no blocking picker (there, the UI
// reads the file itself and calls loadModelJson).
std::string PickModelFile();

}  // namespace openaxe_desktop
