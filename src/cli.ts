#!/usr/bin/env node
import { computeStats } from "./metrics/stats";
import { scanPorts } from "./net/portscan";
import { traceRoute } from "./net/traceroute";
import { httpProbe } from "./probes/http";
import { ping } from "./probes/ping";
import { PingfluxEvent, PortResult } from "./interfaces";

// ─── Commands and options ────────────────────────────────────────────────────────────────────────
// One table describes every option. Parsing, validation and the --help text are all generated from
// it, so they cannot drift apart.

type Command = "ping" | "trace" | "scan" | "http";
const COMMANDS: Command[] = ["ping", "trace", "scan", "http"];

interface OptionSpec {
  name: string;
  short?: string;
  /** `flag` takes no value, the others do. */
  kind: "flag" | "number" | "string";
  /** Commands the option applies to; omitted = all of them. */
  only?: Command[];
  min?: number;
  max?: number;
  /** Placeholder in the help text. */
  value?: string;
  help: string;
}

const OPTIONS: OptionSpec[] = [
  { name: "count", short: "c", kind: "number", only: ["ping"], min: 0, max: 1_000_000, value: "n", help: "packets to send, 0 = until Ctrl+C (default 4)" },
  { name: "interval", short: "i", kind: "number", only: ["ping"], min: 100, max: 3_600_000, value: "ms", help: "pause between packets (default 1000)" },
  { name: "ttl", kind: "number", only: ["ping"], min: 1, max: 255, value: "n", help: "IP time to live / hop limit" },
  { name: "interface", short: "I", kind: "string", only: ["ping"], value: "name", help: "send through this network interface (en0, eth0)" },
  { name: "max-hops", short: "m", kind: "number", only: ["trace"], min: 1, max: 255, value: "n", help: "give up after this many hops (default 30)" },
  { name: "all", kind: "flag", only: ["scan"], help: "list closed and filtered ports too" },
  { name: "timeout", short: "t", kind: "number", min: 1, max: 60_000, value: "ms", help: "timeout per probe" },
  { name: "json", kind: "flag", help: "machine readable output" },
  { name: "no-color", kind: "flag", help: "plain output (also honours NO_COLOR)" },
];

const SUMMARY: Record<Command, string> = {
  ping: "ICMP echo with latency statistics",
  trace: "route to a host, hop by hop",
  scan: "TCP port scan",
  http: "status, latency and TLS certificate of a URL",
};

const USAGE: Record<Command, string> = {
  ping: "pingflux ping [options] <host>",
  trace: "pingflux trace [options] <host>",
  scan: "pingflux scan [options] <host> [ports]",
  http: "pingflux http [options] <url>",
};

const EXAMPLES: Record<Command, string[]> = {
  ping: ["pingflux ping 1.1.1.1", "pingflux ping example.com -c 10 -i 500", "pingflux ping ::1 --json"],
  trace: ["pingflux trace example.com", "pingflux trace 8.8.8.8 -m 15 -t 800"],
  scan: ["pingflux scan 192.168.1.10", "pingflux scan example.com 22,80,443,8000-8100 --all"],
  http: ["pingflux http https://example.com", "pingflux http example.com --json"],
};

const COMMON_PORTS = "21,22,23,25,53,80,110,143,443,465,587,993,995,3306,3389,5432,6379,8080,8443,27017";

const SERVICES: Record<number, string> = {
  21: "ftp", 22: "ssh", 23: "telnet", 25: "smtp", 53: "dns", 80: "http", 110: "pop3", 143: "imap",
  443: "https", 465: "smtps", 587: "submission", 993: "imaps", 995: "pop3s", 3306: "mysql",
  3389: "rdp", 5432: "postgresql", 6379: "redis", 8080: "http-alt", 8443: "https-alt", 27017: "mongodb",
};

class UsageError extends Error {}

interface Parsed {
  words: string[];
  values: Map<string, number | string | true>;
  help: boolean;
  version: boolean;
}

