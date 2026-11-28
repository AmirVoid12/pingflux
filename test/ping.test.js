"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { pingProbe, extractHost } = require("../dist/probes/ping");
const { isSlowLatency } = require("../dist/utils/latency");

describe("isSlowLatency", () => {
  it("is strictly greater-than", () => {
    assert.equal(isSlowLatency(1200, 1000), true);
    assert.equal(isSlowLatency(800, 1000), false);
    assert.equal(isSlowLatency(1000, 1000), false);
  });

  it("defaults the threshold to 1000ms", () => {
    assert.equal(isSlowLatency(1001), true);
    assert.equal(isSlowLatency(999), false);
  });
});

describe("extractHost", () => {
  const cases = [
    ["1.1.1.1", "1.1.1.1"],
    ["1.1.1.1:80", "1.1.1.1"],
    ["example.com", "example.com"],
    ["example.com:443", "example.com"],
    ["::1", "::1"],
    ["2606:4700:4700::1111", "2606:4700:4700::1111"],
    ["[::1]", "::1"],
    ["[::1]:80", "::1"],
    ["[::1", ""],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, () => {
      assert.equal(extractHost(input), expected);
    });
  }
});

describe("ping probe", () => {
  // The native addon needs ICMP access (Linux: ping_group_range or CAP_NET_RAW).
  // Environments that forbid it are reported as skips instead of failures.
  const unavailable = (r) => !r.ok && /permission denied|native ICMP addon|Cannot open ICMP/i.test(r.error ?? "");

  it("pings an IPv4 loopback address", async (t) => {
    const r = await pingProbe("127.0.0.1");
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.protocol, "ping");
    assert.equal(r.target, "127.0.0.1");
    assert.equal(typeof r.latency, "number");
    assert.ok(r.latency >= 0 && r.latency < 1000);
  });

  it("resolves hostnames before probing", async (t) => {
    const r = await pingProbe("localhost");
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.target, "localhost");
  });

  it("strips a port suffix", async (t) => {
    const r = await pingProbe("127.0.0.1:8080");
    if (unavailable(r)) return t.skip(r.error);
    assert.equal(r.ok, true, r.error);
  });

  it("reports a DNS failure for unknown hosts", async () => {
    const r = await pingProbe("no-such-host.invalid");
    assert.equal(r.ok, false);
    assert.equal(r.latency, null);
    assert.match(r.error, /^DNS lookup failed/);
  });

  it("rejects a malformed bracketed address", async () => {
    const r = await pingProbe("[::1");
    assert.equal(r.ok, false);
    assert.equal(r.error, "Invalid host");
  });
});
