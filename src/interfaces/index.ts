/**
 * Supported probe protocols.
 *
 * - `http` / `https` — HTTP GET request; resolves ok if status < 400
 * - `tcp` — TCP socket connect; resolves ok on successful connection
 * - `udp` — UDP packet send/receive; resolves ok if a response is received
 * - `dns` — DNS A/AAAA record lookup; resolves ok if at least one record found
 * - `ping` — ICMP echo request via a native addon (Linux, macOS and Windows)
 */
export type Protocol = "http" | "https" | "tcp" | "udp" | "dns" | "ping";

/** Event types emitted by Pingflux. */
export type EventType = "up" | "down" | "slow" | "probe_error" | "change";

/** Outcome of a single probe cycle. Every status except `change` is also an event name. */
export type ProbeStatus = "up" | "down" | "slow" | "probe_error";

/** Internal result returned by each probe function. */
export interface ProbeResult {
  statusCode?: number;
  headers?: Record<string, string | string[] | undefined>;
  certDaysLeft?: number;
  ok: boolean;
  latency: number | null;
  error?: string;
  protocol: Protocol;
  target: string;
  timestamp: number;
}

/** A monitoring target. */
export interface Target {
  /** Request and validation settings for `http` / `https`. */
  http?: HttpOptions;
  /**
   * For `http`/`https`: hostname or full URL (e.g. `"example.com"` or `"example.com/health"`).
   * For `tcp`/`udp`: `"host:port"` format (e.g. `"example.com:443"`).
   * For `dns`: hostname to resolve (e.g. `"example.com"`).
   * For `ping`: IP address or hostname; hostnames are resolved before probing.
   */
  url: string;
  protocol: Protocol;
  /** Probe interval in milliseconds. Default: `5000` */
  interval?: number;
  /** Latency threshold in milliseconds above which a `slow` event is emitted. Default: `1000` */
  threshold?: number;
  /** Number of retries on failure before emitting a `down` or `probe_error` event. Default: `1` */
  retry?: number;
  /** Wait in milliseconds between retries. Default: global `retryDelay`, else `500` */
  retryDelay?: number;
}

/** Event payload passed to all event listeners. */
export interface PingfluxEvent {
  /** HTTP status code, for `http` / `https`. */
  statusCode?: number;
  /** Days until the TLS certificate expires, for `https`. */
  certDaysLeft?: number;
  target: string;
  protocol: Protocol;
  latency: number | null;
  /** Present only on `probe_error` events. */
  error?: string;
  /** Outcome of this probe. Matches the event name except on `change` events. */
  status: ProbeStatus;
  /** Present only on `change` events: the status of the probe before this one. */
  previous?: ProbeStatus;
  timestamp: number;
}

/** Snapshot of one active target. Returned by `Pingflux#snapshot()`. */
export interface TargetSnapshot {
  /** Target configuration as passed to `watch()`. */
  target: Target;
  /** Last known status, or `null` while the first probe is still pending. */
  status: ProbeStatus | null;
  /** Last event payload, or `null` while the first probe is still pending. */
  last: PingfluxEvent | null;
  /** Bounded history of recent probe events, oldest first. */
  history: PingfluxEvent[];
  /** Completed probe cycles for this watcher. */
  checks: number;
  /** Number of completed cycles classified as `up` or `slow`. */
  successes: number;
  /** Number of completed cycles classified as `down` or `probe_error`. */
  failures: number;
  /** Timestamp of the most recent status transition, or `null` if it never changed. */
  lastChangedAt: number | null;
}

/** JSON-serializable aggregate view of every active target. */
export interface MonitorSnapshot {
  generatedAt: number;
  total: number;
  byStatus: Record<ProbeStatus, number>;
  targets: TargetSnapshot[];
}

/** Options for `Pingflux#waitFor()`. */
export interface WaitForOptions {
  /** Maximum time to wait in milliseconds. Default: `30000`; `0` disables the timeout. */
  timeout?: number;
  /** Optional abort signal to cancel the wait early. */
  signal?: AbortSignal;
}

