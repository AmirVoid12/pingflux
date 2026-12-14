<p align="center">
  <img src="https://raw.githubusercontent.com/AmirVoid12/pingflux/main/assets/logo.svg" width="128" height="128" alt="pingflux logo" />
</p>

<h1 align="center">pingflux</h1>

<p align="center">
  network monitoring library for Node.js — probes hosts over HTTP, TCP, UDP, DNS, and ICMP, emits events, handles retries.
</p>

<p align="center">
  <img src="https://img.shields.io/npm/v/pingflux?style=flat-square&color=14b8a6" />
  <img src="https://img.shields.io/badge/runtime-Node.js-339933?style=flat-square" />
  <img src="https://img.shields.io/badge/language-TypeScript-3178c6?style=flat-square" />
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-fcc624?style=flat-square" />
</p>

<p align="center">
  <a href="https://github.com/AmirVoid12/pingflux/wiki"><b>wiki</b></a> ·
  <a href="https://www.npmjs.com/package/pingflux">npm</a> ·
  <a href="https://github.com/AmirVoid12/pingflux/issues">issues</a>
</p>

---

## what it does

`pingflux` monitors network targets continuously. you point it at a host, pick a protocol, set an interval — it runs probes in the background and tells you when something is up, down, slow, or broken. no polling loops, no boilerplate. just events.

six protocols supported out of the box: `http`, `https`, `tcp`, `udp`, `dns`, and `ping` (ICMP, powered by a native C addon). each probe returns latency, status, and an optional error message. slow responses get their own event so you can distinguish degraded service from total failure.

