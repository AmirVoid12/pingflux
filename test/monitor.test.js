"use strict";
const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { Pingflux } = require("../dist");
const { once, collect, sleep, startHttpServer, startTcpServer, closedPort } = require("./helpers");

describe("Pingflux monitor", () => {
  let pf;
  const cleanups = [];

  afterEach(async () => {
    if (pf) pf.stopAll();
    while (cleanups.length) await cleanups.pop()();
  });

  it("emits `up` for a reachable TCP target", async () => {
    const tcp = await startTcpServer();
    cleanups.push(tcp.close);
    pf = new Pingflux({ retry: 0 });

    const url = `127.0.0.1:${tcp.port}`;
    const up = once(pf, "up");
    assert.equal(pf.watch({ protocol: "tcp", url, interval: 100 }), true);
    const e = await up;

    assert.equal(e.status, "up");
    assert.equal(e.protocol, "tcp");
    assert.equal(e.target, url);
    assert.equal(typeof e.latency, "number");
    assert.equal(pf.status("tcp", url), "up");
  });

  it("ignores duplicate watch() calls and reports them in list()", async () => {
    const tcp = await startTcpServer();
    cleanups.push(tcp.close);
    pf = new Pingflux({ retry: 0 });

    const target = { protocol: "tcp", url: `127.0.0.1:${tcp.port}`, interval: 100 };
    assert.equal(pf.watch(target), true);
    assert.equal(pf.watch(target), false);
    assert.deepEqual(pf.list(), [target]);

    pf.stop("tcp", target.url);
    assert.deepEqual(pf.list(), []);
    assert.equal(pf.status("tcp", target.url), null);
  });

  it("emits `probe_error` when the connection is refused", async () => {
    pf = new Pingflux({ retry: 0 });
    const port = await closedPort();

    const err = once(pf, "probe_error");
    pf.watch({ protocol: "tcp", url: `127.0.0.1:${port}`, interval: 100 });
    const e = await err;

    assert.equal(e.status, "probe_error");
    assert.equal(e.latency, null);
    assert.match(e.error, /ECONNREFUSED/);
  });

  it("emits `down` for an HTTP error status and `slow` above the threshold", async () => {
    const web = await startHttpServer((req, res) => {
      res.statusCode = 503;
      res.end();
    });
    cleanups.push(web.close);
    pf = new Pingflux({ retry: 0 });

    const down = once(pf, "down");
    pf.watch({ protocol: "http", url: `127.0.0.1:${web.port}/`, interval: 100 });
    assert.equal((await down).status, "down");
    pf.stopAll();

    web.server.handler = (req, res) => setTimeout(() => res.end("ok"), 150);
    const slow = once(pf, "slow");
    pf.watch({ protocol: "http", url: `127.0.0.1:${web.port}/slow`, interval: 100, threshold: 50 });
    const e = await slow;
    assert.equal(e.status, "slow");
    assert.ok(e.latency > 50);
  });

  it("emits `change` on transitions only, never on the first probe", async () => {
    let code = 200;
    const web = await startHttpServer((req, res) => {
      res.statusCode = code;
      res.end();
    });
    cleanups.push(web.close);
    pf = new Pingflux({ retry: 0 });

    const changes = collect(pf, ["change"]);
    const url = `127.0.0.1:${web.port}/`;
    const firstUp = once(pf, "up");
    pf.watch({ protocol: "http", url, interval: 80 });
    await firstUp;
    assert.equal(changes.length, 0, "first probe must not emit `change`");

    code = 503;
    const down = once(pf, "change");
    const e = await down;
    assert.equal(e.previous, "up");
    assert.equal(e.status, "down");

    code = 200;
    const back = await once(pf, "change");
    assert.equal(back.previous, "down");
    assert.equal(back.status, "up");
  });

  it("stop() discards a probe that is still in flight", async () => {
    const web = await startHttpServer((req, res) => setTimeout(() => res.end("ok"), 300));
    cleanups.push(web.close);
    pf = new Pingflux({ retry: 0 });

    const seen = collect(pf, ["up", "down", "slow", "probe_error", "change"]);
    const url = `127.0.0.1:${web.port}/`;
    pf.watch({ protocol: "http", url, interval: 10_000 });
    await sleep(60); // request is now in flight
    pf.stop("http", url);
    await sleep(500); // longer than the server delay

    assert.deepEqual(seen, []);
    assert.deepEqual(pf.list(), []);
  });

  it("honours retryDelay between attempts", async () => {
    pf = new Pingflux();
    const port = await closedPort();

    const started = Date.now();
    const err = once(pf, "probe_error");
    pf.watch({ protocol: "tcp", url: `127.0.0.1:${port}`, interval: 10_000, retry: 2, retryDelay: 60 });
    await err;
    const elapsed = Date.now() - started;

    // 2 retries * 60ms = at least 120ms, far below the 1000ms the default delay would give.
    assert.ok(elapsed >= 110, `finished too early: ${elapsed}ms`);
    assert.ok(elapsed < 900, `retryDelay ignored: ${elapsed}ms`);
  });
});
