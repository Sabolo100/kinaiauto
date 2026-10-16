// Photo collector — SSRF guard. Only public http(s) targets may be crawled or
// downloaded: every hostname is DNS-resolved and rejected if ANY address is
// loopback / private / link-local / CGNAT / multicast / reserved. Redirects are
// followed manually so each hop is checked too. Used by the CMS API (job
// creation) and by the local Playwright worker.
import "server-only";
import dns from "node:dns/promises";
import net from "node:net";

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, o) => ((acc << 8) | (Number(o) & 255)) >>> 0, 0);
}

const V4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

export function isPrivateAddress(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) {
    const x = v4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (x & mask) === (v4ToInt(base) & mask);
    });
  }
  if (kind === 6) {
    const s = ip.toLowerCase();
    if (s === "::" || s === "::1") return true;
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(s)) return true; // mapped, hex form — be strict
    if (/^f[cd]/.test(s)) return true; // fc00::/7 unique local
    if (/^fe[89ab]/.test(s)) return true; // fe80::/10 link-local
    if (/^ff/.test(s)) return true; // multicast
    if (s.startsWith("64:ff9b:")) return true; // NAT64
    if (s.startsWith("2001:db8:")) return true; // documentation
    return false;
  }
  return true; // not an IP at all → treat as unsafe
}

const cache = new Map<string, { at: number; ok: boolean; reason?: string }>();
const TTL_MS = 5 * 60_000;

/** Throws if the hostname resolves to any non-public address. Results cached 5 min. */
export async function assertPublicHost(hostname: string): Promise<void> {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const hit = cache.get(host);
  if (hit && Date.now() - hit.at < TTL_MS) {
    if (!hit.ok) throw new Error(hit.reason ?? `nem nyilvános cím: ${host}`);
    return;
  }
  let ok = true;
  let reason: string | undefined;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    ok = false;
    reason = `belső hostnév: ${host}`;
  } else if (net.isIP(host)) {
    ok = !isPrivateAddress(host);
    if (!ok) reason = `nem nyilvános IP-cím: ${host}`;
  } else {
    try {
      const addrs = await dns.lookup(host, { all: true, verbatim: true });
      if (addrs.length === 0) {
        ok = false;
        reason = `nem feloldható: ${host}`;
      }
      const bad = addrs.find((a) => isPrivateAddress(a.address));
      if (bad) {
        ok = false;
        reason = `${host} belső címre mutat (${bad.address})`;
      }
    } catch (e) {
      ok = false;
      reason = `DNS hiba (${host}): ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`;
    }
  }
  cache.set(host, { at: Date.now(), ok, reason });
  if (!ok) throw new Error(reason);
}

export async function assertPublicUrl(url: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`érvénytelen URL: ${url}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`nem http(s) URL: ${url}`);
  if (u.username || u.password) throw new Error("az URL nem tartalmazhat hitelesítő adatot");
  if (u.port && u.port !== "80" && u.port !== "443") throw new Error(`nem szabványos port: ${u.port}`);
  await assertPublicHost(u.hostname);
  return u;
}

export type SafeFetchResult = {
  finalUrl: string;
  status: number;
  contentType: string | null;
  body: Buffer;
  redirects: string[];
};

/**
 * GET with manual redirect handling (each hop checked), timeout and a byte cap.
 * Throws on network error, non-public target, non-2xx, or oversize body.
 */
export async function safeFetch(
  url: string,
  opts: { headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number; maxRedirects?: number } = {},
): Promise<SafeFetchResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxBytes = opts.maxBytes ?? 40 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 5;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const redirects: string[] = [];
  try {
    let current = url;
    for (let hop = 0; ; hop++) {
      await assertPublicUrl(current);
      const res = await fetch(current, { headers: opts.headers, redirect: "manual", signal: ctrl.signal });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        if (hop >= maxRedirects) throw new Error("túl sok átirányítás");
        const next = new URL(res.headers.get("location")!, current).toString();
        redirects.push(next);
        current = next;
        await res.body?.cancel().catch(() => undefined);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${res.status}`);
      }
      const declared = Number(res.headers.get("content-length") ?? "");
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`túl nagy fájl (${Math.round(declared / 1048576)} MB)`);
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error("túl nagy fájl");
          }
          chunks.push(value);
        }
      }
      return {
        finalUrl: current,
        status: res.status,
        contentType: res.headers.get("content-type"),
        body: Buffer.concat(chunks),
        redirects,
      };
    }
  } finally {
    clearTimeout(timer);
  }
}
