/** Masks an email as a***@example.com (first-shopping-journey.md section 7). */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email || !email.includes("@")) {
    return null
  }
  const at = email.lastIndexOf("@")
  return `${email.slice(0, 1)}***@${email.slice(at + 1)}`
}

/**
 * Simple in-process fixed-window limiter for the order status route
 * (section 7: "simple in-process limiter is enough for this slice").
 *
 * Limits: STATUS_RATE_LIMIT requests per minute per client IP (default 120).
 * Caveats (documented in local-development.md): counters are per process and
 * reset on restart; behind a proxy req.ip is the proxy unless Medusa's
 * trust-proxy setting is configured; the storefront calls server-side, so its
 * server IP shares one bucket (the default leaves room for that).
 */
export class FixedWindowLimiter {
  private readonly hits = new Map<
    string,
    { windowStart: number; count: number }
  >()

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now
  ) {}

  allow(key: string): boolean {
    const t = this.now()
    const entry = this.hits.get(key)
    if (!entry || t - entry.windowStart >= this.windowMs) {
      this.hits.set(key, { windowStart: t, count: 1 })
      this.sweep(t)
      return true
    }
    entry.count += 1
    return entry.count <= this.limit
  }

  private sweep(t: number) {
    if (this.hits.size < 10_000) {
      return
    }
    for (const [k, v] of this.hits) {
      if (t - v.windowStart >= this.windowMs) {
        this.hits.delete(k)
      }
    }
  }
}

export const statusRateLimiter = new FixedWindowLimiter(
  Math.max(1, Number(process.env.STATUS_RATE_LIMIT || 120))
)
