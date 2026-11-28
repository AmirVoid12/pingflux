/**
 * Supported probe protocols.
 *
 * - `http` / `https` — HTTP GET request; resolves ok if status < 400
 * - `tcp` — TCP socket connect; resolves ok on successful connection
 * - `udp` — UDP packet send/receive; resolves ok if a response is received
 * - `dns` — DNS A/AAAA record lookup; resolves ok if at least one record found
 * - `ping` — ICMP echo request via a native addon (Linux and Windows)
 */
export type Protocol = "http" | "https" | "tcp" | "udp" | "dns" | "ping";

/**
 * Event types emitted by Pingflux.
 *
 * - `up` — target is reachable and within latency threshold
 * - `down` — target is unreachable with no specific error
 * - `slow` — target is reachable but latency exceeds threshold
 * - `probe_error` — probe failed with a specific error message
 * - `change` — the status differs from the previous probe of the same target
 *   (e.g. `up` → `down`). Fires in addition to the status event, never on the first probe.
 */
export type EventType = "up" | "down" | "slow" | "probe_error" | "change";

/**
 * Outcome of a single probe cycle. Every status except `change` is also an event name.
 */
export type ProbeStatus = "up" | "down" | "slow" | "probe_error";

/**
 * Internal result returned by each probe function.
 * Not exposed directly to end users — use `PingfluxEvent` for listener callbacks.
 */
export interface ProbeResult {
  ok: boolean;
  latency: number | null;
  error?: string;
  protocol: Protocol;
  target: string;
  timestamp: number;
}

/**
 * A monitoring target.
 *
 * @example
 * // HTTP target with custom interval and threshold
 * { protocol: "https", url: "example.com", interval: 10000, threshold: 500 }
 *
 * @example
 * // TCP target
 * { protocol: "tcp", url: "example.com:443" }
 *
 * @example
 * // ICMP ping — IP address or hostname (resolved before probing)
 * { protocol: "ping", url: "1.1.1.1" }
 */
export interface Target {
  /**
   * For `http`/`https`: hostname or full URL (e.g. `"example.com"` or `"example.com/health"`).
   * For `tcp`/`udp`: `"host:port"` format (e.g. `"example.com:443"`).
   * For `dns`: hostname to resolve (e.g. `"example.com"`).
   * For `ping`: IP address (e.g. `"1.1.1.1"`). Hostnames are resolved via DNS first.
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

/**
 * Event payload passed to all event listeners.
 *
 * @example
 * pingflux.on("up", (e: PingfluxEvent) => {
 *   console.log(`${e.protocol}://${e.target} — ${e.latency}ms`);
 * });
 */
export interface PingfluxEvent {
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

/**
 * Global options passed to the `Pingflux` constructor.
 * These apply to all targets unless overridden per-target.
 *
 * @example
 * const pf = new Pingflux({ threshold: 500, retry: 2 });
 */
export interface PingfluxOptions {
  /** Default latency threshold in ms. Default: `1000` */
  threshold?: number;
  /** Default retry count on failure. Default: `1` */
  retry?: number;
  /** Default wait between retries in ms. Default: `500` */
  retryDelay?: number;
}