# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [2.3.1] - 2026-12-27

### Fixed

- `stop()` / `stopAll()` no longer keep the process alive until a pending retry delay ends.
- UDP probes reach host names that only have an IPv6 address.
- `pingflux http HTTP://…` (upper-case scheme) is probed over HTTP, not HTTPS.

## [2.3.0] - 2026-12-14

### Added
- `probeOnce()`, `history()`, `snapshot()`, `waitFor()`, `stats()` and `metrics()`.
- HTTP options per target, status code and certificate expiry in events.
- `traceRoute()`, `scanPorts()` and the `pingflux` command line tool.
- `from` (responding address) in ping reports.
- iOS build of the addon for nodejs-mobile.
- Standalone C library (`native/Makefile`) and the `PingFluxKit` Swift package for iOS and macOS.
- `PingFlux.ping()` in Swift takes host names (IPv4 first) and the `ttl` and `interface` options; replies carry `sequence` and `ttl`.
- CLI: `-c5` as well as `-c 5`, and a "missing target" message that shows the usage of the command.

### Changed
- Native sources are split into `include/` and `src/{binding,core,posix,win}/`.
- HTTP probes open a new connection every time.
- `scan` reports an unknown host like `ping` does (`DNS lookup failed: ENOTFOUND`).
- The iOS job in CI now checks that the device addon it built really is an iOS binary (the simulator one only warns).

### Fixed
- An out-of-range port in a `tcp` / `udp` target no longer crashes the process.
- `tcp` / `udp` accept `[ipv6]:port`.
- A ping could block forever when under 1 ms of its timeout remained.
- IPv6 link-local addresses with a zone (`%en0`) can be pinged on Linux and macOS.
- IPv6 replies were read through an unaligned control-message buffer, which is undefined behaviour and can fault on strict ARM targets.
- A probe that could not be scheduled leaked its N-API async work.
- `Package.swift` excluded a directory that no longer exists.

## [2.2.0] - 2026-12-03

### Added
- **macOS support.** The ICMP backend now builds and runs on macOS (Apple Silicon and Intel) with the same unprivileged `SOCK_DGRAM` socket Apple's own `ping` uses, and a `SOCK_RAW` fallback for root. No root, no setup.
- `interface` option for `ping()`: send through a given network interface. Uses Apple's `IP_BOUND_IF` / `IPV6_BOUND_IF` on macOS and `SO_BINDTODEVICE` on Linux. Windows reports `ERR_INTERFACE_UNSUPPORTED`. New errors: `ERR_BIND_INTERFACE_FAILED:<errno>`, `ERR_INTERFACE_UNSUPPORTED`.
- Standalone `ping(target, options)` function with ttl, hop estimate and multi-packet loss / min / avg / max / jitter statistics.
- `darwin-arm64` and `darwin-x64` prebuilds, and macOS (arm64 and Intel) in the CI matrix.
- Native unit test (`npm run test:native`) that checks the reply parser for both IPv4 datagram layouts (with and without the IP header), so the macOS code path is covered on Linux CI too.

### Changed
- Reply matching is stricter: a reply must echo the probe payload, and ICMP errors must quote our own request. macOS hands every ICMP message to every datagram socket, so type and sequence number alone are not enough.
- `package.json` `os` allows `darwin`.
- ICMPv6 sockets no longer set `IPV6_CHECKSUM` on Apple platforms (the kernel computes the checksum).

### Fixed
- macOS build: Apple hides the RFC 3542 IPv6 constants (`IPV6_RECVHOPLIMIT`, `IPV6_HOPLIMIT`) unless `__APPLE_USE_RFC_3542` is defined.

## [2.1.2] - 2026-11-28

### Changed
- New pingflux logo (`assets/logo.svg`), shown in the README on GitHub and on the npm package page.
- The repository now uses a single `main` branch (trunk-based); `CONTRIBUTING.md` and the CI triggers were updated accordingly.

## [2.1.1] - 2026-11-28

