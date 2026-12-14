import { MonitorSnapshot, TargetSnapshot } from "../interfaces";

const escapeLabel = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");

/** Render a snapshot in the Prometheus text exposition format. */
export function toPrometheus(snapshot: MonitorSnapshot): string {
  const lines: string[] = [];
  const metric = (name: string, type: string, help: string, value: (t: TargetSnapshot) => number | null) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const t of snapshot.targets) {
      const v = value(t);
      if (v === null) continue;
      lines.push(`${name}{target="${escapeLabel(t.target.url)}",protocol="${t.target.protocol}"} ${v}`);
    }
  };

  metric("pingflux_up", "gauge", "1 if the last probe reached the target.", (t) =>
    t.status === null ? null : t.status === "up" || t.status === "slow" ? 1 : 0,
  );
  metric("pingflux_latency_ms", "gauge", "Latency of the last probe in milliseconds.", (t) => t.last?.latency ?? null);
  metric("pingflux_checks_total", "counter", "Completed probe cycles.", (t) => t.checks);
  metric("pingflux_failures_total", "counter", "Failed probe cycles.", (t) => t.failures);
  metric("pingflux_cert_days_left", "gauge", "Days until the TLS certificate expires.", (t) => t.last?.certDaysLeft ?? null);
  return lines.join("\n") + "\n";
}
