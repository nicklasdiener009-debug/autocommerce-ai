import { MedusaError } from "@medusajs/framework/utils"
import { createHmac, randomBytes } from "node:crypto"
import { isIP } from "node:net"

/**
 * Log privacy (AG-015-05): no raw visitor IP address, e-mail address or user
 * agent may be stored in a log, a counter key or an error report. An address
 * is either truncated (IPv4 /24, IPv6 /48) or turned into a keyed hash whose
 * key rotates every UTC day, so a stored value cannot be guessed back by
 * hashing the whole IPv4 space and is useless a day later.
 */

/** IPv4 -> "a.b.c.0/24", IPv6 -> first 3 hextets "x:y:z::/48", else "unknown". */
export function anonymiseIp(ip: string | null | undefined): string {
  if (!ip) {
    return "unknown"
  }
  let v = ip.trim().split("%")[0]
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(v)
  if (bracket) {
    v = bracket[1]
  }
  // "1.2.3.4:5678"
  const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(v)
  if (withPort) {
    v = withPort[1]
  }
  // "::ffff:1.2.3.4" is an IPv4 address
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(v)
  if (mapped) {
    v = mapped[1]
  }
  const kind = isIP(v)
  if (kind === 4) {
    const o = v.split(".")
    return `${o[0]}.${o[1]}.${o[2]}.0/24`
  }
  if (kind === 6) {
    const full = expandV6(v)
    return full ? `${full.slice(0, 3).join(":")}::/48` : "unknown"
  }
  return "unknown"
}

function expandV6(v: string): string[] | null {
  const dotted = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v)
  let s = v.toLowerCase()
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number)
    s = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = s.includes("::") ? s.split("::") : [s, undefined]
  const left = head ? head.split(":") : []
  const right = tail ? tail.split(":") : []
  const fill =
    tail === undefined ? [] : Array(8 - left.length - right.length).fill("0")
  const parts = [...left, ...fill, ...right]
  return parts.length === 8
    ? parts.map((h) => parseInt(h, 16).toString(16))
    : null
}

/** UTC day, "YYYY-MM-DD". */
export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

// Used only outside production when no LOG_HASH_SECRET is set (one process).
const PROCESS_SECRET = randomBytes(32).toString("hex")

const PLACEHOLDER = /replace-with|changeme|example/i

/** Env name of the dedicated log/counter hash key (name only in .env.example). */
export const LOG_HASH_SECRET_ENV = "LOG_HASH_SECRET"

/**
 * Production must have a real LOG_HASH_SECRET (16+ characters, not the
 * .env.example placeholder): without it counters would not be shared across
 * instances and the hash would be guessable. Other environments may run
 * without it and use a random per-process key.
 */
export function assertLogHashSecret(
  env: Record<string, string | undefined> = process.env
): void {
  if (env.AC_ENVIRONMENT !== "production") {
    return
  }
  const v = env[LOG_HASH_SECRET_ENV]
  if (!v || v.length < 16 || PLACEHOLDER.test(v)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${LOG_HASH_SECRET_ENV} must be set to a random value (16+ characters) when AC_ENVIRONMENT is production`
    )
  }
}

/**
 * True only for `medusa start`. Build, db:migrate, seed and exec scripts load
 * medusa-config.ts too and must not need the production secret.
 */
export function isServerStart(argv: string[] = process.argv): boolean {
  return argv.slice(2).includes("start")
}

function hashSecret(env: Record<string, string | undefined>): string {
  return env[LOG_HASH_SECRET_ENV] || PROCESS_SECRET
}

/**
 * Keyed hash of an identifier (an IP, a cart id) for counters and logs:
 * HMAC-SHA256 under a key derived from a server secret and the UTC day.
 * The same identifier maps to the same value within one day only.
 */
export function dailyKeyedHash(
  identifier: string,
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env
): string {
  const dayKey = createHmac("sha256", hashSecret(env))
    .update(utcDay(now))
    .digest()
  return createHmac("sha256", dayKey)
    .update(identifier, "utf8")
    .digest("hex")
    .slice(0, 32)
}

const EMAIL = /[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g
const IPV6_CANDIDATE = /[0-9a-fA-F:.]*:[0-9a-fA-F:.]*(?:%[\w.-]+)?/g
const UA =
  /\b(?:Mozilla|Opera|Dalvik)\/\d[^\n"]*|\b(?:curl|Wget|python-requests|Go-http-client|okhttp|axios|node-fetch|PostmanRuntime|Googlebot|bingbot|libwww-perl|Java|Apache-HttpClient)\/[\w.]+/gi

/**
 * An IPv6 address, also when hex text is glued to its front ("id9f2001:db8::1"):
 * the longest valid IPv6 suffix of the candidate is replaced.
 */
function redactV6(m: string): string {
  const zone = m.indexOf("%")
  const body = zone === -1 ? m : m.slice(0, zone)
  for (let i = 0; i < body.length; i++) {
    const rest = body.slice(i)
    if (rest.includes("::") || (rest.match(/:/g)?.length ?? 0) >= 7) {
      if (isIP(rest) === 6) {
        return body.slice(0, i) + "[ip]"
      }
    }
  }
  return m
}

/** Free text for a log line: e-mails, IP addresses and user agents removed. */
export function redactPersonalText(text: string): string {
  return text
    .replace(EMAIL, "[email]")
    .replace(UA, "[user-agent]")
    .replace(IPV4, "[ip]")
    .replace(IPV6_CANDIDATE, redactV6)
}
