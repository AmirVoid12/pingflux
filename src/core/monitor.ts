import { PingfluxEmitter } from "./emitter";
import {
  MonitorSnapshot,
  PingfluxEvent,
  PingfluxOptions,
  ProbeResult,
  ProbeStatus,
  Protocol,
  Target,
  TargetSnapshot,
  WaitForOptions,
} from "../interfaces";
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
const DEFAULT_HISTORY_SIZE = 50;
const DEFAULT_WAIT_TIMEOUT = 30_000;

interface Watcher {
  target: Target;
  timer: NodeJS.Timeout | null;
  running: boolean;
  stopped: boolean;
  /** Aborted on stop, so a pending retry delay does not keep the process alive. */
  abort: AbortController;
  lastStatus: ProbeStatus | null;
  lastEvent: PingfluxEvent | null;
  history: PingfluxEvent[];
  checks: number;
  successes: number;
  failures: number;
  lastChangedAt: number | null;
}

interface StatusWaiter {
  key: string;
  reject: (error: Error) => void;
  cleanup: () => void;
}

export class Monitor {
  private emitter: PingfluxEmitter;
  private watchers = new Map<string, Watcher>();
  private waiters = new Set<StatusWaiter>();
  private globalOptions: PingfluxOptions;
  private historySize: number;

  constructor(emitter: PingfluxEmitter, options?: PingfluxOptions) {
    this.emitter = emitter;
    this.globalOptions = options ?? {};
    this.historySize = clampInteger(options?.historySize, DEFAULT_HISTORY_SIZE, 0, 10_000);
  }

  private key(protocol: Protocol, url: string): string {
    return `${protocol}::${url}`;
  }

