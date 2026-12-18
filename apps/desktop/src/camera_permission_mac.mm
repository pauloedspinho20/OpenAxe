// macOS WKWebView camera permission handler (PRD §11, issue #663).
// Wraps webview.h's existing WKUIDelegate (preserving runOpenPanelWithParameters)
// and implements webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:
// (macOS 12+) to grant camera access strictly for loopback origins.
#include "camera_permission.h"

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

@interface OpenAxeCameraUIDelegate : NSObject <WKUIDelegate>
@property(nonatomic, strong) id<WKUIDelegate> wrapped;
@end

@implementation OpenAxeCameraUIDelegate

- (BOOL)respondsToSelector:(SEL)aSelector {
  if ([super respondsToSelector:aSelector]) return YES;
  return [self.wrapped respondsToSelector:aSelector];
}

- (id)forwardingTargetForSelector:(SEL)aSelector {
  if ([self.wrapped respondsToSelector:aSelector]) return self.wrapped;
  return [super forwardingTargetForSelector:aSelector];
}

- (void)webView:(WKWebView*)webView
    requestMediaCapturePermissionForOrigin:(WKSecurityOrigin*)origin
                          initiatedByFrame:(WKFrameInfo*)frame
                                      type:(WKMediaCaptureType)type
                           decisionHandler:(void (^)(WKPermissionDecision decision))decisionHandler
    API_AVAILABLE(macos(12.0)) {
  (void)webView;
  (void)frame;
  NSString* host = origin.host;
  const BOOL isLoopback =
      [host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"] ||
      [host isEqualToString:@"::1"];
  if (type != WKMediaCaptureTypeCamera) {
    // The microphone keeps WebKit's own prompt, as before this handler existed.
    decisionHandler(WKPermissionDecisionPrompt);
  } else {
    decisionHandler(isLoopback ? WKPermissionDecisionGrant : WKPermissionDecisionDeny);
  }
}

@end

namespace openaxe_desktop {

static char kCameraDelegateAssocKey = 0;

void InstallCameraPermissionHandler(void* browser_controller) {
  if (!browser_controller) return;
  WKWebView* webView = (__bridge WKWebView*)browser_controller;
  if (![webView isKindOfClass:[WKWebView class]]) return;

  OpenAxeCameraUIDelegate* delegate = [[OpenAxeCameraUIDelegate alloc] init];
  delegate.wrapped = webView.UIDelegate;
  objc_setAssociatedObject(webView, &kCameraDelegateAssocKey, delegate,
                           OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  webView.UIDelegate = delegate;
}

}  // namespace openaxe_desktop
