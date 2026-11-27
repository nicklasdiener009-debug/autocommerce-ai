import { isIP } from "node:net"

/**
 * Client IP for rate limiting (checkout-hardening.md section 4.3).
 *
 * Medusa 2.23 sets Express `trust proxy` to 1 for every app, so `req.ip`
 * follows X-Forwarded-For even when no proxy is in front and a client could
 * choose its own IP. We ignore `req.ip` and trust exactly TRUSTED_PROXY_HOPS
 * proxies (default 0: the TCP peer; staging behind Caddy: 1).
 */

type RequestLike = {
  headers?: Record<string, string | string[] | undefined>
  socket?: { remoteAddress?: string | null } | null
}

export function trustedProxyHops(
  env: Record<string, string | undefined> = process.env
): number {
  const n = Number(env.TRUSTED_PROXY_HOPS ?? 0)
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 0
}

function normalise(ip: string | null | undefined): string | null {
  if (!ip) {
    return null
  }
  let v = ip.trim()
  // "[::1]:1234" or "1.2.3.4:5678" from some proxies
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(v)
  if (bracket) {
    v = bracket[1]
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(v)) {
    v = v.slice(0, v.lastIndexOf(":"))
  }
  if (v.startsWith("::ffff:") && isIP(v.slice(7)) === 4) {
    v = v.slice(7)
  }
  return isIP(v) ? v.toLowerCase() : null
}

export function clientIp(req: RequestLike, hops = trustedProxyHops()): string {
  const peer = normalise(req.socket?.remoteAddress) ?? "unknown"
  if (hops === 0) {
    return peer
  }
  const raw = req.headers?.["x-forwarded-for"]
  const header = Array.isArray(raw) ? raw.join(",") : (raw ?? "")
  const chain = header
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  // The last `hops` entries were appended by our proxies; the entry they saw
  // as their client is chain[length - hops].
  if (chain.length < hops) {
    return peer
  }
  return normalise(chain[chain.length - hops]) ?? peer
}