  private async runProbe(target: Target): Promise<ProbeResult> {
    switch (target.protocol) {
      case "http":
      case "https":
        return httpProbe(target.url, target.protocol, target.http);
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

  private async probeWithRetry(
    target: Target,
    retries: number,
    retryDelay: number,
    signal?: AbortSignal,
  ): Promise<ProbeResult | null> {
    let lastResult: ProbeResult | null = null;
    for (let i = 0; i <= retries; i++) {
      // A probe that throws must become a failed result, never an unhandled rejection.
      const result = await this.runProbe(target).catch(
        (err: Error): ProbeResult => ({
          ok: false,
          latency: null,
          error: err.message,
          protocol: target.protocol,
          target: target.url,
          timestamp: Date.now(),
        }),
      );
      if (signal?.aborted) return null;
      if (result.ok) return result;
      lastResult = result;
      if (i < retries) await delay(retryDelay, signal);
      if (signal?.aborted) return null;
    }
    return lastResult;
  }

  private classify(result: ProbeResult, threshold: number): ProbeStatus {
    if (!result.ok) return result.error ? "probe_error" : "down";
    if (result.latency !== null && isSlowLatency(result.latency, threshold)) return "slow";
    return "up";
  }

  private toEvent(result: ProbeResult, threshold: number): PingfluxEvent {
    return {
      target: result.target,
      protocol: result.protocol,
      latency: result.latency,
      error: result.error,
      status: this.classify(result, threshold),
      timestamp: result.timestamp,
      ...(result.statusCode !== undefined && { statusCode: result.statusCode }),
      ...(result.certDaysLeft !== undefined && { certDaysLeft: result.certDaysLeft }),
    };
  }

  private handle(watcher: Watcher, result: ProbeResult, threshold: number): void {
    const event = this.toEvent(result, threshold);
    const previous = watcher.lastStatus;

    watcher.lastStatus = event.status;
    watcher.lastEvent = event;
    watcher.checks++;
    if (event.status === "up" || event.status === "slow") watcher.successes++;
    else watcher.failures++;
    if (previous !== null && previous !== event.status) watcher.lastChangedAt = event.timestamp;
    if (this.historySize > 0) {
      watcher.history.push(event);
      if (watcher.history.length > this.historySize) {
        watcher.history.splice(0, watcher.history.length - this.historySize);
      }
    }

    switch (event.status) {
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

    if (previous !== null && previous !== event.status) {
      this.emitter.emitChange({ ...event, previous });
    }
  }

  /** Run one probe without creating a watcher or emitting events. */
  async probeOnce(target: Target): Promise<PingfluxEvent> {
    const retry = clampInteger(target.retry ?? this.globalOptions.retry, DEFAULT_RETRY, 0, 100);
    const retryDelay = clampInteger(
      target.retryDelay ?? this.globalOptions.retryDelay,
      DEFAULT_RETRY_DELAY,
      0,
      60_000,
    );
    const threshold = finiteNumber(target.threshold ?? this.globalOptions.threshold, DEFAULT_THRESHOLD);
    const result = await this.probeWithRetry({ ...target }, retry, retryDelay);
    if (result === null) throw new Error("Probe was cancelled");
    return this.toEvent(result, threshold);
  }

  watch(target: Target): boolean {
    const key = this.key(target.protocol, target.url);
    if (this.watchers.has(key)) return false;

    const interval = clampInteger(target.interval, DEFAULT_INTERVAL, 1, 2_147_483_647);
    const threshold = finiteNumber(target.threshold ?? this.globalOptions.threshold, DEFAULT_THRESHOLD);
    const retry = clampInteger(target.retry ?? this.globalOptions.retry, DEFAULT_RETRY, 0, 100);
    const retryDelay = clampInteger(
      target.retryDelay ?? this.globalOptions.retryDelay,
      DEFAULT_RETRY_DELAY,
      0,
      60_000,
    );
    const watcher: Watcher = {
      target: { ...target },
      timer: null,
      running: false,
      stopped: false,
      abort: new AbortController(),
      lastStatus: null,
      lastEvent: null,
      history: [],
      checks: 0,
      successes: 0,
      failures: 0,
      lastChangedAt: null,
    };

    const run = async () => {
      if (watcher.running || watcher.stopped) return;
      watcher.running = true;
      try {
        const result = await this.probeWithRetry(watcher.target, retry, retryDelay, watcher.abort.signal);
        if (result !== null && !watcher.stopped) this.handle(watcher, result, threshold);
      } finally {
        watcher.running = false;
      }
    };

    this.watchers.set(key, watcher);
    watcher.timer = setInterval(run, interval);
    void run();
    return true;
  }

  stop(protocol: Protocol, url: string): void {
    const key = this.key(protocol, url);
    const watcher = this.watchers.get(key);
    if (watcher === undefined) return;
    watcher.stopped = true;
    watcher.abort.abort();
    if (watcher.timer !== null) clearInterval(watcher.timer);
    this.watchers.delete(key);
    this.rejectWaiters(key, new Error(`Monitoring stopped for ${protocol}://${url}`));
  }

  stopAll(): void {
    for (const watcher of this.watchers.values()) {
      watcher.stopped = true;
      watcher.abort.abort();
      if (watcher.timer !== null) clearInterval(watcher.timer);
    }
    this.watchers.clear();
    for (const waiter of [...this.waiters]) {
      waiter.cleanup();
      waiter.reject(new Error("Monitoring stopped"));
    }
  }

  list(): Target[] {
    return Array.from(this.watchers.values(), (watcher) => ({ ...watcher.target }));
  }

  status(protocol: Protocol, url: string): ProbeStatus | null {
    return this.watchers.get(this.key(protocol, url))?.lastStatus ?? null;
  }

  /** Return a defensive copy of recent results for an active target. */
  history(protocol: Protocol, url: string, limit?: number): PingfluxEvent[] {
    const events = this.watchers.get(this.key(protocol, url))?.history ?? [];
    const count = clampInteger(limit, events.length, 0, events.length);
    return events.slice(Math.max(0, events.length - count)).map((event) => ({ ...event }));
  }

  /** Capture a JSON-serializable view of all active watchers. */
  snapshot(): MonitorSnapshot {
    const byStatus: Record<ProbeStatus, number> = { up: 0, down: 0, slow: 0, probe_error: 0 };
    const targets: TargetSnapshot[] = Array.from(this.watchers.values(), (watcher) => {
      if (watcher.lastStatus !== null) byStatus[watcher.lastStatus]++;
      return {
        target: { ...watcher.target },
        status: watcher.lastStatus,
        last: watcher.lastEvent === null ? null : { ...watcher.lastEvent },
        history: watcher.history.map((event) => ({ ...event })),
        checks: watcher.checks,
        successes: watcher.successes,
        failures: watcher.failures,
        lastChangedAt: watcher.lastChangedAt,
      };
    });
    return { generatedAt: Date.now(), total: targets.length, byStatus, targets };
  }

  /** Wait until an active target reaches one of the requested statuses. */
  waitFor(
    protocol: Protocol,
    url: string,
    expected: ProbeStatus | readonly ProbeStatus[],
    options: WaitForOptions = {},
  ): Promise<PingfluxEvent> {
    const key = this.key(protocol, url);
    const watcher = this.watchers.get(key);
    if (watcher === undefined) return Promise.reject(new Error(`Target is not being watched: ${protocol}://${url}`));
    const statuses = new Set(Array.isArray(expected) ? expected : [expected]);
    if (statuses.size === 0) return Promise.reject(new Error("At least one status is required"));
    if (watcher.lastEvent !== null && statuses.has(watcher.lastEvent.status)) {
      return Promise.resolve({ ...watcher.lastEvent });
    }
    if (options.signal?.aborted) return Promise.reject(abortError());

    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      const listener = (event: PingfluxEvent) => {
        if (event.protocol !== protocol || event.target !== url || !statuses.has(event.status)) return;
        cleanup();
        resolve({ ...event });
      };
      const onAbort = () => {
        cleanup();
        reject(abortError());
      };
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer);
        for (const event of ["up", "down", "slow", "probe_error"] as const) this.emitter.off(event, listener);
        options.signal?.removeEventListener("abort", onAbort);
        this.waiters.delete(waiter);
      };
      const waiter: StatusWaiter = { key, reject, cleanup };
      this.waiters.add(waiter);
      for (const event of ["up", "down", "slow", "probe_error"] as const) this.emitter.on(event, listener);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const timeout = clampInteger(options.timeout, DEFAULT_WAIT_TIMEOUT, 0, 2_147_483_647);
      if (timeout > 0) {
        timer = setTimeout(() => {
          cleanup();
          reject(new Error(`Timed out waiting for ${protocol}://${url}`));
        }, timeout);
      }
    });
  }

  private rejectWaiters(key: string, error: Error): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.key !== key) continue;
      waiter.cleanup();
      waiter.reject(error);
    }
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

function finiteNumber(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clampInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function abortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}
