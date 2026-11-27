import { isIP } from "node:net"

/**
 * Client IP for rate limiting (checkout-hardening.md section 4.3).
 *
 * Medusa 2.23 sets Express `trust proxy` to 1 for every app, so `req.ip`
 * follows X-Forwarded-For even when no proxy is in front and a client could
 * choose its own IP. We ignore `req.ip` and trust exactly TRUSTED_PROXY_HOPS
 * proxies (default 0: the TCP peer; staging behind Caddy: 1).
 *
 * Per-IP limits count `clientIpKey` (risk R-028): IPv4 as is, IPv6 by its /64
 * prefix, because one customer line or VM usually gets a whole /64 and could
 * otherwise rotate addresses inside it to reset the limit.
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

/** The 8 hextets of a valid IPv6 address, or null. */
function hextets(ip: string): number[] | null {
  if (isIP(ip) !== 6) {
    return null
  }
  let v = ip.toLowerCase().split("%")[0]
  // A dotted IPv4 tail ("::ffff:1.2.3.4", "64:ff9b::1.2.3.4") is 2 hextets.
  const dotted = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v)
  if (dotted) {
    const [a, b, c, d] = dotted[2].split(".").map(Number)
    v = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = v.includes("::") ? v.split("::") : [v, undefined]
  const left = head ? head.split(":") : []
  const right = tail ? tail.split(":") : []
  const fill =
    tail === undefined ? [] : Array(8 - left.length - right.length).fill("0")
  const parts = [...left, ...fill, ...right]
  return parts.length === 8 ? parts.map((h) => parseInt(h, 16)) : null
}

/**
 * The rate-limit identifier for an address from `clientIp`: IPv6 becomes its
 * /64 network ("2001:db8:1:2::/64"); IPv4 and "unknown" stay unchanged.
 */
export function ipRateKey(ip: string): string {
  const h = hextets(ip)
  if (!h) {
    return ip
  }
  return `${h
    .slice(0, 4)
    .map((x) => x.toString(16))
    .join(":")}::/64`
}

/** `clientIp`, keyed for per-IP rate limits (IPv6 /64). */
export function clientIpKey(
  req: RequestLike,
  hops = trustedProxyHops()
): string {
  return ipRateKey(clientIp(req, hops))
}
