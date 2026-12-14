import * as dns from "dns";
import * as net from "net";
import { PortResult, ScanOptions } from "../interfaces";

const MAX_PORTS = 65535;

/** Expand `"22,80,8000-8010"` or `[22, 80]` to a sorted list of unique ports. Throws on bad input. */
export function parsePorts(spec: string | readonly number[]): number[] {
  const ports = new Set<number>();
  const add = (p: number) => {
    if (!Number.isInteger(p) || p < 1 || p > MAX_PORTS) throw new RangeError(`Invalid port: ${p}`);
    ports.add(p);
  };
  if (typeof spec === "string") {
    for (const part of spec.split(",")) {
      const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
      if (!m) throw new RangeError(`Invalid port list: ${JSON.stringify(part)}`);
      const from = Number(m[1]);
      const to = Number(m[2] ?? m[1]);
      if (from > to || to > MAX_PORTS) throw new RangeError(`Invalid port range: ${part.trim()}`);
      for (let p = from; p <= to; p++) add(p);
    }
  } else {
    spec.forEach(add);
  }
  if (ports.size === 0) throw new RangeError("No ports given");
  return [...ports].sort((a, b) => a - b);
}

function checkPort(host: string, port: number, timeout: number): Promise<PortResult> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const socket = net.connect({ host, port });
    const finish = (state: PortResult["state"]) => {
      clearTimeout(timer);
      socket.destroy();
      const latency = state === "open" ? Number(process.hrtime.bigint() - start) / 1e6 : null;
      resolve({ port, state, latency });
    };
    const timer = setTimeout(() => finish("filtered"), timeout);
    socket.once("connect", () => finish("open"));
    socket.once("error", (err: NodeJS.ErrnoException) => finish(err.code === "ECONNREFUSED" ? "closed" : "filtered"));
  });
}

/** TCP connect scan. Only scan hosts you own or are allowed to test. */
export async function scanPorts(
  host: string,
  ports: string | readonly number[],
  options: ScanOptions = {},
): Promise<PortResult[]> {
  if (!host) throw new TypeError("Host is required");
  const list = parsePorts(ports);
  const timeout = Math.max(1, options.timeout ?? 1000);
  const concurrency = Math.min(1000, Math.max(1, Math.trunc(options.concurrency ?? 100) || 100));
  // Resolve once: an unknown host is an error, not a list of "filtered" ports.
  const { address } = await dns.promises.lookup(host.replace(/^\[|\]$/g, ""));
  const results: PortResult[] = new Array(list.length);
  let next = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, list.length) }, async () => {
      while (next < list.length) {
        const i = next++;
        results[i] = await checkPort(address, list[i], timeout);
      }
    }),
  );
  return results;
}
