"use strict";
// Shared helpers for the test suite. Tests run against the compiled output in ../dist.
const http = require("node:http");
const net = require("node:net");

/** Wait for the next event on `pf` that satisfies `predicate`. */
function once(pf, event, predicate = () => true, ms = 3000) {
  return new Promise((resolve, reject) => {
    const handler = (e) => {
      if (!predicate(e)) return;
      clearTimeout(timer);
      pf.off(event, handler);
      resolve(e);
    };
    const timer = setTimeout(() => {
      pf.off(event, handler);
      reject(new Error(`timed out after ${ms}ms waiting for "${event}"`));
    }, ms);
    pf.on(event, handler);
  });
}

/** Collect every event of the given types into an array. */
function collect(pf, events) {
  const seen = [];
  for (const name of events) pf.on(name, (e) => seen.push({ name, ...e }));
  return seen;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** HTTP server on a random loopback port. `handler` may change per test. */
async function startHttpServer(handler) {
  const server = http.createServer((req, res) => server.handler(req, res));
  server.handler = handler ?? ((req, res) => res.end("ok"));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

/** TCP server on a random loopback port. */
async function startTcpServer() {
  const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    server,
    port: server.address().port,
    close: () =>
      new Promise((r) => {
        for (const s of sockets) s.destroy();
        server.close(r);
      }),
  };
}

/** A loopback port that nothing listens on (connect gets ECONNREFUSED). */
async function closedPort() {
  const { port, close } = await startTcpServer();
  await close();
  return port;
}

module.exports = { once, collect, sleep, startHttpServer, startTcpServer, closedPort };
