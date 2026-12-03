"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { ping } = require("../dist");
const { humanizeError } = require("../dist/utils/probes/ping");

const unavailable = (r) => !r.ok && /Failed to load|ERR_SOCKET_OPEN_FAILED|Cannot open ICMP|permission denied/i.test(r.error ?? "");

/** Name of the loopback interface on this machine ("lo" on Linux, "lo0" on macOS). */
const loopback = Object.entries(os.networkInterfaces()).find(([, a]) => a?.some((x) => x.internal))?.[0];

describe("ping() — interface option", () => {
  it("rejects names that cannot be an interface without probing", async () => {
    for (const bad of ["a".repeat(16), "eth 0", "../etc", "en0;rm"]) {
      const r = await ping("127.0.0.1", { interface: bad });
      assert.equal(r.ok, false);
      assert.match(r.error, /Invalid network interface name/);
      assert.equal(r.address, null);
    }
  });

  it("reports an unknown interface as an error instead of throwing", async (t) => {
    const r = await ping("127.0.0.1", { interface: "nope0", timeout: 500 });
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, false);
    if (process.platform === "win32") assert.match(r.error, /ERR_INTERFACE_UNSUPPORTED/);
    else assert.match(r.error, /ERR_BIND_INTERFACE_FAILED:\d+/);
  });

  it("pings through the loopback interface", async (t) => {
    if (process.platform === "win32") return t.skip("interface binding is not available on Windows");
    if (!loopback) return t.skip("no loopback interface found");
    const r = await ping("127.0.0.1", { interface: loopback, timeout: 1000 });
    if (unavailable(r)) return t.skip(r.error);
    // SO_BINDTODEVICE is unprivileged only from Linux 5.7; older kernels answer EPERM, which is not a bug.
    if (!r.ok && /EPERM|EACCES/.test(r.error ?? "")) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
  });
});

describe("humanizeError — interface errors", () => {
  it("names an unknown interface", () => {
    assert.match(humanizeError(`ERR_BIND_INTERFACE_FAILED:${os.constants.errno.ENODEV ?? 19}`, "linux"), /no such network interface/);
    assert.match(humanizeError(`ERR_BIND_INTERFACE_FAILED:${os.constants.errno.ENXIO ?? 6}`, "darwin"), /no such network interface/);
  });
  it("explains the Windows limitation", () => {
    assert.match(humanizeError("ERR_INTERFACE_UNSUPPORTED", "win32"), /not supported on Windows/);
  });
});
