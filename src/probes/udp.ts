import * as dgram from "dgram";
import * as dns from "dns";
import * as net from "net";
import { ProbeResult } from "../interfaces";
import { startTimer } from "../utils/timer";
import { parseHostPort } from "../utils/hostport";

/**
 * Probe a host via UDP by sending a small packet and waiting for any response.
 * Resolves `ok: true` only if a response packet is received within the timeout window.
 *
 * Note: UDP is connectionless — most servers do not reply to arbitrary packets.
 * A timeout (`ok: false`) does not necessarily mean the host is down; it may simply
 * mean the server ignored the probe. This probe is most useful for services that
 * explicitly echo UDP packets (e.g. custom health-check endpoints, DNS on port 53).
 * For DNS specifically, use the `dns` protocol instead.
 *
 * @param url - Target in `"host:port"` format (e.g. `"1.2.3.4:9000"`).
 *
 * @example
 * const result = await udpProbe("1.2.3.4:9000");
 * console.log(result.ok, result.latency);
 */
export function udpProbe(url: string): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const parsed = parseHostPort(url);

    if (!parsed) {
      resolve({
        ok: false,
        latency: null,
        error: "Invalid host:port format",
        protocol: "udp",
        target: url,
        timestamp: Date.now(),
      });
      return;
    }

    const { host, port } = parsed;
    const stop = startTimer();
    const message = Buffer.from("ping");
    let resolved = false;
    let client: dgram.Socket | undefined;

    const done = (error?: string) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeout);
      client?.close();
      resolve({
        ok: error === undefined,
        latency: error === undefined ? stop() : null,
        ...(error !== undefined && { error }),
        protocol: "udp",
        target: url,
        timestamp: Date.now(),
      });
    };

    const timeout = setTimeout(() => done("UDP timeout — no response received"), 5000);

    const send = (address: string, family: number) => {
      if (resolved) return;
      client = dgram.createSocket(family === 6 ? "udp6" : "udp4");
      client.on("message", () => done());
      client.on("error", (err) => done(err.message));
      client.send(message, 0, message.length, port, address, (err) => {
        if (err) done(err.message);
      });
    };

    // IPv4 first, IPv6 for names that have no A record, the same order the ping probe uses.
    const literal = net.isIP(host);
    if (literal) {
      send(host, literal);
    } else {
      dns.lookup(host, { family: 4 }, (err4, v4) => {
        if (!err4) return send(v4, 4);
        dns.lookup(host, { family: 6 }, (err6, v6) => (err6 ? done(err4.message) : send(v6, 6)));
      });
    }
  });
}
