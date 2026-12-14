import { LatencyStats, PingfluxEvent } from "../interfaces";

/** Uptime and latency percentiles (nearest rank) over a list of probe events. */
export function computeStats(events: readonly PingfluxEvent[]): LatencyStats {
  const ok = events.filter((e) => e.status === "up" || e.status === "slow");
  const series = ok.map((e) => e.latency).filter((v): v is number => v !== null);
  const sorted = [...series].sort((a, b) => a - b);
  const pct = (p: number) => (sorted.length ? sorted[Math.ceil((p / 100) * sorted.length) - 1] : null);
  // Jitter: mean difference between consecutive latencies.
  const jitter =
    series.length > 1 ? series.slice(1).reduce((sum, v, i) => sum + Math.abs(v - series[i]), 0) / (series.length - 1) : null;

  return {
    samples: events.length,
    uptimePercent: events.length ? (100 * ok.length) / events.length : null,
    min: sorted[0] ?? null,
    max: sorted[sorted.length - 1] ?? null,
    avg: sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : null,
    p50: pct(50),
    p95: pct(95),
    p99: pct(99),
    jitter,
  };
}
