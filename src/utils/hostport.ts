/** Split `"host:port"` or `"[ipv6]:port"`. Returns `null` unless the port is 1-65535. */
export function parseHostPort(url: string): { host: string; port: number } | null {
  const m = /^(?:\[([^\]]+)\]|([^:\[\]]+)):(\d{1,5})$/.exec(url);
  if (!m) return null;
  const port = Number(m[3]);
  return port >= 1 && port <= 65535 ? { host: m[1] ?? m[2], port } : null;
}
