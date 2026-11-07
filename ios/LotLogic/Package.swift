// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "LotLogic",
    platforms: [
        .iOS(.v17),
        .macOS(.v14)
    ],
    products: [
        .library(name: "LotLogic", targets: ["LotLogic"])
    ],
    targets: [
        .target(name: "LotLogic"),
        .testTarget(name: "LotLogicTests", dependencies: ["LotLogic"])
    ]
)