const specFor = (token: string): OptionSpec | undefined =>
  OPTIONS.find((o) => token === `--${o.name}` || (o.short !== undefined && token === `-${o.short}`));

function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { words: [], values: new Map(), help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      out.words.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h" || token === "--help") out.help = true;
    else if (token === "-v" || token === "--version") out.version = true;
    else if (token.startsWith("-") && token.length > 1 && !/^-\d/.test(token)) {
      const eq = token.startsWith("--") ? token.indexOf("=") : -1;
      let flag = eq === -1 ? token : token.slice(0, eq);
      let spec = specFor(flag);
      // `-c5` is the same as `-c 5`, the way ping and most other tools accept it.
      let attached: string | undefined;
      if (!spec && /^-[A-Za-z]./.test(token)) {
        const short = specFor(token.slice(0, 2));
        if (short && short.kind !== "flag") {
          spec = short;
          flag = token.slice(0, 2);
          attached = token.slice(2);
        }
      }
      if (!spec) throw new UsageError(`Unknown option: ${flag}`);
      if (spec.kind === "flag") {
        if (eq !== -1) throw new UsageError(`${flag} does not take a value`);
        out.values.set(spec.name, true);
        continue;
      }
      const raw = attached ?? (eq === -1 ? argv[++i] : token.slice(eq + 1));
      if (raw === undefined || raw === "") throw new UsageError(`${flag} needs a value`);
      if (spec.kind === "string") {
        out.values.set(spec.name, raw);
        continue;
      }
      if (!/^\d+$/.test(raw)) throw new UsageError(`${flag} needs a whole number, got "${raw}"`);
      const n = Number(raw);
      if (n < (spec.min ?? 0) || n > (spec.max ?? Number.MAX_SAFE_INTEGER)) {
        throw new UsageError(`${flag} must be between ${spec.min} and ${spec.max}`);
      }
      out.values.set(spec.name, n);
    } else {
      out.words.push(token);
    }
  }
  return out;
}

// ─── Output helpers ──────────────────────────────────────────────────────────────────────────────

let color = false;
const paint = (code: number) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint(1), dim = paint(2), red = paint(31), green = paint(32), yellow = paint(33), cyan = paint(36);

/** Replies and error strings come from the network: strip control characters before printing. */
const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, "");

/** Latency with enough precision to be useful on loopback (0.042 ms) and readable on the internet (48.9 ms). */
const fmtMs = (v: number | null) => (v === null ? "-" : `${v < 1 ? v.toFixed(3) : v < 10 ? v.toFixed(2) : v.toFixed(1)} ms`);
/** Colored by speed. `width` pads the visible text, so columns stay aligned with or without colors. */
const speed = (v: number, width = 0) => (v < 100 ? green : v < 300 ? yellow : red)(fmtMs(v).padEnd(width));
const printJson = (v: unknown) => console.log(JSON.stringify(v, null, 2));

/** `ERR_TTL_EXCEEDED` -> `ttl exceeded`; readable messages pass through untouched. */
function describe(error: string | undefined): string {
  if (!error) return "no reply";
  const code = /^ERR6?_([A-Z_]+)$/.exec(error);
  return clean(code ? code[1].toLowerCase().replace(/_/g, " ") : error);
}

const num = (p: Parsed, key: string): number | undefined => {
  const v = p.values.get(key);
  return typeof v === "number" ? v : undefined;
};
const flag = (p: Parsed, key: string) => p.values.get(key) === true;

/** Where a name came from: `example.com (93.184.216.34)`, or just the address when they are the same. */
const named = (host: string, address: string | null) =>
  bold(clean(host)) + (address && address !== host ? dim(` (${address})`) : "");

// ─── ping ────────────────────────────────────────────────────────────────────────────────────────

/** Thrown for a target that cannot be probed at all (unknown host, no ICMP socket): no summary follows. */
class FatalProbeError extends Error {}

