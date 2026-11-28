import * as dns from "dns";
import * as net from "net";
import { ProbeResult } from "../interfaces";
import { rawPing } from "../utils/probes/ping";

/**
 * Probe a host via ICMP echo request (ping) using the native C addon.
 * Runs on the libuv threadpool, so the event loop is never blocked.
 *
 * Platform support: **Linux** (SOCK_DGRAM / SOCK_RAW ICMP sockets) and **Windows**
 * (IcmpSendEcho / Icmp6SendEcho2 from iphlpapi, no Administrator rights needed).
 *
 * Privileges:
 * - Windows: none required.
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

  let host = extractHost(url);
  if (!host) return fail("Invalid host");

  if (net.isIP(host) === 0) {
    try {
      host = await resolveHost(host);
    } catch (err: any) {
      return fail(`DNS lookup failed: ${err.code ?? err.message}`);
    }
  }

  const id = (Math.floor(Math.random() * 0xfffe) + 1) & 0xffff;
  const seq = (Math.floor(Math.random() * 0xfffe) + 1) & 0xffff;
  const result = await rawPing(host, id, seq);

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
