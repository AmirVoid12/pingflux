import * as dns from "dns";
import * as net from "net";
import { ProbeResult, PingOptions, PingReport } from "../interfaces";
import { rawPing } from "../utils/probes/ping";

/**
 * Probe a host via ICMP echo request (ping) using the native C addon.
 * Runs on the libuv threadpool, so the event loop is never blocked.
 *
 * Platform support: **Linux**, **macOS** (both SOCK_DGRAM / SOCK_RAW ICMP sockets) and **Windows**
 * (IcmpSendEcho / Icmp6SendEcho2 from iphlpapi, no Administrator rights needed).
 *
 * Privileges:
 * - Windows: none required.
 * - macOS: none required — the unprivileged datagram ICMP socket is always allowed.
 * - Linux: runs **without root** when the kernel allows unprivileged ICMP sockets
 *   (`net.ipv4.ping_group_range` covers your GID — default on most modern distros).
 *   Otherwise needs root or `CAP_NET_RAW` (`sudo setcap cap_net_raw+ep $(which node)`).
 *
 * `url` may be an IP address or a hostname. Hostnames are resolved with the OS resolver
 * (`dns.lookup`, so `/etc/hosts` and `localhost` work) before every probe; the reported
 * latency is the ICMP round trip only and does not include the lookup time.
 * If a hostname has both IPv4 and IPv6 records, IPv4 is used (many networks have no
 * working IPv6 route); IPv6 is only used when there is no A record.
 * Both IPv4 (`"1.1.1.1"`, `"1.1.1.1:80"`) and IPv6 (`"::1"`, `"[::1]"`, `"[::1]:80"`) are accepted;
 * any port suffix is ignored.
 *
 * @param url - Target IP address or hostname, optionally with port suffix (port is ignored).
 *
 * @example
 * const result = await pingProbe("1.1.1.1");
 * console.log(result.ok, result.latency);
 *
 * @example
 * await pingProbe("example.com");
 */
export async function pingProbe(url: string): Promise<ProbeResult> {
  const fail = (error: string): ProbeResult => ({
    ok: false,
    latency: null,
    error,
    protocol: "ping",
    target: url,
    timestamp: Date.now(),
  });

  const resolved = await resolveTarget(url);
  if ("error" in resolved) return fail(resolved.error);

  const result = await rawPing(resolved.address, randomId(), randomId());

  return {
    ok: result.ok,
    latency: result.latency,
    error: result.error,
    protocol: "ping",
    target: url,
    timestamp: Date.now(),
  };
}

/**
 * Ping a host once or several times and get the full result, including what the event-based
 * `ping` protocol does not expose: TTL, estimated hop count and — with `count` > 1 — loss and
 * min / avg / max / jitter statistics.
 *
 * Accepts the same targets as the `ping` protocol (IPv4, IPv6, hostname, optional port that is
 * ignored). Never throws: failures come back as `ok: false` with an `error`.
 *
 * Runs on the libuv threadpool, so the event loop is never blocked. The packets of one call are
 * sent one after the other, so a call takes up to `count * timeout` ms in the worst case.
 *
 * @param target - IP address or hostname, optionally with a port suffix (ignored).
 * @param options - `timeout` (ms), `count` (1–64), `ttl` (1–255) and `interface` (e.g. `"en0"`).
 *
 * @example
 * const r = await ping("1.1.1.1", { count: 5 });
 * console.log(r.stats?.avg, r.stats?.lossPercent, r.hops);
 */
export async function ping(target: string, options: PingOptions = {}): Promise<PingReport> {
  const report = (fields: Partial<PingReport>): PingReport => ({
    ok: false,
    target,
    address: null,
    latency: null,
    rtt: null,
    ttl: null,
    hops: null,
    icmpType: null,
    icmpCode: null,
    stats: null,
    timestamp: Date.now(),
    ...fields,
  });

  let iface = "";
  if (options.interface !== undefined && options.interface !== "") {
    if (typeof options.interface !== "string" || !INTERFACE_NAME.test(options.interface)) {
      return report({ error: `Invalid network interface name: ${JSON.stringify(options.interface)}` });
    }
    iface = options.interface;
  }

  const resolved = await resolveTarget(target);
  if ("error" in resolved) return report({ error: resolved.error });

  const result = await rawPing(resolved.address, randomId(), randomId(), {
    timeout: clampInt(options.timeout, 2000, 1, 60000),
    count: clampInt(options.count, 1, 1, 64),
    ttl: clampInt(options.ttl, 0, 0, 255),
    interface: iface,
  });

  return report({
    ok: result.ok,
    address: resolved.address,
    latency: result.latency,
    rtt: result.rtt ?? null,
    ttl: result.ttl,
    hops: result.hops,
    icmpType: result.icmpType,
    icmpCode: result.icmpCode,
    from: result.from ?? null,
    error: result.ok ? undefined : result.error ?? result.errorReason ?? "Unknown error",
    stats: result.stats,
  });
}

/** Interface names fit IFNAMSIZ (16 incl. NUL); the character set covers en0, eth0, wlan0, br-1a2b, vlan.10, eth0@if5. */
const INTERFACE_NAME = /^[A-Za-z0-9_.:@-]{1,15}$/;

/** Random 16-bit value in 0x0001–0xfffe, used for the ICMP identifier and sequence number. */
function randomId(): number {
  return (Math.floor(Math.random() * 0xfffe) + 1) & 0xffff;
}

/** Integer clamped to `[min, max]`; `fallback` for anything that is not a finite number. */
function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Turn a user supplied target into an IP address: strips brackets and port, resolves hostnames.
 */
async function resolveTarget(url: string): Promise<{ address: string } | { error: string }> {
  const host = extractHost(url);
  if (!host) return { error: "Invalid host" };
  if (net.isIP(host) !== 0) return { address: host };
  try {
    return { address: await resolveHost(host) };
  } catch (err: any) {
    return { error: `DNS lookup failed: ${err.code ?? err.message}` };
  }
}

/**
 * Resolve a hostname to a single IP address, preferring IPv4 over IPv6.
 */
async function resolveHost(host: string): Promise<string> {
  try {
    return (await dns.promises.lookup(host, { family: 4 })).address;
  } catch (err4: any) {
    try {
      return (await dns.promises.lookup(host, { family: 6 })).address;
    } catch {
      throw err4;
    }
  }
}

/**
 * Extract the bare host from `"1.1.1.1"`, `"1.1.1.1:80"`, `"example.com:80"`, `"[::1]"`, `"[::1]:80"` or `"::1"`.
 * A bare IPv6 literal (multiple colons, no brackets) is returned untouched.
 */
export function extractHost(url: string): string {
  if (url.startsWith("[")) {
    const end = url.indexOf("]");
    return end === -1 ? "" : url.slice(1, end);
  }
  const colons = (url.match(/:/g) || []).length;
  return colons === 1 ? url.split(":")[0] : url;
}
