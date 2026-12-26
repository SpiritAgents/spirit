# Spirit iOS

Native SwiftUI client for Spirit, connecting to a Spirit host through Remote Control.

## Requirements

- Xcode 27.2+ with the iOS 27.2 SDK
- Deployment target: iOS 26.0+ (iPhone and iPad)

## Structure

- `Spirit.xcodeproj`: Xcode app and test targets using synchronized folder groups (`Spirit/`, `SpiritTests/`).
- `Spirit/`: SwiftUI app entry point, views, and assets.
- `Config/Stable.xcconfig`, `Config/Dev.xcconfig`: Bundle ID, display name and app icon of each build identity.
- `Config/Info.plist`: App Transport Security (`NSAllowsLocalNetworking`) merged with generated Info.plist keys (camera and local network usage descriptions).
- `Packages/SpiritCore`: Local Swift Package for Remote Control pairing, WebSocket/RPC transport, and pure-Swift domain state so unit tests run directly with `swift test`.

## Build Identities

| Configuration | Scheme       | Identity   | Bundle ID            | Use                   |
| ------------- | ------------ | ---------- | -------------------- | --------------------- |
| `Debug`       | either       | Spirit Dev | `dev.spirit.ios.dev` | Local runs and tests  |
| `ReleaseDev`  | `Spirit Dev` | Spirit Dev | `dev.spirit.ios.dev` | TestFlight Dev builds |
| `Release`     | `Spirit`     | Spirit     | `dev.spirit.ios`     | App Store builds      |

Stable and Dev install side by side and keep separate pairings. To upload a Dev build, archive
the `Spirit Dev` scheme. Its bundle ID needs its own app record in App Store Connect, and
`CURRENT_PROJECT_VERSION` must increase with every upload.

Both icons come straight from the Icon Composer documents in `packages/brand/assets`, so edit
them there. The documents share the name `Spirit.icon`; each xcconfig excludes the other one
through `EXCLUDED_SOURCE_FILE_NAMES`.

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
