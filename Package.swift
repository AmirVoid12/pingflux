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
            publicHeadersPath: "include",
            // Apple hides the RFC 3542 IPv6 API (IPV6_RECVHOPLIMIT, IPV6_HOPLIMIT) unless this is defined.
            // A #define inside socket.c is too late under SwiftPM, because the system headers are loaded
            // as clang modules before the file is parsed, so it has to be a compiler flag.
            cSettings: [.define("__APPLE_USE_RFC_3542", to: "1")]
        ),
        .target(name: "PingFluxKit", dependencies: ["CPingFlux"], path: "apple/Sources/PingFluxKit"),
    ]
)
