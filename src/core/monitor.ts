import { PingfluxEmitter } from "./emitter";
import { Target, ProbeResult, Protocol, ProbeStatus, PingfluxEvent, PingfluxOptions } from "../interfaces";
import { httpProbe } from "../probes/http";
import { tcpProbe } from "../probes/tcp";
import { udpProbe } from "../probes/udp";
import { dnsProbe } from "../probes/dns";
import { pingProbe } from "../probes/ping";
import { isSlowLatency } from "../utils/latency";

const DEFAULT_INTERVAL = 5000;
const DEFAULT_THRESHOLD = 1000;
const DEFAULT_RETRY = 1;
const DEFAULT_RETRY_DELAY = 500;

/** Runtime state of one watched target. */
interface Watcher {
  target: Target;
  timer: NodeJS.Timeout | null;
  /** A probe cycle is in flight; the next tick is skipped. */
  running: boolean;
  /** Set by `stop()` so an in-flight probe never reports after the target was removed. */
  stopped: boolean;
  /** Status of the previous completed probe, `null` before the first one. */
  lastStatus: ProbeStatus | null;
}

export class Monitor {
  private emitter: PingfluxEmitter;
  private watchers: Map<string, Watcher>;
  private globalOptions: PingfluxOptions;

  constructor(emitter: PingfluxEmitter, options?: PingfluxOptions) {
    this.emitter = emitter;
    this.watchers = new Map();
    this.globalOptions = options ?? {};
  }

  private key(protocol: Protocol, url: string): string {
    return `${protocol}::${url}`;
  }

  private async runProbe(target: Target): Promise<ProbeResult> {
    switch (target.protocol) {
      case "http":
      case "https":
        return httpProbe(target.url, target.protocol);
      case "tcp":
        return tcpProbe(target.url);
      case "udp":
        return udpProbe(target.url);
      case "dns":
        return dnsProbe(target.url);
      case "ping":
        return pingProbe(target.url);
      default:
        return {
          ok: false,
          latency: null,
          error: "Unknown protocol",
          protocol: target.protocol as Protocol,
          target: target.url,
          timestamp: Date.now(),
        };
    }
  }

  /**
   * Run a probe, retrying on failure. Returns `null` when the watcher was stopped
   * while the probe (or the wait between retries) was in progress.
   */
  private async runWithRetry(watcher: Watcher, retries: number, retryDelay: number): Promise<ProbeResult | null> {
    let lastResult: ProbeResult | null = null;
    for (let i = 0; i <= retries; i++) {
      const result = await this.runProbe(watcher.target);
      if (watcher.stopped) return null;
      if (result.ok) return result;
      lastResult = result;
      if (i < retries) await new Promise((r) => setTimeout(r, retryDelay));
      if (watcher.stopped) return null;
    }
    return lastResult;
  }

  private classify(result: ProbeResult, threshold: number): ProbeStatus {
    if (!result.ok) return result.error ? "probe_error" : "down";
    if (result.latency !== null && isSlowLatency(result.latency, threshold)) return "slow";
    return "up";
  }

  private handle(watcher: Watcher, result: ProbeResult, threshold: number): void {
    const status = this.classify(result, threshold);
    const event: PingfluxEvent = {
      target: result.target,
      protocol: result.protocol,
      latency: result.latency,
      error: result.error,
      status,
      timestamp: result.timestamp,
    };

    const previous = watcher.lastStatus;
    watcher.lastStatus = status;

    switch (status) {
      case "probe_error":
        this.emitter.emitError(event);
        break;
      case "down":
        this.emitter.emitDown(event);
        break;
      case "slow":
        this.emitter.emitSlow(event);
        break;
      default:
        this.emitter.emitUp(event);
    }

    // The very first probe has no previous state, so it never counts as a change.
    if (previous !== null && previous !== status) {
      this.emitter.emitChange({ ...event, previous });
    }
  }

  /**
   * Start monitoring a target.
   * Runs the appropriate probe immediately and then on every `interval` ms.
   * If the same target (same protocol + url) is already being watched, this call is a no-op.
   *
   * @param target - The target to monitor.
   * @returns `true` if monitoring started, `false` if the target was already being watched.
   *
   * @example
   * const added = monitor.watch({ protocol: "https", url: "example.com" });
   * console.log(added); // true
   * const duplicate = monitor.watch({ protocol: "https", url: "example.com" });
   * console.log(duplicate); // false
   */
  watch(target: Target): boolean {
    const key = this.key(target.protocol, target.url);
    if (this.watchers.has(key)) return false;

    const interval = target.interval ?? DEFAULT_INTERVAL;
    const threshold = target.threshold ?? this.globalOptions.threshold ?? DEFAULT_THRESHOLD;
    const retry = target.retry ?? this.globalOptions.retry ?? DEFAULT_RETRY;
    const retryDelay = target.retryDelay ?? this.globalOptions.retryDelay ?? DEFAULT_RETRY_DELAY;

    const watcher: Watcher = {
      target: { ...target },
      timer: null,
      running: false,
      stopped: false,
      lastStatus: null,
    };

    const run = async () => {
      if (watcher.running || watcher.stopped) return;
      watcher.running = true;
      try {
        const result = await this.runWithRetry(watcher, retry, retryDelay);
        if (result !== null && !watcher.stopped) {
          this.handle(watcher, result, threshold);
        }
      } finally {
        watcher.running = false;
      }
    };

    this.watchers.set(key, watcher);
    watcher.timer = setInterval(run, interval);
    void run();
    return true;
  }

  /**
   * Stop monitoring a specific target by its exact protocol and url.
   * A probe that is already in flight is discarded: no event is emitted after `stop()` returns.
   * If no matching target is found, the call is a no-op.
   *
   * @param protocol - The protocol of the target to stop.
   * @param url - The url of the target to stop.
   *
   * @example
   * monitor.stop("https", "example.com");
   */
  stop(protocol: Protocol, url: string): void {
    const key = this.key(protocol, url);
    const watcher = this.watchers.get(key);
    if (watcher === undefined) return;

    watcher.stopped = true;
    if (watcher.timer !== null) clearInterval(watcher.timer);
    this.watchers.delete(key);
  }

  /**
   * Stop all active monitors and clear all internal state.
   *
   * @example
   * monitor.stopAll();
   */
  stopAll(): void {
    for (const watcher of this.watchers.values()) {
      watcher.stopped = true;
      if (watcher.timer !== null) clearInterval(watcher.timer);
    }
    this.watchers.clear();
  }

  /**
   * List the targets that are currently being watched.
   *
   * @returns A copy of every active target, in the order they were added.
   */
  list(): Target[] {
    return Array.from(this.watchers.values(), (w) => ({ ...w.target }));
  }

  /**
   * Last known status of a watched target.
   *
   * @returns `null` if the target is not watched or its first probe has not finished yet.
   */
  status(protocol: Protocol, url: string): ProbeStatus | null {
    return this.watchers.get(this.key(protocol, url))?.lastStatus ?? null;
  }
}