### Added
- **Release workflow.** Pushing a `vX.Y.Z` tag now verifies the tag, runs the full CI matrix, builds the prebuilds, publishes to npm with provenance (npm Trusted Publishing, no token needed) and creates the GitHub Release (notes from this file, tarball, per-platform prebuilds and checksums attached).
- `npm run release-notes -- <version>` prints a version's changelog section.

### Fixed
- Installing on Node 18 and 20 failed when the addon had to be compiled: `node-gyp@13` was a runtime dependency and it requires Node 22.22 or newer. `node-gyp` is no longer a dependency; the `install` script uses the `node-gyp` that npm ships with the running Node, which is always compatible with it.

### Changed
- CI and the Windows prebuild use a current `node-gyp` on `windows-latest`: its Visual Studio 2026 is not recognised by the `node-gyp` bundled with npm. Windows CI therefore runs Node 22 and 24; Linux runs Node 18, 20, 22 and 24. The addon uses N-API, so a build made with Node 22+ loads on older Node too.
- The `Prebuilds` workflow is reusable (`workflow_call`) and no longer starts on tags by itself; it can still be run by hand.
- `CI` is reusable and acts as the gate of the release workflow.

## [2.1.0] - 2026-11-28

### Added
- **Windows support.** New native backend built on `IcmpSendEcho` / `Icmp6SendEcho2` (iphlpapi). No Administrator rights needed, sub-millisecond latency, IPv4 TTL from the reply, and the same `ERR_*` / `ERR6_*` error strings as Linux.
- `change` event, fired when a target's status differs from its previous probe (`previous` and `status` on the payload). Never fires on the first probe.
- `status` field on every event payload.
- `retryDelay` option (global and per target, default `500`).
- `Pingflux#list()` and `Pingflux#status(protocol, url)`.
- The `ping` protocol accepts hostnames. They are resolved with `dns.lookup` (IPv4 preferred); latency excludes the lookup.
- Public types (`Target`, `PingfluxEvent`, `EventType`, `PingfluxOptions`, `Protocol`, `ProbeStatus`) are exported from the package entry point.
- Test suite (`node:test`) covering the monitor, the ping probe and helpers.
- CI on Linux and Windows (Node 18/20/22) and a prebuilds workflow for linux-x64, linux-arm64 and win32-x64.
- `CONTRIBUTING.md` documenting the branching model and release process.

### Changed
- `package.json` `os` now allows `win32` in addition to `linux`.
- Native code is split behind a `platform_ping()` interface (`native/src/platform.h`). Linux logic moved from `addon.c` to `ping_posix.c`; behaviour is unchanged.
- `test-icmp.js` moved to `scripts/icmp-smoke.js` (`npm run smoke`).

### Fixed
- `stop()` / `stopAll()` now discard a probe that is still in flight. Previously one more event could be emitted after stopping.
- Malformed bracketed IPv6 input (`"[::1"`) no longer throws in the ping probe.
- Outdated documentation claiming ICMP always needs root or `CAP_NET_RAW`.

### Internal
- Removed UTF-8 BOMs and CRLF line endings; added `.gitattributes` and `.editorconfig`.

## [2.0.0]

### Changed
- ICMP ping is implemented by a native N-API addon instead of `koffi` and a worker thread.
- Do not match the ICMP echo id in `SOCK_DGRAM` mode (the kernel rewrites it).
- Prebuilt binaries are used when available, otherwise the addon is compiled during install.
- Package restricted to Linux (x64, arm64).

## [1.0.2] - [1.1.0]

Initial releases: HTTP, HTTPS, TCP, UDP, DNS and ICMP probes with an event-driven monitor.

[Unreleased]: https://github.com/AmirVoid12/pingflux/compare/v2.3.1...main
[2.3.1]: https://github.com/AmirVoid12/pingflux/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/AmirVoid12/pingflux/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/AmirVoid12/pingflux/compare/v2.1.2...v2.2.0
[2.1.2]: https://github.com/AmirVoid12/pingflux/compare/v2.1.1...v2.1.2
[2.1.1]: https://github.com/AmirVoid12/pingflux/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/AmirVoid12/pingflux/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/AmirVoid12/pingflux/compare/v1.0.3...v2.0.0
