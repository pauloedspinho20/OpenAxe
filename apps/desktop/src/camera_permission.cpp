// Windows (WebView2) and Linux (WebKitGTK) camera permission handlers (PRD §11, issue #663).
#include "camera_permission.h"

#if defined(_WIN32)
#include <WebView2.h>
#include <wrl.h>
#include <initializer_list>
#include <string>

namespace openaxe_desktop {

namespace {
bool IsLoopbackWideUri(const wchar_t* uri) {
  if (!uri) return false;
  const std::wstring s(uri);
  for (const wchar_t* origin : {L"http://127.0.0.1", L"http://localhost", L"https://127.0.0.1",
                                L"https://localhost"}) {
    const std::wstring prefix(origin);
    if (s.rfind(prefix, 0) != 0) continue;
    // The host has to end there: "http://localhost.example.com" is not loopback.
    if (s.size() == prefix.size()) return true;
    const wchar_t next = s[prefix.size()];
    if (next == L':' || next == L'/') return true;
  }
  return false;
}
}  // namespace

void InstallCameraPermissionHandler(void* browser_controller) {
  if (!browser_controller) return;
  auto* controller = static_cast<ICoreWebView2Controller*>(browser_controller);
  Microsoft::WRL::ComPtr<ICoreWebView2> webview;
  if (FAILED(controller->get_CoreWebView2(&webview)) || !webview) return;

  EventRegistrationToken token{};
  webview->add_PermissionRequested(
      Microsoft::WRL::Callback<ICoreWebView2PermissionRequestedEventHandler>(
          [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) -> HRESULT {
            COREWEBVIEW2_PERMISSION_KIND kind{};
            if (FAILED(args->get_PermissionKind(&kind))) return S_OK;
            if (kind != COREWEBVIEW2_PERMISSION_KIND_CAMERA) return S_OK;
            LPWSTR uri = nullptr;
            if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
              const bool allow = IsLoopbackWideUri(uri);
              CoTaskMemFree(uri);
              args->put_State(allow ? COREWEBVIEW2_PERMISSION_STATE_ALLOW
                                    : COREWEBVIEW2_PERMISSION_STATE_DENY);
            }
            return S_OK;
          })
          .Get(),
      &token);
}

}  // namespace openaxe_desktop

#elif defined(__linux__)
#include <webkit2/webkit2.h>
#include <cstring>
#include <initializer_list>

namespace openaxe_desktop {

namespace {
// The host has to end there: "http://localhost.example.com" is not loopback.
bool IsLoopbackUri(const char* uri) {
  if (!uri) return false;
  for (const char* origin : {"http://127.0.0.1", "http://localhost"}) {
    const size_t n = std::strlen(origin);
    if (std::strncmp(uri, origin, n) != 0) continue;
    if (uri[n] == '\0' || uri[n] == ':' || uri[n] == '/') return true;
  }
  return false;
}

gboolean OnPermissionRequest(WebKitWebView* web_view, WebKitPermissionRequest* request,
                             gpointer /*user_data*/) {
  if (!WEBKIT_IS_USER_MEDIA_PERMISSION_REQUEST(request)) return FALSE;
  auto* media_req = WEBKIT_USER_MEDIA_PERMISSION_REQUEST(request);
  if (!webkit_user_media_permission_is_for_video_device(media_req)) return FALSE;
  if (IsLoopbackUri(webkit_web_view_get_uri(web_view))) {
    webkit_permission_request_allow(request);
  } else {
    webkit_permission_request_deny(request);
  }
  return TRUE;
}
}  // namespace

void InstallCameraPermissionHandler(void* browser_controller) {
  if (!browser_controller) return;
  auto* web_view = WEBKIT_WEB_VIEW(browser_controller);
  WebKitSettings* settings = webkit_web_view_get_settings(web_view);
  if (settings) {
    webkit_settings_set_enable_media_stream(settings, TRUE);
  }
  g_signal_connect(web_view, "permission-request", G_CALLBACK(OnPermissionRequest), nullptr);
}

}  // namespace openaxe_desktop

#else
namespace openaxe_desktop {
void InstallCameraPermissionHandler(void*) {}
}  // namespace openaxe_desktop
#endif
