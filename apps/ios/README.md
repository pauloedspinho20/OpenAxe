# apps/ios

Placeholder — no code lives here yet.

Planned as a Swift + WKWebView shell hosting the shared React UI, with
`packages/core` built as an XCFramework and miniaudio's CoreAudio backend for
sound. It starts after Android ships and reuses the shared bridge and audio layer
(#560). Tracked in issue #208, under epic #17.

`OpenAxe/Assets.xcassets` already carries the AppIcon.appiconset (1024px
marketing icon generated from the brand mark in `packages/ui/assets/brand/`,
issue #151) so branding is in place before the shell is built out. Dark/tinted
icon variants per current HIG can be layered on when the app exists.
