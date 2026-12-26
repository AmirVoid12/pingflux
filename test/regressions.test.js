const test = require("node:test");
const assert = require("node:assert");
const dgram = require("node:dgram");
const dns = require("node:dns");
const http = require("node:http");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { udpProbe } = require("../dist/probes/udp");

const cli = path.join(__dirname, "..", "dist", "cli.js");

test("cli: an upper-case HTTP:// URL is probed over http, not https", async (t) => {
  const server = http.createServer((_req, res) => res.end("ok"));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const out = await new Promise((r) =>
    execFile(process.execPath, [cli, "http", `HTTP://127.0.0.1:${server.address().port}`, "--json"], (_e, stdout) => r(stdout)),
  );
  assert.strictEqual(JSON.parse(out).statusCode, 200);
});

test("monitor: stop() during a retry delay does not keep the process alive", async () => {
  const script = `
    const { Pingflux } = require(${JSON.stringify(path.join(__dirname, "..", "dist"))});
    const p = new Pingflux();
    p.watch({ protocol: "tcp", url: "127.0.0.1:1", retry: 1, retryDelay: 30000 });
    setTimeout(() => p.stopAll(), 300);`;
  const child = spawn(process.execPath, ["-e", script]);
  const killer = setTimeout(() => child.kill("SIGKILL"), 5000);
  const code = await new Promise((r) => child.on("exit", r));
  clearTimeout(killer);
  assert.strictEqual(code, 0);
});

test("udp: a host name with only an IPv6 address is reachable", async (t) => {
  const server = dgram.createSocket("udp6");
  server.on("message", (msg, from) => server.send(msg, from.port, from.address));
  const bound = await new Promise((r) => {
    server.once("error", () => r(false));
    server.bind(0, "::1", () => r(true));
  });
  if (!bound) return t.skip("no IPv6 loopback");
  t.after(() => server.close());
  t.mock.method(dns, "lookup", (_host, options, callback) => {
    const cb = typeof options === "function" ? options : callback;
    if (options.family === 4) return cb(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
    cb(null, "::1", 6);
  });
  const result = await udpProbe(`v6only.test:${server.address().port}`);
  assert.strictEqual(result.ok, true, result.error);
});