> **platform support:** pingflux runs on **Linux** (x64, arm64), **macOS** (Apple Silicon and Intel) and **Windows** (x64; arm64 builds from source). `ping` needs no root or Administrator rights on macOS and Windows, and on most Linux systems. see [Platform Support](https://github.com/AmirVoid12/pingflux/wiki/Platform-Support) for the full matrix.

---

## install

```bash
npm install pingflux
```

requires Node.js 16 or newer. the package ships a small native addon for ICMP: a prebuilt binary is used when one matches your system, otherwise it is compiled during install:

| platform | build requirements |
|---|---|
| Linux | `gcc`, `make`, `python3` |
| macOS | Xcode Command Line Tools (`xcode-select --install`) and `python3` |
| Windows | Visual Studio Build Tools ("Desktop development with C++") and `python3` |

prebuilt binaries are shipped for `linux-x64`, `linux-arm64`, `win32-x64`, `darwin-arm64` and `darwin-x64`, so on those systems no compiler is needed at all.

---

## quick start

```typescript
import { Pingflux } from "pingflux";

const pf = new Pingflux({ threshold: 500, retry: 2 });

pf.watch({ protocol: "https", url: "amirvoid12.ir" });
pf.watch({ protocol: "tcp", url: "amirvoid12.ir:443", interval: 10000 });
pf.watch({ protocol: "ping", url: "1.1.1.1" });

pf.on("up", (e) => console.log(`up ${e.target} — ${e.latency}ms`));
pf.on("down", (e) => console.log(`down ${e.target}`));
pf.on("slow", (e) => console.log(`slow ${e.target} — ${e.latency}ms`));
pf.on("change", (e) => console.log(`${e.target}: ${e.previous} -> ${e.status}`));
pf.on("probe_error", (e) => console.error(`err ${e.target}: ${e.error}`));
```

---

## more tools

```typescript
import { Pingflux, traceRoute, scanPorts } from "pingflux";

const pf = new Pingflux();
pf.watch({
  protocol: "https",
  url: "amirvoid12.ir/projects",
  http: { expectStatus: [200], expectBody: "ok", timeout: 5000, minCertDays: 14 },
});

pf.stats("https", "amirvoid12.ir/projects"); // uptime, p50 / p95 / p99, jitter
pf.snapshot();                           // JSON view of every target
pf.metrics();                            // Prometheus text for a /metrics endpoint
await pf.waitFor("https", "amirvoid12.ir/projects", "up");
await pf.probeOnce({ protocol: "tcp", url: "amirvoid12.ir:443" });

await traceRoute("1.1.1.1");
await scanPorts("127.0.0.1", "22,80,8000-8010"); // only scan hosts you may test
```

CLI:

```bash
npx pingflux 1.1.1.1                       # same as: pingflux ping 1.1.1.1
npx pingflux ping amirvoid12.ir -c 10 -i 500 # 10 packets, 500 ms apart
npx pingflux trace 1.1.1.1
npx pingflux scan 127.0.0.1 1-1024 --all
npx pingflux http https://amirvoid12.ir
```

Every command takes `--json` for scripts and `--no-color` (or `NO_COLOR`). Exit code 0 means success, 1 an unreachable target, 2 a usage error. `pingflux help <command>` lists the options. See the [CLI page](https://github.com/AmirVoid12/pingflux/wiki/CLI) in the wiki.

## C library and iOS / macOS

The ICMP code also works without Node.js. The API is `platform_ping()` in `native/include/platform.h`.

```bash
cd native && make          # Linux, macOS (MinGW on Windows): build/libpingflux.a and build/ping
cd native && make ios      # arm64 static library, needs Xcode
```

For iOS 14+ and macOS 11+, add this repository as a Swift package and use `PingFluxKit`:

```swift
let replies = try await PingFlux.ping("amirvoid12.ir", count: 4)
let viaWifi = try await PingFlux.ping("1.1.1.1", ttl: 64, interface: "en0")
```

`PingFluxKit` takes host names and IP addresses and returns one `PingReply` per packet. Pinging devices on the local network needs `NSLocalNetworkUsageDescription` in the app's Info.plist.

---

## node on iOS

The addon also builds for [nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile), which runs Node.js inside an iOS app, so `require("pingflux")` works there as on Linux, macOS and Windows. No Swift code is needed on top of it.

With [nodejs-mobile-react-native](https://github.com/nodejs-mobile/nodejs-mobile-react-native), install pingflux inside `nodejs-assets/nodejs-project/`. The plugin finds the `binding.gyp` and compiles the addon while the app is built (needs a Mac with Xcode). To build it by hand:

```bash
npx prebuild-for-nodejs-mobile@18.17.7 ios-arm64
```

iOS eventually suspends an app that went to the background, and the Node.js thread is suspended with it, so monitors pause until the app runs again. iOS support is new and has not been tested on a device; CI builds the addon for the device and the simulator.

---

## documentation

full documentation lives in the **[wiki](https://github.com/AmirVoid12/pingflux/wiki)**:

| page | what is inside |
|---|---|
| [Getting Started](https://github.com/AmirVoid12/pingflux/wiki/Getting-Started) | requirements, install, options |
| [Protocols](https://github.com/AmirVoid12/pingflux/wiki/Protocols) | `http`, `https`, `tcp`, `udp`, `dns`, `ping` |
| [Events](https://github.com/AmirVoid12/pingflux/wiki/Events) | event types and payload |
| [Platform Support](https://github.com/AmirVoid12/pingflux/wiki/Platform-Support) | what works where: Linux, macOS, Windows |
| [ICMP Ping](https://github.com/AmirVoid12/pingflux/wiki/ICMP-Ping) | how the native addon works, permissions, errors |
| [Ping API](https://github.com/AmirVoid12/pingflux/wiki/Ping-API) | the standalone `ping()` function: stats, ttl, hops |
| [Monitoring API](https://github.com/AmirVoid12/pingflux/wiki/Monitoring-API) | `probeOnce`, `history`, `snapshot`, `waitFor`, `stats`, Prometheus |
| [CLI](https://github.com/AmirVoid12/pingflux/wiki/CLI) | the `pingflux` command: ping, trace, scan, http |
| [Apple Platforms](https://github.com/AmirVoid12/pingflux/wiki/Apple-Platforms) | macOS, iOS with nodejs-mobile, the Swift package |
| [Native Addon](https://github.com/AmirVoid12/pingflux/wiki/Native-Addon) | build, prebuilds, source layout |
| [Testing](https://github.com/AmirVoid12/pingflux/wiki/Testing) | test suites, CI matrix, how to verify a platform |
| [Troubleshooting](https://github.com/AmirVoid12/pingflux/wiki/Troubleshooting) | common problems and fixes |
| [Roadmap](https://github.com/AmirVoid12/pingflux/wiki/Roadmap) | what is planned |

---

## api

### `new Pingflux(options?)`

creates a new instance. options are applied globally to all targets unless overridden per-target.

| option | type | default | description |
|---|---|---|---|
| `threshold` | `number` | `1000` | latency in ms above which a `slow` event fires |
| `retry` | `number` | `1` | retries on failure before emitting `down` or `probe_error` |
| `retryDelay` | `number` | `500` | ms to wait between retries |

---

### `.watch(target)`

starts monitoring a target. runs the first probe immediately, then repeats on the given interval. if the same target (same protocol + url) is already being watched, this is a no-op and returns `false`.

```typescript
pf.watch({
  protocol: "https",
  url: "amirvoid12.ir/",
  interval: 5000,
  threshold: 300,
  retry: 3,
});
```

| field | type | default | description |
|---|---|---|---|
| `protocol` | `Protocol` | required | one of `http`, `https`, `tcp`, `udp`, `dns`, `ping` |
| `url` | `string` | required | target address — format depends on protocol (see below) |
| `interval` | `number` | `5000` | ms between probes |
| `threshold` | `number` | global | overrides the global threshold for this target |
| `retry` | `number` | global | overrides the global retry count for this target |
| `retryDelay` | `number` | global | overrides the global retry delay for this target |

returns `true` if monitoring started, `false` if already watching.

---

### `.on(event, callback)`

registers a listener for a probe event. multiple listeners can be registered for the same event.

```typescript
pf.on("up", (e: PingfluxEvent) => {
  console.log(e.target, e.protocol, e.latency, e.timestamp);
});
```

---

### `.off(event, callback)`

removes a previously registered listener. must be the exact same function reference passed to `.on()`.

---

### `.stop(protocol, url)`

stops monitoring a specific target. no-op if the target isn't being watched.

```typescript
pf.stop("https", "amirvoid12.ir");
pf.stop("tcp", "amirvoid12.ir:443");
```

---

stopping is immediate: a probe that is still in flight is discarded, so no event is emitted after `stop()` returns.

---

### `.stopAll()`

stops all active monitors and clears all internal state.

---

### `.list()`

returns a copy of every target that is currently watched.

```typescript
pf.list(); // [{ protocol: "https", url: "amirvoid12.ir", interval: 5000 }]
```

---

### `.status(protocol, url)`

returns the last known status of a watched target — `"up"`, `"down"`, `"slow"` or `"probe_error"` — or `null` if the target is not watched or its first probe has not finished yet.

```typescript
pf.status("https", "amirvoid12.ir"); // "up"
```

---

## events

five event types are emitted:

| event | when |
|---|---|
| `up` | target responded within the latency threshold |
| `down` | target is unreachable, no specific error |
| `slow` | target responded but latency exceeded the threshold |
| `probe_error` | probe failed with a specific error message |
| `change` | the status differs from the previous probe of the same target (e.g. `up` → `down`). fires in addition to the status event, never on the first probe |

`up`, `down`, `slow` and `probe_error` fire on **every** probe. subscribe to `change` if you only care about transitions, e.g. to send an alert once when a service goes down and once when it recovers.

every callback receives a `PingfluxEvent` object:

```typescript
interface PingfluxEvent {
  target: string;
  protocol: Protocol;
  latency: number | null;  // null on failure
  error?: string;          // present on probe_error only
  status: ProbeStatus;     // "up" | "down" | "slow" | "probe_error"
  previous?: ProbeStatus;  // present on change only: the status before this probe
  timestamp: number;       // unix ms
}
```

---

## protocols

### `http` / `https`

sends a GET request. resolves `ok: true` if the status code is below 400. url can be a bare hostname, a path, or a full url — the protocol prefix is stripped automatically to avoid double-prefixing.

```typescript
pf.watch({ protocol: "https", url: "amirvoid12.ir/" });
pf.watch({ protocol: "http", url: "192.168.1.1:8080/status" });
```

---

### `tcp`

attempts a TCP socket connection. resolves `ok: true` on successful connect. the socket is immediately destroyed — no data is exchanged.

url must be in `host:port` format.

```typescript
pf.watch({ protocol: "tcp", url: "amirvoid12.ir:443" });
pf.watch({ protocol: "tcp", url: "10.0.0.1:22" });
```

---

### `udp`

sends a small packet and waits for any response. resolves `ok: true` only if a response is received within the timeout window.

⚠️ most servers do not reply to arbitrary UDP packets. a timeout here does not necessarily mean the host is down — the server may have simply ignored the probe. this is most useful for services that explicitly echo UDP packets. for DNS specifically, use the `dns` protocol.

url must be in `host:port` format.

```typescript
pf.watch({ protocol: "udp", url: "1.2.3.4:9000" });
```

---

### `dns`

performs a DNS lookup for the given hostname. tries A records first, then AAAA, then CNAME as a fallback. resolves `ok: true` if any record type is found.

⚠️ hosts with exclusively MX, TXT, or other record types will resolve as `ok: false`.

```typescript
pf.watch({ protocol: "dns", url: "google.com" });
```

---

### `ping`

sends an ICMP echo request and waits for a matching reply. this is done by a native C addon (N-API) running on the libuv threadpool, so the event loop is never blocked.

| platform | implementation | privileges |
|---|---|---|
| Linux | unprivileged `SOCK_DGRAM` ICMP socket, falls back to `SOCK_RAW` | none in most cases, see below |
| macOS | unprivileged `SOCK_DGRAM` ICMP socket (`SOCK_RAW` when running as root) | none, always allowed |
| Windows | `IcmpSendEcho` / `Icmp6SendEcho2` (iphlpapi) | none, no Administrator rights needed |

`url` can be an IPv4/IPv6 address or a hostname. hostnames are resolved with the OS resolver before each probe (`/etc/hosts` is honoured). if a name has both A and AAAA records, IPv4 is used. the reported latency is the ICMP round trip only, it does not include the DNS lookup.

```typescript
pf.watch({ protocol: "ping", url: "1.1.1.1" });
pf.watch({ protocol: "ping", url: "amirvoid12.ir" });
pf.watch({ protocol: "ping", url: "2606:4700:4700::1111", interval: 3000 });
```

**permissions (Linux).** in most cases it works as a normal user. the addon first tries an unprivileged `SOCK_DGRAM` ICMP socket, and falls back to `SOCK_RAW` (root or `CAP_NET_RAW`) only if that is refused. if you get a permission error, pick one:

```bash
# allow unprivileged ping for all groups
sudo sysctl -w net.ipv4.ping_group_range="0 2147483647"

# or give node the raw socket capability
sudo setcap cap_net_raw+ep $(which node)

# or run as root
sudo node app.js
```

**macOS.** nothing to configure: every user may open a datagram ICMP socket, exactly like the system `ping` does. replies are matched by type, sequence number and echoed payload rather than by identifier, because macOS delivers all ICMP traffic to every datagram socket.

details, error messages and native result fields: [ICMP Ping wiki page](https://github.com/AmirVoid12/pingflux/wiki/ICMP-Ping).

---

### `ping(target, options?)`

a standalone function for when you want one answer instead of a monitor. it exposes what the `ping` protocol keeps internal: ttl, estimated hop count and, for several packets, loss and latency statistics. it never throws, failures come back as `ok: false`.

```typescript
import { ping } from "pingflux";

const r = await ping("1.1.1.1", { count: 5, timeout: 1000 });

r.ok;                 // true when the last packet got a reply
r.address;            // "1.1.1.1" (the IP that was probed, after DNS resolution)
r.latency;            // round trip of the last packet in ms
r.ttl;                // TTL / hop limit of the last reply, null where the OS does not expose it
r.hops;               // estimated number of hops
r.stats;              // { sent, received, lossPercent, min, max, avg, jitter } when count > 1
```

| option | type | default | description |
|---|---|---|---|
| `timeout` | `number` | `2000` | per-packet timeout in ms (1–60000) |
| `count` | `number` | `1` | packets to send one after the other (1–64) |
| `ttl` | `number` | `0` | IP TTL / hop limit of the outgoing packets, `0` = system default |
| `interface` | `string` | routing table | send through one network interface: `"en0"` on macOS, `"eth0"` on Linux. not supported on Windows |

**pick the interface (macOS and Linux).** with `interface` the echo request leaves through exactly that interface, which is how you check one link on a machine with Wi-Fi, Ethernet and a VPN. on macOS this is Apple's `IP_BOUND_IF` / `IPV6_BOUND_IF` socket option (no root needed), on Linux `SO_BINDTODEVICE` (unprivileged from kernel 5.7). note that a VPN configured with "include all networks" can still reroute the packet on macOS.

```typescript
const wifi = await ping("1.1.1.1", { interface: "en0", count: 3 });
const vpn  = await ping("10.0.0.1", { interface: "utun3" });
```

an unknown interface comes back as `ERR_BIND_INTERFACE_FAILED:<errno> (ENXIO: no such network interface)`; on Windows as `ERR_INTERFACE_UNSUPPORTED`.

accepts everything the `ping` protocol accepts: IPv4, IPv6, hostnames, an ignored port suffix. more in the [Ping API wiki page](https://github.com/AmirVoid12/pingflux/wiki/Ping-API).

---

## url format by protocol

| protocol | format | example |
|---|---|---|
| `http` | hostname, path, or full url | `amirvoid12.ir/` |
| `https` | hostname, path, or full url | `amirvoid12.ir` |
| `tcp` | `host:port` | `amirvoid12.ir:443` |
| `udp` | `host:port` | `1.2.3.4:9000` |
| `dns` | hostname (port suffix ignored) | `google.com` |
| `ping` | IPv4, IPv6 or hostname (port suffix ignored) | `1.1.1.1`, `amirvoid12.ir` |

---

## event listener management

```typescript
const handler = (e: PingfluxEvent) => console.log(e);

// register
pf.on("up", handler);

// remove — must pass exact same reference
pf.off("up", handler);
```

---

## duplicate watch protection

calling `.watch()` with the same protocol and url combination twice is a no-op. the return value tells you whether monitoring actually started:

```typescript
pf.watch({ protocol: "https", url: "amirvoid12.ir" }); // true — started
pf.watch({ protocol: "https", url: "amirvoid12.ir" }); // false — already running
```

---

## concurrent probe protection

if a probe takes longer than the interval, the next scheduled run is skipped. this prevents multiple concurrent probes from stacking up on slow or unreachable targets.

---

## built with

- **TypeScript** — fully typed, interfaces exported
- **Node.js built-ins** — `net`, `dgram`, `dns`, `http`, `https`
- **native C addon (N-API)** — ICMP echo, IPv4 and IPv6: `SOCK_DGRAM` / `SOCK_RAW` on Linux and macOS, `IcmpSendEcho` / `Icmp6SendEcho2` on Windows
- `process.hrtime.bigint()` for sub-millisecond latency measurement

---

built by [AmirVoid12](https://amirvoid12.ir)