async function runPing(host: string, p: Parsed): Promise<number> {
  const count = num(p, "count") ?? 4;
  const interval = num(p, "interval") ?? 1000;
  const asJson = flag(p, "json");
  if (asJson && count === 0) throw new UsageError("--json needs a --count above 0");

  const events: PingfluxEvent[] = [];
  const replies: { seq: number; ok: boolean; latency: number | null; ttl: number | null; from: string | null; error?: string }[] = [];
  let sent = 0;
  let received = 0;
  let address: string | null = null;
  let stopped = false;
  let wake = () => {};
  const onSigint = () => {
    stopped = true;
    wake();
  };
  process.once("SIGINT", onSigint);

  try {
    for (let seq = 1; !stopped && (count === 0 || seq <= count); seq++) {
      const r = await ping(host, { timeout: num(p, "timeout"), ttl: num(p, "ttl"), interface: p.values.get("interface") as string | undefined });
      if (seq === 1) {
        // No address means the host never resolved; a refused socket repeats for every packet. Say so once.
        if (r.address === null || (r.error && /Cannot open ICMP|ICMP handle|native ICMP addon|supported on Linux|INTERFACE/i.test(r.error))) {
          throw new FatalProbeError(describe(r.error));
        }
        address = r.address;
        if (!asJson) console.log(`${bold("PING")} ${named(host, address)}\n`);
      }
      sent++;
      if (r.ok) received++;
      events.push({
        target: host, protocol: "ping", latency: r.latency, error: r.error,
        status: r.ok ? "up" : "down", timestamp: r.timestamp,
      });
      // Keep memory flat in endless mode.
      if (events.length > 10_000) events.shift();
      if (asJson) {
        replies.push({
          seq, ok: r.ok, latency: r.latency, ttl: r.ttl, from: r.from ?? null,
          ...(r.error !== undefined ? { error: describe(r.error) } : {}),
        });
      } else {
        const label = dim(`seq ${String(seq).padStart(3)}`);
        if (r.ok) console.log(`  ${green("●")} ${label}  ${speed(r.latency!, 11)}${r.ttl !== null ? dim(`ttl ${r.ttl}`) : ""}`);
        else console.log(`  ${red("●")} ${label}  ${red(describe(r.error))}${r.from ? dim(`  from ${r.from}`) : ""}`);
      }
      if (!stopped && (count === 0 || seq < count)) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, interval);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    }
  } finally {
    process.off("SIGINT", onSigint);
  }

  const s = computeStats(events);
  const lossPercent = sent ? (100 * (sent - received)) / sent : 100;
  if (asJson) {
    printJson({ host, address, sent, received, lossPercent, ...s, replies });
  } else if (sent > 0) {
    console.log(`\n${bold(clean(host))} ${dim("ping statistics")}`);
    console.log(`  ${sent} sent, ${received} received, ${(lossPercent > 0 ? yellow : green)(`${lossPercent.toFixed(0)}% loss`)}`);
    if (received > 0) {
      console.log(`  min ${fmtMs(s.min)}   avg ${fmtMs(s.avg)}   p95 ${fmtMs(s.p95)}   max ${fmtMs(s.max)}   jitter ${fmtMs(s.jitter)}`);
    }
  }
  return received > 0 ? 0 : 1;
}

// ─── trace ───────────────────────────────────────────────────────────────────────────────────────

async function runTrace(host: string, p: Parsed): Promise<number> {
  const maxHops = num(p, "max-hops") ?? 30;
  const r = await traceRoute(host, { maxHops, timeout: num(p, "timeout") });
  if (flag(p, "json")) {
    printJson(r);
    return r.reached ? 0 : 1;
  }
  if (r.address === null) throw new FatalProbeError(describe(r.error));

  console.log(`${bold("TRACE")} ${named(host, r.address)}${dim(`, ${maxHops} hops max`)}\n`);
  const width = Math.max(15, ...r.hops.map((h) => (h.address ?? "*").length));
  for (const h of r.hops) {
    const ttl = dim(String(h.ttl).padStart(3));
    if (h.address === null) {
      console.log(`  ${ttl}  ${dim("*".padEnd(width))}  ${dim(describe(h.error))}`);
    } else {
      const last = r.reached && h.ttl === r.hops.length;
      console.log(`  ${ttl}  ${(last ? green : cyan)(h.address.padEnd(width))}  ${h.latency !== null ? speed(h.latency) : dim(describe(h.error))}`);
    }
  }
  if (r.error) console.error(red(`\n${describe(r.error)}`));
  else console.log(r.reached ? green(`\nReached in ${r.hops.length} hop${r.hops.length === 1 ? "" : "s"}`) : yellow("\nDestination not reached"));
  return r.reached ? 0 : 1;
}

