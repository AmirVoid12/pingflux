import * as net from "net";
import { TraceHop, TraceOptions, TraceReport } from "../interfaces";
import { ping } from "../probes/ping";

/** ICMP "Destination Unreachable": type 3 for IPv4, type 1 for ICMPv6. Nothing past it will answer. */
const DEST_UNREACHABLE = { 4: 3, 6: 1 } as const;

/**
 * Errors that mean the probe could not be sent at all (no socket, no addon, bad interface). They look
 * the same for every hop, so the trace stops at once with the error instead of listing 30 failures.
 * `ping()` hands out the humanized text, so both the raw code and the readable wording are matched.
 */
const FATAL_ERROR = /Cannot open ICMP|ICMP handle|SOCKET_OPEN|SEND_FAILED|RECV_FAILED|INTERFACE|native ICMP addon|supported on Linux/i;

/** Trace the route to a host with ICMP echo requests of increasing TTL. Never throws. */
export async function traceRoute(target: string, options: TraceOptions = {}): Promise<TraceReport> {
  const maxHops = Math.min(255, Math.max(1, Math.trunc(options.maxHops ?? 30) || 30));
  const hops: TraceHop[] = [];
  let address = target;

  for (let ttl = 1; ttl <= maxHops; ttl++) {
    // After the first hop the resolved address is reused, so every hop probes the same host.
    const r = await ping(address, { ttl, timeout: options.timeout ?? 1000 });
    if (r.address === null) return { target, address: null, reached: false, hops, error: r.error };
    address = r.address;
    if (r.error && FATAL_ERROR.test(r.error)) {
      return { target, address, reached: false, hops, error: r.error };
    }

    hops.push({
      ttl,
      address: r.from ?? null,
      // A router's Time Exceeded still has a round trip, which is what a traceroute shows per hop.
      latency: r.rtt,
      error: r.ok ? undefined : r.error,
    });

    if (r.ok) return { target, address, reached: true, hops };
    // The path is blocked (no route, filtered, ...): further hops would only repeat the answer.
    // The ICMP type is exact; the error text is the fallback for a backend that leaves the type empty.
    const unreachable = r.icmpType === DEST_UNREACHABLE[net.isIP(address) === 6 ? 6 : 4];
    if (unreachable || (r.error && /UNREACHABLE|PROHIBITED|NO_ROUTE/.test(r.error))) break;
  }
  return { target, address, reached: false, hops };
}
