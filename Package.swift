// swift-tools-version:5.7
import PackageDescription

let package = Package(
    name: "PingFluxKit",
    platforms: [.iOS(.v14), .macOS(.v11)],
    products: [.library(name: "PingFluxKit", targets: ["PingFluxKit"])],
    targets: [
        // The same C sources the Node addon is built from. Only the POSIX backend and the shared
        // packet code belong here: src/win is the Windows backend and src/binding is the N-API glue.
        .target(
            name: "CPingFlux",
            path: "native",
            exclude: ["Makefile", "examples", "src/win", "src/binding"],
            sources: ["src/core", "src/posix"],
            publicHeadersPath: "include"
        ),
        .target(name: "PingFluxKit", dependencies: ["CPingFlux"], path: "apple/Sources/PingFluxKit"),
    ]
)
