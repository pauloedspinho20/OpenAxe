#pragma once
// Configures the embedded webview to grant camera permission ONLY for trusted
// loopback origins (127.0.0.1 / localhost), matching PRD §11 and issue #663.
// Called once from main.cpp with w.browser_controller().value_or(nullptr).

namespace openaxe_desktop {

void InstallCameraPermissionHandler(void* browser_controller);

}  // namespace openaxe_desktop
