#include <portable-file-dialogs.h>

#include <string>
#include <vector>

#include "platform.h"

namespace openaxe_desktop {

// Win32 / AppleScript / zenity-kdialog. Runs on the webview thread like any
// modal dialog.
std::string PickModelFile() {
  pfd::open_file selector("Load NAM model", "", std::vector<std::string>{"NAM model", "*.nam"});
  const auto chosen = selector.result();
  return chosen.empty() ? std::string() : chosen.front();
}

}  // namespace openaxe_desktop
