import * as os from "os";
import * as path from "path";

/**
 * Shape of the object resolved by the native `pingIcmp` addon.
 * Mirrors what `complete_ping()` builds in `native/src/binding/addon.c`.
 */
export interface NativePingResult {
  ok: boolean;
  latency: number | null;
  /**
   * Round trip of whatever answered the last packet, in ms. Unlike `latency` it is also set when a
   * router replied with Time Exceeded / Unreachable, which is what a traceroute displays per hop.
   */
  rtt: number | null;
  ttl: number | null;
  hops: number | null;
  icmpType: number | null;
  icmpCode: number | null;
  error?: string;
  errorReason: string | null;
  /** Address that answered (the target or a router). */
  from?: string | null;
  stats: {
    sent: number;
    received: number;
    lossPercent: number;
    min: number | null;
    max: number | null;
    avg: number | null;
    jitter: number | null;
  } | null;
}

interface NativeAddon {
  pingIcmp(
    host: string,
    ipVersion: number,
    id: number,
    seq: number,
    timeoutMs: number,
    count: number,
    ttl: number,
    iface: string
  ): Promise<NativePingResult>;
  IP_VERSION_4: number;
  IP_VERSION_6: number;
}

export type PingResult = NativePingResult;

export interface RawPingOptions {
  /** Per-packet timeout in ms. Default: `2000` */
  timeout?: number;
  /** Number of packets to send (1-64). Default: `1` */
  count?: number;
  /** IP TTL / hop limit. `0` = system default. Default: `0` */
  ttl?: number;
  /** Network interface to send through, e.g. `"en0"` (macOS) or `"eth0"` (Linux). Default: routing table */
  interface?: string;
}

/**
 * Platforms that ship an ICMP backend: Linux and macOS (`darwin`) share native/src/posix/ping_posix.c,
 * Windows uses native/src/win/ping_win.c. `ios` is nodejs-mobile, which builds the POSIX backend.
 */
const SUPPORTED_PLATFORMS: string[] = ["linux", "darwin", "win32", "ios"];

let addon: NativeAddon | null = null;
let addonLoadError: string | null = null;

/**
 * Lazy-load the native addon. Throws (with a readable message) on unsupported
 * platforms or when the binary is missing, so importing `pingflux` never crashes
 * for users who don't use the `ping` protocol.
 */
function loadAddon(): NativeAddon {
  if (addon) return addon;
  if (addonLoadError) throw new Error(addonLoadError);

  if (!SUPPORTED_PLATFORMS.includes(os.platform())) {
    addonLoadError = `ping (ICMP) is supported on Linux, macOS, Windows and iOS (nodejs-mobile) only (detected: ${os.platform()})`;
    throw new Error(addonLoadError);
  }

  try {
    // package root = dist/utils/probes -> ../../..
    const root = path.join(__dirname, "..", "..", "..");
    addon = require("node-gyp-build")(root) as NativeAddon;
    return addon;
  } catch (err: any) {
    addonLoadError = `Failed to load native ICMP addon: ${err.message}`;
    throw new Error(addonLoadError);
  }
}

/**
 * Detect IP family. Returns `4`, `6`, or `0` when `host` is not a literal IP.
 */
function detectIpVersion(host: string): 4 | 6 | 0 {
  const { isIP } = require("net") as typeof import("net");
  const v = isIP(host);
  return v === 4 ? 4 : v === 6 ? 6 : 0;
}

/**
 * Symbolic name (`"EHOSTUNREACH"`) of an errno value on the current OS, or `undefined`.
 * errno numbers differ between platforms (`EHOSTUNREACH` is 113 on Linux and 65 on macOS), so
 * the table is taken from `os.constants.errno` of the running Node.js instead of being hard-coded.
 */
export function errnoName(errno: number): string | undefined {
  const table = os.constants.errno as Record<string, number>;
  return Object.keys(table).find((name) => table[name] === errno);
}

/** Short explanations for the errno values a failed ICMP send / socket open realistically hits. */
const ERRNO_HINTS: Record<string, string> = {
  EPERM: "operation not permitted",
  EACCES: "permission denied",
  ENETUNREACH: "network is unreachable",
  EHOSTUNREACH: "no route to host",
  ENETDOWN: "network is down",
  EADDRNOTAVAIL: "no usable source address",
  EAFNOSUPPORT: "address family not supported (is IPv6 enabled?)",
  EPROTONOSUPPORT: "ICMP sockets are not supported here",
  EMFILE: "too many open files",
  ENFILE: "too many open files on the system",
  ENOBUFS: "no buffer space available",
  EINVAL: "invalid address",
};

/**
 * Turn the raw native error code into something a human can act on.
 * `ERR_SOCKET_OPEN_FAILED:<errno>` and `ERR_SEND_FAILED:<errno>` are emitted by the native
 * backend (`platform_ping()` / `send_and_wait_one()`). Every other code is returned untouched.
 *
 * `ERR_SEND_FAILED:<errno>` keeps its code as a prefix, so existing string matching keeps working.
 *
 * @param code - Raw error string from the addon.
 * @param platform - Defaults to the running OS; a parameter so every platform can be tested anywhere.
 */
