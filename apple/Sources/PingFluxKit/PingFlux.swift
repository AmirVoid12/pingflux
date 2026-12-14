import CPingFlux
import Foundation

/// The outcome of one echo request.
public struct PingReply: Sendable, Equatable {
    /// Position of the probe in the run, starting at 1.
    public let sequence: Int
    public let ok: Bool
    /// Round trip in milliseconds. `nil` unless the target itself answered.
    public let latencyMs: Double?
    /// Address that answered: the target, or a router that sent Time Exceeded / Unreachable.
    public let from: String?
    /// IP time to live / hop limit of the reply, when the system reports it.
    public let ttl: Int?
    /// Machine readable reason of a failed probe, for example `ERR_TIMEOUT` or `ERR_TTL_EXCEEDED`.
    public let error: String?
}

/// The probe could not be made at all (no socket, unknown host, bad argument).
public struct PingError: Error, Sendable, Equatable {
    /// `ERR_SOCKET_OPEN_FAILED:<errno>`, `ERR_BIND_INTERFACE_FAILED:<errno>`, `ERR_DNS_FAILED`,
    /// `ERR_INVALID_ADDRESS` or `ERR_INVALID_INTERFACE`.
    public let code: String
}

extension PingError: LocalizedError {
    public var errorDescription: String? { code }
}

public enum PingFlux {
    /// ICMP echo to a host name or an IPv4 / IPv6 address. Needs no root on iOS or macOS.
    ///
    /// A host name is resolved with the system resolver first and IPv4 is preferred, the same as the
    /// Node.js package does. A port suffix is not accepted here.
    ///
    /// - Parameters:
    ///   - target: Host name or IP literal (`"1.1.1.1"`, `"::1"`, `"example.com"`).
    ///   - count: Number of packets, 1 through 64. They are sent one after the other.
    ///   - timeoutMs: Wait per packet in milliseconds, 1 through 60000.
    ///   - ttl: IP time to live / hop limit, 1 through 255. `0` keeps the system default.
    ///   - interface: Network interface to send through, such as `"en0"`. `nil` lets the routing table decide.
    public static func ping(_ target: String,
                            count: Int = 4,
                            timeoutMs: Int = 2000,
                            ttl: Int = 0,
                            interface: String? = nil) async throws -> [PingReply] {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                continuation.resume(with: Result { try blockingPing(target, count, timeoutMs, ttl, interface) })
            }
        }
    }

    // MARK: - Implementation

    private static func blockingPing(_ target: String, _ count: Int, _ timeoutMs: Int, _ ttl: Int,
                                     _ interface: String?) throws -> [PingReply] {
        let (address, version) = try resolve(target)

        var params = ping_params_t()
        copy(address, into: &params.host)
        params.ip_version = version
        params.id = Int32.random(in: 1...0xfffe)
        params.seq_start = 1
        params.count = Int32(max(1, min(count, Int(PING_MAX_COUNT))))
        params.timeout_ms = Int32(max(1, min(timeoutMs, 60_000)))
        params.ttl = Int32(max(0, min(ttl, 255)))

        if let interface = interface, !interface.isEmpty {
            // Interface names fit IFNAMSIZ (16 bytes including the terminator).
            let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.:@-")
            guard interface.utf8.count <= 15,
                  interface.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
                throw PingError(code: "ERR_INVALID_INTERFACE")
            }
            copy(interface, into: &params.iface)
        }

        var results = [probe_result_t](repeating: probe_result_t(), count: Int(PING_MAX_COUNT))
        var fatal = [CChar](repeating: 0, count: 128)
        let fatalCapacity = fatal.count
        let n = platform_ping(&params, &results, &fatal, fatalCapacity)
        guard n >= 0 else { throw PingError(code: text(of: fatal)) }

        return results.prefix(Int(n)).enumerated().map { index, result -> PingReply in
            let ok = result.ok != 0
            let from = string(result.from)
            return PingReply(sequence: index + 1,
                             ok: ok,
                             latencyMs: ok ? result.latency_ms : nil,
                             from: from.isEmpty ? nil : from,
                             ttl: result.ttl >= 0 ? Int(result.ttl) : nil,
                             error: ok ? nil : string(result.error_reason))
        }
    }

    /// Turns a host name or literal into the address that is probed and its IP version (4 or 6).
    private static func resolve(_ target: String) throws -> (address: String, version: Int32) {
        var host = target.trimmingCharacters(in: .whitespaces)
        if host.hasPrefix("["), let close = host.firstIndex(of: "]") {
            host = String(host[host.index(after: host.startIndex)..<close])
        }
        // The native side stores the address in a 64 byte field.
        guard !host.isEmpty, host.utf8.count < 64 else { throw PingError(code: "ERR_INVALID_ADDRESS") }

        var v4 = in_addr()
        if inet_pton(AF_INET, host, &v4) == 1 { return (host, 4) }

        // "fe80::1%en0": inet_pton does not know the zone, so check the part before it.
        var v6 = in6_addr()
        let unscoped = String(host.split(separator: "%", maxSplits: 1, omittingEmptySubsequences: false)[0])
        if inet_pton(AF_INET6, unscoped, &v6) == 1 { return (host, 6) }

        // A name: IPv4 first, IPv6 only when there is no A record. getaddrinfo blocks until the resolver answers.
        for family in [AF_INET, AF_INET6] {
            var hints = addrinfo()
            hints.ai_family = family
            var found: UnsafeMutablePointer<addrinfo>?
            guard getaddrinfo(host, nil, &hints, &found) == 0, let first = found else { continue }
            defer { freeaddrinfo(first) }

            var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            let bufferSize = socklen_t(buffer.count)
            if getnameinfo(first.pointee.ai_addr, first.pointee.ai_addrlen, &buffer, bufferSize, nil, 0, NI_NUMERICHOST) == 0 {
                let address = text(of: buffer)
                if address.utf8.count < 64 { return (address, family == AF_INET ? 4 : 6) }
            }
        }
        throw PingError(code: "ERR_DNS_FAILED")
    }

    /// Copies a string into a fixed size C `char` array field, always leaving the terminating zero.
    private static func copy<T>(_ value: String, into field: inout T) {
        withUnsafeMutableBytes(of: &field) { buffer in
            let bytes = value.utf8.prefix(buffer.count - 1)
            buffer.copyBytes(from: bytes)
        }
    }

    /// Reads a fixed size C `char` array field up to its terminating zero.
    private static func string<T>(_ field: T) -> String {
        withUnsafeBytes(of: field) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }

    /// Reads a C string out of a `[CChar]` buffer.
    private static func text(of buffer: [CChar]) -> String {
        String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }
}