/** Global options passed to the `Pingflux` constructor. */
export interface PingfluxOptions {
  /** Default latency threshold in ms. Default: `1000` */
  threshold?: number;
  /** Default retry count on failure. Default: `1` */
  retry?: number;
  /** Default wait between retries in ms. Default: `500` */
  retryDelay?: number;
  /** Maximum history events kept per target. Default: `50`; `0` disables history. */
  historySize?: number;
}

/** Options of the standalone {@link ping} function. */
export interface PingOptions {
  /** Per-packet timeout in milliseconds (1–60000). Default: `2000` */
  timeout?: number;
  /** Number of echo requests to send one after the other (1–64). Default: `1` */
  count?: number;
  /** IP TTL / hop limit of the outgoing packets (1–255). `0` keeps the system default. Default: `0` */
  ttl?: number;
  /**
   * Send through a specific network interface, e.g. `"en0"` on macOS (uses Apple's `IP_BOUND_IF`) or
   * `"eth0"` on Linux (`SO_BINDTODEVICE`). Max 15 characters; letters, digits and `_ . : - @` only.
   * Not supported on Windows. Default: let the routing table decide.
   */
  interface?: string;
}

/** Aggregated statistics of a multi-packet ping (`count` greater than 1). */
export interface PingStats {
  sent: number;
  received: number;
  /** Share of lost packets, `0`–`100`. */
  lossPercent: number;
  min: number | null;
  max: number | null;
  avg: number | null;
  /** Standard deviation of the round-trip times. */
  jitter: number | null;
}

/** Result of the standalone {@link ping} function. */
export interface PingReport {
  /** Address that answered (the target, or a router for TTL errors). */
  from?: string | null;
  ok: boolean;
  /** The target exactly as it was passed in. */
  target: string;
  /** The IP address that was actually probed (after DNS resolution), `null` if resolution failed. */
  address: string | null;
  /** Round trip of the last packet in ms, `null` when it got no reply. */
  latency: number | null;
  /**
   * Round trip of whatever answered the last packet, in ms. Same as `latency` for a normal reply, but also
   * set when a router answered with Time Exceeded or Unreachable. `null` when nothing answered.
   */
  rtt: number | null;
  /** TTL (IPv4) or hop limit (IPv6) of the last reply, `null` when the platform does not expose it. */
  ttl: number | null;
  /** Estimated number of hops to the target (nearest initial TTL of 64, 128 or 255 minus `ttl`). */
  hops: number | null;
  /** ICMP type / code of the last reply, `null` when there was none. */
  icmpType: number | null;
  icmpCode: number | null;
  /** Error code or human readable message, present when `ok` is `false`. */
  error?: string;
  /** Present only when `count` is greater than 1. */
  stats: PingStats | null;
  timestamp: number;
}

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Deadline for the whole request in ms. Default: `10000` */
  timeout?: number;
  /** Accepted status codes. Default: any code below 400. */
  expectStatus?: number[];
  /** Text or pattern the response body must contain. */
  expectBody?: string | RegExp;
  /** Bytes of body read for `expectBody`. Default: 1 MiB */
  maxBodyBytes?: number;
  /** Default: `true` */
  rejectUnauthorized?: boolean;
  /** Fail when the certificate expires in fewer days than this. */
  minCertDays?: number;
}

export interface LatencyStats {
  samples: number;
  uptimePercent: number | null;
  min: number | null;
  max: number | null;
  avg: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  jitter: number | null;
}

export interface TraceOptions {
  /** Default: `30` */
  maxHops?: number;
  /** Per-hop timeout in ms. Default: `1000` */
  timeout?: number;
}

export interface TraceHop {
  ttl: number;
  /** The router (or the destination) that answered, `null` when the hop stayed silent. */
  address: string | null;
  /** Round trip to that hop in ms, `null` when it stayed silent. */
  latency: number | null;
  error?: string;
}

export interface TraceReport {
  target: string;
  address: string | null;
  reached: boolean;
  hops: TraceHop[];
  error?: string;
}

export interface ScanOptions {
  /** Per-port timeout in ms. Default: `1000` */
  timeout?: number;
  /** Parallel connections (1-1000). Default: `100` */
  concurrency?: number;
}

export interface PortResult {
  port: number;
  state: "open" | "closed" | "filtered";
  latency: number | null;
}