// ─── scan ────────────────────────────────────────────────────────────────────────────────────────

async function runScan(host: string, ports: string, p: Parsed): Promise<number> {
  let results: PortResult[];
  try {
    results = await scanPorts(host, ports, { timeout: num(p, "timeout") });
  } catch (err) {
    // An unknown host reads the same as it does for `ping`, not as a raw getaddrinfo message.
    const e = err as NodeJS.ErrnoException;
    if (e.syscall === "getaddrinfo") throw new FatalProbeError(`DNS lookup failed: ${e.code ?? e.message}`);
    throw err;
  }
  if (flag(p, "json")) {
    printJson(results);
    return 0;
  }
  const state = (s: PortResult["state"]) => results.filter((r) => r.state === s).length;
  const shown = flag(p, "all") ? results : results.filter((r) => r.state === "open");

  console.log(`${bold("SCAN")} ${bold(clean(host))}${dim(`, ${results.length} port${results.length === 1 ? "" : "s"}`)}\n`);
  if (shown.length > 0) {
    console.log(dim(`  ${"PORT".padEnd(7)}${"STATE".padEnd(10)}${"SERVICE".padEnd(13)}TIME`));
    for (const r of shown) {
      const paintState = r.state === "open" ? green : r.state === "closed" ? dim : yellow;
      const service = SERVICES[r.port] ?? "";
      console.log(`  ${String(r.port).padEnd(7)}${paintState(r.state.padEnd(10))}${dim(service.padEnd(13))}${r.latency !== null ? fmtMs(r.latency) : ""}`);
    }
    console.log("");
  }
  console.log(`${green(`${state("open")} open`)}, ${state("closed")} closed, ${state("filtered")} filtered`);
  return 0;
}

// ─── http ────────────────────────────────────────────────────────────────────────────────────────

async function runHttp(url: string, p: Parsed): Promise<number> {
  const protocol = url.startsWith("http://") ? "http" : "https";
  const r = await httpProbe(url, protocol, { timeout: num(p, "timeout") });
  if (flag(p, "json")) {
    const { headers, ...rest } = r;
    printJson(rest);
    return r.ok ? 0 : 1;
  }
  console.log(`${r.ok ? green("●") : red("●")} ${bold(clean(url))}\n`);
  const row = (label: string, value: string) => console.log(`  ${dim(label.padEnd(13))}${value}`);
  if (r.statusCode !== undefined) {
    const paintStatus = r.statusCode < 300 ? green : r.statusCode < 400 ? cyan : r.statusCode < 500 ? yellow : red;
    row("status", paintStatus(String(r.statusCode)));
  }
  if (r.latency !== null) row("latency", speed(r.latency));
  if (r.certDaysLeft !== undefined) row("certificate", (r.certDaysLeft < 14 ? red : green)(`${r.certDaysLeft} days left`));
  if (r.error) row("error", red(clean(r.error)));
  return r.ok ? 0 : 1;
}

// ─── help ────────────────────────────────────────────────────────────────────────────────────────

const optionLine = (o: OptionSpec) => {
  const names = `${o.short ? `-${o.short}, ` : "    "}--${o.name}${o.value ? ` <${o.value}>` : ""}`;
  return `  ${names.padEnd(26)}${o.help}`;
};

