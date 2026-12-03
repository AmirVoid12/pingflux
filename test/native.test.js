"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { errnoName, humanizeError, rawPing } = require("../dist/utils/probes/ping");
const { ping } = require("../dist/probes/ping");
const api = require("../dist");

// The native addon needs ICMP access (Linux: ping_group_range or CAP_NET_RAW). Environments that
// forbid it are reported as skips instead of failures, exactly like in ping.test.js.
const unavailable = (r) => !r.ok && /permission denied|native ICMP addon|Cannot open ICMP/i.test(r.error ?? "");

describe("errnoName", () => {
  it("maps an errno number to its name on the running OS", () => {
    assert.equal(errnoName(os.constants.errno.EHOSTUNREACH), "EHOSTUNREACH");
    assert.equal(errnoName(os.constants.errno.EPERM), "EPERM");
  });

  it("returns undefined for an unknown number", () => {
    assert.equal(errnoName(987654), undefined);
  });
});

describe("humanizeError", () => {
  it("passes unrelated codes and empty values through untouched", () => {
    assert.equal(humanizeError(undefined), undefined);
    assert.equal(humanizeError("ERR_TIMEOUT"), "ERR_TIMEOUT");
    assert.equal(humanizeError("ERR_HOST_UNREACHABLE", "darwin"), "ERR_HOST_UNREACHABLE");
  });

  it("explains a refused socket on Linux with the sysctl / setcap fixes", () => {
    const msg = humanizeError("ERR_SOCKET_OPEN_FAILED:1", "linux");
    assert.match(msg, /permission denied/);
    assert.match(msg, /ping_group_range/);
    assert.match(msg, /setcap/);
  });

  it("explains a refused socket on macOS without suggesting Linux-only fixes", () => {
    for (const code of ["ERR_SOCKET_OPEN_FAILED:1", "ERR_SOCKET_OPEN_FAILED:13"]) {
      const msg = humanizeError(code, "darwin");
      assert.match(msg, /permission denied/);
      assert.match(msg, /macOS/);
      assert.match(msg, /sandbox/i);
      assert.doesNotMatch(msg, /ping_group_range|setcap/);
    }
  });

  it("explains a refused handle on Windows with Win32 wording", () => {
    assert.match(humanizeError("ERR_SOCKET_OPEN_FAILED:5", "win32"), /access denied/);
    assert.match(humanizeError("ERR_SOCKET_OPEN_FAILED:1234", "win32"), /Win32 error 1234/);
  });

  it("keeps the ERR_SEND_FAILED code as a prefix and adds the errno name", () => {
    const code = `ERR_SEND_FAILED:${os.constants.errno.ENETUNREACH}`;
    const msg = humanizeError(code, "linux");
    assert.ok(msg.startsWith(code), msg);
    assert.match(msg, /ENETUNREACH/);
    assert.match(msg, /network is unreachable/);
  });

  it("leaves ERR_SEND_FAILED alone on Windows, where the number is a Win32 error code", () => {
    assert.equal(humanizeError("ERR_SEND_FAILED:1231", "win32"), "ERR_SEND_FAILED:1231");
  });

  it("falls back to the bare errno for unknown values", () => {
    assert.equal(humanizeError("ERR_SEND_FAILED:987654", "linux"), "ERR_SEND_FAILED:987654");
    assert.match(humanizeError("ERR_SOCKET_OPEN_FAILED:987654", "darwin"), /errno 987654/);
  });
});

describe("rawPing (native addon)", () => {
  it("rejects hostnames: only IP literals reach the addon", async () => {
    const r = await rawPing("localhost", 1, 1);
    assert.equal(r.ok, false);
    assert.match(r.error, /Invalid IP/);
  });

  it("returns aggregated statistics for several packets", async (t) => {
    const r = await rawPing("127.0.0.1", 0x1111, 0x2222, { count: 4, timeout: 1000 });
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
    assert.ok(r.stats, "stats expected when count > 1");
    assert.equal(r.stats.sent, 4);
    assert.equal(r.stats.received, 4);
    assert.equal(r.stats.lossPercent, 0);
    assert.ok(r.stats.min <= r.stats.avg && r.stats.avg <= r.stats.max);
    assert.ok(r.stats.jitter >= 0);
  });

  it("returns no stats for a single packet", async (t) => {
    const r = await rawPing("127.0.0.1", 0x3333, 0x4444);
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.stats, null);
  });

  it("pings the IPv6 loopback", async (t) => {
    const r = await rawPing("::1", 0x5555, 0x6666, { timeout: 1000 });
    if (unavailable(r)) return t.skip(r.error);
    // IPv6 may be disabled on the machine (or in the CI container); that is not a failure of the addon.
    if (!r.ok && /ERR_SEND_FAILED|ERR_TIMEOUT|EADDRNOTAVAIL|ENETUNREACH|EAFNOSUPPORT/.test(r.error ?? "")) {
      return t.skip(`IPv6 loopback not usable here: ${r.error}`);
    }
    assert.equal(r.ok, true, r.error);
  });
});

describe("ping() — standalone API", () => {
  it("is exported from the package entry point", () => {
    assert.equal(typeof api.ping, "function");
    assert.equal(typeof api.Pingflux, "function");
  });

  it("pings once and reports the address that was probed", async (t) => {
    const r = await ping("127.0.0.1");
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.target, "127.0.0.1");
    assert.equal(r.address, "127.0.0.1");
    assert.equal(typeof r.latency, "number");
    assert.equal(r.stats, null);
    assert.equal(r.error, undefined);
    assert.ok(Math.abs(Date.now() - r.timestamp) < 5000);
  });

  it("resolves hostnames and keeps the target as given", async (t) => {
    const r = await ping("localhost:8080");
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.target, "localhost:8080");
    assert.match(r.address, /^(127\.0\.0\.1|::1)$/);
  });

  it("returns loss and latency statistics for count > 1", async (t) => {
    const r = await ping("127.0.0.1", { count: 5, timeout: 1000 });
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.stats.sent, 5);
    assert.equal(r.stats.received, 5);
    assert.equal(r.stats.lossPercent, 0);
    assert.equal(typeof r.stats.avg, "number");
  });

  it("clamps count to the native maximum of 64", async (t) => {
    const r = await ping("127.0.0.1", { count: 1000, timeout: 1000 });
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.stats.sent, 64);
  });

  it("falls back to defaults for nonsense options instead of throwing", async (t) => {
    const r = await ping("127.0.0.1", { count: NaN, timeout: -5, ttl: "x" });
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.stats, null, "count fell back to 1");
  });

  it("reports an unanswered probe as a failure with 100% loss", async (t) => {
    // 192.0.2.0/24 (TEST-NET-1) is reserved for documentation and is never answered.
    const r = await ping("192.0.2.1", { count: 2, timeout: 300 });
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, false);
    assert.equal(r.latency, null);
    assert.equal(typeof r.error, "string");
    assert.ok(r.stats, "stats expected for count 2");
    assert.equal(r.stats.sent, 2);
    assert.equal(r.stats.received, 0);
    assert.equal(r.stats.lossPercent, 100);
    assert.equal(r.stats.avg, null);
  });

  it("reports a DNS failure without probing", async () => {
    const r = await ping("no-such-host.invalid");
    assert.equal(r.ok, false);
    assert.equal(r.address, null);
    assert.equal(r.latency, null);
    assert.match(r.error, /^DNS lookup failed/);
  });

  it("rejects an empty or malformed target", async () => {
    for (const bad of ["", "[::1"]) {
      const r = await ping(bad);
      assert.equal(r.ok, false);
      assert.equal(r.error, "Invalid host");
    }
  });
});