export function humanizeError(code: string | undefined, platform: NodeJS.Platform = os.platform()): string | undefined {
  if (!code) return code;

  const send = /^ERR_(?:SEND|RECV)_FAILED:(\d+)$/.exec(code);
  if (send) {
    // On Windows the number is a Win32 error code, not a POSIX errno: it must not be named from the errno table.
    if (platform === "win32") return code;
    const errno = Number(send[1]);
    const name = errnoName(errno);
    const hint = name ? ERRNO_HINTS[name] : undefined;
    if (name && hint) return `${code} (${name}: ${hint})`;
    if (name) return `${code} (${name})`;
    return code;
  }

  if (code === "ERR_INTERFACE_UNSUPPORTED") {
    return "ERR_INTERFACE_UNSUPPORTED (binding a ping to a network interface is not supported on Windows)";
  }

  const bind = /^ERR_BIND_INTERFACE_FAILED:(\d+)$/.exec(code);
  if (bind) {
    const errno = Number(bind[1]);
    const name = platform === "win32" ? undefined : errnoName(errno);
    if (name === "ENXIO" || name === "ENODEV") return `${code} (${name}: no such network interface)`;
    if (name === "EPERM" || name === "EACCES") {
      return `${code} (${name}: ${platform === "darwin" ? "interface binding was refused, check for a sandbox" : "binding to an interface needs Linux 5.7+ or CAP_NET_RAW"})`;
    }
    return name ? `${code} (${name})` : code;
  }

  const m = /^ERR_SOCKET_OPEN_FAILED:(\d+)$/.exec(code);
  if (!m) return code;
  const errno = Number(m[1]);

  if (platform === "win32") {
    // Win32 error codes (GetLastError). ERROR_ACCESS_DENIED = 5
    if (errno === 5) {
      return "Cannot open ICMP handle — access denied. Security software or a group policy may be blocking ICMP access.";
    }
    return `Cannot open ICMP handle (Win32 error ${errno})`;
  }

  const name = errnoName(errno);
  const denied = name === "EPERM" || name === "EACCES" || errno === 1 || errno === 13;

  if (platform === "darwin") {
    // macOS lets every user open SOCK_DGRAM ICMP sockets, so a refusal means something else is in the way.
    if (denied) {
      return (
        "Cannot open ICMP socket — permission denied. macOS allows unprivileged ICMP sockets, so a sandbox " +
        "(App Sandbox, a container) or a security / firewall tool is most likely blocking it. " +
        "Run outside the sandbox, or as root to use a raw socket."
      );
    }
    if (name === "EPROTONOSUPPORT" || name === "EAFNOSUPPORT") {
      return `Cannot open ICMP socket (${name}) — this IP version is not available on this machine`;
    }
    return name ? `Cannot open ICMP socket (${name}, errno ${errno})` : `Cannot open ICMP socket (errno ${errno})`;
  }

  // Linux and other POSIX systems. EPERM = 1, EACCES = 13
  if (denied) {
    return (
      "Cannot open ICMP socket — permission denied. Run as root, or allow unprivileged ping: " +
      "`sudo sysctl -w net.ipv4.ping_group_range=\"0 2147483647\"` " +
      "or `sudo setcap cap_net_raw+ep $(which node)`"
    );
  }
  return name ? `Cannot open ICMP socket (${name}, errno ${errno})` : `Cannot open ICMP socket (errno ${errno})`;
}

/**
 * Send ICMP echo request(s) using the native C addon and wait for the reply.
 * Runs on the libuv threadpool (`napi_async_work`) — no Worker thread needed.
 *
 * Privileges:
 * - Windows: none required.
 * - macOS: none required, the unprivileged `SOCK_DGRAM` socket is always allowed (root uses `SOCK_RAW`).
 * - Linux: works **without root** when `net.ipv4.ping_group_range` includes the user's GID
 *   (default on most modern distros) — the addon tries `SOCK_DGRAM` first, then falls back to
 *   `SOCK_RAW`, which needs root or `CAP_NET_RAW`.
 *
 * @param host - Target IPv4 or IPv6 literal. Hostname resolution is not performed.
 * @param id - ICMP echo identifier (0x0001–0xfffe).
 * @param seq - ICMP echo sequence number (0x0001–0xfffe).
 * @param options - Optional timeout / count / ttl.
 *
 * @example
 * const result = await rawPing("1.1.1.1", 1, 1);
 * console.log(result.ok, result.latency);
 */
export async function rawPing(
  host: string,
  id: number,
  seq: number,
  options: RawPingOptions = {}
): Promise<PingResult> {
  const fail = (error: string): PingResult => ({
    ok: false,
    latency: null,
    rtt: null,
    ttl: null,
    hops: null,
    icmpType: null,
    icmpCode: null,
    error,
    errorReason: error,
    stats: null,
  });

  let native: NativeAddon;
  try {
    native = loadAddon();
  } catch (err: any) {
    return fail(err.message);
  }

  const family = detectIpVersion(host);
  if (family === 0) {
    return fail("Invalid IP — hostname resolution not supported");
  }

  try {
    const result = await native.pingIcmp(
      host,
      family === 6 ? native.IP_VERSION_6 : native.IP_VERSION_4,
      id,
      seq,
      options.timeout ?? 2000,
      options.count ?? 1,
      options.ttl ?? 0,
      options.interface ?? ""
    );

    if (!result.ok && result.error) {
      const readable = humanizeError(result.error);
      result.error = readable;
      result.errorReason = readable ?? result.errorReason;
    }
    return result;
  } catch (err: any) {
    return fail(err.message);
  }
}