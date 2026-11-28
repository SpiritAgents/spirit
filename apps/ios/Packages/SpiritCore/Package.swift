// swift-tools-version: 6.2

import PackageDescription

let package = Package(
    name: "SpiritCore",
    platforms: [
        .iOS(.v26),
        .macOS(.v15),
    ],
    products: [
        .library(
            name: "SpiritCore",
            targets: ["SpiritCore"]
        ),
    ],
    targets: [
        .target(
            name: "SpiritCore"
        ),
        .testTarget(
            name: "SpiritCoreTests",
            dependencies: ["SpiritCore"]
        ),
    ]
)