function generalHelp(version: string): string {
  const commands = COMMANDS.map((c) => `  ${c.padEnd(8)}${SUMMARY[c]}`).join("\n");
  const common = OPTIONS.filter((o) => !o.only).map(optionLine).join("\n");
  return `${bold("pingflux")} ${dim(version)}  network diagnostics

${bold("Usage")}
  pingflux <host>                 same as: pingflux ping <host>
  pingflux <command> [options] <target>
  pingflux help <command>         options and examples of one command

${bold("Commands")}
${commands}

${bold("Options for every command")}
${common}
  -h, --help                show help
  -v, --version             show the version

${bold("Exit codes")}
  0  success    1  target unreachable or probe failed    2  usage error`;
}

function commandHelp(command: Command): string {
  const own = OPTIONS.filter((o) => o.only?.includes(command)).map(optionLine);
  const common = OPTIONS.filter((o) => !o.only).map(optionLine);
  return `${bold(`pingflux ${command}`)}  ${SUMMARY[command]}

${bold("Usage")}
  ${USAGE[command]}

${bold("Options")}
${[...own, ...common].join("\n")}

${bold("Examples")}
${EXAMPLES[command].map((e) => `  ${e}`).join("\n")}`;
}

/** Closest command name for a typo, or undefined when nothing is close. */
function suggest(word: string): Command | undefined {
  return COMMANDS.find((c) => c.startsWith(word.slice(0, 2)) && Math.abs(c.length - word.length) <= 2);
}

// ─── main ────────────────────────────────────────────────────────────────────────────────────────

async function main(argv: string[]): Promise<number> {
  const p = parseArgs(argv);
  const forced = process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "" && process.env.FORCE_COLOR !== "0";
  color = !flag(p, "no-color") && !process.env.NO_COLOR && (forced || Boolean(process.stdout.isTTY));
  const version: string = require("../package.json").version;

  if (p.version) {
    console.log(version);
    return 0;
  }

  // `pingflux help [command]`
  if (p.words[0] === "help") {
    const topic = p.words[1];
    if (topic === undefined) console.log(generalHelp(version));
    else if (COMMANDS.includes(topic as Command)) console.log(commandHelp(topic as Command));
    else throw new UsageError(`Unknown command: ${topic}`);
    return 0;
  }

  const explicit = COMMANDS.includes(p.words[0] as Command);
  const command: Command = explicit ? (p.words.shift() as Command) : "ping";

  if (p.help) {
    console.log(explicit ? commandHelp(command) : generalHelp(version));
    return 0;
  }
  if (p.words.length === 0) {
    // A command with no target: point at that command, not at the whole manual.
    if (explicit) throw new UsageError(`Missing target. Usage: ${USAGE[command]}`);
    console.log(generalHelp(version));
    return 2;
  }

  // Two words and the first is no command: most likely a typo, not a host.
  if (!explicit && p.words.length > 1) {
    const guess = suggest(p.words[0]);
    throw new UsageError(`Unknown command: ${p.words[0]}${guess ? `. Did you mean "${guess}"?` : ""}`);
  }

  for (const name of p.values.keys()) {
    const spec = OPTIONS.find((o) => o.name === name)!;
    if (spec.only && !spec.only.includes(command)) throw new UsageError(`--${name} does not apply to "${command}"`);
  }

  const [target, extra, ...rest] = p.words;
  if (rest.length || (extra !== undefined && command !== "scan")) throw new UsageError("Too many arguments");

  if (command === "trace") return runTrace(target, p);
  if (command === "scan") return runScan(target, extra ?? COMMON_PORTS, p);
  if (command === "http") return runHttp(target, p);
  return runPing(target, p);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: Error) => {
    if (err instanceof FatalProbeError) {
      console.error(red(`pingflux: ${err.message}`));
      process.exitCode = 1;
      return;
    }
    console.error(red(`error: ${clean(err.message)}`));
    if (err instanceof UsageError) console.error("Run pingflux --help for usage.");
    process.exitCode = err instanceof UsageError || err instanceof RangeError || err instanceof TypeError ? 2 : 1;
  },
);
