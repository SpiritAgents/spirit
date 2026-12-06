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
    dependencies: [
        .package(url: "https://github.com/swiftlang/swift-markdown.git", from: "0.9.0"),
    ],
    targets: [
        .target(
            name: "SpiritCore",
            dependencies: [
                .product(name: "Markdown", package: "swift-markdown"),
            ]
        ),
        .testTarget(
            name: "SpiritCoreTests",
            dependencies: ["SpiritCore"]
        ),
    ]
)
