import "server-only";
import { lookup } from "node:dns/promises";
import net from "node:net";

/**
 * Security step 2.3: fetch a URL a person typed (the dashboard's "Add from URL") without letting
 * it reach inside the server. Refused: anything that isn't http(s), single-word host names (the
 * Docker services: postgrest, caddy, files, web…), localhost, and every private, loopback,
 * link-local or cloud-metadata address, checked again on each redirect. The body is capped and
 * the whole fetch times out.
 */
export type SafeFetchResult =
  | { ok: true; bytes: Uint8Array; contentType: string | null }
  | { ok: false; error: string };

function privateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function privateIp(ip: string): boolean {
  if (net.isIPv4(ip)) return privateV4(ip);
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateIp(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("ff");
}

async function hostAllowed(host: string): Promise<boolean> {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) return false;
  if (net.isIP(h)) return !privateIp(h);
  if (!h.includes(".")) return false;
  try {
    const addrs = await lookup(h, { all: true });
    return addrs.length > 0 && addrs.every((a) => !privateIp(a.address));
  } catch {
    return false;
  }
}

export async function fetchPublicUrl(
  raw: string,
  { maxBytes = 25 * 1024 * 1024, timeoutMs = 20_000, maxRedirects = 3 } = {},
): Promise<SafeFetchResult> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "invalid_url" };
  }
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: "invalid_url" };
      if (url.username || url.password) return { ok: false, error: "invalid_url" };
      if (!(await hostAllowed(url.hostname))) return { ok: false, error: "url_not_allowed" };

      const res = await fetch(url, { redirect: "manual", signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return { ok: false, error: "fetch_failed" };
        url = new URL(loc, url);
        continue;
      }
      if (!res.ok || !res.body) return { ok: false, error: "fetch_failed" };
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > maxBytes) return { ok: false, error: "file_too_large" };

      const reader = res.body.getReader();
      const parts: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return { ok: false, error: "file_too_large" };
        }
        parts.push(value);
      }
      const bytes = new Uint8Array(total);
      let at = 0;
      for (const p of parts) {
        bytes.set(p, at);
        at += p.byteLength;
      }
      return { ok: true, bytes, contentType: res.headers.get("content-type")?.split(";")[0] ?? null };
    }
    return { ok: false, error: "too_many_redirects" };
  } catch (e) {
    return { ok: false, error: (e as Error).name === "TimeoutError" ? "fetch_timeout" : "fetch_failed" };
  }
}
