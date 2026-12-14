import * as http from "http";
import * as https from "https";
import type { TLSSocket } from "tls";
import { URL } from "url";
import { HttpOptions, ProbeResult, Protocol } from "../interfaces";
import { startTimer } from "../utils/timer";

const DEFAULT_TIMEOUT = 10_000;
const DEFAULT_MAX_BODY = 1024 * 1024;
const DAY_MS = 86_400_000;

/**
 * Probe a host via HTTP or HTTPS. By default a GET that is `ok` for status codes below 400;
 * `options` changes the request and adds status, body and certificate checks.
 */
export function httpProbe(url: string, protocol: Protocol, options: HttpOptions = {}): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const stop = startTimer();
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let req: http.ClientRequest | undefined;

    const done = (fields: Partial<ProbeResult>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, latency: null, protocol, target: url, timestamp: Date.now(), ...fields });
    };

    let parsed: URL;
    try {
      parsed = new URL(`${protocol}://${url.replace(/^https?:\/\//i, "")}`);
    } catch {
      done({ error: "Invalid URL format" });
      return;
    }

    const headers: Record<string, string | number> = { ...options.headers };
    if (options.body !== undefined) headers["content-length"] = Buffer.byteLength(options.body);

    const request: https.RequestOptions = {
      method: options.method ?? "GET",
      headers,
      // A fresh connection per probe: latency and certificate always come from a real handshake.
      agent: false,
      rejectUnauthorized: options.rejectUnauthorized ?? true,
    };

    const onResponse = (res: http.IncomingMessage) => {
      const latency = stop();
      const statusCode = res.statusCode ?? 0;
      const info: Partial<ProbeResult> = { latency, statusCode, headers: res.headers };

      if (protocol === "https") {
        const validTo = (res.socket as TLSSocket).getPeerCertificate?.()?.valid_to;
        if (validTo) info.certDaysLeft = Math.floor((Date.parse(validTo) - Date.now()) / DAY_MS);
      }

      const statusOk = options.expectStatus ? options.expectStatus.includes(statusCode) : statusCode < 400;
      let error: string | undefined;
      if (!statusOk) {
        error = options.expectStatus ? `Unexpected status ${statusCode}` : undefined;
      } else if (options.minCertDays !== undefined && info.certDaysLeft !== undefined && info.certDaysLeft < options.minCertDays) {
        error = `Certificate expires in ${info.certDaysLeft} days`;
      }

      if (!statusOk || error || options.expectBody === undefined) {
        res.on("error", () => {});
        res.resume();
        done({ ...info, ok: statusOk && !error, error });
        return;
      }

      const limit = options.maxBodyBytes ?? DEFAULT_MAX_BODY;
      const chunks: Buffer[] = [];
      let size = 0;
      const check = () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const expected = options.expectBody!;
        let matched: boolean;
        if (typeof expected === "string") {
          matched = body.includes(expected);
        } else {
          expected.lastIndex = 0;
          matched = expected.test(body);
        }
        done({ ...info, ok: matched, error: matched ? undefined : "Response body did not match" });
      };
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk.subarray(0, limit - size));
        size += chunk.length;
        if (size >= limit) {
          check();
          res.destroy();
        }
      });
      res.on("end", check);
      res.on("error", (err) => done({ error: err.message || (err as NodeJS.ErrnoException).code || "Request failed" }));
    };

    try {
      req = protocol === "https" ? https.request(parsed, request, onResponse) : http.request(parsed, request, onResponse);
    } catch (err: any) {
      done({ error: err.message || (err as NodeJS.ErrnoException).code || "Request failed" });
      return;
    }

    // One deadline for the whole exchange, so a slowly dripping body cannot hang the probe.
    timer = setTimeout(() => {
      done({ error: "Request timeout" });
      req?.destroy();
    }, options.timeout ?? DEFAULT_TIMEOUT);
    req.on("error", (err) => done({ error: err.message || (err as NodeJS.ErrnoException).code || "Request failed" }));
    req.end(options.body);
  });
}
