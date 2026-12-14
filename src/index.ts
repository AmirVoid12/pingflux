import { computeStats } from "./metrics/stats";
import { toPrometheus } from "./metrics/prometheus";
import type { LatencyStats } from "./interfaces";
import { Monitor } from "./core/monitor";
import { PingfluxEmitter } from "./core/emitter";
import {
  EventType,
  MonitorSnapshot,
  PingfluxEvent,
  PingfluxOptions,
  ProbeStatus,
  Protocol,
  Target,
  WaitForOptions,
} from "./interfaces";

export type {
  EventType,
  MonitorSnapshot,
  PingfluxEvent,
  PingfluxOptions,
  ProbeStatus,
  Protocol,
  Target,
  TargetSnapshot,
  WaitForOptions,
} from "./interfaces";
export type { PingOptions, PingStats, PingReport } from "./interfaces";
export { ping } from "./probes/ping";
export { traceRoute } from "./net/traceroute";
export { scanPorts, parsePorts } from "./net/portscan";
export { computeStats } from "./metrics/stats";
export { toPrometheus } from "./metrics/prometheus";
export type {
  HttpOptions,
  LatencyStats,
  PortResult,
  ScanOptions,
  TraceHop,
  TraceOptions,
  TraceReport,
} from "./interfaces";

export class Pingflux {
  private emitter: PingfluxEmitter;
  private monitor: Monitor;

  constructor(options?: PingfluxOptions) {
    this.emitter = new PingfluxEmitter();
    this.monitor = new Monitor(this.emitter, options);
  }

  /** Start monitoring a target immediately and then at its configured interval. */
  watch(target: Target): boolean {
    return this.monitor.watch(target);
  }

  /** Run one probe without adding a watcher or emitting an event. */
  probeOnce(target: Target): Promise<PingfluxEvent> {
    return this.monitor.probeOnce(target);
  }

  on(event: EventType, callback: (data: PingfluxEvent) => void): void {
    this.emitter.on(event, callback);
  }

  off(event: EventType, callback: (data: PingfluxEvent) => void): void {
    this.emitter.off(event, callback);
  }

  stop(protocol: Protocol, url: string): void {
    this.monitor.stop(protocol, url);
  }

  stopAll(): void {
    this.monitor.stopAll();
  }

  list(): Target[] {
    return this.monitor.list();
  }

  status(protocol: Protocol, url: string): ProbeStatus | null {
    return this.monitor.status(protocol, url);
  }

  /** Recent results for an active target, newest item last. */
  history(protocol: Protocol, url: string, limit?: number): PingfluxEvent[] {
    return this.monitor.history(protocol, url, limit);
  }

  /** Uptime and latency percentiles over the kept history of a target. */
  stats(protocol: Protocol, url: string): LatencyStats {
    return computeStats(this.history(protocol, url));
  }

  /** Current state in the Prometheus text format, ready to serve on `/metrics`. */
  metrics(): string {
    return toPrometheus(this.snapshot());
  }

  /** JSON-serializable aggregate of all active monitors. */
  snapshot(): MonitorSnapshot {
    return this.monitor.snapshot();
  }

  /** Resolve when an active target reaches one of the requested statuses. */
  waitFor(
    protocol: Protocol,
    url: string,
    expected: ProbeStatus | readonly ProbeStatus[],
    options?: WaitForOptions,
  ): Promise<PingfluxEvent> {
    return this.monitor.waitFor(protocol, url, expected, options);
  }
}
