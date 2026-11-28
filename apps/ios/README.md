# Spirit iOS

Native SwiftUI client for Spirit, connecting to a Spirit host through Remote Control.

## Requirements

- Xcode 27.2+ with the iOS 27.2 SDK
- Deployment target: iOS 26.0+ (iPhone and iPad)

## Structure

- `Spirit.xcodeproj`: Xcode app and test targets using synchronized folder groups (`Spirit/`, `SpiritTests/`).
- `Spirit/`: SwiftUI app entry point, views, and assets (`dev.spirit.ios`).
- `Config/Info.plist`: App Transport Security (`NSAllowsLocalNetworking`) merged with generated Info.plist keys (camera and local network usage descriptions).
- `Packages/SpiritCore`: Local Swift Package for Remote Control pairing, WebSocket/RPC transport, and pure-Swift domain state so unit tests run directly with `swift test`.

## Commands

Run pure-Swift `SpiritCore` unit tests:

```bash
swift test --package-path apps/ios/Packages/SpiritCore
```

Build the iOS app for Simulator:

```bash
xcodebuild -project apps/ios/Spirit.xcodeproj -scheme Spirit -destination 'generic/platform=iOS Simulator' build
```

Open in Xcode:

```bash
open apps/ios/Spirit.xcodeproj
```
