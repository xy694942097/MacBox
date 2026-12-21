// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MacBoxCore",
    platforms: [
        .macOS(.v14),
        .iOS(.v17)
    ],
    products: [
        .library(name: "MacBoxCore", targets: ["MacBoxCore"])
    ],
    targets: [
        .target(
            name: "MacBoxCore",
            path: "Sources/MacBoxCore"
        ),
        .testTarget(
            name: "MacBoxCoreTests",
            dependencies: ["MacBoxCore"],
            path: "Tests/MacBoxCoreTests",
            exclude: ["Fixtures"]
        )
    ]
)
